#!/usr/bin/env node
// 从 ZCode 自带的官方图标库 lucide 生成 Compose 矢量图标。
//
//   node tools/gen-icons.mjs            按 tools/icons.txt 生成 ui/icons/ZIcons.kt
//
// lucide（ISC 许可）就是 ZCode 桌面版用的图标库，数据在 upstream/ZCode/node_modules/lucide-react。
// 图标清都在 tools/icons.txt 里，一行一个（lucide 的 kebab-case 名字）；界面需要新图标时加一行再运行本脚本。
//
// 少数图标是 ZCode 自己用 lucide 的图元拼的（见下面 CUSTOM_ICONS），名字同样列在 icons.txt 里。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const iconsDir = join(root, "upstream", "ZCode", "node_modules", "lucide-react", "dist", "esm", "icons");
const listFile = join(root, "tools", "icons.txt");
const outFile = join(root, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "ui", "icons", "ZIcons.kt");

const names = [...new Set(readFileSync(listFile, "utf8").split("\n").map((s) => s.trim()).filter((s) => s && !s.startsWith("#")))];

/** 把 lucide 的基本图元转成 SVG path。 */
function toPath(tag, a) {
  const n = (v) => Number(v);
  switch (tag) {
    case "path": return a.d;
    case "circle": {
      const cx = n(a.cx), cy = n(a.cy), r = n(a.r);
      return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
    }
    case "ellipse": {
      const cx = n(a.cx), cy = n(a.cy), rx = n(a.rx), ry = n(a.ry);
      return `M${cx - rx} ${cy}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0`;
    }
    case "line": return `M${a.x1} ${a.y1}L${a.x2} ${a.y2}`;
    case "polyline": return "M" + a.points.trim().split(/\s+/).join(" L").replace(/ L([\d.-]+) ([\d.-]+)/g, " L$1 $2");
    case "polygon": return "M" + a.points.trim().split(/\s+/).join(" L") + " Z";
    case "rect": {
      const x = n(a.x ?? 0), y = n(a.y ?? 0), w = n(a.width), h = n(a.height), r = n(a.rx ?? a.ry ?? 0);
      if (r === 0) return `M${x} ${y}h${w}v${h}h${-w} Z`;
      return `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;
    }
    default: throw new Error(`unsupported lucide element <${tag}>`);
  }
}

function parseIcon(file, depth = 0) {
  const text = readFileSync(file, "utf8");
  const start = text.indexOf("const __iconNode");
  if (start < 0) {
    // 别名图标只是转引另一个图标：export { default } from './xxx.mjs'
    const reexport = text.match(/from\s+["']\.\/(.+)\.mjs["']/);
    if (reexport && depth < 4) return parseIcon(join(iconsDir, `${reexport[1]}.mjs`), depth + 1);
    throw new Error(`no __iconNode in ${file}`);
  }
  const body = text.slice(start, text.indexOf("];", start));
  const paths = [];
  const nodeRe = /\[\s*"(path|circle|ellipse|line|polyline|polygon|rect)"\s*,\s*\{([^}]*)\}\s*\]/g;
  for (const match of body.matchAll(nodeRe)) {
    const attrs = {};
    for (const a of match[2].matchAll(/(\w+):\s*"([^"]*)"/g)) attrs[a[1]] = a[2];
    paths.push(toPath(match[1], attrs));
  }
  if (paths.length === 0) throw new Error(`no nodes parsed from ${file}`);
  return paths;
}

const pascal = (name) => name.split("-").map((p) => p.toUpperCase().slice(0, 1) + p.slice(1)).join("");

/**
 * ZCode 自己拼的图标，和 lucide 同一套图元格式（上游 packages/ui/src/components/icons/dynamicWorkflowModeIcons.ts）。
 * `fadedFrom` 之后的图元画成半透明：上游那里是虚线方框，Compose 的矢量图标画不了虚线，用淡色表示「还没落地」。
 */
const CUSTOM_ICONS = {
  "dynamic-workflow-always-on": [
    ["rect", { width: "8", height: "8", x: "3", y: "3", rx: "2" }],
    ["path", { d: "M7 11v4a2 2 0 0 0 2 2h4" }],
    ["rect", { width: "8", height: "8", x: "13", y: "13", rx: "2" }],
  ],
  "dynamic-workflow-on-command": {
    paths: [
      ["rect", { width: "8", height: "8", x: "3", y: "3", rx: "2" }],
      ["path", { d: "M7 11v4a2 2 0 0 0 2 2h4" }],
      ["rect", { width: "8", height: "8", x: "13", y: "13", rx: "2" }],
    ],
    fadedFrom: 2,
  },
  "dynamic-workflow-off": [
    ["rect", { width: "8", height: "8", x: "3", y: "3", rx: "2" }],
    ["path", { d: "M7 11v4a2 2 0 0 0 2 2h4" }],
    ["rect", { width: "8", height: "8", x: "13", y: "13", rx: "2" }],
    ["path", { d: "M4 20 20 4" }],
  ],
};

const lines = [];
const missing = [];
for (const name of names) {
  const custom = CUSTOM_ICONS[name];
  const property = pascal(name);
  if (custom) {
    const { paths: nodes, fadedFrom = nodes.length } = Array.isArray(custom) ? { paths: custom } : custom;
    const paths = nodes.map(([tag, attrs]) => toPath(tag, attrs));
    lines.push(`    /** ZCode 自己的图标：${name} */`);
    lines.push(`    val ${property}: ImageVector by lazy { buildFaded("${name}", ${fadedFrom}, ${paths.map((p) => JSON.stringify(p)).join(", ")}) }`);
    continue;
  }
  const file = join(iconsDir, `${name}.mjs`);
  if (!existsSync(file)) { missing.push(name); continue; }
  const paths = parseIcon(file);
  lines.push(`    /** lucide: ${name} */`);
  lines.push(`    val ${property}: ImageVector by lazy { build("${name}", ${paths.map((p) => JSON.stringify(p)).join(", ")}) }`);
}

const source = `package com.tangzhuo.zcode.ui.icons

// 由 tools/gen-icons.mjs 从官方图标库 lucide 生成，不要手改；要加图标就改 tools/icons.txt 再重新生成。
// lucide v1.17.0，ISC 许可。ZCode 桌面版用的就是这套图标：24×24 画布、2px 圆头圆角描边。

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

object ZIcons {
${lines.join("\n")}
}

private fun build(name: String, vararg paths: String): ImageVector = buildFaded(name, paths.size, *paths)

/** [fadedFrom] 之后的图元描边画成半透明（45%）。 */
private fun buildFaded(name: String, fadedFrom: Int, vararg paths: String): ImageVector =
    ImageVector.Builder(name = name, defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f).apply {
        paths.forEachIndexed { index, path ->
            addPath(
                pathData = addPathNodes(path),
                pathFillType = PathFillType.NonZero,
                fill = null,
                stroke = SolidColor(Color.Black),
                strokeAlpha = if (index >= fadedFrom) 0.45f else 1f,
                strokeLineWidth = 2f,
                strokeLineCap = StrokeCap.Round,
                strokeLineJoin = StrokeJoin.Round,
            )
        }
    }.build()
`;
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, source);
console.log(`generated ${names.length - missing.length} icons → ${outFile}`);
if (missing.length) console.log(`not found in this lucide version (skipped): ${missing.join(", ")}`);
