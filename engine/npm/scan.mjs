// 原生包闸门的后一道：pnpm 装完之后，看这次新装上（或换了版本）的包里有没有带二进制的。
// 闸门靠包的清单判断，清单里没写却带了预编译文件（.node、ELF 可执行文件、prebuilds/、binding.gyp）的包从这里漏出去；
// 这里只提示、不删：模型看到提示就知道哪个包在手机上加载不了。
//
// 改编自 DSH-Android（jackwener/DSH-Android，Apache-2.0）的 plugin-extensions/scan.js，见 DSH-Android-NOTICE.txt。
import { closeSync, openSync, readFileSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

const TEXT = /\.(c?js|mjs|cjs|ts|mts|cts|json|md|markdown|txt|map|ya?ml|html?|css|svg|d\.ts|lock|LICENSE|license|npmignore|gitignore|editorconfig|png|jpe?g|gif|webp|ico|woff2?|ttf|wasm)$/i;

/** node_modules 里每个包的版本：{ 包名: 版本 }（带作用域的也算）。读不到目录返回空表。 */
export function installedPackages(nodeModules) {
  const out = new Map();
  const add = (name, dir) => {
    try { out.set(name, JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version ?? ""); } catch {}
  };
  let names = [];
  try { names = readdirSync(nodeModules); } catch { return out; }
  for (const name of names) {
    if (name.startsWith(".")) continue;
    if (name.startsWith("@")) {
      let scoped = [];
      try { scoped = readdirSync(join(nodeModules, name)); } catch {}
      for (const entry of scoped) add(`${name}/${entry}`, join(nodeModules, name, entry));
    } else add(name, join(nodeModules, name));
  }
  return out;
}

/** [after] 里有、[before] 里没有（或版本不同）的包名。 */
export function changedPackages(before, after) {
  return [...after].filter(([name, version]) => before.get(name) !== version).map(([name]) => name);
}

function isElf(file) {
  let fd;
  try {
    fd = openSync(file, "r");
    const bytes = Buffer.alloc(4);
    return readSync(fd, bytes, 0, 4, 0) === 4 && bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46;
  } catch { return false; } finally { if (fd !== undefined) closeSync(fd); }
}

/** 一个包目录里第一件二进制东西的相对路径（目录以 / 结尾）；没有返回 undefined。最多看 limit 个条目。 */
export function findBinary(dir, limit = 20000) {
  let seen = 0;
  const walk = (rel) => {
    let entries = [];
    try { entries = readdirSync(join(dir, rel), { withFileTypes: true }); } catch { return undefined; }
    for (const entry of entries) {
      if (++seen > limit) return undefined;
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name === "node_modules") continue;
        if (entry.name === "prebuilds") return `${name}/`;
        const hit = walk(name);
        if (hit) return hit;
      } else if (entry.isFile()) {
        if (entry.name.endsWith(".node") || entry.name === "binding.gyp") return name;
        if (TEXT.test(entry.name)) continue;
        if (isElf(join(dir, name))) return name;
      }
    }
    return undefined;
  };
  return walk("");
}

/**
 * 扫一次安装新带进来的东西。[changed] 是新装上（或换了版本）的包名。
 * 返回 [{ pkg, file, kind }]：kind 是 native-addon（要从源码编译）或 prebuilt-binary（带了预编译的二进制）。
 */
export function scanInstall(nodeModules, changed) {
  const found = [];
  for (const name of changed) {
    const file = findBinary(join(nodeModules, name));
    if (file !== undefined) found.push({ pkg: name, file, kind: file.endsWith("binding.gyp") ? "native-addon" : "prebuilt-binary" });
  }
  return found;
}
