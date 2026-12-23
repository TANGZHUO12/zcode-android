#!/usr/bin/env python3
"""Deterministic PDF test fixtures (no external PDF library needed).

Produces:
  - mixed.pdf: page 1 Helvetica Latin text, page 2 non-embedded Chinese Type0 font
    using external CMap /GBK-EUC-H without ToUnicode (forces poppler-data CMap +
    cidToUnicode lookup via ZCODE_POPPLER_DATA), page 3 image-only scanned-like page
    (crisp high-contrast black-on-white text pixels, no PDF text layer).
  - pages120.pdf: 120 text pages for page-range budget boundary tests.
  - huge-page.pdf: one oversized 2000x2000 pt page for pixel budget tests.

    python3 -I tools/poppler/test_fixtures.py <new-or-existing-output-dir>
"""
import math
import sys
import zlib
from pathlib import Path

# Minimal Type1 ToUnicode-free PDF generator; cross-reference offsets computed from bytes.

PAGE1_LINES = [
    "ZCode Poppler Mixed Document",
    "Alpha Report 2026 - Layout Column A     Column B",
    "Budget 1234.56   Status: Verified",
]
CJK_GBK_HEX = "中文测试文档".encode("gbk").hex().upper()  # non-embedded STSong via Adobe-GB1 CMap
SCAN_LINES = ["INVOICE 2026", "SCAN CODE 8842", "TOTAL 42.50"]


def _scan_image(width=1000, height=700):
    """Build crisp bitmap text pixels with pure Python (7x5 block glyphs scaled x10, no font files)."""
    # 5x7 bitmap glyphs for chars used in SCAN_LINES (deterministic, OCR-friendly large strokes).
    glyphs = {
        'I': ["11111", "00100", "00100", "00100", "00100", "00100", "11111"],
        'N': ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
        'V': ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
        'O': ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
        'C': ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
        'E': ["11111", "10000", "10000", "10000", "11110", "10000", "11111"],
        '2': ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
        '6': ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
        'S': ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
        'A': ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
        '8': ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
        '4': ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
        'T': ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
        'L': ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
        '0': ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
        '5': ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
        '.': ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
        ' ': ["00000"] * 7,
    }
    img = bytearray(b"\xff") * (width * height * 3)
    scale = 10
    y_top = 90
    for line in SCAN_LINES:
        x = 60
        for ch in line:
            g = glyphs.get(ch, glyphs[' '])
            for row in range(7):
                for col in range(5):
                    if g[row][col] == '1':
                        for dy in range(scale):
                            py = y_top + row * scale + dy
                            for dx in range(scale):
                                px = x + col * scale + dx
                                idx = (py * width + px) * 3
                                img[idx] = img[idx + 1] = img[idx + 2] = 0
            x += 6 * scale
        y_top += 180
    return width, height, bytes(img)


