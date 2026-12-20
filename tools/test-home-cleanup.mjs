#!/usr/bin/env node
// 一次性旧依赖清理的离线测试（1.7.5）：假 App 目录，不碰真机 / 真实用户数据。
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  CLEANUP_ID,
  cleanupLegacyCliHomes,
  cleanupMarkerFile,
  drainHomeCleanup,
  startHomeCleanup,
} from "../engine/cli/home-cleanup.mjs";

let passed = 0;
const failures = [];
async function test(name, body) {
  passed += 1;
  try {
    await body();
    console.log(`  ok  ${name}`);
  } catch (error) {
    failures.push(`${name}: ${error && error.message ? error.message : error}`);
    console.log(`  FAIL ${name}\n       ${error && error.message ? error.message : error}`);
  }
}

function write(path, content = "x") {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function appWith(tools, layout = {}) {
  const app = mkdtempSync(join(tmpdir(), "zc-home-cleanup-"));
  mkdirSync(join(app, "files", "cli"), { recursive: true });
  mkdirSync(join(app, "files", "run"), { recursive: true });
  const registry = {};
  for (const tool of tools) registry[tool] = { name: tool, version: "1.0.0", kind: "glibc", enabled: true };
  write(join(app, "files", "cli", "registry.json"), JSON.stringify(registry));
  for (const [tool, entries] of Object.entries(layout)) {
    for (const [rel, kind] of Object.entries(entries)) {
      const target = join(app, "files", "cli-home", tool, rel);
      if (kind === "dir") {
        mkdirSync(target, { recursive: true });
        writeFileSync(join(target, "marker"), "x");
      } else {
        write(target);
      }
    }
  }
  return app;
}

const home = (app, tool) => join(app, "files", "cli-home", tool);
const has = (app, tool, rel) => existsSync(join(home(app, tool), rel));

async function main() {
  await test("只处理已安装且在 CATALOG 的工具；只 rename 到墓碑并写 0600 marker；保留配置、凭据、历史、tmp、.dotnet/.local", async () => {
    const app = appWith(["r", "dart", "dotnet", "php", "jdk", "python", "rust", "libtv", "unknown-tool"], {
      r: { "library/pkg/NEWS": "file", ".Rhistory": "file", ".Rprofile": "file" },
      dart: {
        ".pub-cache/hosted/pkg/a": "file",
        ".pub-cache/git/repo/a": "file",
        ".pub-cache/hosted-hashes/x": "file",
        ".config/dart/pub-credentials.json": "file",
      },
      dotnet: {
        ".nuget/packages/pkg/a": "file",
        ".nuget/NuGet/NuGet.Config": "file",
        ".local/share/NuGet/http-cache/a": "file",
        ".local/share/NuGet/plugin-cache/a": "file",
        ".templateengine/x/a": "file",
        ".dotnet/tools/global-tool/a": "file",
      },
      php: {
        ".cache/composer/files/a": "file",
        ".composer/cache/files/a": "file",
        ".config/composer/auth.json": "file",
        ".composer/auth.json": "file",
      },
      jdk: {
        ".gradle/caches/pkg/a": "file",
        ".gradle/wrapper/dists/d/a": "file",
        ".gradle/gradle.properties": "file",
        ".m2/repository/pkg/a": "file",
        ".m2/settings.xml": "file",
        ".kotlin/sessions/a": "file",
      },
      python: { ".cache/pip/http/a": "file", ".local/lib/site/a": "file", ".python_history": "file" },
      rust: { ".cargo/registry/a": "file", ".cargo/git/a": "file", ".cargo/config.toml": "file" },
      libtv: { ".libtv/credentials.json": "file", ".cache/x/a": "file", "tmp/a": "file" },
      "unknown-tool": { "library/a": "file" },
    });
    const result = startHomeCleanup({ appDir: app, now: 1234 });
    assert.ok(result.renamed.length > 0, "应当 rename 了目标");
    // 该清的都已经不在原路径，且墓碑是 1.7.5 的受控前缀。
    for (const [tool, rel] of [
      ["r", "library"],
      ["dart", ".pub-cache/hosted"],
      ["dart", ".pub-cache/git"],
      ["dart", ".pub-cache/hosted-hashes"],
      ["dotnet", ".nuget/packages"],
      ["dotnet", ".local/share/NuGet/http-cache"],
      ["dotnet", ".local/share/NuGet/plugin-cache"],
      ["dotnet", ".templateengine"],
      ["php", ".cache/composer"],
      ["php", ".composer/cache"],
      ["jdk", ".gradle/caches"],
      ["jdk", ".gradle/wrapper/dists"],
      ["jdk", ".m2/repository"],
      ["python", ".cache/pip"],
      ["rust", ".cargo/registry"],
      ["rust", ".cargo/git"],
    ]) {
      assert.equal(has(app, tool, rel), false, `${tool}/${rel} 应当被 rename`);
    }
    const tombs = readdirSync(home(app, "r")).filter((name) => name.startsWith(".zcode-cleanup-"));
    assert.equal(tombs.length, 1, "r 家应当只留下一个墓碑");
    assert.equal(has(app, "r", ".Rhistory"), true);
    assert.equal(has(app, "r", ".Rprofile"), true);
    assert.equal(has(app, "dart", ".config/dart/pub-credentials.json"), true);
    assert.equal(has(app, "dotnet", ".nuget/NuGet/NuGet.Config"), true);
    assert.equal(has(app, "dotnet", ".dotnet/tools/global-tool/a"), true);
    assert.equal(has(app, "php", ".config/composer/auth.json"), true);
    assert.equal(has(app, "php", ".composer/auth.json"), true);
    assert.equal(has(app, "jdk", ".gradle/gradle.properties"), true);
    assert.equal(has(app, "jdk", ".m2/settings.xml"), true);
    assert.equal(has(app, "jdk", ".kotlin/sessions/a"), true);
    assert.equal(has(app, "python", ".local/lib/site/a"), true);
    assert.equal(has(app, "python", ".python_history"), true);
    assert.equal(has(app, "rust", ".cargo/config.toml"), true);
    assert.equal(has(app, "libtv", ".libtv/credentials.json"), true);
    assert.equal(has(app, "libtv", ".cache/x/a"), true);
    assert.equal(has(app, "libtv", "tmp/a"), true);
    assert.equal(has(app, "unknown-tool", "library/a"), true, "不在 CATALOG 的工具不碰");
    const marker = cleanupMarkerFile(app);
    assert.equal(statSync(marker).mode & 0o777, 0o600);
    const parsed = JSON.parse(readFileSync(marker, "utf8"));
    assert.equal(parsed.cleanup, CLEANUP_ID);
    assert.equal(parsed.pending.length, result.renamed.length);
    assert.ok(parsed.pending.every((item) => typeof item.source === "string" && typeof item.tomb === "string"), "marker 要同时记住 source 和 tomb");
    // 第二次启动不重复清；pending 还在，删除靠 drain。
    const second = startHomeCleanup({ appDir: app, now: 5678 });
    assert.equal(second.renamed.length, 0);
    assert.equal(second.pending.length, parsed.pending.length);
    const drained = await drainHomeCleanup({ appDir: app });
    assert.ok(drained.removed.length > 0);
    assert.equal(existsSync(join(home(app, "r"), tombs[0])), false, "后台删完墓碑应当消失");
    assert.equal(JSON.parse(readFileSync(marker, "utf8")).pending.length, 0);
    rmSync(app, { recursive: true, force: true });
  });

  await test("目标或祖先软链、普通文件冒充目录、Dart 凭据/软链整棵跳过", async () => {
    const app = appWith(["r", "dart", "jdk", "php"]);
    const outside = join(app, "outside");
    mkdirSync(outside, { recursive: true });
    write(join(outside, "keep"), "keep");
    // r/library 是软链（目标本身）
    mkdirSync(home(app, "r"), { recursive: true });
    symlinkSync(outside, join(home(app, "r"), "library"));
    // dart .pub-cache 有旧凭据：整棵跳过
    mkdirSync(join(home(app, "dart"), ".pub-cache", "hosted"), { recursive: true });
    write(join(home(app, "dart"), ".pub-cache", "hosted", "a"));
    write(join(home(app, "dart"), ".pub-cache", "credentials.json"));
    // jdk .gradle 是软链（祖先软链）
    mkdirSync(join(home(app, "jdk")), { recursive: true });
    symlinkSync(outside, join(home(app, "jdk"), ".gradle"));
    // php/.cache 是普通文件而 .cache/composer 需要目录：跳过
    write(join(home(app, "php"), ".cache"));
    const result = startHomeCleanup({ appDir: app });
    assert.equal(result.renamed.length, 0);
    assert.equal(has(app, "r", "library"), true);
    assert.equal(has(app, "dart", ".pub-cache/hosted/a"), true);
    assert.equal(has(app, "jdk", ".gradle"), true);
    assert.equal(existsSync(join(outside, "keep")), true);
    rmSync(app, { recursive: true, force: true });
  });

  await test("活跃 cli_serve 工具跳过；非活跃工具照常清", async () => {
    const app = appWith(["php", "python"], {
      php: { ".cache/composer/a": "file" },
      python: { ".cache/pip/a": "file" },
    });
    write(join(app, "files", "run", "cli-serve.json"), JSON.stringify([{ id: "srv-1", tool: "php", state: "running" }]));
    const result = startHomeCleanup({ appDir: app });
    assert.equal(has(app, "php", ".cache/composer/a"), true);
    assert.equal(has(app, "python", ".cache/pip/a"), false);
    assert.ok(result.skipped.some((item) => item.tool === "php" && item.why === "active-serve"));
    await drainHomeCleanup({ appDir: app });
    // 服务停了以后下一次启动会接着处理 deferred 的 php（不会被 CLEANUP_ID 永久跳过）。
    write(join(app, "files", "run", "cli-serve.json"), "[]");
    const retry = startHomeCleanup({ appDir: app });
    assert.ok(retry.renamed.some((item) => item.tool === "php"));
    await drainHomeCleanup({ appDir: app });
    assert.equal(has(app, "php", ".cache/composer/a"), false);
    rmSync(app, { recursive: true, force: true });
  });

  await test("cleanupLegacyCliHomes 同步模式删除 pending；没有 registry 不抛错", async () => {
    const app = appWith(["r"], { r: { "library/a": "file" } });
    const result = await cleanupLegacyCliHomes({ appDir: app, background: false });
    assert.equal(result.pending.length, 0);
    assert.equal(has(app, "r", "library"), false);
    assert.equal(JSON.parse(readFileSync(cleanupMarkerFile(app), "utf8")).pending.length, 0);
    const empty = appWith([]);
    const none = await cleanupLegacyCliHomes({ appDir: empty, background: false });
    assert.equal(none.renamed.length, 0);
    rmSync(app, { recursive: true, force: true });
    rmSync(empty, { recursive: true, force: true });
  });

  await test("删除遍历不跟随墓碑里的软链：有软链则保留 pending，不碰外面", async () => {
    const app = appWith(["r"], { r: { "library/a": "file" } });
    const outside = join(app, "outside");
    mkdirSync(outside, { recursive: true });
    write(join(outside, "keep"), "keep");
    // 先让 library 里带一个指向外面的软链，再 rename 成墓碑。
    symlinkSync(outside, join(home(app, "r"), "library", "link"));
    const result = startHomeCleanup({ appDir: app });
    assert.equal(result.renamed.length, 1);
    const drained = await drainHomeCleanup({ appDir: app });
    assert.ok(drained.failed.some((item) => item.rel === "library"));
    assert.equal(existsSync(join(outside, "keep")), true);
    assert.ok(readdirSync(home(app, "r")).some((name) => name.startsWith(".zcode-cleanup-")));
    rmSync(app, { recursive: true, force: true });
  });

  await test("写 marker 后、rename 前崩溃：墓碑不存在且源还在时 drain 恢复 rename 并删除；源也没了才记 done", async () => {
    const app = appWith(["r", "python"], {
      r: { "library/a": "file" },
      python: { ".cache/pip/a": "file" },
    });
    const marker = cleanupMarkerFile(app);
    write(marker, JSON.stringify({
      cleanup: CLEANUP_ID,
      pending: [
        { tool: "r", rel: "library", source: "library", tomb: ".zcode-cleanup-1-777-1-aaa" },
        { tool: "python", rel: ".cache/pip", source: ".cache/pip", tomb: ".cache/.zcode-cleanup-1-777-2-bbb" },
      ],
      deferred: [],
      done: [],
    }));
    // python 的源已经不在了（模拟之前已经移走），墓碑也没有：这一条应当直接记完成。
    rmSync(join(home(app, "python"), ".cache/pip"), { recursive: true, force: true });
    assert.equal(readdirSync(home(app, "python")).includes(".cache"), true, "python 的 .cache 父目录保留");
    const drained = await drainHomeCleanup({ appDir: app });
    assert.ok(drained.removed.some((item) => item.tool === "r" && item.rel === "library"), JSON.stringify(drained));
    assert.equal(drained.failed.length, 0, JSON.stringify(drained.failed));
    assert.equal(has(app, "r", "library"), false);
    assert.equal(existsSync(join(home(app, "r"), ".zcode-cleanup-1-777-1-aaa")), false);
    const after = JSON.parse(readFileSync(marker, "utf8"));
    assert.equal(after.pending.length, 0);
    assert.ok(after.done.some((item) => item.tool === "r" && item.bytes > 0));
    assert.ok(after.done.some((item) => item.tool === "python" && item.bytes === 0));
    rmSync(app, { recursive: true, force: true });
  });

  await test("rename 失败保留带 source 的 pending；修好权限后下一次 drain 重试并删掉", async () => {
    const app = appWith(["r"], { r: { "library/a": "file" } });
    const rHome = home(app, "r");
    chmodSync(rHome, 0o500);
    let first;
    try {
      first = startHomeCleanup({ appDir: app, now: 4321 });
    } finally {
      chmodSync(rHome, 0o755);
    }
    assert.equal(first.renamed.length, 0);
    assert.ok(first.skipped.some((item) => item.why.startsWith("rename-failed")), JSON.stringify(first.skipped));
    assert.equal(has(app, "r", "library"), true);
    const marker1 = JSON.parse(readFileSync(cleanupMarkerFile(app), "utf8"));
    assert.equal(marker1.pending.length, 1);
    assert.equal(marker1.pending[0].source, "library");
    assert.ok(marker1.pending[0].tomb.startsWith(".zcode-cleanup-1-"));
    const drained = await drainHomeCleanup({ appDir: app });
    assert.ok(drained.removed.some((item) => item.tool === "r" && item.rel === "library"), JSON.stringify(drained));
    assert.equal(has(app, "r", "library"), false);
    assert.equal(JSON.parse(readFileSync(cleanupMarkerFile(app), "utf8")).pending.length, 0);
    rmSync(app, { recursive: true, force: true });
  });

  console.log(`\n${failures.length ? "FAIL" : "ok"}：${passed - failures.length}/${passed} 项通过`);
  if (failures.length) {
    for (const failure of failures) console.error(`FAIL ${failure}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
