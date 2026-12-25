#!/usr/bin/env node
// 启动入口（直接 path / packageScript 只读解析、phase 显式、Object.hasOwn、shell 元字符与 .bin 拒绝）与
// js_verify（基线、新旧产物、自然退出 0 门禁、独立短子进程调 documents/lint.mjs + index.mjs 纯函数、图片提示）单测。
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, symlinkSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  parsePackageScriptCommand, resolvePackageScriptEntry, resolveJsStartSpec, resolveJsWorkspaceScript,
} from "../engine/js/entry.mjs";
import {
  snapshotExpectedOutput, evaluateVerifyGate, runDocVerifyChild, combineVerifyOutcome,
} from "../engine/js/doc-verify.mjs";
import { makeTempRoot, makeDocxBuffer, makeZipBuffer } from "./test-js-helpers.mjs";
import { firstTopLevelStatementLine } from "../engine/js/entry-line.mjs";

const scratch = makeTempRoot("zcode-js-entry-");
const ws = join(scratch, "ws");
mkdirSync(join(ws, "scripts"), { recursive: true });
mkdirSync(join(ws, "pkg/sub"), { recursive: true });
writeFileSync(join(ws, "scripts/build.mjs"), "process.exit(0);\n");
writeFileSync(join(ws, "scripts/pre.mjs"), "process.exit(0);\n");
writeFileSync(join(ws, "scripts/post.mjs"), "process.exit(0);\n");
writeFileSync(join(ws, "pkg/sub/main.cjs"), "process.exit(0);\n");
writeFileSync(join(ws, "notes.txt"), "not a js script\n");

const outsideDir = join(scratch, "outside");
mkdirSync(outsideDir, { recursive: true });
writeFileSync(join(outsideDir, "evil.js"), "process.exit(1);\n");
symlinkSync(join(outsideDir, "evil.js"), join(ws, "link.js"));
symlinkSync(join(outsideDir, "outside"), join(ws, "outside-link-dir"));

let passed = 0;
const _tests = [];
const test = (name, body) => { _tests.push([name, body]); };

test("parsePackageScriptCommand：合法 node 白名单选项 + 脚本 + 字面量参数", () => {
  const p = parsePackageScriptCommand('node --enable-source-maps --max-old-space-size=512 ./scripts/build.mjs --mode prod \'hello world\' "a\\"b"');
  assert.deepEqual(p.nodeOptions, ["--enable-source-maps", "--max-old-space-size=512"]);
  assert.equal(p.scriptToken, "./scripts/build.mjs");
  assert.deepEqual(p.scriptArgs, ["--mode", "prod", "hello world", 'a"b']);

  // 反斜杠转义后仍按解码结果核 .bin
  assert.throws(() => parsePackageScriptCommand("node \\.bin/cli.js"), /\.bin/);
});

test("packageScript 反例：.bin / 管道 / 重定向 / ; / && / || / $() / 反引号 / sh -c / pnpm / 非白名单 Node 选项", () => {
  const bad = [
    "node node_modules/.bin/vite build",
    "node .bin/x",
    "node_modules/.bin/vite",
    "node a.js node_modules/.bin/something",
    "node a.js | sh",
    "node a.js | node b.js",
    "node a.js > out.txt",
    "node a.js >> out.txt",
    "node a.js < in.txt",
    "node a.js; touch /tmp/pwn",
    "node a.js && node b.js",
    "node a.js || node b.js",
    "node $(pwd)/a.js",
    "node ${PWD}/a.js",
    "node `pwd`/a.js",
    "node a.js `id`",
    "sh -c 'node a.js'",
    "bash -c 'node a.js'",
    "sh a.js",
    "pnpm run build",
    "npm run build",
    "/usr/bin/node a.js",
    "./node a.js",
    "node -e 'console.log(1)'",
    "node --eval '1+1'",
    "node -p '1'",
    "node --print '1'",
    "node -r ./evil.cjs a.js",
    "node --require ./evil.cjs a.js",
    "node --import ./evil.mjs a.js",
    "node --inspect a.js",
    "node --inspect=0.0.0.0:9229 a.js",
    "node --inspect-brk a.js",
    "node --debug a.js",
    "node --loader ./l.mjs a.js",
    "node --experimental-loader=./l.mjs a.js",
    "node --check a.js",
    "node -c a.js",
    "node --watch a.js",
    "node --test a.js",
    "node -- a.js",
    "node",
    'node "a.js',
    "node a.js\\",
    "node (a.js)",
    "node a.js # comment",
  ];
  for (const s of bad) {
    assert.throws(() => parsePackageScriptCommand(s), undefined, `应拒绝 script 命令：${s}`);
  }
});

