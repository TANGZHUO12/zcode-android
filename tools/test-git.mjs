#!/usr/bin/env node
// 验证 git 工具（engine/git/）：差异的写法、各个操作（在本地目录之间克隆、拉、合并、推，不联网）、
// 凭据和署名、出错时的话、MCP 服务层、登记进 ZCode 配置。isomorphic-git 的单文件也在这里第一次被真的用到。
//
//   node tools/test-git.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { verifyIsogitBundle } from "./build-isogit-bundle.mjs";

const engineDir = resolve(import.meta.dirname, "..", "engine");
const root = mkdtempSync(join(tmpdir(), "zcode-git-"));
// 凭据和署名的文件在加载时就按 HOME 定位了：先把 HOME 指到临时目录，再加载 git 工具。
process.env.HOME = join(root, "home");
mkdirSync(process.env.HOME, { recursive: true });
const { run, GitError, CREDENTIALS_FILE, IDENTITY_FILE, AUTO_APPROVED, TOOLS, credentialsFor, friendly, identity } = await import("../engine/git/index.mjs");
const { unifiedDiff } = await import("../engine/git/diff.mjs");
const { git } = await import("../engine/vendor/isomorphic-git/isomorphic-git.bundle.mjs");
import fs from "node:fs";

const work = join(root, "work");
mkdirSync(work, { recursive: true });
process.chdir(work);
let passed = 0;
const test = async (name, body) => {
  await body();
  passed += 1;
};
const write = (dir, file, text) => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
};
const read = (dir, file) => readFileSync(join(dir, file), "utf8");
/** 期望被 GitError 拒绝，并且说明里带着那句话。 */
const fails = (promise, pattern) => assert.rejects(promise, (error) => error instanceof GitError && pattern.test(error.message), `应该报「${pattern}」`);

