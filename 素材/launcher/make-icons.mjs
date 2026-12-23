// 【历史脚本 · 已停用】1.6.7 旧「Z」桌面/通知图标生成脚本（历史归档，仅留作回溯，勿再用于当前 App 图标）。
// 当前品牌图标生成入口：python3 -I 素材/brand/process_brand.py（见同目录 README.md）。
// 防止误运行把新「涂鸦打工人」图标盖回 Z：不加 --allow-legacy-z-icon 时直接报错退出，不写任何文件。
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const rawArgs = process.argv.slice(2);
const allowLegacy = rawArgs.includes("--allow-legacy-z-icon");
const positional = rawArgs.filter((arg) => arg !== "--allow-legacy-z-icon");
if (!allowLegacy) {
  console.error("【历史脚本已停用】make-icons.mjs 只生成 1.6.7 旧 Z 图标，会覆盖当前品牌图标。当前生成入口：python3 -I 素材/brand/process_brand.py。确需输出历史 Z 图标到临时目录时显式加 --allow-legacy-z-icon。");
  process.exit(1);
}
const [srcPath, outDir] = positional;
if (!srcPath || !outDir) { console.error("用法（仅历史回溯）：node make-icons.mjs --allow-legacy-z-icon <源图.png> <临时输出目录>"); process.exit(1); }
// pngjs 用上游源码里的那一份（构建机上有 upstream/ZCode/node_modules）。
const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, "..", "..", "upstream", "ZCode", "package.json"));
const { PNG } = require("pngjs");

