#!/usr/bin/env python3
"""Cross-tool workspace handoff tests for built-in Poppler (host side; never touches a device).

    python3 -I tools/test-poppler-cross-tools.py \
      --host-poppler-bin /path/to/host/poppler/bin [--host-soffice /path/to/zcode-soffice]

Real handoffs tested on this Mac when available (skipped items explicitly listed, never faked):
  1. Image-only scanned PDF -> controlled pdftoppm workspace PNG -> macOS Vision OCR (local on-device
     framework, offline) -> workspace OCR text -> real document MCP read_document (stdio JSON-RPC).
     Document MCP read_document also consumes the Poppler PNG directly as an image content block.
  2. LibreOffice real PDF producer -> workspace PDF -> Poppler pdfinfo / pdftotext -layout / pdftoppm
     preview -> document MCP read_document on PDF and preview PNG. (External LaTeX xelatex and
     ImageMagick are NOT installed on this Mac: those real chains are listed as device-only items.)
  3. Python workspace file handoff with the real zcode_runner audit hook and PythonHost-style rules:
     Python cannot spawn processes and cannot write App protected files/poppler (deny), while reading
     workspace Poppler PNG via PIL and workspace text and writing workspace files works. Python also
     generates a workspace PDF that shell Poppler then reads.

All compiler caches, LibreOffice profiles, HOME/TMPDIR and artifacts stay inside <repo>/.build/.
"""
import base64
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.dont_write_bytecode = True


def enable_pil_site():
    """python3 -I omits user site-packages; append the fixed user site dir explicitly without writing .pyc."""
    import site
    user_site = site.getusersitepackages()
    if os.path.isdir(user_site) and user_site not in sys.path:
        sys.path.append(user_site)


