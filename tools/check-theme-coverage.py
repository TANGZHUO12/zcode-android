#!/usr/bin/env python3
"""Static coverage gate for the dual art-style UI (时尚涂鸦 / 国风简约).

Scans every Kotlin UI source file under android/app/src/main/java/com/tangzhuo/zcode/ui/
and fails on unclassified:
  - rounded/circle shapes (RoundedCornerShape / CircleShape / ZRadius*) not dispatched through
    rememberArtStyleShape(...);
  - hard-coded visual colors (Color(0x...), Color.Black/White, android.graphics.Color literals,
    and literal WebView setBackgroundColor(...) calls);
  - raw TextStyle(...) that does not follow LocalUiFont, or non-mono fontFamily overrides;
  - direct doodle_*/ukiyoe_* drawable references outside the icon registry;
  - direct CircularProgressIndicator(...) in ordinary UI (loading spinners must go through
    LocalArtStyleSpec.current.progressIndicator so Guofeng does not fall back to Material);
  - direct ArtStyle/LocalArtStyle/UkiyoeTheme branches in general UI pages (use
    LocalArtStyleSpec / LocalResolvedArtStyle roles and colors instead). Preference and icon-mapping
    files (AppearanceSection.kt, DoodleImage.kt) are explicitly exempt.

System definitions (theme/*.kt and icons/*.kt) are exempt; everything else must either use the
shared themed APIs or be listed in tools/theme-coverage-exceptions.tsv with a reason
(brand marks, code/terminal/document/whiteboard content, chart tonal math, status dots,
determinate upload progress, etc.).
"""

from __future__ import annotations

import fnmatch
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
UI_ROOT = ROOT / "android/app/src/main/java/com/tangzhuo/zcode/ui"
EXCEPTIONS_FILE = ROOT / "tools/theme-coverage-exceptions.tsv"
SYSTEM_PREFIXES = ("theme/", "icons/")
# The only UI files allowed to mention ArtStyle directly: the appearance preference selector and the
# exhaustive semantic-icon resolver. Everything else consumes LocalArtStyleSpec / LocalResolvedArtStyle.
STYLE_EXEMPT_FILES = {"settings/AppearanceSection.kt", "components/DoodleImage.kt"}

SHAPE_ROUNDED = re.compile(r"\bRoundedCornerShape\s*\(")
SHAPE_CIRCLE = re.compile(r"\bCircleShape\b")
SHAPE_TOKEN = re.compile(r"\bZRadius(?:Md|Sm|Xl)?\b")
SHAPE_MATERIAL = re.compile(r"\bMaterialTheme\.shapes\.(?:extraSmall|small|medium|large|extraLarge)\b")
COLOR_PATTERN = re.compile(
    r"(?<![A-Za-z0-9_])(?:Color\(0x[0-9A-Fa-f]+|Color\.(?:Black|White)\b|Color\.(?:WHITE|BLACK)\b"
    r"|android\.graphics\.Color\.(?:BLACK|WHITE|DKGRAY|GRAY|LTGRAY|RED|GREEN|BLUE|YELLOW|CYAN|MAGENTA)\b)"
)
BACKGROUND_COLOR_PATTERN = re.compile(
    r"\bsetBackgroundColor\s*\(\s*(?:0x[0-9A-Fa-f]+|Color\.(?:Black|White|BLACK|WHITE)\b"
    r"|android\.graphics\.Color\.(?!TRANSPARENT\b)[A-Za-z_])"
)
LOADING_PATTERN = re.compile(r"\bCircularProgressIndicator\s*\(")
RESOURCE_PATTERN = re.compile(r"\bR\.drawable\.(?:doodle_|ukiyoe_)")
FONT_FAMILY_ASSIGN = re.compile(r"\bfontFamily\s*=\s*([^\n,)]+)")
TEXT_STYLE_CALL = re.compile(r"\bTextStyle\s*\(")
STYLE_PATTERN = re.compile(r"\bLocalArtStyle\b|\bLocalUkiyoeColors\b|\bUkiyoeTheme\b|\bArtStyle\s*\.")


def load_exceptions() -> list[tuple[str, str, re.Pattern[str], str]]:
    rules = []
    for number, raw in enumerate(EXCEPTIONS_FILE.read_text(encoding="utf-8").splitlines(), 1):
        if not raw.strip() or raw.lstrip().startswith("#"):
            continue
        parts = raw.split("\t")
        if len(parts) != 4:
            raise SystemExit(f"{EXCEPTIONS_FILE}:{number}: expected 4 tab-separated columns")
        glob, category, pattern, reason = (part.strip() for part in parts)
        rules.append((glob, category, re.compile(pattern), reason))
    return rules


def mask_themed_shape_calls(line: str) -> str:
    """Blank out rememberArtStyleShape(...) calls (including nested fallbacks) before scanning."""
    out = line
    cursor = 0
    marker = "rememberArtStyleShape("
    while True:
        start = out.find(marker, cursor)
        if start < 0:
            return out
        depth = 0
        index = start + len(marker) - 1  # at '('
        while index < len(out):
            char = out[index]
            if char == "(":
                depth += 1
            elif char == ")":
                depth -= 1
                if depth == 0:
                    index += 1
                    break
            index += 1
        out = out[:start] + " " * (index - start) + out[index:]
        cursor = index


def balanced_text(source: str, open_index: int) -> str:
    depth = 0
    index = open_index
    while index < len(source):
        char = source[index]
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
            if depth == 0:
                return source[open_index : index + 1]
        index += 1
    return source[open_index:]


