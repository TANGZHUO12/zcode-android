#!/usr/bin/env node
// 验证上游 git 快照的退路（engine/patches/0002-git-snapshot-isomorphic-git.patch，对应上游
// adapters/src/context/isogit-fallback.ts）：没有 git 程序的机器上，用随引擎带的 isomorphic-git 回答那几条只读命令，
// 输出的格式和 git 命令行一模一样（上游就是照这个格式解析的）。
//
//   node tools/test-git-snapshot.mjs
//
// 用上游自带的 tsx 直接跑 TypeScript（不需要先构建 agent）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const projectRoot = resolve(import.meta.dirname, "..");
const upstream = join(projectRoot, "upstream", "ZCode");
const modulePath = join(upstream, "apps", "zcode-cli", "packages", "adapters", "src", "context", "isogit-fallback.ts");
const bundlePath = join(projectRoot, "engine", "vendor", "isomorphic-git", "isomorphic-git.bundle.mjs");

const script = `
import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runIsogit } from ${JSON.stringify(modulePath)};
import { git } from ${JSON.stringify(bundlePath)};

const root = mkdtempSync(join(tmpdir(), "zcode-git-snapshot-"));
try {
  const dir = join(root, "repo");
  await git.init({ fs, dir, defaultBranch: "main" });
  const write = (name, text) => writeFileSync(join(dir, name), text);
  const author = { name: "测试", email: "t@example.com" };
  await git.setConfig({ fs, gitdir: join(dir, ".git"), path: "user.name", value: "测试" });

  // 1. 没有指明单文件、或者不是仓库：一律「没有结论」。
  assert.equal(await runIsogit(["symbolic-ref", "--short", "-q", "HEAD"], dir), undefined);
  process.env.ZCODE_GIT_BUNDLE = ${JSON.stringify(bundlePath)};
  assert.equal(await runIsogit(["symbolic-ref", "--short", "-q", "HEAD"], join(root, "not-a-repo")), undefined);

  // 2. 一次都没提交过的仓库：分支名答得上来，提交记录答不上来。
  assert.deepEqual(await runIsogit(["symbolic-ref", "--short", "-q", "HEAD"], dir), { code: 0, stdout: "main\\n", stderr: "" });
  assert.equal(await runIsogit(["--no-optional-locks", "log", "--oneline", "-n", "5"], dir), undefined);

  // 3. 提交之后：状态、提交记录、用户名都和 git 命令行的输出一样。
  write("a.txt", "one\\n");
  await git.add({ fs, dir, filepath: "a.txt" });
  const first = await git.commit({ fs, dir, message: "第一次提交\\n\\n正文不显示", author });
  write("b.txt", "two\\n");
  await git.add({ fs, dir, filepath: "b.txt" });
  const second = await git.commit({ fs, dir, message: "second commit", author });
  const status = (args) => runIsogit(["--no-optional-locks", ...args, "--ignore-submodules=dirty"], dir);
  assert.deepEqual(await status(["status", "--short"]), { code: 0, stdout: "", stderr: "" });
  write("a.txt", "ONE\\n");
  write("c.txt", "new\\n");
  rmSync(join(dir, "b.txt"));
  assert.deepEqual(await status(["status", "--short"]), { code: 0, stdout: " M a.txt\\n D b.txt\\n?? c.txt\\n", stderr: "" });
  assert.deepEqual(await runIsogit(["--no-optional-locks", "log", "--oneline", "-n", "5"], dir), {
    code: 0,
    stdout: second.slice(0, 7) + " second commit\\n" + first.slice(0, 7) + " 第一次提交\\n",
    stderr: "",
  });
  assert.deepEqual(await runIsogit(["--no-optional-locks", "log", "--oneline", "-n", "1"], dir), { code: 0, stdout: second.slice(0, 7) + " second commit\\n", stderr: "" });
  assert.deepEqual(await runIsogit(["config", "user.name"], dir), { code: 0, stdout: "测试\\n", stderr: "" });
  assert.deepEqual(await runIsogit(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], dir), { code: 1, stdout: "", stderr: "" });
  assert.deepEqual(await runIsogit(["show-ref", "--verify", "--quiet", "refs/remotes/origin/main"], dir), { code: 1, stdout: "", stderr: "" });
  await git.addRemote({ fs, dir, remote: "origin", url: "https://example.com/o/r.git" });
  await git.writeRef({ fs, gitdir: join(dir, ".git"), ref: "refs/remotes/origin/main", value: second });
  assert.deepEqual(await runIsogit(["show-ref", "--verify", "--quiet", "refs/remotes/origin/main"], dir), { code: 0, stdout: "", stderr: "" });

  // 4. 不认识的命令不当成成功。
  assert.equal(await runIsogit(["rebase", "main"], dir), undefined);
  console.log("ok");
} finally {
  rmSync(root, { recursive: true, force: true });
}
`;

const dir = mkdtempSync(join(tmpdir(), "zcode-git-snapshot-run-"));
try {
  const file = join(dir, "check.mts");
  writeFileSync(file, script);
  const result = spawnSync("pnpm", ["exec", "tsx", file], {
    cwd: upstream,
    encoding: "utf8",
    env: { ...process.env, NODE_NO_WARNINGS: "1" },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.log(result.stdout);
    console.log(result.stderr);
    process.exit(1);
  }
  assert.match(result.stdout, /ok/);
  console.log("ok：git 快照的退路（4 组检查）全部通过");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