// ---------- 基础 ----------
function load(path) { const p = PNG.sync.read(readFileSync(path)); return { w: p.width, h: p.height, d: new Uint8ClampedArray(p.data) }; }
function save(path, img) {
  const p = new PNG({ width: img.w, height: img.h });
  p.data = Buffer.from(img.d.buffer, img.d.byteOffset, img.d.byteLength);
  writeFileSync(path, PNG.sync.write(p));
}
const I = (img, x, y) => (y * img.w + x) * 4;
function rgba(img, x, y) { const i = I(img, x, y); return [img.d[i], img.d[i + 1], img.d[i + 2], img.d[i + 3]]; }
const isCream = (img, x, y) => { // 贴纸的米白边
  const [r, g, b, a] = rgba(img, x, y); if (a < 200) return false;
  return r >= 212 && g >= 196 && b >= 165 && Math.max(r, g, b) - Math.min(r, g, b) <= 75;
};
const isCreamFill = (img, x, y) => { // Z 的米白填充（带笔触纹理，比贴纸边宽松）
  const [r, g, b, a] = rgba(img, x, y); if (a < 200) return false;
  if (r < 185 || g < 170 || b < 135) return false;
  if (Math.max(r, g, b) - Math.min(r, g, b) > 80) return false;
  if (r < g - 5 || g < b - 15) return false;
  return true;
};
const isDark = (img, x, y) => { const [r, g, b, a] = rgba(img, x, y); return a >= 128 && Math.max(r, g, b) <= 105; };        // 藏青描边
const isDarkish = (img, x, y) => { const [r, g, b, a] = rgba(img, x, y); return a >= 128 && Math.max(r, g, b) <= 150 && Math.max(r, g, b) - Math.min(r, g, b) <= 60; }; // 描边里浅一点的笔触
function newMask(w, h) { return new Uint8Array(w * h); }
function dilate(mask, w, h, r) {
  const out = newMask(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!mask[y * w + x]) continue;
    const y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r), x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
    for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) out[yy * w + xx] = 1;
  }
  return out;
}
function erode(mask, w, h, r) {
  const out = newMask(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r), x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
    let all = 1;
    for (let yy = y0; yy <= y1 && all; yy++) for (let xx = x0; xx <= x1; xx++) if (!mask[yy * w + xx]) { all = 0; break; }
    out[y * w + x] = all;
  }
  return out;
}
function union(a, b) { const o = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) o[i] = a[i] | b[i]; return o; }
function count(mask) { let n = 0; for (let i = 0; i < mask.length; i++) n += mask[i]; return n; }
function bboxOf(mask, w, h) { let a = w, b = -1, c = h, e = -1; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) { if (x < a) a = x; if (x > b) b = x; if (y < c) c = y; if (y > e) e = y; } return [a, c, b, e]; }
function crop(img, x0, y0, x1, y1) {
  const w = x1 - x0 + 1, h = y1 - y0 + 1, d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const s = I(img, x0 + x, y0 + y), o = (y * w + x) * 4; d[o] = img.d[s]; d[o + 1] = img.d[s + 1]; d[o + 2] = img.d[s + 2]; d[o + 3] = img.d[s + 3]; }
  return { w, h, d };
}
function resizeArea(img, tw, th) { // 面积平均缩小（按预乘 alpha 累加）
  const out = { w: tw, h: th, d: new Uint8ClampedArray(tw * th * 4) };
  const sx = img.w / tw, sy = img.h / th;
  for (let y = 0; y < th; y++) {
    const y0 = y * sy, y1 = (y + 1) * sy, iy0 = Math.floor(y0), iy1 = Math.min(img.h - 1, Math.ceil(y1) - 1);
    for (let x = 0; x < tw; x++) {
      const x0 = x * sx, x1 = (x + 1) * sx, ix0 = Math.floor(x0), ix1 = Math.min(img.w - 1, Math.ceil(x1) - 1);
      let r = 0, g = 0, b = 0, a = 0, ws = 0;
      for (let yy = iy0; yy <= iy1; yy++) {
        const wy = Math.min(y1, yy + 1) - Math.max(y0, yy); if (wy <= 0) continue;
        for (let xx = ix0; xx <= ix1; xx++) {
          const wx = Math.min(x1, xx + 1) - Math.max(x0, xx); if (wx <= 0) continue;
          const wgt = wx * wy, i = (yy * img.w + xx) * 4, al = img.d[i + 3] / 255;
          r += img.d[i] * al * wgt; g += img.d[i + 1] * al * wgt; b += img.d[i + 2] * al * wgt; a += al * wgt; ws += wgt;
        }
      }
      const o = (y * tw + x) * 4;
      if (a > 1e-6) { out.d[o] = Math.round(r / a); out.d[o + 1] = Math.round(g / a); out.d[o + 2] = Math.round(b / a); out.d[o + 3] = Math.round((255 * a) / ws); }
    }
  }
  return out;
}
function over(dst, src, dx, dy) {
  for (let y = 0; y < src.h; y++) for (let x = 0; x < src.w; x++) {
    const X = dx + x, Y = dy + y; if (X < 0 || Y < 0 || X >= dst.w || Y >= dst.h) continue;
    const s = (y * src.w + x) * 4, o = (Y * dst.w + X) * 4, sa = src.d[s + 3] / 255, da = dst.d[o + 3] / 255, oa = sa + da * (1 - sa);
    if (oa <= 0) continue;
    for (let k = 0; k < 3; k++) dst.d[o + k] = Math.round((src.d[s + k] * sa + dst.d[o + k] * da * (1 - sa)) / oa);
    dst.d[o + 3] = Math.round(oa * 255);
  }
}
function canvas(w, h, rgba) { const d = new Uint8ClampedArray(w * h * 4); if (rgba) for (let i = 0; i < w * h; i++) { d[i * 4] = rgba[0]; d[i * 4 + 1] = rgba[1]; d[i * 4 + 2] = rgba[2]; d[i * 4 + 3] = rgba[3]; } return { w, h, d }; }
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