test("packageScript phase 显式、Object.hasOwn 防原型键、包目录直接 spawn（cwd 为包目录）", () => {
  const pkgDir = join(ws, "pkg/sub");
  writeFileSync(join(pkgDir, "package.json"), JSON.stringify({
    name: "demo",
    scripts: {
      build: "node main.cjs --from-build",
      prebuild: "node main.cjs --from-pre",
      postbuild: "node main.cjs --from-post",
      hasOwnProperty: "node main.cjs --own-hasownproperty",
    },
  }));

  const main = resolvePackageScriptEntry({ workspace: ws, packageScript: "build", packageDir: pkgDir, phase: "main", args: ["extra"] });
  assert.equal(main.kind, "packageScript");
  assert.equal(main.cwd, realpathPkg(pkgDir));
  assert.equal(main.script, join(realpathPkg(pkgDir), "main.cjs"));
  assert.deepEqual(main.args, ["--from-build", "extra"]);

  const pre = resolvePackageScriptEntry({ workspace: ws, packageScript: "build", packageDir: pkgDir, phase: "pre" });
  assert.deepEqual(pre.args, ["--from-pre"]);
  assert.equal(pre.scriptKey, "prebuild");
  const post = resolvePackageScriptEntry({ workspace: ws, packageScript: "build", packageDir: pkgDir, phase: "post" });
  assert.deepEqual(post.args, ["--from-post"]);

  // phase 缺失或拼错 -> 拒绝，绝不默认 main 或隐式串联
  assert.throws(() => resolvePackageScriptEntry({ workspace: ws, packageScript: "build", packageDir: pkgDir }), /phase/);
  assert.throws(() => resolvePackageScriptEntry({ workspace: ws, packageScript: "build", packageDir: pkgDir, phase: "all" }), /phase/);

  // 原型继承键：scripts 里没有自有 toString，但原型上有 -> Object.hasOwn 必须拒绝
  assert.throws(() => resolvePackageScriptEntry({ workspace: ws, packageScript: "toString", packageDir: pkgDir, phase: "main" }), /不存在自有脚本/);
  for (const key of ["__proto__", "prototype", "constructor"]) {
    assert.throws(() => resolvePackageScriptEntry({ workspace: ws, packageScript: key, packageDir: pkgDir, phase: "main" }));
  }
  // scripts.hasOwnProperty 被 package.json 自有键覆盖时也不调用实例方法（Object.hasOwn 正常工作）
  const ownHo = resolvePackageScriptEntry({ workspace: ws, packageScript: "hasOwnProperty", packageDir: pkgDir, phase: "main" });
  assert.deepEqual(ownHo.args, ["--own-hasownproperty"]);

  // packageDir 默认工作区根
  writeFileSync(join(ws, "package.json"), JSON.stringify({ scripts: { x: "node scripts/build.mjs" } }));
  const rootPkg = resolvePackageScriptEntry({ workspace: ws, packageScript: "x", phase: "main" });
  assert.equal(rootPkg.cwd, resolveReal(ws));
  assert.equal(rootPkg.script, resolveReal(join(ws, "scripts/build.mjs")));

  // packageScript 路径越界到工作区外 / 软链 / 非 .js 后缀 全拒
  writeFileSync(join(ws, "package.json"), JSON.stringify({
    scripts: {
      escape: "node ../../outside/evil.js",
      symlink: "node link.js",
      txt: "node notes.txt",
    },
  }));
  assert.throws(() => resolvePackageScriptEntry({ workspace: ws, packageScript: "escape", phase: "main" }));
  assert.throws(() => resolvePackageScriptEntry({ workspace: ws, packageScript: "symlink", phase: "main" }));
  assert.throws(() => resolvePackageScriptEntry({ workspace: ws, packageScript: "txt", phase: "main" }));
});

function resolveReal(p) {
  return realpathSync(p);
}
function realpathPkg(p) { return realpathSync(p); }