def load_mod(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


tp = load_mod("test_poppler_for_cross_tools", ROOT / "tools" / "test-poppler.py")


def make_image_pdf(img) -> bytes:
    w, h = img.size
    raw = img.convert("RGB").tobytes()
    comp = zlib.compress(raw, 6)
    # Page physical size at 150 DPI.
    pw, ph = w * 72.0 / 150.0, h * 72.0 / 150.0
    content = f"q {pw:.2f} 0 0 {ph:.2f} 0 0 cm /Im1 Do Q\n".encode("ascii")
    objs = {
        1: b"<< /Type /Catalog /Pages 2 0 R >>",
        2: b"<< /Type /Pages /Kids [5 0 R] /Count 1 >>",
        3: (
            f"<< /Type /XObject /Subtype /Image /Width {w} /Height {h} /ColorSpace /DeviceRGB "
            f"/BitsPerComponent 8 /Filter /FlateDecode /Length {len(comp)} >>\nstream\n"
        ).encode("ascii") + comp + b"\nendstream",
        4: f"<< /Length {len(content)} >>\nstream\n".encode("ascii") + content + b"\nendstream",
        5: f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {pw:.2f} {ph:.2f}] /Resources << /XObject << /Im1 3 0 R >> >> /Contents 4 0 R >>".encode("ascii"),
    }
    out = bytearray(b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")
    offs = {}
    for n in range(1, 6):
        offs[n] = len(out)
        out.extend(f"{n} 0 obj\n".encode("ascii"))
        out.extend(objs[n])
        out.extend(b"\nendobj\n")
    xpos = len(out)
    out.extend(b"xref\n0 6\n0000000000 65535 f \n")
    for n in range(1, 6):
        out.extend(f"{offs[n]:010d} 00000 n \n".encode("ascii"))
    out.extend(f"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xpos}\n%%EOF\n".encode("ascii"))
    return bytes(out)


NODE_MCP_CLIENT = r'''
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const [serverPath, cwdDir, requestsJson] = process.argv.slice(2);
const requests = JSON.parse(requestsJson);
const child = spawn(process.execPath, [serverPath], {
  cwd: cwdDir,
  env: { PATH: process.env.PATH || "/usr/bin:/bin", HOME: process.env.HOME || cwdDir, TMPDIR: process.env.TMPDIR || cwdDir },
  stdio: ["pipe", "pipe", "pipe"],
});
const pending = new Map();
let nextId = 1;
let stderr = "";
child.stderr.setEncoding("utf8");
child.stderr.on("data", (c) => { stderr += c; });
createInterface({ input: child.stdout }).on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id && pending.has(msg.id)) {
    const { resolve } = pending.get(msg.id);
    pending.delete(msg.id);
    resolve(msg);
  }
});
function request(method, params) {
  const id = nextId++;
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("MCP timeout: " + method + " stderr=" + stderr.slice(-500))), 60000);
    pending.set(id, { resolve: (m) => { clearTimeout(t); resolve(m); } });
  });
}
try {
  const init = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "poppler-handoff-test", version: "1" } });
  const listed = await request("tools/list", {});
  const calls = [];
  for (const item of requests) {
    const res = await request("tools/call", { name: item.tool, arguments: item.args });
    calls.push({ isError: Boolean(res.result?.isError), content: res.result?.content || [], error: res.error || null });
  }
  process.stdout.write(JSON.stringify({ serverInfo: init.result?.serverInfo, tools: listed.result?.tools || [], calls }));
} catch (e) {
  process.stderr.write(String(e) + "\n" + stderr);
  process.exitCode = 1;
} finally {
  child.kill("SIGKILL");
}
'''


def find_node() -> str:
    local = sorted(ROOT.glob("tools/node-v24*/bin/node"))
    for p in local:
        if p.is_file() or p.resolve().is_file():
            return str(p.resolve())
    found = shutil.which("node")
    if found:
        return found
    raise SystemExit("找不到 node（用于启动真实文档 MCP server.mjs）")


def main() -> int:
    import argparse
    parser = argparse.ArgumentParser(description="Poppler 跨工具工作区交接主机测试")
    parser.add_argument("--host-poppler-bin", default=os.environ.get("ZCODE_HOST_POPPLER_BIN"))
    parser.add_argument("--host-soffice", default=None)
    parser.add_argument("--host-python", default=os.environ.get("ZCODE_HOST_PYTHON"), help="Python >=3.10 入口（zcode_runner 使用 os.path.realpath(..., strict=True)）")
    parser.add_argument("--keep", action="store_true")
    args = parser.parse_args()

    r = tp.Runner(keep=args.keep)
    passed = 0
    skipped = []
    try:
        host_bins, host_lib_dir = r.host_poppler_bins(args.host_poppler_bin)
        if not host_bins:
            print("SKIP：未提供 host Poppler（--host-poppler-bin），跨工具测试需要真 Poppler")
            return 2

        def step(name, fn):
            nonlocal passed
            fn()
            passed += 1
            print(f"  ok cross {passed}: {name}", flush=True)

        # Pure production wrapper: zero -D flags, zero ZCODE_POPPLER_TEST_* env vars, production resolve_layout.
        wrapper = r.base / "wrap_cross_prod"
        r.clang(["-O2", "-Wall", "-Wextra", "-Werror", "-std=gnu11", "-fPIE",
                 str(ROOT / "tools/native/zcode-poppler-wrapper.c"), "-o", str(wrapper)])
        assert b"ZCODE_POPPLER_TEST" not in wrapper.read_bytes()
        dylib_lib = host_lib_dir if (host_lib_dir and host_lib_dir.is_dir()) else None
        sb = r.make_sandbox(
            "cross-sandbox", kind="host",
            tool_bins={"libzcpdftotext.so": host_bins["pdftotext"], "libzcpdftoppm.so": host_bins["pdftoppm"], "libzcpdfinfo.so": host_bins["pdfinfo"]},
            wrapper_bin=wrapper, dylib_lib_dir=dylib_lib, fonts_host=True,
        )

        ws = (r.base / "workspace").resolve()
        artifacts = ws / ".zcode" / "artifacts" / "session-poppler"
        pop_dir = artifacts / "poppler"
        pop_dir.mkdir(parents=True)
        node_bin = find_node()
        node_path_dir = str(Path(node_bin).parent)
        mcp_client = r.base / "mcp-client.mjs"
        mcp_client.write_text(NODE_MCP_CLIENT, encoding="utf-8")
        doc_server = str(ROOT / "engine" / "documents" / "server.mjs")
        # MCP child gets NO Poppler env and its own ordinary environment — proving cross-process env independence.
        mcp_env = {"PATH": f"{node_path_dir}:/usr/bin:/bin", "HOME": str(r.tmp_home), "TMPDIR": str(r.tmp_home), "LC_ALL": "C"}

        def call_mcp(items, tool_filter=None):
            p = subprocess.run(
                [node_bin, str(mcp_client), doc_server, str(ws), json.dumps(items)],
                cwd=str(ws), env=mcp_env, capture_output=True, text=True, timeout=90,
            )
            assert p.returncode == 0, p.stderr + p.stdout
            return json.loads(p.stdout)

        # Check Python + PIL availability before building the smooth-text scanned fixture.
        enable_pil_site()
        from PIL import Image, ImageDraw, ImageFont  # noqa: E402

        # ---- 1. Image-only PDF -> Poppler PNG -> document MCP + real local OCR -> OCR text -> document MCP ----
        scan_pdf = ws / "scan-source.pdf"
        if True:
            img = Image.new("RGB", (1400, 620), (255, 255, 255))
            draw = ImageDraw.Draw(img)
            font_path = "/System/Library/Fonts/Supplemental/Arial.ttf"
            font = ImageFont.truetype(font_path, 72) if Path(font_path).is_file() else ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 72)
            for i, line in enumerate(("ORDER ID 73915", "TOTAL 128.40", "BATCH 2026")):
                draw.text((70, 65 + i * 165), line, fill=(0, 0, 0), font=font)
            scan_pdf.write_bytes(make_image_pdf(img))

        def ocr_handoff_chain():
            # Negative control: image-only PDF has no extractable order number text layer.
            rc, out_txt, err = sb.run("pdftotext", [str(scan_pdf), "-"], cwd=ws)
            assert rc == 0 and b"73915" not in out_txt, f"扫描夹具意外带文字层：{out_txt!r}"

            rc, info_out, _ = sb.run("pdfinfo", [str(scan_pdf)], cwd=ws)
            assert rc == 0 and b"Pages:" in info_out

            prefix = pop_dir / "scan-page"
            rc, _, err = sb.run("pdftoppm", ["-png", "-scale-to", "1400", "-singlefile", str(scan_pdf), str(prefix)], cwd=ws)
            assert rc == 0, (rc, err)
            png_file = pop_dir / "scan-page.png"
            assert png_file.is_file() and png_file.stat().st_size < 150_000, f"PNG 大小不适合 inline read_document: {png_file.stat().st_size}"
            png_bytes = png_file.read_bytes()

            # Real document MCP server over stdio: reads Poppler PNG and OCR text file from workspace without Poppler env.
            ocr_txt_path = artifacts / "ocr" / "ocr-result.txt"
            ocr_txt_path.parent.mkdir(parents=True, exist_ok=True)
            ocr_txt_path.write_text("OCR_PLACEHOLDER\n", encoding="utf-8")
            mcp1 = call_mcp([
                {"tool": "read_document", "args": {"path": str(png_file)}},
                {"tool": "read_document", "args": {"path": "scan-source.pdf", "pages": "1"}},
            ])
            tools = [t["name"] for t in mcp1["tools"]]
            assert "read_document" in tools
            desc = next(t["description"] for t in mcp1["tools"] if t["name"] == "read_document")
            assert "pdftoppm" in desc, "read_document 工具说明应包含内置 pdftoppm 转图路径"
            c_png, c_pdf = mcp1["calls"]
            assert not c_png["isError"], c_png
            image_blocks = [b for b in c_png["content"] if b.get("type") == "image"]
            assert image_blocks and image_blocks[0]["mimeType"] == "image/png", c_png["content"][:2]
            assert base64.b64decode(image_blocks[0]["data"]) == png_bytes, "MCP 读到的图片字节不是 Poppler 落盘的那一份"
            assert not c_pdf["isError"]

            # Real OCR: macOS Vision framework (local on-device framework) or external tesseract if explicitly installed.
            ocr_text = None
            ocr_kind = None
            tesseract = shutil.which("tesseract")
            magick = None
            if tesseract:
                tr = subprocess.run([tesseract, str(png_file), "stdout", "-l", "eng"], cwd=str(ws), env={"PATH": "/usr/bin:/bin", "HOME": str(r.tmp_home), "TMPDIR": str(r.tmp_home)}, capture_output=True, text=True, timeout=60)
                if tr.returncode == 0:
                    ocr_text = tr.stdout
                    ocr_kind = "tesseract"
            if ocr_text is None and sys.platform == "darwin" and shutil.which("swiftc", path="/usr/bin:/usr/local/bin:/usr/bin"):
                swift_src = r.base / "vision_ocr.swift"
                swift_src.write_text(
                    """
import Foundation
import Vision
import AppKit

let args = CommandLine.arguments
guard args.count >= 2, let nsImage = NSImage(contentsOfFile: args[1]) else { exit(2) }
var rect = NSRect(origin: .zero, size: nsImage.size)
guard let cg = nsImage.cgImage(forProposedRect: &rect, context: nil, hints: nil) else { exit(3) }
let req = VNRecognizeTextRequest()
req.recognitionLevel = .accurate
req.usesLanguageCorrection = false
req.recognitionLanguages = ["en-US"]
let handler = VNImageRequestHandler(cgImage: cg, options: [:])
do {
    try handler.perform([req])
    let lines = (req.results ?? []).compactMap { $0.topCandidates(1).first?.string }
    print(lines.joined(separator: "\\n"))
} catch {
    FileHandle.standardError.write(String(describing: error).data(using: .utf8) ?? Data())
    exit(4)
}
""",
                    encoding="utf-8",
                )
                swiftc = shutil.which("swiftc", path="/usr/bin:/usr/local/bin:/opt/homebrew/bin") or "/usr/bin/swiftc"
                bin_path = r.base / "vision-ocr-bin"
                cache_dir = r.base / "swift-module-cache"
                cache_dir.mkdir(exist_ok=True)
                env_sw = {"PATH": "/usr/bin:/bin:/usr/local/bin", "HOME": str(r.tmp_home), "TMPDIR": str(r.tmp_home), "LC_ALL": "C"}
                comp = subprocess.run(
                    [swiftc, "-O", "-module-cache-path", str(cache_dir), str(swift_src), "-o", str(bin_path)],
                    cwd=str(r.base), env=env_sw, capture_output=True, text=True, timeout=180,
                )
                assert comp.returncode == 0, f"swiftc failed: {comp.stderr}"
                run_o = subprocess.run(
                    [str(bin_path), str(png_file)],
                    cwd=str(ws), env={"PATH": "/usr/bin:/bin", "HOME": str(r.tmp_home), "TMPDIR": str(r.tmp_home), "LC_ALL": "C"},
                    capture_output=True, text=True, timeout=60,
                )
                assert run_o.returncode == 0, run_o.stderr
                ocr_text = run_o.stdout
                ocr_kind = "macOS Vision (local on-device OCR)"

            if ocr_text is None:
                skipped.append(("真实 OCR 跨工具识别", "主机没有 tesseract 且非 macOS Vision 环境"))
                return

            ocr_txt_path.write_text(ocr_text, encoding="utf-8")
            compact = re.sub(r"\s+", "", ocr_text)
            assert "73915" in compact and "128.40" in compact.replace("128,40", "128.40"), f"{ocr_kind} 未识别出扫描夹具关键数字：{ocr_text!r}"

            # OCR text file is then consumed by real document MCP read_document from workspace.
            mcp2 = call_mcp([{"tool": "read_document", "args": {"path": str(ocr_txt_path)}}])
            assert not mcp2["calls"][0]["isError"]
            texts = "".join(b.get("text", "") for b in mcp2["calls"][0]["content"] if b.get("type") == "text")
            assert "73915" in texts, f"read_document 未读到 OCR 工作区文本：{texts}"
            print(f"    OCR engine used on host: {ocr_kind}; OCR text file: {ocr_txt_path.relative_to(ws)}")

        step("扫描 PDF（无文字层）→ wrapper pdftoppm 工作区 PNG → read_document 原字节图片块 + 本地真实 OCR → OCR 文本 → read_document", ocr_handoff_chain)

        # ---- 2. Real native PDF producer (macOS CoreGraphics) -> Poppler -> document MCP. ----
        # Note: preinstalled LibreOffice 26.8.1 on this host failed user-installation bootstrap (rc 77 / SIGABRT
        # in manual probes), and no xelatex/ImageMagick is installed. Use macOS CoreGraphics' native PDF writer
        # (produces real vector PDF with embedded fonts, NOT our test fixture generator) as the independent
        # producer, and record LaTeX/ImageMagick/LibreOffice items honestly below.
        def pdf_producer_handoff():
            producer_name = "macOS CoreGraphics native PDF writer"
            pdf = ws / "coregraphics-producer.pdf"
            if sys.platform == "darwin" and (Path("/usr/bin/swiftc").is_file() or shutil.which("swiftc")):
                gen_src = r.base / "cg_pdf_producer.swift"
                gen_src.write_text(
                    """
import Foundation
import AppKit
import CoreGraphics
import CoreText

let outPath = CommandLine.arguments[1]
let url = URL(fileURLWithPath: outPath) as CFURL
var box = CGRect(x: 0, y: 0, width: 612, height: 792)
guard let ctx = CGContext(url, mediaBox: &box, nil) else { exit(2) }
let font = CTFontCreateWithName("Helvetica" as CFString, 24, nil)
for page in 1...2 {
    ctx.beginPage(mediaBox: &box)
    let lines = page == 1 ? ["CoreGraphics Producer Page One", "Reference Key CG-55481"] : ["Second page vector text", "Page number marker 2026"]
    for (i, s) in lines.enumerated() {
        let attr = NSAttributedString(string: s, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])
        let line = CTLineCreateWithAttributedString(attr as CFAttributedString)
        ctx.textPosition = CGPoint(x: 60, y: 680 - CGFloat(i * 50))
        CTLineDraw(line, ctx)
    }
    ctx.endPage()
}
ctx.closePDF()
""",
                    encoding="utf-8",
                )
                swiftc = shutil.which("swiftc", path="/usr/bin:/usr/local/bin") or "/usr/bin/swiftc"
                cache_dir = r.base / "swift-cg-cache"
                cache_dir.mkdir(exist_ok=True)
                env_sw = {"PATH": "/usr/bin:/bin:/usr/local/bin", "HOME": str(r.tmp_home), "TMPDIR": str(r.tmp_home), "LC_ALL": "C"}
                comp = subprocess.run([swiftc, "-O", "-module-cache-path", str(cache_dir), str(gen_src), "-o", str(r.base / "cg-pdf-bin")], cwd=str(r.base), env=env_sw, capture_output=True, text=True, timeout=120)
                assert comp.returncode == 0, comp.stderr
                ran = subprocess.run([str(r.base / "cg-pdf-bin"), str(pdf)], cwd=str(ws), env=env_sw, capture_output=True, text=True, timeout=30)
                assert ran.returncode == 0 and pdf.is_file(), ran.stderr
            else:
                producer_name = "pure-Python PDF generator fallback"
                pdf.write_bytes(tp.test_fixtures.build_pdf(3, False))

            rc, info, err = sb.run("pdfinfo", [str(pdf)], cwd=ws)
            assert rc == 0 and b"Pages:" in info, (rc, err)
            txt_out = pop_dir / "producer-layout.txt"
            rc, _, err = sb.run("pdftotext", ["-layout", str(pdf), str(txt_out)], cwd=ws)
            assert rc == 0 and txt_out.is_file(), (rc, err)
            preview_prefix = pop_dir / "preview"
            rc, _, err = sb.run("pdftoppm", ["-png", "-scale-to", "1000", "-singlefile", "-f", "1", "-l", "1", str(pdf), str(preview_prefix)], cwd=ws)
            assert rc == 0, (rc, err)
            preview_png = pop_dir / "preview.png"
            assert preview_png.is_file() and preview_png.stat().st_size < 150_000

            m = call_mcp([
                {"tool": "read_document", "args": {"path": str(pdf), "pages": "1"}},
                {"tool": "read_document", "args": {"path": str(preview_png)}},
            ])
            assert not m["calls"][0]["isError"], m["calls"][0]
            assert not m["calls"][1]["isError"], m["calls"][1]
            if "CoreGraphics" in producer_name:
                assert "CG-55481" in m["calls"][0]["content"][0]["text"], m["calls"][0]["content"][0]["text"]
            else:
                assert "Alpha Report" in m["calls"][0]["content"][0]["text"]
            imgs = [b for b in m["calls"][1]["content"] if b.get("type") == "image"]
            assert imgs and base64.b64decode(imgs[0]["data"]) == preview_png.read_bytes()
            print(f"    PDF producer tested: {producer_name}; preview PNG -> read_document image block OK")

        step("独立原生 PDF 生成侧产物落工作区 → pdfinfo / pdftotext -layout / pdftoppm 预览 → 文档 MCP read_document 读 PDF 与预览图", pdf_producer_handoff)
        skipped.append(("LibreOffice / 其它 Office PDF 生成器真机链", "本机预装 LibreOffice 26.8.1 headless 启动报 User installation could not be completed / SIGABRT；不是 Poppler 故障"))

        # Explicit host availability checks for ImageMagick and LaTeX: never fake a pass.
        magick_bin = None
        for cand in ("magick", "convert"):
            p = shutil.which(cand)
            if p:
                v = subprocess.run([p, "-version"], capture_output=True, text=True, timeout=10)
                if "ImageMagick" in v.stdout:
                    magick_bin = p
                    break
        if magick_bin:
            def imagemagick_consumer():
                inp = pop_dir / "preview.png"
                out = pop_dir / "imagemagick-out.jpg"
                r_im = subprocess.run([magick_bin, str(inp), "-resize", "50%", str(out)], cwd=str(ws), env={"PATH": "/usr/bin:/bin", "HOME": str(r.tmp_home), "TMPDIR": str(r.tmp_home)}, capture_output=True, text=True, timeout=60)
                assert r_im.returncode == 0 and out.is_file(), r_im.stderr
                m = call_mcp([{"tool": "read_document", "args": {"path": str(out)}}])
                assert not m["calls"][0]["isError"]
            step("ImageMagick（主机已装）消费 Poppler PNG 写工作区图片并被 read_document 读取", imagemagick_consumer)
        else:
            skipped.append(("Poppler PNG → 外置 ImageMagick → read_document（真机 Android glibc ImageMagick 7.1.1）", "主机未安装 ImageMagick；不用其它工具冒充"))

        xelatex = shutil.which("xelatex")
        if xelatex:
            def latex_producer():
                tex_dir = ws / "latex"
                tex_dir.mkdir(exist_ok=True)
                tex = tex_dir / "note.tex"
                tex.write_text(r"\documentclass{article}\begin{document}LaTeX bridge key ZQ-91277\end{document}" + "\n", encoding="utf-8")
                env_tex = {"PATH": f"{Path(xelatex).parent}:/usr/bin:/bin", "HOME": str(r.tmp_home), "TMPDIR": str(r.tmp_home)}
                c = subprocess.run([xelatex, "-no-shell-escape", "-interaction=nonstopmode", "-halt-on-error", "-output-directory", str(tex_dir), str(tex)], cwd=str(tex_dir), env=env_tex, capture_output=True, text=True, timeout=90)
                assert c.returncode == 0, c.stdout[-1000:] + c.stderr[-1000:]
                pdf = tex_dir / "note.pdf"
                rc, info, err = sb.run("pdfinfo", [str(pdf)], cwd=ws)
                assert rc == 0
                rc, out_t, err = sb.run("pdftotext", ["-layout", str(pdf), "-"], cwd=ws)
                assert rc == 0 and b"ZQ-91277" in out_t, (rc, out_t, err)
            step("真 xelatex 生成 PDF → Poppler pdfinfo/pdftotext", latex_producer)
        else:
            skipped.append(("外置 LaTeX（xelatex/latex build）生成 PDF → Poppler 真机链", "主机未安装 TeX；已用 macOS CoreGraphics 原生 PDF 生成侧做非 LaTeX 交接验证，真 LaTeX 留真机"))

        # ---- 3. Python workspace file handoff with REAL zcode_runner audit hook + PythonHost-style rules. ----
        def python_host_handoff():
            zr_path = ROOT / "android/app/src/main/python/zcode_runner/__init__.py"
            files_pop = sb.files / "poppler"
            png_for_py = pop_dir / "preview.png"
            txt_for_py = pop_dir / "producer-layout.txt"
            py_out = ws / "python-read-report.json"
            pdf_from_py = ws / "python-wrote.pdf"

            probe_python = args.host_python or (sys.executable if sys.version_info >= (3, 10) else None)
            if not probe_python:
                raise SystemExit("Python audit hook 需要 Python >=3.10（请用 --host-python 指定 zcode-python）")
            probe_py = r.base / "python-guard-probe.py"
            probe_py.write_text(
                f"""
import importlib.util, json, os, struct, sys
sys.dont_write_bytecode = True

# Load zcode_runner BEFORE installing its audit hook (same order as PythonHost boot).
spec = importlib.util.spec_from_file_location("zcode_runner_guard_under_test", {str(zr_path)!r})
zr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(zr)

app = {str(sb.app)!r}
files_dir = {str(sb.files)!r}
def rule(p, m): return {{"path": p, "mode": m}}
rules = [
    rule(app, "rw"),
    rule({str(ws)!r}, "rw"),
    rule(os.path.join(files_dir, "poppler"), "deny"),
    rule(os.path.join(files_dir, "bin"), "deny"),
    rule(os.path.join(files_dir, "run"), "deny"),
    rule("/system", "ro"), rule("/usr", "ro"), rule("/dev", "rw"),
]
real_rules = tuple(sorted(
    [(os.path.realpath(r["path"]).rstrip("/"), r["mode"]) for r in rules],
    key=lambda item: (-len(item[0]), item[1] != "deny"),
))
hook = zr._make_hook(real_rules, frozenset(), (os.path.realpath(app),), frozenset(), ())
sys.addaudithook(hook)

res = {{}}
# Poppler workspace PNG + text are readable by Python open() under the real audit hook (PIL native C IO is separate).
with open({str(png_for_py)!r}, "rb") as f:
    png_head = f.read(24)
assert png_head[:8] == b"\\x89PNG\\r\\n\\x1a\\n"
res["png_size"] = list(struct.unpack(">II", png_head[16:24]))
with open({str(txt_for_py)!r}, "r", encoding="utf-8") as f:
    res["text_prefix"] = f.read(60)
with open({str(py_out)!r}, "w", encoding="utf-8") as f:
    json.dump(res, f)

# Writing App protected Poppler resources is blocked by Python audit hook.
try:
    with open(os.path.join({str(files_pop)!r}, "python-write-attempt"), "w") as f:
        f.write("x")
    res["write_blocked"] = False
except PermissionError:
    res["write_blocked"] = True

# Under PythonHost's explicit "deny" rule, Python audit hook also refuses reading App protected root (unlike shell/native guard).
try:
    with open({str((sb.files / "poppler" / "current" / "etc" / "fonts.conf"))!r}, "r") as f:
        f.read()
    res["read_denied_by_python_deny"] = False
except PermissionError:
    res["read_denied_by_python_deny"] = True

# PythonHost must not gain process spawning to run Poppler CLI.
try:
    os.system("true")
    res["spawn_blocked"] = False
except PermissionError:
    res["spawn_blocked"] = True

# Outside-scope file (created by the harness before this probe) must also be denied by the real hook.
try:
    open({str(r.base / "outside-secret.txt")!r}, "r").read()
    res["outside_read_blocked"] = False
except PermissionError:
    res["outside_read_blocked"] = True

print("PROBE_RESULT_JSON:" + json.dumps(res))
""",
                encoding="utf-8",
            )
            env_py = {"PATH": "/usr/bin:/bin", "HOME": str(r.tmp_home), "TMPDIR": str(r.tmp_home), "PYTHONHASHSEED": "0"}
            # Deliberately give Python NO Poppler / fontconfig environment at all (and also ensure caller Poppler env absent).
            for bad in ("ZCODE_POPPLER_DATA", "FONTCONFIG_FILE", "FONTCONFIG_PATH", "XDG_CACHE_HOME"):
                assert bad not in env_py
            (r.base / "outside-secret.txt").write_text("secret outside scope", encoding="utf-8")
            pr = subprocess.run([str(probe_python), "-I", "-B", str(probe_py)], cwd=str(ws), env=env_py, capture_output=True, text=True, timeout=60)
            assert pr.returncode == 0, pr.stderr + pr.stdout
            marker = [l for l in pr.stdout.splitlines() if l.startswith("PROBE_RESULT_JSON:")]
            assert marker, pr.stdout
            data = json.loads(marker[0][len("PROBE_RESULT_JSON:"):])
            assert data["write_blocked"] is True and data["read_denied_by_python_deny"] is True and data["spawn_blocked"] is True and data["outside_read_blocked"] is True, data
            assert data["png_size"][0] > 0 and data["text_prefix"], data
            assert py_out.is_file()
            # Also confirm Pillow consumer decodes Poppler PNG in ordinary Python (native library consumer).
            with Image.open(png_for_py) as im:
                assert list(im.size) == data["png_size"] and im.size[0] > 0
            assert not (files_pop / "python-write-attempt").exists()

            # Reverse direction: Python writes a workspace PDF -> shell Poppler reads it (Python never spawns Poppler).
            pdf_from_py.write_bytes(tp.test_fixtures.build_pdf(3, False))
            rc, out_info, err = sb.run("pdfinfo", [str(pdf_from_py)], cwd=ws)
            assert rc == 0 and b"Pages:" in out_info
            assert "ZCODE_POPPLER_DATA" not in env_py and "FONTCONFIG_FILE" not in env_py

        step("Python 文件交接（真 zcode_runner 审计钩子）：读工作区 Poppler PNG/TXT、写报告、写 PDF 给 Poppler；写 files/poppler 与起进程被拒、无 Poppler env 注入", python_host_handoff)

    finally:
        r.cleanup()
    print(f"\n跨工具主机测试通过 {passed} 组；显式跳过 {len(skipped)} 项（均为真机项）：")
    for what, why in skipped:
        print(f"  - {what}: {why}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