// ---------- 1. 量贴纸的外框和彩色区的内框 ----------
const src = load(srcPath);
const { w, h } = src;
const alphaMask = newMask(w, h);
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (src.d[I(src, x, y) + 3] >= 128) alphaMask[y * w + x] = 1;
const [minX, minY, maxX, maxY] = bboxOf(alphaMask, w, h);
const sw = maxX - minX + 1, sh = maxY - minY + 1, cx = Math.round((minX + maxX) / 2), cy = Math.round((minY + maxY) / 2);
console.log(`贴纸外框 x ${minX}..${maxX}（${sw}） y ${minY}..${maxY}（${sh}）`);
// 从外往里：先跳过「米白贴纸边 + 藏青描边」（描边里有浅色笔触，所以要连续 10 个像素都像彩色区才算进了内框）
const isInterior = (x, y) => { const [r, g, b, a] = rgba(src, x, y); return a >= 200 && !isCream(src, x, y) && Math.max(r, g, b) > 105; };
function scan(start, step, limit, fixed, horizontal) {
  let run = 0, first = -1;
  for (let t = start; step > 0 ? t < limit : t > limit; t += step) {
    const x = horizontal ? t : fixed, y = horizontal ? fixed : t;
    if (isInterior(x, y)) { if (run === 0) first = t; if (++run >= 10) return Math.abs(first - start); } else run = 0;
  }
  return 0;
}
const rows = [], cols = [];
for (let k = -4; k <= 4; k++) { rows.push(Math.round(cy + (k / 4) * 0.28 * sh)); cols.push(Math.round(cx + (k / 4) * 0.28 * sw)); }
const inL = median(rows.map((y) => scan(minX + 4, 1, cx, y, true))), inR = median(rows.map((y) => scan(maxX - 4, -1, cx, y, true)));
const inT = median(cols.map((x) => scan(minY + 4, 1, cy, x, false))), inB = median(cols.map((x) => scan(maxY - 4, -1, cy, x, false)));
const ix0 = minX + inL, ix1 = maxX - inR, iy0 = minY + inT, iy1 = maxY - inB;
console.log(`彩色区内框 x ${ix0}..${ix1}（${ix1 - ix0 + 1}） y ${iy0}..${iy1}（${iy1 - iy0 + 1}）；贴纸边+描边 左${inL} 右${inR} 上${inT} 下${inB}`);

// ---------- 2. 抠出 Z（三笔：上横、斜笔、下横；每笔都是米白填充 + 藏青描边） ----------
// 先找中央区域里的深色像素 → Z 描边的外框
const central = newMask(w, h);
const mX = Math.round(0.14 * sw), mY = Math.round(0.14 * sh);
for (let y = minY + mY; y <= maxY - mY; y++) for (let x = minX + mX; x <= maxX - mX; x++) if (isDark(src, x, y)) central[y * w + x] = 1;
const [zx0, zy0, zx1, zy1] = bboxOf(central, w, h);
console.log(`Z 描边外框 x ${zx0}..${zx1}（${zx1 - zx0 + 1}） y ${zy0}..${zy1}（${zy1 - zy0 + 1}）`);
const rx0 = zx0 - 8, rx1 = zx1 + 8, ry0 = zy0 - 8, ry1 = zy1 + 8;
// 彩色区里、米白色的连通块；Z 的三笔四周都是描边，条纹之间的米白筋不是
const label = new Int32Array(w * h).fill(-1);
const comps = [];
for (let y = ry0; y <= ry1; y++) for (let x = rx0; x <= rx1; x++) {
  if (label[y * w + x] >= 0 || !isCreamFill(src, x, y)) continue;
  const id = comps.length, pixels = [], stack = [[x, y]]; label[y * w + x] = id;
  while (stack.length) {
    const [px, py] = stack.pop(); pixels.push(py * w + px);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const X = px + dx, Y = py + dy; if (X < rx0 || X > rx1 || Y < ry0 || Y > ry1) continue;
      if (label[Y * w + X] >= 0 || !isCreamFill(src, X, Y)) continue; label[Y * w + X] = id; stack.push([X, Y]);
    }
  }
  comps.push(pixels);
}
let fill = newMask(w, h);
for (const pixels of comps) {
  if (pixels.length < 1500) continue;
  const m = newMask(w, h); for (const k of pixels) m[k] = 1;
  let dark = 0, total = 0;
  for (const k of pixels) {
    const x = k % w, y = (k - x) / w;
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h || m[Y * w + X]) continue;
      total++; if (isDarkish(src, X, Y)) dark++;
    }
  }
  const frac = dark / Math.max(1, total), [a, b, c, e] = bboxOf(m, w, h);
  const keep = frac >= 0.45;
  console.log(`  米白连通块 面积 ${pixels.length} 描边占比 ${(frac * 100).toFixed(0)}% 外框 x ${a}..${c} y ${b}..${e} → ${keep ? "算 Z 的一笔" : "不是"}`);
  if (keep) fill = union(fill, m);
}
fill = erode(dilate(fill, w, h, 4), w, h, 4);
const near = dilate(fill, w, h, 26);
const outline = newMask(w, h);
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (near[y * w + x] && isDarkish(src, x, y)) outline[y * w + x] = 1;
const zmask = dilate(erode(dilate(union(fill, outline), w, h, 4), w, h, 4), w, h, 1);
const [mx0, my0, mx1, my1] = bboxOf(zmask, w, h);
console.log(`Z 轮廓外框 x ${mx0}..${mx1}（${mx1 - mx0 + 1}） y ${my0}..${my1}（${my1 - my0 + 1}），面积 ${count(zmask)}`);