try {
  await test("单文件在，和钉死的 sha256 对得上", () => {
    assert.equal(verifyIsogitBundle(), null);
  });

  await test("差异的写法和 git diff 一致：改动、新增、删除、两段、结尾没换行", () => {
    assert.deepEqual(unifiedDiff(["one", "two", "three"], ["one", "TWO", "three", "four"], { file: "f.txt" }), [
      "--- a/f.txt", "+++ b/f.txt", "@@ -1,3 +1,4 @@", " one", "-two", "+TWO", " three", "+four",
    ]);
    assert.deepEqual(unifiedDiff([], ["a", "b"], { file: "n.txt" }), ["--- /dev/null", "+++ b/n.txt", "@@ -0,0 +1,2 @@", "+a", "+b"]);
    assert.deepEqual(unifiedDiff(["a", "b"], [], { file: "n.txt" }), ["--- a/n.txt", "+++ /dev/null", "@@ -1,2 +0,0 @@", "-a", "-b"]);
    const far = unifiedDiff(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"], ["1x", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11x"], { file: "f" });
    assert.deepEqual(far.filter((line) => line.startsWith("@@")), ["@@ -1,4 +1,4 @@", "@@ -8,4 +8,4 @@"]);
    assert.deepEqual(unifiedDiff(["a"], ["a", "b"], { file: "f", aEndsWithNewline: false, bEndsWithNewline: false }), [
      "--- a/f", "+++ b/f", "@@ -1 +1,2 @@", "-a", "\\ No newline at end of file", "+a", "+b", "\\ No newline at end of file",
    ]);
    assert.deepEqual(unifiedDiff(["x"], ["x"], { file: "f" }), []);
    // 差异多到算不动（中间那段超过 600 步）：当成整段替换，不能卡住。
    const huge = unifiedDiff(Array.from({ length: 1000 }, (_, index) => `a${index}`), Array.from({ length: 1000 }, (_, index) => `b${index}`), { file: "f" });
    assert.equal(huge.length, 2003);
    assert.equal(huge[2], "@@ -1,1000 +1,1000 @@");
  });

  const repo = join(work, "repo");
  await test("init → status → commit → log → diff", async () => {
    assert.match(await run("git_init", { path: repo }), /已.*初始化仓库，默认分支 main/);
    let text = await run("git_status", { path: repo });
    assert.match(text, /分支：main\n还没有提交过。\n工作区是干净的/);
    write(repo, "a.txt", "one\n");
    write(repo, "b.txt", "bee\n");
    text = await run("git_status", { path: repo });
    assert.match(text, /\?\?  新文件（还没暂存）  a\.txt\n  \?\?  新文件（还没暂存）  b\.txt/);
    assert.match(text, /改动 2 处/);
    assert.match(await run("git_log", { path: repo }), /还没有提交/);
    text = await run("git_commit", { path: repo, message: "first commit\n\n带正文" });
    assert.match(text, /^提交 [0-9a-f]{7}：first commit\n署名用的是默认的/);
    text = await run("git_status", { path: repo });
    assert.match(text, /工作区是干净的/);
    assert.doesNotMatch(text, /还没有提交过/);
    assert.match(await run("git_log", { path: repo }), /^[0-9a-f]{7}  \d{4}-\d{2}-\d{2} \d{2}:\d{2}  涂鸦zcode  first commit$/);
    // 改一个、加一个、删一个
    write(repo, "a.txt", "ONE\n");
    write(repo, "c.txt", "sea\n");
    rmSync(join(repo, "b.txt"));
    text = await run("git_status", { path: repo });
    assert.match(text, / M  已修改（还没暂存）  a\.txt/);
    assert.match(text, /\?\?  新文件（还没暂存）  c\.txt/);
    assert.match(text, / D  已删除（还没暂存）  b\.txt/);
    text = await run("git_diff", { path: repo });
    assert.match(text, /--- a\/a\.txt\n\+\+\+ b\/a\.txt\n@@ -1 \+1 @@\n-one\n\+ONE/);
    assert.match(text, /--- \/dev\/null\n\+\+\+ b\/c\.txt\n@@ -0,0 \+1 @@\n\+sea/);
    assert.match(text, /--- a\/b\.txt\n\+\+\+ \/dev\/null\n@@ -1 \+0,0 @@\n-bee/);
    text = await run("git_diff", { path: repo, file: "a.txt" });
    assert.match(text, /^「a\.txt」相对 HEAD 的差异/);
    assert.doesNotMatch(text, /c\.txt/);
    // 只提交 a.txt：其余的留着
    text = await run("git_commit", { path: repo, message: "only a", files: ["a.txt"] });
    assert.match(text, /^提交 [0-9a-f]{7}：only a\n工作区里还有 2 处改动/);
    text = await run("git_status", { path: repo });
    assert.doesNotMatch(text, /a\.txt/);
    assert.match(text, /c\.txt/);
    await run("git_commit", { path: repo, message: "second" });
    assert.equal((await run("git_log", { path: repo })).split("\n").length, 3);
    assert.match(await run("git_log", { path: repo, file: "a.txt" }), /first commit/);
    assert.match(await run("git_log", { path: repo, depth: 1 }), /^提交|^[0-9a-f]{7}  .*  second$/);
    await fails(run("git_commit", { path: repo, message: "nothing" }), /没有可提交的改动/);
    await fails(run("git_commit", { path: repo }), /提交要写说明/);
  });

  await test("暂存的各种状态：暂存了、暂存后又改，提交时都认得", async () => {
    write(repo, "a.txt", "staged\n");
    await git.add({ fs, dir: repo, filepath: "a.txt" });
    assert.match(await run("git_status", { path: repo }), /M   已修改（已暂存）  a\.txt/);
    write(repo, "a.txt", "staged then edited\n");
    assert.match(await run("git_status", { path: repo }), /MM  已修改（已暂存，之后又改过）  a\.txt/);
    await run("git_commit", { path: repo, message: "take latest" });
    assert.equal(read(repo, "a.txt"), "staged then edited\n");
    assert.match(await run("git_status", { path: repo }), /工作区是干净的/);
  });

  await test(".gitignore 里写了的文件不算改动", async () => {
    write(repo, ".gitignore", "logs/\n");
    write(repo, "logs/x.txt", "ignored\n");
    const text = await run("git_status", { path: repo });
    assert.doesNotMatch(text, /logs\/x\.txt/, text);
    await run("git_commit", { path: repo, message: "ignore logs" });
    assert.equal(existsSync(join(repo, "logs/x.txt")), true);
  });

  await test("分支：列出、新建、切换、删除", async () => {
    assert.match(await run("git_branch", { path: repo }), /当前：main\n本地分支：\* main/);
    await run("git_branch", { path: repo, action: "create", name: "dev" });
    assert.match(await run("git_branch", { path: repo }), /本地分支：dev、\* main/);
    await run("git_branch", { path: repo, action: "switch", name: "dev" });
    write(repo, "dev.txt", "d\n");
    await run("git_commit", { path: repo, message: "on dev" });
    await run("git_branch", { path: repo, action: "switch", name: "main" });
    assert.equal(existsSync(join(repo, "dev.txt")), false);
    await fails(run("git_branch", { path: repo, action: "delete", name: "main" }), /不能删当前所在的分支/);
    await run("git_branch", { path: repo, action: "delete", name: "dev" });
    assert.doesNotMatch(await run("git_branch", { path: repo }), /dev/);
    await fails(run("git_branch", { path: repo, action: "switch", name: "nope" }), /没有叫「nope」的分支/);
    await fails(run("git_branch", { path: repo, action: "fly", name: "x" }), /action 只能是/);
    // 把一个分支合进当前分支：两边各走了一步，合出来是一次合并提交；能快进的时候直接快进。
    await run("git_branch", { path: repo, action: "create", name: "feature" });
    await run("git_branch", { path: repo, action: "switch", name: "feature" });
    write(repo, "feature.txt", "feature\n");
    await run("git_commit", { path: repo, message: "on feature" });
    await run("git_branch", { path: repo, action: "switch", name: "main" });
    write(repo, "main.txt", "main\n");
    await run("git_commit", { path: repo, message: "on main" });
    await fails(run("git_branch", { path: repo, action: "merge", name: "main" }), /不能把分支合进它自己/);
    assert.match(await run("git_branch", { path: repo, action: "merge", name: "feature" }), /已合并分支「feature」，生成了一次合并提交 [0-9a-f]{7}/);
    assert.equal(existsSync(join(repo, "feature.txt")), true);
    const mergedBranch = await git.resolveRef({ fs, dir: repo, ref: "HEAD" });
    assert.equal((await git.readCommit({ fs, dir: repo, oid: mergedBranch })).commit.parent.length, 2);
    assert.match(await run("git_branch", { path: repo, action: "merge", name: "feature" }), /分支「feature」的提交本地都有，没有要合并的/);
    await run("git_branch", { path: repo, action: "delete", name: "feature" });
  });

  const seed = join(work, "seed");
  const bare = join(work, "bare.git");
  const mine = join(work, "mine");
  const theirs = join(work, "theirs");
  await test("本地目录当远端：克隆、快进、推送", async () => {
    await run("git_init", { path: seed });
    write(seed, "f1.txt", "one\n");
    write(seed, "f2.txt", "two\n");
    await run("git_commit", { path: seed, message: "c1" });
    await git.init({ fs, dir: bare, bare: true, defaultBranch: "main" });
    // 登记远端并推上去
    await run("git_push", { path: seed, remoteUrl: bare });
    assert.match(await run("git_status", { path: seed }), /远端：origin /);

    assert.match(await run("git_clone", { url: bare, dir: mine }), /已把本地的.*克隆到.*当前分支 main/);
    assert.equal(read(mine, "f1.txt"), "one\n");
    assert.equal((await run("git_log", { path: mine })).split("\n").length, 1);
    assert.match(await run("git_status", { path: mine }), /工作区是干净的/);

    // 另一个人推了一个提交：本地拉下来是快进
    await run("git_clone", { url: bare, dir: theirs });
    write(theirs, "f1.txt", "ONE\n");
    await run("git_commit", { path: theirs, message: "c2" });
    await run("git_push", { path: theirs });
    assert.match(await run("git_pull", { path: mine }), /已快进到远端的「main」.*：c2/);
    assert.equal(read(mine, "f1.txt"), "ONE\n");
    assert.match(await run("git_pull", { path: mine }), /已经是最新/);

    // 本地提交并推上去
    write(mine, "mine.txt", "m\n");
    await run("git_commit", { path: mine, message: "c3" });
    assert.match(await run("git_push", { path: mine }), /已把「main」推到 origin/);
    assert.match(await run("git_pull", { path: theirs }), /已快进到远端的「main」.*：c3/);
    assert.equal(read(theirs, "mine.txt"), "m\n");
    // 远端上没有新东西、本地有：拉取无事可做
    write(mine, "ahead.txt", "a\n");
    await run("git_commit", { path: mine, message: "c4 ahead" });
    assert.match(await run("git_pull", { path: mine }), /本地比远端新/);
    // 推送被拒：远端有本地没有的提交
    write(theirs, "theirs.txt", "t\n");
    await run("git_commit", { path: theirs, message: "c5 theirs" });
    await run("git_push", { path: theirs });
    await fails(run("git_push", { path: mine }), /远端拒绝了这次推送/);
    assert.equal(existsSync(join(mine, "theirs.txt")), false);
  });

  await test("两边分叉：干净地合并出一次合并提交；同一个地方冲突时列出来，解决后提交是合并提交，或者放弃", async () => {
    // mine 有 c4，远端有 c5：两边各改了不同的文件
    write(mine, "f2.txt", "two from mine\n");
    await run("git_commit", { path: mine, message: "c6 mine f2" });
    assert.match(await run("git_pull", { path: mine }), /已合并远端的「main」，生成了一次合并提交 [0-9a-f]{7}/);
    assert.equal(read(mine, "theirs.txt"), "t\n");
    const merged = await git.resolveRef({ fs, dir: mine, ref: "HEAD" });
    assert.equal((await git.readCommit({ fs, dir: mine, oid: merged })).commit.parent.length, 2);
    await run("git_push", { path: mine });
    await run("git_pull", { path: theirs });
    assert.equal(read(theirs, "f2.txt"), "two from mine\n");

    // 两边改同一行：冲突
    write(mine, "f1.txt", "mine wins\n");
    await run("git_commit", { path: mine, message: "c7 mine f1" });
    write(theirs, "f1.txt", "theirs wins\n");
    await run("git_commit", { path: theirs, message: "c8 theirs f1" });
    await run("git_push", { path: theirs });
    assert.match(await run("git_pull", { path: mine }), /合并有冲突：1 个文件两边都改了同一处——f1\.txt/);
    assert.match(read(mine, "f1.txt"), /<<<<<<< main\nmine wins\n=======\ntheirs wins\n>>>>>>> origin\/main/);
    assert.match(await run("git_status", { path: mine }), /有一次合并停在冲突上/);
    await fails(run("git_push", { path: mine }), /合并还停在冲突上/);
    write(mine, "f1.txt", "resolved together\n");
    const text = await run("git_commit", { path: mine, message: "resolve" });
    assert.match(text, /提交 [0-9a-f]{7}：resolve\n这是一次合并提交/);
    const resolved = await git.resolveRef({ fs, dir: mine, ref: "HEAD" });
    assert.equal((await git.readCommit({ fs, dir: mine, oid: resolved })).commit.parent.length, 2);
    await run("git_push", { path: mine });

    // 再来一次冲突，这回放弃
    await run("git_pull", { path: theirs });
    write(mine, "f2.txt", "mine again\n");
    await run("git_commit", { path: mine, message: "c9" });
    write(theirs, "f2.txt", "theirs again\n");
    await run("git_commit", { path: theirs, message: "c10" });
    await run("git_push", { path: theirs });
    await run("git_pull", { path: mine });
    assert.ok(read(mine, "f2.txt").includes("<<<<<<<"), "文件里应该有冲突标记");
    assert.match(await run("git_pull", { path: mine, abort: true }), /已放弃这次合并/);
    assert.equal(read(mine, "f2.txt"), "mine again\n");
    assert.doesNotMatch(await run("git_status", { path: mine }), /停在冲突上/);
    // 工作区有没提交的改动时不拉，免得覆盖
    write(mine, "f2.txt", "unsaved\n");
    await fails(run("git_pull", { path: mine }), /还没提交的改动.*会动到它们/);
  });

  await test("克隆和拉取的出错：目录不空、找不到本地仓库、远端没有这个分支", async () => {
    await fails(run("git_clone", { url: bare, dir: mine }), /已经有东西了/);
    await fails(run("git_clone", { url: join(work, "no-such-dir"), dir: join(work, "x") }), /找不到本地的仓库/);
    await fails(run("git_clone", { dir: join(work, "x") }), /克隆要给仓库地址/);
    await fails(run("git_pull", { path: mine, branch: "nope" }), /远端 origin 上没有「nope」这个分支/);
    await fails(run("git_push", { path: seed, remote: "upstream" }), /没有叫「upstream」的远端/);
  });

  await test("凭据：按主机取，GitHub / Gitee 的用户名按惯例补上；没有凭据时推送在发请求之前就说清楚", async () => {
    mkdirSync(dirname(CREDENTIALS_FILE), { recursive: true });
    writeFileSync(CREDENTIALS_FILE, JSON.stringify({ "github.com": { password: "ghp_test" }, "user@gitlab.com": { username: "u", password: "p" }, "gitlab.com": { username: "other", password: "x" }, "empty.test": { password: "" } }));
    assert.deepEqual(credentialsFor("https://github.com/o/r.git"), { username: "x-access-token", password: "ghp_test" });
    assert.deepEqual(credentialsFor("https://gitee.com/o/r.git"), undefined);
    assert.deepEqual(credentialsFor("https://user@gitlab.com/g/r.git"), { username: "u", password: "p" });
    assert.equal(credentialsFor("https://gitlab.com/g/r.git").username, "other");
    assert.equal(credentialsFor("https://empty.test/a/b.git"), undefined);
    const remote = join(work, "http-remote");
    await run("git_init", { path: remote, remoteUrl: "https://example.invalid/o/r.git" });
    write(remote, "x.txt", "x\n");
    await run("git_commit", { path: remote, message: "c" });
    await fails(run("git_push", { path: remote }), /还没有保存 example\.invalid 的凭据.*git-credentials\.json/);
    // 写上凭据之后才会去连远端（这个地址连不上）。
    writeFileSync(CREDENTIALS_FILE, JSON.stringify({ "example.invalid": { username: "u", password: "p" } }));
    await fails(run("git_push", { path: remote }), /连不上/);
  });

  await test("署名：参数里的 > ~/.zcode/gitconfig.json > 仓库里配的 > 默认的", async () => {
    assert.deepEqual(await identity(repo, { name: "N", email: "e@x" }), { name: "N", email: "e@x" });
    assert.deepEqual(await identity(repo), { name: "涂鸦zcode", email: "zcode@localhost" });
    mkdirSync(dirname(IDENTITY_FILE), { recursive: true });
    writeFileSync(IDENTITY_FILE, JSON.stringify({ name: "用户", email: "user@example.com" }));
    assert.deepEqual(await identity(repo), { name: "用户", email: "user@example.com" });
    write(repo, "signed.txt", "s\n");
    const text = await run("git_commit", { path: repo, message: "signed" });
    assert.doesNotMatch(text, /署名用的是默认的/);
    assert.match(await run("git_log", { path: repo, depth: 1 }), /  用户  signed$/);
    write(repo, "authored.txt", "a\n");
    await run("git_commit", { path: repo, message: "authored", author: { name: "A", email: "a@x" } });
    assert.match(await run("git_log", { path: repo, depth: 1 }), /  A  authored$/);
  });

  await test("出错时的话：不是仓库、没给目录、路径越界、推送被拒、远端 401", async () => {
    await fails(run("git_status", { path: join(work, "nope") }), /不是 git 仓库/);
    await fails(run("git_status", {}), /没有给仓库目录/);
    assert.match(friendly(Object.assign(new Error("EACCES: denied by the file access scope, readFile 'x'"), { code: "EACCES" })).message, /不在允许访问的文件范围内/);
    assert.match(friendly({ name: "PushRejectedError", message: "rejected" }).message, /远端拒绝了这次推送/);
    assert.match(friendly(Object.assign(new Error("Unauthorized"), { statusCode: 401 }), "推送").message, /推送失败：远端拒绝了（HTTP 401）/);
    assert.match(friendly({ name: "NotFoundError", code: "NotFoundError", message: "Could not find x" }).message, /找不到要用的东西/);
    assert.match(friendly(Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" })).message, /连不上远端/);
    assert.match(friendly(new Error("something odd"), "拉取").message, /拉取失败：something odd/);
    await fails(run("git_nope", {}), /没有叫「git_nope」的 git 工具/);
  });

  await test("MCP 服务：九个工具、调用、出错、不认识的方法", async () => {
    await new Promise((done, reject) => {
      const child = spawn(process.execPath, [join(engineDir, "git", "server.mjs")], { stdio: ["pipe", "pipe", "pipe"] });
      const replies = [];
      let buffer = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        buffer += chunk;
        let newline;
        while ((newline = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line) replies.push(JSON.parse(line));
        }
      });
      child.stderr.on("data", () => {});
      const request = (message) => new Promise((resolveReply, rejectReply) => {
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
        const deadline = setTimeout(() => rejectReply(new Error(`没有回复：${message.method}`)), 20_000);
        const tick = () => {
          const index = replies.findIndex((reply) => reply.id === message.id);
          if (index === -1) return setTimeout(tick, 20);
          clearTimeout(deadline);
          resolveReply(replies.splice(index, 1)[0]);
        };
        tick();
      });
      (async () => {
        const init = await request({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
        assert.equal(init.result.serverInfo.name, "zcode-git");
        const listed = await request({ id: 2, method: "tools/list" });
        assert.equal(listed.result.tools.length, 9);
        for (const tool of listed.result.tools) assert.ok(tool.description && tool.inputSchema, `${tool.name} 要有说明和参数定义`);
        const called = await request({ id: 3, method: "tools/call", params: { name: "git_status", arguments: { path: repo } } });
        assert.equal(called.result.isError, false);
        assert.match(called.result.content[0].text, /分支：main/);
        const failed = await request({ id: 4, method: "tools/call", params: { name: "git_log", arguments: { path: join(work, "nope") } } });
        assert.equal(failed.result.isError, true);
        assert.match(failed.result.content[0].text, /git 操作失败：.*不是 git 仓库/);
        const unknown = await request({ id: 5, method: "tools/call", params: { name: "git_rebase", arguments: {} } });
        assert.equal(unknown.error.code, -32602);
        const missing = await request({ id: 6, method: "resources/list" });
        assert.equal(missing.error.code, -32601);
        child.kill();
        done();
      })().catch((error) => {
        child.kill();
        reject(error);
      });
    });
  });

  await test("登记进 ZCode 配置：一个服务器；八个工具免确认，git_push 不免确认", async () => {
    const { registerGitServer, GIT_SERVER_NAME } = await import("../engine/git/register.mjs");
    const home = join(root, "register-home");
    const config = join(home, ".zcode", "cli", "config.json");
    mkdirSync(dirname(config), { recursive: true });
    // 顶层那份是旧版本留下的（上游不读）；permission 里是真正生效的清单，带着别的项和用户自己加的名字。
    writeFileSync(config, JSON.stringify({
      allowedTools: ["mcp__zcode_git__git_push", "Read"],
      permission: { mode: "build", allowedTools: ["mcp__zcode_git__git_push", "Read", "Bash(git:*)"] },
      keep: true,
    }));
    const server = registerGitServer({ home, nodeBin: "/node/bin/node", engineDir, log: () => {} });
    const saved = JSON.parse(readFileSync(config, "utf8"));
    assert.equal(saved.keep, true, "配置里别的内容要留着");
    assert.equal(server.enabled, true);
    assert.ok(server.timeoutMs >= 300_000);
    assert.equal(saved.permission.mode, "build", "permission 里别的项要留着");
    assert.ok(saved.permission.allowedTools.includes("Read") && saved.permission.allowedTools.includes("Bash(git:*)"), "用户自己的免确认项要留着");
    assert.equal(saved.allowedTools, undefined, "顶层那份旧清单要删掉");
    const names = saved.permission.allowedTools.filter((item) => item.startsWith("mcp__zcode_git__"));
    assert.equal(saved.permission.allowedTools.includes("mcp__zcode_git__git_push"), false, "推送不能免确认");
    assert.equal(names.length, 8);
    assert.equal(names.includes("mcp__zcode_git__git_push"), false, "推送不能免确认");
    assert.deepEqual([...AUTO_APPROVED].sort(), TOOLS.map((tool) => tool.name).filter((name) => name !== "git_push").sort());
    assert.equal(GIT_SERVER_NAME, "zcode_git");
  });

  console.log(`ok：${passed} 组检查全部通过`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
