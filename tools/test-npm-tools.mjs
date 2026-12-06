#!/usr/bin/env node
// 验证 pnpm 这一套：
//   engine/npm/launch.mjs     薄封装（工作区设置、环境变量、出错时的说明、装完的扫描）
//   engine/npm/pnpmfile.cjs   原生包闸门（规则表 native-rules.json）
//   engine/npm/scan.mjs       装完之后找二进制
//   engine/npm-tools.mjs      模型命令里的 shell 函数和 ~/.bashrc 里那一段
//   engine/vendor/pnpm/       pnpm 本体和它的清单（tools/fetch-pnpm.mjs 生成）
//
//   node tools/test-npm-tools.mjs                          不联网
//   ZCODE_TEST_NETWORK=1 node tools/test-npm-tools.mjs     再加一组真的用 pnpm 装包（走国内镜像）
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { verifyPnpmVendor } from "./fetch-pnpm.mjs";
import { commandOf, explain, projectRoot, registryConfigured, withWorkspaceKeys, workspaceKeys } from "../engine/npm/launch.mjs";
import { changedPackages, findBinary, installedPackages, scanInstall } from "../engine/npm/scan.mjs";
import { prepareNpmTools } from "../engine/npm-tools.mjs";
import { prepareBuildTools } from "../engine/build-tools.mjs";

const require = createRequire(import.meta.url);
const engineDir = resolve(import.meta.dirname, "..", "engine");
const gateFile = join(engineDir, "npm", "pnpmfile.cjs");
const root = mkdtempSync(join(tmpdir(), "zcode-npm-tools-"));
let passed = 0;
const test = async (name, body) => {
  await body();
  passed += 1;
};
/** 闸门记着「哪些包只在可选依赖里出现过」，各组用例之间要清掉。 */
const freshGate = () => {
  delete require.cache[require.resolve(gateFile)];
  return require(gateFile);
};