def is_comment_or_import(stripped: str) -> bool:
    return stripped.startswith("import ") or stripped.startswith("//") or stripped.startswith("*") or stripped.startswith("/*")


def main() -> int:
    if not UI_ROOT.is_dir():
        print(f"UI source directory not found: {UI_ROOT}", file=sys.stderr)
        return 2
    exceptions = load_exceptions()
    files = sorted(UI_ROOT.rglob("*.kt"))
    scanned = 0
    skipped_system = 0
    violations: list[str] = []
    applied = 0
    used_rules: set[int] = set()

    def allowed(rel: str, category: str, line: str) -> bool:
        nonlocal applied
        matched = False
        for index, (glob, rule_category, pattern, _reason) in enumerate(exceptions):
            if rule_category != category or not fnmatch.fnmatch(rel, glob):
                continue
            if pattern.search(line):
                matched = True
                used_rules.add(index)
        if matched:
            applied += 1
        return matched

    for path in files:
        rel = path.relative_to(UI_ROOT).as_posix()
        if rel.startswith(SYSTEM_PREFIXES):
            skipped_system += 1
            continue
        scanned += 1
        source = path.read_text(encoding="utf-8")
        lines = source.split("\n")

        for line_no, raw_line in enumerate(lines, 1):
            stripped = raw_line.strip()
            if is_comment_or_import(stripped):
                continue
            code = raw_line.split("//", 1)[0]

            masked = mask_themed_shape_calls(code)
            shape_hits = []
            if SHAPE_ROUNDED.search(masked):
                shape_hits.append("RoundedCornerShape")
            if SHAPE_CIRCLE.search(masked):
                shape_hits.append("CircleShape")
            if SHAPE_TOKEN.search(masked):
                shape_hits.append("ZRadius")
            if SHAPE_MATERIAL.search(masked):
                shape_hits.append("MaterialTheme.shapes")
            if shape_hits and not allowed(rel, "shape", raw_line):
                violations.append(f"{rel}:{line_no}: [shape] unthemed {'/'.join(shape_hits)}: {stripped[:150]}")

            if COLOR_PATTERN.search(code) and not allowed(rel, "color", raw_line):
                violations.append(f"{rel}:{line_no}: [color] hard-coded visual color: {stripped[:150]}")

            if BACKGROUND_COLOR_PATTERN.search(code) and not allowed(rel, "color", raw_line):
                violations.append(f"{rel}:{line_no}: [color] hard-coded WebView background color: {stripped[:150]}")

            if LOADING_PATTERN.search(code) and not allowed(rel, "loading", raw_line):
                violations.append(f"{rel}:{line_no}: [loading] direct CircularProgressIndicator; use LocalArtStyleSpec.current.progressIndicator: {stripped[:150]}")

            if RESOURCE_PATTERN.search(code) and not allowed(rel, "resource", raw_line):
                violations.append(f"{rel}:{line_no}: [resource] direct doodle/ukiyoe drawable outside icons registry: {stripped[:150]}")

            if rel not in STYLE_EXEMPT_FILES and STYLE_PATTERN.search(code):
                violations.append(
                    f"{rel}:{line_no}: [style] direct ArtStyle/UkiyoeTheme branch; use LocalArtStyleSpec/LocalResolvedArtStyle roles and colors: {stripped[:150]}"
                )

            for match in FONT_FAMILY_ASSIGN.finditer(code):
                value = match.group(1).strip()
                if any(token in value for token in ("LocalUiFont", "Monospace", "ZCodeType.mono")):
                    continue
                if not allowed(rel, "font", raw_line):
                    violations.append(f"{rel}:{line_no}: [font] fontFamily override not following LocalUiFont: {stripped[:150]}")

        # Raw TextStyle(...) checks at source level (catches multi-line constructors too).
        for match in TEXT_STYLE_CALL.finditer(source):
            start = match.start()
            line_no = source.count("\n", 0, start) + 1
            line_text = lines[line_no - 1]
            stripped = line_text.strip()
            if is_comment_or_import(stripped):
                continue
            open_index = match.end() - 1
            inner = balanced_text(source, open_index)
            has_family = "fontFamily" in inner
            follows_ui_font = "LocalUiFont" in inner
            if has_family and follows_ui_font:
                continue
            if allowed(rel, "font", line_text):
                continue
            if not has_family:
                detail = "raw TextStyle without fontFamily (does not follow LocalUiFont)"
            else:
                detail = "raw TextStyle with explicit non-LocalUiFont fontFamily"
            violations.append(f"{rel}:{line_no}: [font] {detail}: {stripped[:150]}")

    print(f"Theme coverage check — scanned {scanned} UI Kotlin files (skipped {skipped_system} system theme/icon files).")
    print(f"Exception manifest: {EXCEPTIONS_FILE.relative_to(ROOT)} ({len(exceptions)} rules); applied to {applied} line hits.")
    unused = [exceptions[i] for i in range(len(exceptions)) if i not in used_rules]
    if unused:
        for glob, category, pattern, reason in unused:
            print(f"  note: unused exception rule ({category}) {glob} :: {pattern.pattern} ({reason})")
    if violations:
        print(f"\nFAIL: {len(violations)} unclassified theme coverage item(s):")
        for item in violations:
            print("  " + item)
        print("\nFix by using rememberArtStyleShape / theme tokens / LocalUiFont, or add a reasoned exception to tools/theme-coverage-exceptions.tsv.")
        return 1
    print("PASS: no unclassified shape, color, font, loading, doodle resource, or direct style-branch leaks.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
