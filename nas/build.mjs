#!/usr/bin/env node
// 把工具站打包成一个零依赖的文件，放进「上传到NAS」；那里还没有钥匙的话，顺手生成一把。
//
//   node build.mjs
//
// 官方 MCP 的包和打包工具都借上游 ZCode 仓库里装好的那份（zcode-android/upstream/ZCode/node_modules），
// 所以这个文件夹自己不用 npm install。打出来的文件带不分平台的纯 JS，NAS 是 x86 还是 ARM 都一样。
import { createRequire } from "node:module";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const upstream = process.env.ZCODE_UPSTREAM_NODE_MODULES
    || path.resolve(here, "..", "zcode-android", "upstream", "ZCode", "node_modules");
// 产物直接写到桌面上的「上传到NAS」：要放到 NAS 上的四个文件就住在那儿，整个文件夹拖进 NAS 就行。
// （想放别处：设环境变量 NAS_UPLOAD_DIR。）
const target = process.env.NAS_UPLOAD_DIR || path.resolve(here, "..", "上传到NAS");

if (!existsSync(path.join(upstream, "@modelcontextprotocol", "server", "package.json"))) {
    console.error(`找不到官方 MCP 的包：${upstream}\n先按 zcode-android 的 README 把上游 ZCode 的源码和依赖装好，或者用 ZCODE_UPSTREAM_NODE_MODULES 指过去。`);
    process.exit(2);
}

const require = createRequire(path.join(upstream, "x.js"));
const esbuild = require("esbuild");

// 完整版说明书：从 skill/ 里的两份生成（去掉最上面的 --- 说明块），工具站把它放进自己的 instructions。
// 说明书只维护 skill/ 那两份，这里不另写一遍。
const guide = (name) => readFileSync(path.join(here, "skill", name), "utf8").replace(/^---\n[\s\S]*?\n---\n/, "").trim();
writeFileSync(path.join(here, "src", "generated-guide.mjs"), [
    "// 由 build.mjs 从 skill/SKILL-必要配合.md、skill/SKILL-强配合.md 生成；不要手改这个文件。",
    `export const GUIDE_NECESSARY = ${JSON.stringify(guide("SKILL-必要配合.md"))};`,
    `export const GUIDE_STRONG = ${JSON.stringify(guide("SKILL-强配合.md"))};`,
    "",
].join("\n"));
const out = path.join(target, "nas-mcp.mjs");

await esbuild.build({
    entryPoints: [path.join(here, "src", "nas-mcp.mjs")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    outfile: out,
    nodePaths: [upstream],
    logLevel: "warning",
    // 第三方的许可声明（MCP 官方包、zod 等）留在文件里。
    legalComments: "inline",
    banner: { js: "// 涂鸦zcode · NAS 工具站（实测版）。由 build.mjs 从 src/nas-mcp.mjs 打包生成，零依赖；不要手改这个文件。" },
});

// 钥匙：40 个字符，字母加数字。只生成一次——之前生成过的（在上一次的 docker-compose.yml 里，或者更早的 .env 里）
// 就沿用，不换：换了手机上就要跟着改。钥匙直接写在 docker-compose.yml 里，不用再放一个带点的隐藏文件
// （网页上传的时候隐藏文件经常被悄悄跳过）。
const composeFile = path.join(target, "docker-compose.yml");
function existingToken() {
    const fromCompose = /^\s+NAS_TOKEN:\s*(\S+)\s*$/m.exec(existsSync(composeFile) ? readFileSync(composeFile, "utf8") : "");
    if (fromCompose) return fromCompose[1];
    const envFile = path.join(target, ".env");
    const fromEnv = /^NAS_TOKEN=(\S+)$/m.exec(existsSync(envFile) ? readFileSync(envFile, "utf8") : "");
    return fromEnv ? fromEnv[1] : null;
}
let token = existingToken();
if (!token) {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    token = Array.from(randomBytes(40), (byte) => alphabet[byte % alphabet.length]).join("");
}
const template = readFileSync(path.join(here, "src", "docker-compose.yml.template"), "utf8");
// 设了 NAS_PROGRAM_URL（比如实测时指向开发机上的临时地址），放到 NAS 上的那份就用「单文件版」：
// 程序由容器启动时自己下载，不用再往 NAS 上放第二个文件。发到 GitHub 的那份始终是两个文件的版本。
const downloadUrl = (process.env.NAS_PROGRAM_URL || "").trim();
const programSha = createHash("sha256").update(readFileSync(out)).digest("hex");
const downloadTemplate = downloadUrl
    ? readFileSync(path.join(here, "src", "docker-compose-下载版.yml.template"), "utf8").replace("__PROGRAM_URL__", downloadUrl).replace("__PROGRAM_SHA256__", programSha)
    : "";
const desktopTemplate = downloadUrl ? downloadTemplate : template;
writeFileSync(composeFile, desktopTemplate);
// 老写法留下的三样不再需要。
for (const stale of ["compose.yaml", ".env", ".env.example"]) rmSync(path.join(target, stale), { force: true });

// 放到 GitHub 上给用户下载的那一套：和上面是同一份东西，只是钥匙的位置换成一句提示。
const publish = path.join(here, "发布到GitHub用");
mkdirSync(publish, { recursive: true });
const keepKey = token;
writeFileSync(path.join(publish, "nas-mcp.mjs"), readFileSync(out));
writeFileSync(path.join(publish, "docker-compose.yml"), template);
for (const name of ["Dockerfile", "nas-image.yml", "docker-compose-镜像版.yml"]) {
    writeFileSync(path.join(publish, name), readFileSync(path.join(here, "镜像商店", name)));
}
token = keepKey;

console.log(`打包完成：${out}（${(statSync(out).size / 1024).toFixed(0)} KB）`);
console.log(`放到 NAS 上的两个文件都在桌面上（整个文件夹原样放上去就行）：${target}`);
if (downloadUrl) {
    console.log("  docker-compose.yml   单文件版：程序由容器启动时自己下载（" + downloadUrl + "）。有它一个就够，不用再放 nas-mcp.mjs");
} else {
    console.log("  docker-compose.yml   怎么启动盒子（内存、核数的上限在这里改）。钥匙不用填：工具站第一次启动时自己生成");
    console.log("  nas-mcp.mjs          工具站程序");
}
console.log(`放到 GitHub 上给用户下载的那一套：${publish}（钥匙的位置是一句提示）`);