try {
  await test("从参数里认出子命令（跳过带值的全局选项）", () => {
    assert.equal(commandOf([]), "");
    assert.equal(commandOf(["add", "lodash"]), "add");
    assert.equal(commandOf(["--version"]), "");
    assert.equal(commandOf(["--dir", "/a/b", "add", "x"]), "add");
    assert.equal(commandOf(["-C", "/a/b", "--filter", "pkg", "run", "test"]), "run");
  });

  await test("工作区的根：先找 pnpm-workspace.yaml，再找 package.json，都没有就是当前目录", () => {
    const base = join(root, "roots");
    mkdirSync(join(base, "ws", "sub", "deeper"), { recursive: true });
    writeFileSync(join(base, "ws", "package.json"), "{}");
    assert.equal(projectRoot(join(base, "ws", "sub", "deeper")), join(base, "ws"));
    writeFileSync(join(base, "ws", "sub", "pnpm-workspace.yaml"), "packages:\n  - .\n");
    assert.equal(projectRoot(join(base, "ws", "sub", "deeper")), join(base, "ws", "sub"));
    assert.equal(projectRoot(join(base, "empty")), join(base, "empty"));
  });

  await test("把必须的设置并进 pnpm-workspace.yaml：已有的改值、没有的加上、别的行不动", () => {
    const keys = workspaceKeys({ storeDir: "/home/u/.zcode/pnpm/store", gate: "/engine/npm/pnpmfile.cjs" });
    const user = "packages:\n  - 'apps/*'\nnodeLinker: isolated\nscripts:\n  build: tsc\n";
    const text = withWorkspaceKeys(user, keys);
    assert.match(text, /^packages:\n  - 'apps\/\*'\nnodeLinker: hoisted\nscripts:\n  build: tsc\n/);
    for (const [key, value] of Object.entries(keys)) assert.ok(text.includes(`\n${key}: ${value}\n`), `缺少 ${key}`);
    assert.equal(withWorkspaceKeys(text, keys), text, "再并一次不应该有变化");
    assert.equal(withWorkspaceKeys(null, keys).split("\n")[0], `nodeLinker: hoisted`, "没有文件时从第一条设置开始");
  });

  await test("有没有自己配过下载源", () => {
    const base = join(root, "registry");
    const nobody = join(root, "registry-home");
    mkdirSync(base, { recursive: true });
    mkdirSync(nobody, { recursive: true });
    assert.equal(registryConfigured(base, nobody), false);
    writeFileSync(join(base, ".npmrc"), "# comment\nregistry=https://registry.npmjs.org/\n");
    assert.equal(registryConfigured(base, nobody), true);
    writeFileSync(join(base, ".npmrc"), "foo=bar\n");
    writeFileSync(join(base, "pnpm-workspace.yaml"), "registry: https://example.com/\n");
    assert.equal(registryConfigured(base, nobody), true);
    rmSync(join(base, "pnpm-workspace.yaml"));
    mkdirSync(join(nobody, ".zcode", "pnpm", "config", "pnpm"), { recursive: true });
    writeFileSync(join(nobody, ".zcode", "pnpm", "config", "pnpm", "rc"), "registry=https://registry.npmjs.org/\n");
    assert.equal(registryConfigured(base, nobody), true, "全局配置里配过也算");
  });

  await test("原生包闸门：硬依赖直接拒，纯 JS 的包放行", () => {
    const gate = freshGate();
    const plain = { name: "lodash", version: "4.18.1", dependencies: {} };
    assert.equal(gate.readPackage(plain), plain);
    assert.throws(() => gate.readPackage({ name: "better-sqlite3", version: "13.2.0", dependencies: {} }), /ZCODE_NATIVE better-sqlite3@13\.2\.0 native-addon known native module/);
    // esbuild 的 JS 层不再拒（2026-12-07）：它的程序由 App 自带，见下一个用例。
    assert.equal(gate.readPackage({ name: "esbuild", version: "0.28.2", optionalDependencies: { "@esbuild/android-arm64": "0.28.2" } }).optionalDependencies?.["@esbuild/android-arm64"], undefined);
    assert.throws(() => gate.readPackage({ name: "sharp", version: "0.34", dependencies: {} }), /ZCODE_NATIVE sharp@0\.34/);
    assert.throws(() => gate.readPackage({ name: "something-native", version: "1.0.0", dependencies: { "node-addon-api": "^8" } }), /ZCODE_NATIVE something-native@1\.0\.0 native-addon depends on node-addon-api/);
    assert.throws(() => gate.readPackage({ name: "x", version: "1", gypfile: true }), /native-addon gypfile/);
    assert.throws(() => gate.readPackage({ name: "playwright", version: "1.50.0", dependencies: {} }), /ZCODE_NATIVE playwright@1\.50\.0 needs-desktop-browser/);
    // 项目自己的清单（没有名字，或就是当前目录那个包）不检查。
    const rootManifest = { dependencies: { "better-sqlite3": "^13" } };
    assert.equal(gate.readPackage(rootManifest), rootManifest);
  });

  await test("自带或替换：esbuild 钉在 App 自带的版本、rollup 换成 wasm 版、typescript 7 退回纯 JS 的 6.x", () => {
    const gate = freshGate();
    const vite = { name: "vite", version: "7.3.8", dependencies: { fdir: "^6.5.0", rollup: "^4.43.0", esbuild: "^0.27.0 || ^0.28.0", postcss: "^8.5.6" } };
    gate.readPackage(vite);
    assert.deepEqual(vite.dependencies, { fdir: "^6.5.0", rollup: gate.ROLLUP_WASM, esbuild: gate.BUILTIN_ESBUILD, postcss: "^8.5.6" });
    assert.match(gate.ROLLUP_WASM, /^npm:@rollup\/wasm-node@\d+\.\d+\.\d+$/);
    // 项目自己的清单也改：用户写 pnpm add typescript（latest 现在是 7.x）时装 6.x。
    const project = { dependencies: { typescript: "^7.0.2", vite: "^7.3.8", esbuild: "^0.28.2" } };
    gate.readPackage(project);
    assert.deepEqual(project.dependencies, { typescript: gate.TYPESCRIPT_JS, vite: "^7.3.8", esbuild: gate.BUILTIN_ESBUILD });
    // 指向 5、6 的 typescript 不动；已经是别名或本地路径的 rollup / esbuild 不动。
    const keep = { name: "x", version: "1.0.0", dependencies: { typescript: "^5.4.0", rollup: "npm:other@1", esbuild: "workspace:*" } };
    gate.readPackage(keep);
    assert.deepEqual(keep.dependencies, { typescript: "^5.4.0", rollup: "npm:other@1", esbuild: "workspace:*" });
    // devDependencies 一样改：用户自己 `pnpm add -D typescript` 写进的是 devDependencies（2026-12-07 实测：不改的话装上的是 7.0.2）。
    const dev = { devDependencies: { typescript: "^7.0.2", esbuild: "^0.27.0", vite: "^7.3.8" }, optionalDependencies: { rollup: "^4.70.0" } };
    gate.readPackage(dev);
    assert.deepEqual(dev, { devDependencies: { typescript: gate.TYPESCRIPT_JS, esbuild: gate.BUILTIN_ESBUILD, vite: "^7.3.8" }, optionalDependencies: { rollup: gate.ROLLUP_WASM } });
    for (const spec of ["latest", "*", "", "7", "^7.0.0", "~7.0.0", ">=7", "next", "beta", "7.0.0-beta.1", ">=5", ">6.0.0", "<8", "<=7", "5 - 7", "6 || 7", "^6 || >=7"]) assert.equal(gate.wantsNativeTypeScript(spec), true, spec);
    for (const spec of ["^5.4.0", "6.0.3", "~6.1.0", "<7", "<=6", "^4.9.0", ">=5 <7", ">6.0.0 <7.5", "5 - 6", "^5 || ^6", "https://example.com/typescript.tgz", "github:Microsoft/TypeScript#v7.0.2"]) assert.equal(gate.wantsNativeTypeScript(spec), false, spec);
    // 换不了的照旧拒：.node 动态库（lightningcss、@swc/core）和带原生扩展的 sharp。Vite 8 依赖 lightningcss，所以还是装不了。
    assert.throws(() => gate.readPackage({ name: "vite", version: "8.4.1", dependencies: { rolldown: "~1.3.4", lightningcss: "^1.33.0" } }), /ZCODE_NATIVE vite@8\.4\.1 native-addon depends on lightningcss/);
    assert.throws(() => gate.readPackage({ name: "@swc/core", version: "1.16.30", dependencies: {} }), /ZCODE_NATIVE @swc\/core@1\.16\.30 native-addon/);
    assert.throws(() => gate.readPackage({ name: "lightningcss", version: "1.33.0", dependencies: {} }), /ZCODE_NATIVE lightningcss@1\.33\.0 native-addon/);
  });

  await test("自带的 esbuild 程序：在、是预期的程序，版本和闸门钉的一致", async () => {
    const { ESBUILD_VERSION, BINARY_SHA256, BINARY, elfProblem, verifyEsbuildBinary } = await import("./fetch-esbuild.mjs");
    // 两处的版本必须一致：esbuild 的 JS 包启动时核对外部程序的版本，不一致就报错。升级时只改一处，这里会拦住。
    assert.equal(freshGate().BUILTIN_ESBUILD, ESBUILD_VERSION);
    assert.equal(await verifyEsbuildBinary(), null);
    const bytes = readFileSync(BINARY);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), BINARY_SHA256);
    assert.equal(elfProblem(bytes), null);
    // 核对认得出不对的程序：位数不对、依赖了别的库、根本不是 ELF。
    assert.match(elfProblem(Buffer.concat([bytes.subarray(0, 4), Buffer.from([1]), bytes.subarray(5)])), /不是 64 位小端/);
    assert.match(elfProblem(readFileSync(join(BINARY, "..", "libaapt2.so"))), /^依赖了别的库：/);
    assert.equal(elfProblem(Buffer.from("not an elf at all, really not")), "不是 ELF 文件");
  });

  await test("原生包闸门：只在可选依赖里出现的原生包跳过，不拦整个安装", () => {
    const gate = freshGate();
    const parent = {
      name: "with-prebuilds", version: "1.0.0",
      optionalDependencies: { "@img/sharp-libvips-darwin-arm64": "1.1.0", "@img/sharp-libvips-linux-x64": "1.2.0" },
      dependencies: { "detect-libc": "^1.0.3" },
    };
    const result = gate.readPackage(parent);
    assert.deepEqual(result.optionalDependencies, {});
    assert.deepEqual(result.dependencies, { "detect-libc": "^1.0.3" });
    // 只被当作可选依赖要过、自己也依赖编译工具的包：把平台改成一个不存在的，pnpm 就会跳过它。
    const optionalOnly = gate.readPackage({ name: "only-optional", version: "1.0.0", optionalDependencies: { "some-prebuilt": "1.0.0" } });
    assert.ok(optionalOnly);
    const skipped = gate.readPackage({ name: "some-prebuilt", version: "1.0.0", dependencies: { bindings: "^1.5.0" } });
    assert.deepEqual(skipped.os, ["zcode-android-unsupported"]);
  });

  await test("装完的扫描：.node、ELF 可执行文件、binding.gyp、prebuilds/ 都算二进制，文字文件不算", () => {
    const modules = join(root, "node_modules");
    const make = (name, files) => {
      for (const [file, content] of Object.entries(files)) {
        mkdirSync(join(modules, name, file, ".."), { recursive: true });
        writeFileSync(join(modules, name, file), content);
      }
      writeFileSync(join(modules, name, "package.json"), JSON.stringify({ name, version: files.version ?? "1.0.0" }));
    };
    make("pure", { "index.js": "module.exports = 1", "README.md": "# hi", "lib/x.mjs": "export default 1" });
    make("addon", { "build/Releaseaddon.node": "\x00".repeat(8) });
    make("gyp", { "binding.gyp": "{}" });
    make("elf", { "bin/tool": Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]) });
    make("prebuilt", { "prebuilds/linux-x64/node.napi.glibc.node": "\x00" });
    assert.equal(findBinary(join(modules, "pure")), undefined);
    assert.equal(findBinary(join(modules, "addon")), "build/Releaseaddon.node");
    assert.equal(findBinary(join(modules, "gyp")), "binding.gyp");
    assert.equal(findBinary(join(modules, "elf")), "bin/tool");
    assert.equal(findBinary(join(modules, "prebuilt")), "prebuilds/");
    const before = new Map([["pure", "1.0.0"], ["gone", "0.9.0"]]);
    const after = installedPackages(modules);
    assert.deepEqual([...after.keys()].sort(), ["addon", "elf", "gyp", "prebuilt", "pure"]);
    assert.deepEqual(changedPackages(before, after), ["addon", "elf", "gyp", "prebuilt"]);
    const found = scanInstall(modules, ["pure", "addon", "gyp", "missing"]);
    assert.deepEqual(found, [
      { pkg: "addon", file: "build/Releaseaddon.node", kind: "prebuilt-binary" },
      { pkg: "gyp", file: "binding.gyp", kind: "native-addon" },
    ]);
  });

  await test("出错时的说明：原生包被拒、404、网络、没有 package.json", () => {
    const said = (code, tail) => explain({ code, tail }, "add");
    assert.deepEqual(said(0, "Done in 1s"), []);
    const native = said(1, "ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL  ZCODE_NATIVE better-sqlite3@13.2.0 native-addon known native module\n    at applyReadPackageHook");
    assert.match(native[0], /^涂鸦zcode 说明：「better-sqlite3@13\.2\.0」装不了.*没有下载任何文件/);
    assert.match(native[1], /node:sqlite/);
    assert.deepEqual(said(1, "ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL  ZCODE_NATIVE puppeteer@24.1.0 needs-desktop-browser drives a desktop browser").slice(0, 1), ["涂鸦zcode 说明：「puppeteer@24.1.0」装不了：它要操控电脑上的浏览器，手机上没有。没有下载任何文件，别换版本重试。"]);
    assert.match(said(1, "ERR_PNPM_404 GET 404 Not Found")[0], /--registry https:\/\/registry\.npmjs\.org\//);
    assert.match(said(1, "ERR_PNPM_FETCH_404")[0], /下载源上没有这个包或这个版本/);
    assert.match(said(1, "ERR_PNPM_FETCH_503 ETIMEDOUT")[0], /连不上下载源/);
    assert.match(said(1, "ERR_PNPM_NO_PKG_MANIFEST No package.json")[0], /pnpm init/);
    assert.match(said(1, "ERR_PNPM_UNEXPECTED_STORE")[0], /node_modules 删掉/);
    assert.match(said(1, "ELIFECYCLE Command failed with exit code 1.")[0], /项目自己的脚本运行时出错/);
    assert.match(said(1, "something\npnpm 没能启动：spawn failed")[0], /没有运行起来/);
    assert.deepEqual(said(1, "Some other error"), [], "认不出的错不乱加说明");
  });

  await test("模型命令里的函数：函数文件、~/.bashrc 里那一段，和「编安卓 App」那一段并存", () => {
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, ".bashrc"), "export MY_OWN_VAR=1\n");
    const first = prepareNpmTools({ home });
    assert.equal(first.functions.bashrcChanged, true);
    const bashrc = readFileSync(join(home, ".bashrc"), "utf8");
    assert.match(bashrc, /^export MY_OWN_VAR=1\n/);
    assert.match(bashrc, /# zcode-android-npm-tools （[^\n]*）\nif \[ -f "\$HOME\/\.zcode\/npm-tools\.sh" \]; then \. "\$HOME\/\.zcode\/npm-tools\.sh"; fi\n$/);
    assert.equal(prepareNpmTools({ home }).functions.bashrcChanged, false, "再跑一次不改动");
    // 另一段（build-tools.mjs）先写、后写都各认各的：两段都在、各只有一份，用户自己写的东西不丢。
    writeFileSync(join(home, ".bashrc"), `echo "mine"\n${bashrc}`);
    const tools = prepareBuildTools({ home });
    assert.equal(tools.functions.bashrcChanged, true);
    prepareNpmTools({ home });
    prepareBuildTools({ home });
    const both = readFileSync(join(home, ".bashrc"), "utf8");
    assert.match(both, /^echo "mine"\n/);
    assert.equal(both.match(/# zcode-android-npm-tools/g).length, 1);
    assert.equal(both.match(/# zcode-android-build-tools/g).length, 1);
    const functions = readFileSync(join(home, ".zcode", "npm-tools.sh"), "utf8");
    for (const name of ["pnpm", "npm", "npx", "yarn"]) assert.match(functions, new RegExp(`^${name}\\(\\) \\{`, "m"), `缺少函数 ${name}`);
    assert.match(functions, /"\$\{ZCODE_NODE_BIN:-node\}" "\$ZCODE_ENGINE_DIR\/npm\/launch\.mjs" "\$@"/);
    // 真的在 shell 里能用：读进 .bashrc 之后 pnpm 是个函数；npm / npx / yarn 给出指引、退出码 127。
    const shell = spawnSync("bash", ["-c", 'source "$HOME/.bashrc"; type pnpm; npm; echo "rc=$?"; npx; yarn'], { env: { ...process.env, HOME: home }, encoding: "utf8" });
    assert.equal(shell.status, 127, "最后一条 yarn 的退出码就是 127：" + shell.stdout + shell.stderr);
    assert.match(shell.stdout, /pnpm is a function/);
    assert.match(shell.stderr, /没有 npm，用的是 pnpm：装包写 pnpm add/);
    assert.match(shell.stdout + shell.stderr, /rc=127/);
    assert.match(shell.stderr, /没有 npx；pnpm dlx 和 pnpm exec 在这里也跑不了/);
    assert.match(shell.stderr, /没有 yarn/);
  });

  await test("pnpm 本体在，清单对得上", async () => {
    assert.equal(await verifyPnpmVendor(), null);
    const pkg = JSON.parse(readFileSync(join(engineDir, "vendor", "pnpm", "package.json"), "utf8"));
    assert.equal(pkg.version, "11.28.9");
    assert.equal(existsSync(join(engineDir, "vendor", "pnpm", "dist", "node_modules", "node-gyp")), false, "node-gyp 应该裁掉");
  });

  if (process.env.ZCODE_TEST_NETWORK === "1") {
    await test("真的用 pnpm 装包：版本、装纯 JS 的包并 require、原生包被拒、不存在的包", () => {
      const home = join(root, "net-home");
      const project = join(root, "net-project");
      mkdirSync(project, { recursive: true });
      const env = { ...process.env, HOME: home, ZCODE_ENGINE_DIR: engineDir };
      env.npm_config_update_notifier = undefined;
      delete env.npm_config_update_notifier;
      const run = (args, cwd = project) => spawnSync(process.execPath, [join(engineDir, "npm", "launch.mjs"), ...args], { env, cwd, encoding: "utf8", timeout: 240_000 });

      const version = run(["--version"]);
      assert.equal(version.stdout.trim(), "11.28.9", version.stderr);
      assert.doesNotMatch(version.stdout + version.stderr, /Update available/);

      const added = run(["add", "is-odd"]);
      assert.equal(added.status, 0, added.stdout + added.stderr);
      const yaml = readFileSync(join(project, "pnpm-workspace.yaml"), "utf8");
      assert.match(yaml, /nodeLinker: hoisted\n/);
      assert.match(yaml, /ignoreScripts: true\n/);
      assert.match(yaml, /pnpmfile: /);
      assert.match(yaml, new RegExp(`storeDir: "${join(home, ".zcode", "pnpm", "store").replaceAll(".", "\\.")}"`));
      // 没自己配过下载源：默认国内镜像，写在 pnpm-workspace.yaml 里（环境变量在 pnpm 11 上不起作用）。
      assert.match(yaml, /registry: "https:\/\/registry\.npmmirror\.com\/"\n/);
      assert.doesNotMatch(readFileSync(join(project, "package.json"), "utf8"), /npmmirror/);
      assert.equal(existsSync(join(home, ".zcode", "pnpm", "store")), true, "商店应该在 ~/.zcode/pnpm 下");
      const used = spawnSync(process.execPath, ["-e", "console.log(require('is-odd')(3))"], { cwd: project, encoding: "utf8" });
      assert.equal(used.stdout.trim(), "true", used.stderr);

      const refused = run(["add", "better-sqlite3"]);
      assert.notEqual(refused.status, 0);
      assert.match(refused.stdout + refused.stderr, /ZCODE_NATIVE better-sqlite3@[\d.]+ native-addon known native module/);
      assert.match(refused.stderr, /涂鸦zcode 说明：「better-sqlite3@[\d.]+」装不了/);
      assert.equal(existsSync(join(project, "node_modules", "better-sqlite3")), false);

      const missing = run(["add", "zcode-no-such-package-xyz-12345"]);
      assert.notEqual(missing.status, 0);
      assert.match(missing.stderr, /下载源上没有这个包或这个版本/);

      // 前端工具链（2026-12-07）：真的装一遍 vite 7 + vitest 3 + typescript + esbuild，核对装出来的东西——
      // esbuild 钉在自带版本、rollup 目录里是 wasm 版、typescript 是纯 JS 的 6.x、各平台的二进制包一个都没装。
      const web = join(root, "web");
      mkdirSync(web, { recursive: true });
      writeFileSync(join(web, "package.json"), JSON.stringify({ name: "web", private: true, type: "module" }));
      const gate = freshGate();
      const installed = run(["add", "vite@7.3.8", "vitest@3.2.7", "typescript@latest", "esbuild"], web);
      assert.equal(installed.status, 0, installed.stdout + installed.stderr);
      assert.doesNotMatch(installed.stdout + installed.stderr, /ZCODE_NATIVE|涂鸦zcode 说明|涂鸦zcode 提示/);
      const pkg = (name) => JSON.parse(readFileSync(join(web, "node_modules", name, "package.json"), "utf8"));
      assert.equal(pkg("vite").version, "7.3.8");
      assert.equal(pkg("esbuild").version, gate.BUILTIN_ESBUILD);
      assert.equal(pkg("rollup").name, "@rollup/wasm-node");
      assert.equal(pkg("typescript").version, gate.TYPESCRIPT_JS);
      for (const platform of ["@esbuild/darwin-arm64", "@esbuild/linux-arm64", "@rollup/rollup-darwin-arm64", "@typescript/typescript-darwin-arm64"]) {
        assert.equal(existsSync(join(web, "node_modules", platform)), false, `${platform} 不应该被装上`);
      }
      // -D（写进 devDependencies）也一样改：2026-12-07 实测，漏了这一项时 pnpm add -D typescript 装上的是 7.0.2。
      const dev = run(["add", "-D", "typescript@latest", "rollup"], web);
      assert.equal(dev.status, 0, dev.stdout + dev.stderr);
      assert.equal(pkg("typescript").version, gate.TYPESCRIPT_JS);
      assert.equal(pkg("rollup").name, "@rollup/wasm-node");
      for (const platform of ["@rollup/rollup-android-arm64", "@typescript/typescript-linux-arm64"]) {
        assert.equal(existsSync(join(web, "node_modules", platform)), false, `${platform} 不应该被装上`);
      }
      // vite 8 依赖 lightningcss（.node，换不了）：照旧拒，并说明原因。
      const vite8 = run(["add", "vite@8.4.1"], web);
      assert.notEqual(vite8.status, 0);
      assert.match(vite8.stdout + vite8.stderr, /ZCODE_NATIVE vite@8\.4\.1 native-addon depends on lightningcss/);
    });
  } else {
    console.log("（ZCODE_TEST_NETWORK=1 时会再多跑一组真的装包的用例）");
  }

  console.log(`ok：${passed} 组检查全部通过`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