def build_pdf(page_count: int = 3, big_first_page: bool = False, square_side_pt: float = 0.0) -> bytes:
    objects = {}  # obj_num -> bytes body (without "N 0 obj" wrapper)

    def stream_obj(dict_str: str, payload: bytes) -> bytes:
        return f"{dict_str}\nstream\n".encode("ascii") + payload + b"\nendstream"

    # Object numbering plan:
    # 1 catalog, 2 pages, 3 font Helvetica, 4 Type0 CJK font, 5 CIDFont, 6 descriptor,
    # 7 image XObject, then content & page pairs from 8 onward.
    objects[1] = b"<< /Type /Catalog /Pages 2 0 R >>"
    kids = []
    next_obj = 8
    page_objs = []

    font1 = 3
    objects[font1] = b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
    cjk_font = 4
    cid_font = 5
    desc_font = 6
    objects[cjk_font] = b"<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /GBK-EUC-H /DescendantFonts [5 0 R] >>"
    objects[cid_font] = b"<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 2 >> /FontDescriptor 6 0 R /DW 1000 >>"
    objects[desc_font] = b"<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 80 >>"

    img_w, img_h, raw_img = _scan_image()
    compressed_img = zlib.compress(raw_img, level=6)
    image_obj = 7
    objects[image_obj] = stream_obj(
        f"<< /Type /XObject /Subtype /Image /Width {img_w} /Height {img_h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length {len(compressed_img)} >>",
        compressed_img,
    )

    total = max(3, page_count)
    for pg in range(1, total + 1):
        if square_side_pt > 0:
            w_pt = h_pt = float(square_side_pt)
            content = f"BT /F1 20 Tf 50 700 Td (Square budget page {pg}) Tj ET\n".encode("latin-1")
            resources = "<< /Font << /F1 3 0 R >> >>"
        elif pg == 1:
            w_pt, h_pt = (2000, 2000) if big_first_page else (595.28, 841.89)
            ops = []
            y = h_pt - 80
            for i, line in enumerate(PAGE1_LINES):
                size = 28 if i == 0 else 20
                ops.append(f"BT /F1 {size} Tf 50 {y:.2f} Td ({line}) Tj ET".encode("latin-1"))
                y -= 48
            content = b"\n".join(ops) + b"\n"
            resources = "<< /Font << /F1 3 0 R >> >>"
        elif pg == 2:
            w_pt, h_pt = 595.28, 841.89
            content = f"BT /F2 26 Tf 60 680 Td <{CJK_GBK_HEX}> Tj ET\n".encode("ascii")
            resources = "<< /Font << /F2 4 0 R >> >>"
        elif pg == 3:
            w_pt, h_pt = 595.28, 416.72
            # 1000x700 image mapped into 500x350 pt rectangle centered on page.
            content = b"q 500 0 0 350 45 35 cm /Im1 Do Q\n"
            resources = "<< /XObject << /Im1 7 0 R >> >>"
        else:
            w_pt, h_pt = 595.28, 841.89
            content = f"BT /F1 20 Tf 50 700 Td (Supplementary text page {pg} marker {pg * 37}) Tj ET\n".encode("latin-1")
            resources = "<< /Font << /F1 3 0 R >> >>"

        c_obj = next_obj
        next_obj += 1
        p_obj = next_obj
        next_obj += 1
        objects[c_obj] = stream_obj(f"<< /Length {len(content)} >>", content)
        objects[p_obj] = (
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w_pt:.2f} {h_pt:.2f}] "
            f"/Resources {resources} /Contents {c_obj} 0 R >>"
        ).encode("latin-1")
        page_objs.append(p_obj)
        kids.append(f"{p_obj} 0 R")

    objects[2] = f"<< /Type /Pages /Kids [{' '.join(kids)}] /Count {len(page_objs)} >>".encode("latin-1")

    max_obj = max(objects)
    out = bytearray(b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")
    offsets = {}
    for num in range(1, max_obj + 1):
        offsets[num] = len(out)
        out.extend(f"{num} 0 obj\n".encode("ascii"))
        out.extend(objects[num])
        out.extend(b"\nendobj\n")
    xref_pos = len(out)
    out.extend(f"xref\n0 {max_obj + 1}\n".encode("ascii"))
    out.extend(b"0000000000 65535 f \n")
    for num in range(1, max_obj + 1):
        out.extend(f"{offsets[num]:010d} 00000 n \n".encode("ascii"))
    out.extend(
        f"trailer\n<< /Size {max_obj + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii")
    )
    return bytes(out)


def write_fixtures(out_dir: Path) -> dict:
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    paths = {
        "mixed": out_dir / "mixed.pdf",
        "pages120": out_dir / "pages120.pdf",
        "huge": out_dir / "huge-page.pdf",
        "square": out_dir / "square30.pdf",
    }
    paths["mixed"].write_bytes(build_pdf(3, False))
    paths["pages120"].write_bytes(build_pdf(120, False))
    paths["huge"].write_bytes(build_pdf(3, True))
    paths["square"].write_bytes(build_pdf(30, False, square_side_pt=1200.0))
    return {k: str(v) for k, v in paths.items()}


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("usage: test_fixtures.py <output-dir>")
    for k, v in write_fixtures(Path(sys.argv[1])).items():
        print(k, v)