test("直接 path 入口：path/packageScript 二选一、packageDir/phase 不混用、resolveWorkspaceFile 拒软链越界", () => {
  const direct = resolveJsStartSpec({ workspace: ws, path: "scripts/build.mjs", args: ["a", "--inspect"] });
  assert.equal(direct.kind, "path");
  assert.deepEqual(direct.args, ["a", "--inspect"], "脚本参数允许字面量 --inspect（在 -- 之后）");
  assert.throws(() => resolveJsStartSpec({ workspace: ws }));
  assert.throws(() => resolveJsStartSpec({ workspace: ws, path: "scripts/build.mjs", packageScript: "x" }));
  assert.throws(() => resolveJsStartSpec({ workspace: ws, path: "scripts/build.mjs", phase: "main" }));
  assert.throws(() => resolveJsStartSpec({ workspace: ws, path: "link.js" }), /符号链接/);
  assert.throws(() => resolveJsStartSpec({ workspace: ws, path: "../outside/evil.js" }));
  assert.throws(() => resolveJsStartSpec({ workspace: ws, path: join(outsideDir, "evil.js") }), /不在当前工作区内/);
  assert.throws(() => resolveJsStartSpec({ workspace: ws, path: "notes.txt" }), /后缀/);
  assert.equal(resolveJsWorkspaceScript(ws, "scripts/build.mjs"), resolveReal(join(ws, "scripts/build.mjs")));
});

test("doc-verify 纯门禁：仅自然退出 0、未被 stop、产物变化、非图片可 lint 格式才进入子进程", () => {
  const baseDir = join(ws, "verify-pure");
  mkdirSync(baseDir, { recursive: true });
  const f = join(baseDir, "out.docx");
  const img = join(baseDir, "pic.png");
  writeFileSync(f, makeDocxBuffer("old version"));
  writeFileSync(img, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));

  const baseline = snapshotExpectedOutput(ws, f);
  assert.equal(baseline.exists, true);
  assert(baseline.sha256.length === 64 && baseline.size > 0);

  // 未变 -> 明确旧产物
  const curSame = snapshotExpectedOutput(ws, f);
  const gSame = evaluateVerifyGate({ baseline, current: curSame, exitState: { state: "exited", exitCode: 0, signal: null } });
  assert.equal(gSame.runCheck, false);
  assert.equal(gSame.verified, false);
  assert.equal(gSame.code, "unchanged");
  assert.equal(gSame.stale, true);
  const cSame = combineVerifyOutcome(gSame, { path: f, baseline, current: curSame }, null);
  assert.equal(cSame.verified, false);
  assert.match(cSame.message, /旧产物/);

  // 不存在基线 -> 新建文件 = 新产物
  const newPath = join(baseDir, "new.docx");
  const bMiss = snapshotExpectedOutput(ws, newPath);
  assert.equal(bMiss.exists, false);
  writeFileSync(newPath, makeDocxBuffer("fresh"));
  const cNew = snapshotExpectedOutput(ws, newPath);
  const gNew = evaluateVerifyGate({ baseline: bMiss, current: cNew, exitState: { state: "exited", exitCode: 0, signal: null } });
  assert.equal(gNew.runCheck, true);
  assert.equal(gNew.useLint, true);

  // 非零退出 / 信号 / 被 stop / 仍在运行：即使文件已变也不给成功验证
  writeFileSync(f, makeDocxBuffer("changed content now"));
  const curChanged = snapshotExpectedOutput(ws, f);
  for (const exitState of [
    { state: "exited", exitCode: 7, signal: null },
    { state: "exited", exitCode: null, signal: "SIGKILL" },
    { state: "exited", exitCode: 0, signal: null, stoppedByUser: true },
    { state: "stopped", exitCode: null, signal: null },
  ]) {
    const g = evaluateVerifyGate({ baseline, current: curChanged, exitState });
    assert.equal(g.runCheck, false, JSON.stringify(exitState));
    assert.equal(g.verified, false);
    assert.notEqual(g.code, "ok");
  }

  // 图片：提示改用 read_document，不进入子进程
  writeFileSync(img, Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9]));
  const curImg = snapshotExpectedOutput(ws, img);
  const gImg = evaluateVerifyGate({ baseline: { ...baseline, path: img, sha256: "old" }, current: curImg, exitState: { state: "exited", exitCode: 0, signal: null } });
  assert.equal(gImg.runCheck, false);
  assert.equal(gImg.code, "image");
  assert.match(gImg.message, /read_document/);
});

test("snapshotExpectedOutput：越界、..、软链、目录一律拒绝；不存在文件严格核祖先软链", () => {
  const outFile = join(outsideDir, "secret.docx");
  writeFileSync(outFile, "x");
  assert.throws(() => snapshotExpectedOutput(ws, outFile));
  assert.throws(() => snapshotExpectedOutput(ws, "../outside/secret.docx"));
  assert.throws(() => snapshotExpectedOutput(ws, join(ws, "link.js")));
  assert.throws(() => snapshotExpectedOutput(ws, join(ws, "scripts")), /普通|文件/);
  assert.equal(snapshotExpectedOutput(ws, join(ws, "notes.txt")).exists, true);
  // 不存在的文件位于指向外部目录的软链下 -> 拒绝
  assert.throws(() => snapshotExpectedOutput(ws, join(ws, "outside-link-dir/new.docx")), /符号链接/);
  // 正常新文件路径（尚不存在）允许
  const okMiss = snapshotExpectedOutput(ws, join(ws, "future-dir/out.docx"));
  assert.equal(okMiss.exists, false);
});

