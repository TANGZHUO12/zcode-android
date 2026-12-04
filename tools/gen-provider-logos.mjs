#!/usr/bin/env node
// 把 ZCode 桌面版的服务商图标（上游 packages/ui/src/assets/provider-icons/）搬进安卓工程：
//
//   node tools/gen-provider-logos.mjs
//
//  - 位图（PNG）原样拷到 res/drawable-nodpi/，名字是 provider_logo_<key>.png；
//  - 矢量的那几个（SVG）转成 Compose 的 ImageVector，写进 ui/icons/ProviderLogos.kt。
// 对应上游 settings/model-provider-section/ProviderLogo.tsx 里的 BUILTIN_PROVIDER_LOGO_ASSETS。
// 这个映射表只负责把配置里的 logo.key 换成素材，不带任何服务商的名称、顺序逻辑。
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const srcDir = join(root, "upstream", "ZCode", "packages", "ui", "src", "assets", "provider-icons");
const resDir = join(root, "android", "app", "src", "main", "res", "drawable-nodpi");
const outFile = join(root, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "ui", "icons", "ProviderLogos.kt");

/** logo.key → 素材文件（深色主题另有素材的写 dark）。顺序照上游的表。 */
const ASSETS = {
  zai: { light: "model-provider-zai-app.png" },
  bigmodel: { light: "logo-bigmodel.svg" },
  "start-plan": { light: "model-provider-start-plan.png" },
  "moonshot-kimi": { light: "model-provider-moonshot-kimi.png" },
  minimax: { light: "model-provider-minimax.png" },
  deepseek: { light: "model-provider-deepseek.png" },
  "alibaba-model-studio": { light: "model-provider-alibaba-cloud.png" },
  "xiaomi-mimo": { light: "model-provider-xiaomi-mimo.png" },
  openai: { light: "model-provider-openai.png" },
  anthropic: { light: "model-provider-anthropic.png" },
  xai: { light: "model-provider-xai.png" },
  openrouter: { light: "model-provider-openrouter-light.svg", dark: "model-provider-openrouter-dark.svg" },
  opencode: { light: "model-provider-opencode-light.svg", dark: "model-provider-opencode-dark.svg" },
  "tencent-cloud": { light: "model-provider-tencent-cloud.png" },
  volcengine: { light: "model-provider-volcengine.png" },
  stepfun: { light: "model-provider-stepfun.png" },
  siliconflow: { light: "model-provider-siliconflow.png" },
};