// ---------- 3. 各图层 ----------
const sticker = crop(src, minX, minY, maxX, maxY);
function monoLayer(size, zWidthFrac) { // 白色 + Z 的轮廓（主题图标层和通知小图标共用）
  const out = canvas(size, size, [0, 0, 0, 0]);
  const mw = mx1 - mx0 + 1, mh = my1 - my0 + 1;
  const m = { w: mw, h: mh, d: new Uint8ClampedArray(mw * mh * 4) };
  for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) { const o = (y * mw + x) * 4; m.d[o] = 255; m.d[o + 1] = 255; m.d[o + 2] = 255; m.d[o + 3] = zmask[(my0 + y) * w + mx0 + x] ? 255 : 0; }
  const zw = Math.round(size * zWidthFrac), zh = Math.round((zw * mh) / mw);
  over(out, resizeArea(m, zw, zh), Math.round((size - zw) / 2), Math.round((size - zh) / 2));
  return out;
}
// 变体 A：贴纸原样（带米白贴纸边和描边），居中放在透明底上，54dp / 108dp
function variantA(S) {
  const out = canvas(S, S, [0, 0, 0, 0]);
  const tw = Math.round((S * 54) / 108), th = Math.round((tw * sticker.h) / sticker.w);
  over(out, resizeArea(sticker, tw, th), Math.round((S - tw) / 2), Math.round((S - th) / 2));
  return out;
}
// 变体 B：满铺——彩色区（不含贴纸边和描边）正好铺满桌面可见的 72dp，Z 尽量居中；72dp 以外透明
function variantB(S) {
  const side = Math.min(ix1 - ix0 + 1, iy1 - iy0 + 1) - 16, half = Math.floor(side / 2);
  const mx = Math.min(Math.max(Math.round((mx0 + mx1) / 2), ix0 + 2 + half), ix1 - 2 - half);
  const my = Math.min(Math.max(Math.round((my0 + my1) / 2), iy0 + 2 + half), iy1 - 2 - half);
  const interior = crop(src, mx - half, my - half, mx + half, my + half);
  const out = canvas(S, S, [0, 0, 0, 0]);
  const V = Math.round((S * 72) / 108);
  over(out, resizeArea(interior, V, V), Math.round((S - V) / 2), Math.round((S - V) / 2));
  return out;
}

