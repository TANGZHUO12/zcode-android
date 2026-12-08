#!/usr/bin/env node
// 生成给用户下载的 NAS 工具站压缩包：dist/nas/zcode-nas.zip。
//
//   node nas/package.mjs
//
// 里面**只有部署必须的两个文件**：docker-compose.yml 和 nas-mcp.mjs（必须在同一个文件夹里）。
// 镜像版启动文件、Dockerfile、自动构建配置这些是「把盒子做成镜像」那条路的材料，不放进这个包，
// 免得用户以为要放一堆文件。它们在 nas/发布到GitHub用/ 里，谁要自己做镜像自己去拿。
// 用法说明不放进包：App 的「设置 → NAS 辅助 → 使用说明」里就有。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const source = join(here, "发布到GitHub用");
const outDir = join(root, "dist", "nas");
const out = join(outDir, "zcode-nas.zip");

mkdirSync(outDir, { recursive: true });
// 用系统自带的 zip（不引第三方依赖）；-X 去掉扩展属性，-j 只存文件名（两个文件在压缩包根上）。
import { spawnSync } from "node:child_process";
const result = spawnSync("zip", ["-X", "-j", "-9", out, join(source, "docker-compose.yml"), join(source, "nas-mcp.mjs")], { encoding: "utf8" });
if (result.status !== 0) {
  console.error("zip 失败：", result.stderr || result.stdout);
  process.exit(1);
}
console.log(`已生成 ${out}（${(readFileSync(out).length / 1024).toFixed(0)} KB，只有 docker-compose.yml 和 nas-mcp.mjs）`);