const pascal = (name) => name.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("");
const snake = (name) => name.replace(/-/g, "_");
const attr = (tag, name) => tag.match(new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`))?.[1];

/** 把 SVG 里的颜色写成 Compose 的 Color(0xAARRGGBB)。 */
function color(value) {
  const named = { white: "FFFFFF", black: "000000" };
  const hex = (named[value.toLowerCase()] ?? value.replace("#", "")).padEnd(6, "0").slice(0, 6).toUpperCase();
  return `Color(0xFF${hex})`;
}

/**
 * 解析一个简单的 SVG（只用到 path、纯色或线性渐变的填充、分组平移），变成 Kotlin 里 ImageVector 的构造语句。
 * 上游这几个矢量图标只有这些元素；裁剪矩形就是整个画布，蒙版是全白的，都不用管。
 */
function parseSvg(file) {
  const text = readFileSync(file, "utf8");
  const root = text.match(/<svg\b[^>]*>/)[0];
  const viewBox = attr(root, "viewBox").split(/\s+/).map(Number);
  const width = Number.parseFloat(attr(root, "width"));
  const gradients = new Map();
  for (const def of text.matchAll(/<linearGradient\b([^>]*)>([\s\S]*?)<\/linearGradient>/g)) {
    const stops = [...def[2].matchAll(/<stop\b([^>]*)\/?>/g)].map((stop) => {
      const offset = attr(stop[1], "offset");
      return `${(offset ? Number.parseFloat(offset) : 0).toFixed(2)}f to ${color(attr(stop[1], "stop-color"))}`;
    });
    gradients.set(attr(def[1], "id"), {
      start: [Number.parseFloat(attr(def[1], "x1")), Number.parseFloat(attr(def[1], "y1"))],
      end: [Number.parseFloat(attr(def[1], "x2")), Number.parseFloat(attr(def[1], "y2"))],
      stops: stops.join(", "),
    });
  }
  // 去掉 defs，再按开始标签逐个处理；<g> 只认 translate。
  const body = text.replace(/<defs>[\s\S]*?<\/defs>/, "");
  const calls = [];
  let groupDepth = 0;
  for (const token of body.matchAll(/<g\b([^>]*)>|<\/g>|<path\b([^>]*)\/?>/g)) {
    if (token[0] === "</g>") {
      calls.push("clearGroup()");
      groupDepth--;
      continue;
    }
    if (token[0].startsWith("<g")) {
      const translate = attr(token[1], "transform")?.match(/translate\(\s*([\d.]+)\s*,\s*([\d.]+)\s*\)/);
      calls.push(`addGroup(translationX = ${translate ? translate[1] : 0}f, translationY = ${translate ? translate[2] : 0}f)`);
      groupDepth++;
      continue;
    }
    const fill = attr(token[2], "fill");
    const d = attr(token[2], "d");
    let brush;
    const gradient = fill?.match(/^url\(#([^)]+)\)$/);
    if (gradient) {
      const g = gradients.get(gradient[1]);
      brush = `Brush.linearGradient(colorStops = arrayOf(${g.stops}), start = Offset(${g.start[0]}f, ${g.start[1]}f), end = Offset(${g.end[0]}f, ${g.end[1]}f))`;
    } else if (fill && fill !== "none") {
      brush = `SolidColor(${color(fill)})`;
    } else {
      throw new Error(`unsupported fill "${fill}" in ${file}`);
    }
    calls.push(`addPath(pathData = addPathNodes(${JSON.stringify(d)}), fill = ${brush})`);
  }
  if (groupDepth !== 0) throw new Error(`unbalanced <g> in ${file}`);
  return {
    width,
    height: Number.parseFloat(attr(root, "height")),
    viewportWidth: viewBox[2],
    viewportHeight: viewBox[3],
    calls: calls.map((call) => `            ${call}`),
  };
}

mkdirSync(resDir, { recursive: true });
const vectors = [];
const resources = [];
for (const [key, asset] of Object.entries(ASSETS)) {
  const name = pascal(key);
  for (const variant of ["light", "dark"]) {
    const file = asset[variant];
    if (!file) continue;
    const property = variant === "dark" ? `${name}Dark` : name;
    if (file.endsWith(".svg")) {
      const svg = parseSvg(join(srcDir, file));
      vectors.push(
        `    /** ${key}${variant === "dark" ? "（深色主题）" : ""}，上游 assets/provider-icons/${file} */\n` +
          `    val ${property}: ImageVector by lazy {\n` +
          `        ImageVector.Builder(name = "provider-${key}${variant === "dark" ? "-dark" : ""}", defaultWidth = ${svg.width}.dp, defaultHeight = ${svg.height}.dp, viewportWidth = ${svg.viewportWidth}f, viewportHeight = ${svg.viewportHeight}f).apply {\n` +
          `${svg.calls.join("\n")}\n` +
          `        }.build()\n` +
          `    }`,
      );
    } else {
      const resource = `provider_logo_${snake(key)}`;
      copyFileSync(join(srcDir, file), join(resDir, `${resource}.png`));
      resources.push(`        "${key}" -> R.drawable.${resource}`);
    }
  }
}

const source = `package com.tangzhuo.zcode.ui.icons

// 由 tools/gen-provider-logos.mjs 从 ZCode 桌面版的服务商图标生成，不要手改。
// 素材在 upstream/ZCode/packages/ui/src/assets/provider-icons/（Apache-2.0，各图标来自对应厂商的官方品牌素材）。

import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.unit.dp
import com.tangzhuo.zcode.R

/**
 * 按配置里的 \`logo.key\` 找到 ZCode 内置的服务商图标（上游 ProviderLogo.tsx 的 BUILTIN_PROVIDER_LOGO_ASSETS）。
 * 位图的给出资源号（见 [bitmapRes]），矢量的在下面；都不是就交给调用方回退成通用的盒子图标。
 */
object ProviderLogos {
${vectors.join("\n\n")}

    /** 位图图标的资源号；不是位图（矢量或没有素材）返回 0。 */
    fun bitmapRes(key: String): Int = when (key) {
${resources.join("\n")}
        else -> 0
    }
}
`;
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, source);
console.log(`provider logos: ${resources.length} bitmaps → ${resDir}, ${vectors.length} vectors → ${outFile}`);