mkdirSync(outDir, { recursive: true });
for (const sub of ["A", "B", "mono", "notif"]) mkdirSync(join(outDir, sub), { recursive: true });
for (const [name, S] of Object.entries({ mdpi: 108, hdpi: 162, xhdpi: 216, xxhdpi: 324, xxxhdpi: 432 })) {
  save(join(outDir, `A/ic_launcher_foreground-${name}.png`), variantA(S));
  save(join(outDir, `B/ic_launcher_foreground-${name}.png`), variantB(S));
  save(join(outDir, `mono/ic_launcher_monochrome-${name}.png`), monoLayer(S, 58 / 108));
}
for (const [name, T] of Object.entries({ mdpi: 24, hdpi: 36, xhdpi: 48, xxhdpi: 72, xxxhdpi: 96 })) save(join(outDir, `notif/ic_stat_zcode-${name}.png`), monoLayer(T, 18 / 24));

// ---------- 4. 预览：三种桌面遮罩 × 浅色/深色壁纸 ----------
const NAVY = [27, 42, 58];
function maskAlpha(kind, nx, ny) { // nx, ny ∈ [-1,1]，1 = 图标半边长
  if (kind === "circle") { const d = Math.hypot(nx, ny); return Math.min(1, Math.max(0, 0.5 - (d - 1) * 60)); }
  const r = kind === "squircle" ? 0.44 : 0.28;
  const qx = Math.abs(nx) - (1 - r), qy = Math.abs(ny) - (1 - r);
  const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  return Math.min(1, Math.max(0, 0.5 - d * 60));
}
function renderIcon(fg, bgRgba, kind, N) { // N：桌面图标的可见边长（像素）；桌面只看得到 108dp 画布中间 72dp
  const C = Math.round((N * 108) / 72), scaled = resizeArea(fg, C, C), off = Math.round((C - N) / 2);
  const out = canvas(N, N, [0, 0, 0, 0]);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const s = ((y + off) * C + x + off) * 4, o = (y * N + x) * 4;
    let r = bgRgba[0], g = bgRgba[1], b = bgRgba[2];
    const sa = scaled.d[s + 3] / 255; r = scaled.d[s] * sa + r * (1 - sa); g = scaled.d[s + 1] * sa + g * (1 - sa); b = scaled.d[s + 2] * sa + b * (1 - sa);
    const m = maskAlpha(kind, ((x + 0.5) / N) * 2 - 1, ((y + 0.5) / N) * 2 - 1);
    out.d[o] = Math.round(r); out.d[o + 1] = Math.round(g); out.d[o + 2] = Math.round(b); out.d[o + 3] = Math.round(m * 255);
  }
  return out;
}
function cell(bgColor, icon, pad = 16) {
  const c = canvas(icon.w + pad * 2, icon.h + pad * 2, bgColor);
  over(c, icon, pad, pad); return c;
}
const LIGHT = [243, 244, 246, 255], DARK = [31, 32, 35, 255];
const N = Number(process.env.ICON_PREVIEW_N || 150), kinds = ["circle", "squircle", "round"];
const sheet = canvas(kinds.length * (N + 32), 5 * (N + 32), [0, 0, 0, 255]);
const bigA = variantA(432), bigB = variantB(432);
[[bigA, LIGHT], [bigA, DARK], [bigB, LIGHT], [bigB, DARK], [null, DARK]].forEach(([fg, wall], row) => {
  kinds.forEach((kind, col) => {
    const icon = fg ? renderIcon(fg, NAVY, kind, N) : (() => { const s = canvas(N, N, [0, 0, 0, 0]); over(s, resizeArea(monoLayer(400, 18 / 24), N, N), 0, 0); return s; })();
    const c = cell(wall, icon);
    for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) { const s = (y * c.w + x) * 4, o = ((row * (N + 32) + y) * sheet.w + col * (N + 32) + x) * 4; sheet.d[o] = c.d[s]; sheet.d[o + 1] = c.d[s + 1]; sheet.d[o + 2] = c.d[s + 2]; sheet.d[o + 3] = 255; }
  });
});
save(join(outDir, "preview.png"), sheet);
save(join(outDir, "A-512.png"), cell(LIGHT, renderIcon(variantA(648), NAVY, "squircle", 512), 24));
save(join(outDir, "B-512.png"), cell(LIGHT, renderIcon(variantB(648), NAVY, "squircle", 512), 24));
console.log("写好了：", outDir);