const childScript = join(resolve(import.meta.dirname, ".."), "engine/js/doc-verify-child.mjs");

test("独立短子进程真实调用 documents/lint.mjs 与 index.mjs：有效新 docx 通过、损坏新 docx 不过", async () => {
  const dir = join(ws, "verify-child");
  mkdirSync(dir, { recursive: true });
  const good = join(dir, "good.docx");
  writeFileSync(good, makeDocxBuffer("brand new docx body text"));
  const goodBase = { ...snapshotExpectedOutput(ws, good), sha256: "0".repeat(64) };
  const goodCur = snapshotExpectedOutput(ws, good);
  const goodGate = evaluateVerifyGate({ baseline: goodBase, current: goodCur, exitState: { state: "exited", exitCode: 0, signal: null } });
  assert.equal(goodGate.runCheck, true);
  const goodChild = await runDocVerifyChild({ nodeBin: process.execPath, childScript, workspace: ws, targetFile: good });
  const goodOut = combineVerifyOutcome(goodGate, { path: good, baseline: goodBase, current: goodCur }, goodChild);
  assert.equal(goodOut.verified, true, JSON.stringify(goodOut).slice(0, 500));
  assert.equal(goodOut.code, "ok");
  assert(goodOut.lint && Array.isArray(goodOut.lint.must));
  assert(goodOut.read && goodOut.read.textPreview.includes("brand new docx body text"));

  const bad = join(dir, "broken.docx");
  writeFileSync(bad, makeZipWithOnlyDocument());
  const badBase = { ...snapshotExpectedOutput(ws, bad), sha256: "1".repeat(64) };
  const badCur = snapshotExpectedOutput(ws, bad);
  const badGate = evaluateVerifyGate({ baseline: badBase, current: badCur, exitState: { state: "exited", exitCode: 0, signal: null } });
  const badChild = await runDocVerifyChild({ nodeBin: process.execPath, childScript, workspace: ws, targetFile: bad });
  const badOut = combineVerifyOutcome(badGate, { path: bad, baseline: badBase, current: badCur }, badChild);
  assert.equal(badOut.verified, false);
  assert.equal(badOut.code, "lint_must_fix");
  assert(badOut.lint.must.length > 0, "lint.mjs 必须给出 must 问题");
});

function makeZipWithOnlyDocument() {
  // 缺 [Content_Types].xml 和 _rels/.rels 的 zip：lint.mjs 会报 must
  return makeZipBuffer({ "word/document.xml": '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>x</w:t></w:r></w:p></w:body></w:document>' });
}

test("entry-line 静态首个顶层可执行语句行：跳过 function 声明体、注释、模板字符串与正则大括号", () => {
  assert.equal(firstTopLevelStatementLine("function a() {\n  let x = 1;\n}\nconst r = 1;"), 4);
  assert.equal(firstTopLevelStatementLine("/* c1\nc2 */\n// line\n'use strict';\nlet y = 2;"), 4);
  assert.equal(firstTopLevelStatementLine("export function f() {}\nexport const v = 1;"), 2);
  assert.equal(firstTopLevelStatementLine("async function f() {}\nasync function g() {}\nconsole.log(1);"), 3);
  assert.equal(firstTopLevelStatementLine("const s = `tpl ${ { a: 1 }.a } end`;\nrun();"), 1);
  assert.equal(firstTopLevelStatementLine("const re = /[{}]/g;\nrun();"), 1);
  assert.equal(firstTopLevelStatementLine("function only() {}\n"), 1); // 无顶层可执行语句回退 1（运行后自然退出 0）
  assert.equal(firstTopLevelStatementLine("#!/usr/bin/env node\nconst afterHashbang = 1;"), 2);
  const continuedString = String.raw`function f() {
  const s = 'a\
b';
}
const afterContinuation = 1;`;
  assert.equal(firstTopLevelStatementLine(continuedString), 5, "反斜杠续行必须计入真实行号");
});

for (const [name, body] of _tests) {
  await body();
  passed += 1;
  console.log(`ok  ${name}`);
}
console.log(`ok：${passed} 组入口解析与 doc-verify 单测全部通过`);
