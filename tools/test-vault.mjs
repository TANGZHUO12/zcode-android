#!/usr/bin/env node
// 验证密码箱（1.7.4）：引擎里的网关、桥协议、登记和三个工具。
//
//   node tools/test-vault.mjs
//
// 守住这些事：
//   1. 网关只有 POST /vault/save、/vault/list、/vault/delete 三个端点，没有读密码的端点，也没有读密码的工具；
//   2. 令牌校验（缺失 / 不对 401，对的放行）；每个请求都连抽象套接字 zcode_vault（默认目标 "\0zcode_vault"）；
//   3. 桥的请求 / 回应解析、收窄（列表绝不含密码或多余字段）；
//   4. 连不上桥 / 超时 / 回复格式不对时如实报错（ok:false），绝不伪造成功，也不把密码带进回应和报错；
//   5. 登记进 ~/.zcode/cli/config.json：zcode_vault、stdio 工具服务、三个工具全部 disallowTools；
//   6. 工具定义和 callTool 的返回只有该给的字段（存：id / 名字 / 是否覆盖；列：名字 / 类别 / 账号；删：是否删掉）；
//   7. agent-server.mjs 的 stdio 转发能正常 list / call。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SECRET_MASK,
  VAULT_ENDPOINTS,
  VAULT_LIMITS,
  VAULT_OPS,
  VAULT_SERVER_NAME,
  VAULT_SOCKET_NAME,
  VAULT_TOOLS,
  buildBridgeRequest,
  newRequestId,
  parseBridgeReply,
  sanitizeResult,
  validateVaultInput,
} from "../engine/vault/protocol.mjs";
import {
  createVaultGateway,
  respond,
  startVaultGateway,
  vaultSocketTarget,
} from "../engine/vault/gateway.mjs";
import { callTool, formatResult, gatewayBody, toolDefinitions } from "../engine/vault/server.mjs";
import { MCP_SERVER_TIMEOUT_MS, registerVaultServer, vaultAllToolNames } from "../engine/vault/register.mjs";
import { zcodeConfigPath } from "../engine/zcode-config.mjs";

// macOS 的 Unix 套接字路径上限约 104 字节：临时目录用 /tmp 下的短名字，别用默认的长 tmpdir。
const root = mkdtempSync("/tmp/zv-");
const agentServerPath = fileURLToPath(new URL("../engine/vault/agent-server.mjs", import.meta.url));
const TOKEN = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const tests = [];
const test = (name, body) => tests.push({ name, body });

function makeHome(name, content) {
  const home = join(root, name);
  const dir = join(home, ".zcode", "cli");
  rmSync(home, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  if (content !== undefined) writeFileSync(zcodeConfigPath(home), content);
  return home;
}

/** 一个假的界面进程桥：普通文件套接字（电脑上不能用抽象命名空间）。 */
async function startFakeBridge(handler, name) {
  const dir = join(root, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const socketPath = join(dir, "bridge.sock");
  const sockets = new Set();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    socket.setEncoding("utf8");
    let buffer = "";
    let handled = false;
    socket.on("data", (chunk) => {
      if (handled) return;
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      handled = true;
      const line = buffer.slice(0, newline).trim();
      let request;
      try {
        request = JSON.parse(line);
      } catch {
        socket.end("not-json\n");
        return;
      }
      Promise.resolve(handler(request, socket))
        .then((reply) => {
          if (reply === undefined || socket.destroyed) return;
          if (typeof reply === "string") {
            socket.end(reply.endsWith("\n") ? reply : `${reply}\n`);
          } else {
            socket.end(`${JSON.stringify(reply)}\n`);
          }
        })
        .catch(() => {});
    });
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, resolve);
  });
  return {
    socketPath,
    close: () => new Promise((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    }),
  };
}

function httpCall(port, { method = "POST", path = "/", token, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(typeof body === "string" ? body : JSON.stringify(body), "utf8");
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (payload) {
      headers["content-type"] = "application/json";
      headers["content-length"] = payload.length;
    }
    const req = httpRequest({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        let parsed;
        const text = Buffer.concat(chunks).toString("utf8");
        try { parsed = text ? JSON.parse(text) : undefined; } catch { parsed = text; }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test("工具表只有存 / 列 / 删；没有读密码的工具，说明里写清弹窗、节奏和上限", () => {
  assert.deepEqual([...VAULT_TOOLS], ["vault_save", "vault_list", "vault_delete"]);
  assert.deepEqual([...VAULT_OPS], ["save", "list", "delete"]);
  for (const name of VAULT_TOOLS) {
    assert.ok(!/read|get|secret|use/i.test(name), `工具名不该像读密码的：${name}`);
  }
  const defs = toolDefinitions();
  assert.deepEqual(defs.map((tool) => tool.name), [...VAULT_TOOLS]);
  assert.deepEqual(defs.map((tool) => tool.name), [...vaultAllToolNames().map((full) => full.split("__").pop())]);
  for (const tool of defs) {
    assert.ok(!/read|get_secret|vault_use/i.test(tool.name), tool.name);
    for (const needed of ["密码箱里的密码模型读不到", "弹窗", "10 秒", "不要复述", "文件、记忆或 git 配置", "响应里永远不带密码或任何解密材料", "500 条"]) {
      assert.ok(tool.description.includes(needed), `${tool.name} 的说明缺少「${needed}」`);
    }
    assert.equal(tool._meta?.["anthropic/alwaysLoad"], true);
  }
  const byName = Object.fromEntries(defs.map((tool) => [tool.name, tool]));
  assert.deepEqual(byName.vault_save.inputSchema.required, ["name", "secret"]);
  assert.deepEqual(Object.keys(byName.vault_save.inputSchema.properties), ["name", "secret", "kind", "username", "url", "notes"]);
  assert.deepEqual(byName.vault_list.inputSchema.properties, {});
  assert.deepEqual(byName.vault_delete.inputSchema.required, ["name"]);
  assert.ok(!Object.keys(byName).some((name) => /read|get|secret/.test(name)));
});

test("网关端点白名单：只有三个 POST，没有读端点；令牌不对 401", async () => {
  assert.deepEqual(Object.keys(VAULT_ENDPOINTS).sort(), ["/vault/delete", "/vault/list", "/vault/save"]);
  const calls = [];
  const gateway = {
    async forward(op, input) {
      calls.push({ op, input });
      if (op === "save") return { id: "x", ok: true, result: { entryId: "e1", name: input.name, overwrote: false } };
      if (op === "list") return { id: "x", ok: true, result: { entries: [] } };
      return { id: "x", ok: true, result: { deleted: true } };
    },
  };
  // 没有令牌 / 令牌不对：一律 401，连路由都不看。
  for (const path of ["/vault/save", "/vault/list", "/vault/delete", "/vault/read"]) {
    const res = await respond(gateway, TOKEN, { method: "POST", url: path, authorization: "", body: "{}" });
    assert.equal(res.status, 401, path);
    const wrong = await respond(gateway, TOKEN, { method: "POST", url: path, authorization: "Bearer nope", body: "{}" });
    assert.equal(wrong.status, 401, path);
  }
  assert.equal(calls.length, 0);

  const auth = `Bearer ${TOKEN}`;
  assert.equal((await respond(gateway, TOKEN, { method: "POST", url: "/vault/save", authorization: auth, body: JSON.stringify({ name: "a", secret: "s" }) })).status, 200);
  assert.deepEqual(calls.pop().op, "save");
  assert.equal((await respond(gateway, TOKEN, { method: "POST", url: "/vault/list", authorization: auth, body: "{}" })).status, 200);
  assert.deepEqual(calls.pop().op, "list");
  assert.equal((await respond(gateway, TOKEN, { method: "POST", url: "/vault/delete", authorization: auth, body: JSON.stringify({ name: "a" }) })).status, 200);
  assert.deepEqual(calls.pop().op, "delete");

  // 非 POST：405。
  for (const path of ["/vault/save", "/vault/list", "/vault/delete"]) {
    const res = await respond(gateway, TOKEN, { method: "GET", url: path, authorization: auth });
    assert.equal(res.status, 405, path);
  }
  // 没有读密码的端点（以及任何别的路径）：404，不触发 forward。
  for (const path of ["/vault/read", "/vault/get", "/vault/secret", "/vault/use", "/vault", "/vault/list/secret", "/mcp"]) {
    const res = await respond(gateway, TOKEN, { method: "POST", url: path, authorization: auth, body: "{}" });
    assert.equal(res.status, 404, path);
  }
  assert.equal(calls.length, 0);
  // 请求体不是 JSON 对象：invalid，不转给桥。
  const bad = await respond(gateway, TOKEN, { method: "POST", url: "/vault/save", authorization: auth, body: "[]" });
  assert.equal(bad.status, 200);
  assert.equal(bad.body.ok, false);
  assert.equal(bad.body.error, "invalid");
  assert.equal(calls.length, 0);
});

test("桥协议：请求 id / 字段 / 必填；回应解析与收窄（列表绝不含密码）", () => {
  assert.match(newRequestId(), /^[0-9a-f]{32}$/);
  assert.notEqual(newRequestId(), newRequestId());
  assert.equal(vaultSocketTarget(), `\0${VAULT_SOCKET_NAME}`);
  assert.equal(vaultSocketTarget(), "\0zcode_vault");
  assert.equal(vaultSocketTarget({ abstract: false, socketName: "/tmp/x" }), "/tmp/x");

  const built = buildBridgeRequest("save", {
    name: "github", secret: "hunter2", kind: "login", username: "me", url: "https://x", notes: "n", extra: "drop-me",
  }, "0123456789abcdef0123456789abcdef");
  assert.equal(built.ok, true);
  assert.deepEqual(built.request, {
    id: "0123456789abcdef0123456789abcdef", op: "save", name: "github", secret: "hunter2",
    kind: "login", username: "me", url: "https://x", notes: "n",
  });
  assert.equal("extra" in built.request, false);
  assert.deepEqual(buildBridgeRequest("list", { name: "ignored", secret: "ignored" }).request.op, "list");
  assert.deepEqual(Object.keys(buildBridgeRequest("list", {}).request).sort(), ["id", "op"]);
  assert.deepEqual(buildBridgeRequest("delete", { name: "github" }).request.op, "delete");
  assert.deepEqual(Object.keys(buildBridgeRequest("delete", { name: "github" }).request).sort(), ["id", "name", "op"]);
  assert.equal(validateVaultInput("save", { name: "a" }).ok, false);
  assert.equal(validateVaultInput("save", { secret: "s" }).ok, false);
  assert.equal(validateVaultInput("save", { name: "a", secret: "s", kind: 7 }).ok, false);
  assert.equal(validateVaultInput("delete", {}).ok, false);
  assert.equal(validateVaultInput("read", { name: "a" }).ok, false);

  const saved = parseBridgeReply(JSON.stringify({
    id: "0123456789abcdef0123456789abcdef", ok: true,
    result: { entryId: "e1", name: "github", overwrote: true, secret: "hunter2", token: "no" },
  }), { id: "0123456789abcdef0123456789abcdef", op: "save" });
  assert.deepEqual(saved, { id: "0123456789abcdef0123456789abcdef", ok: true, result: { entryId: "e1", name: "github", overwrote: true } });
  assert.ok(!JSON.stringify(saved).includes("hunter2"));

  const listed = parseBridgeReply(JSON.stringify({
    id: "0123456789abcdef0123456789abcdef", ok: true,
    result: { entries: [{ entryId: "e1", name: "github", kind: "login", username: "me", secret: "hunter2", password: "p", key: "k" }] },
  }), { id: "0123456789abcdef0123456789abcdef", op: "list" });
  assert.deepEqual(listed.result.entries, [{ entryId: "e1", name: "github", kind: "login", username: "me" }]);
  assert.ok(!JSON.stringify(listed).includes("hunter2"));

  assert.deepEqual(
    parseBridgeReply(JSON.stringify({ id: "0123456789abcdef0123456789abcdef", ok: true, result: { deleted: true, secret: "x" } }), { id: "0123456789abcdef0123456789abcdef", op: "delete" }),
    { id: "0123456789abcdef0123456789abcdef", ok: true, result: { deleted: true } },
  );

  const failed = parseBridgeReply(JSON.stringify({
    id: "id", ok: false, error: "locked_out", message: "输错太多次，先等一会儿", retryAfterSeconds: 30, extra: "x",
  }), { id: "id", op: "list" });
  assert.deepEqual(failed, { id: "id", ok: false, error: "locked_out", message: "输错太多次，先等一会儿", retryAfterSeconds: 30 });
  const cancelled = parseBridgeReply(JSON.stringify({ id: "id", ok: false, error: "user_cancelled", message: "用户取消了" }), { id: "id", op: "save" });
  assert.equal(cancelled.error, "user_cancelled");

  // 协议不对：都抛 VaultProtocolError，且报错里不带原始回应里的密码。
  const badReplies = [
    ["not json secret=hunter2", {}],
    [JSON.stringify({ id: "wrong", ok: true, result: { deleted: true } }), { id: "id", op: "delete" }],
    [JSON.stringify({ id: "id", ok: "yes" }), { id: "id", op: "delete" }],
    [JSON.stringify({ id: "id", ok: true, result: null }), { id: "id", op: "list" }],
    [JSON.stringify({ id: "id", ok: true, result: { deleted: false } }), { id: "id", op: "delete" }],
    [JSON.stringify({ id: "id", ok: true, result: { entryId: "e1", name: "a" } }), { id: "id", op: "save" }],
    [JSON.stringify({ id: "id", ok: false, error: "nope", message: "x" }), { id: "id", op: "list" }],
    [JSON.stringify({ id: "id", ok: false, error: "locked_out", message: "x" }), { id: "id", op: "list" }],
    [JSON.stringify({ id: "id", ok: false, error: "internal", message: "" }), { id: "id", op: "list" }],
    [JSON.stringify({ id: "id", ok: true, result: { entries: "nope" } }), { id: "id", op: "list" }],
  ];
  for (const [line, opts] of badReplies) {
    assert.throws(() => parseBridgeReply(line, opts), (error) => {
      const text = String(error && error.message);
      assert.ok(!text.includes("hunter2"), `报错里泄漏了密码：${text}`);
      return true;
    });
  }
  assert.throws(() => sanitizeResult("list", { entries: Array.from({ length: VAULT_LIMITS.maxEntries + 1 }, (_, i) => ({ entryId: `e${i}`, name: `n${i}` })) }), /超过上限/);
  assert.equal(VAULT_LIMITS.nameMax, 64);
  assert.equal(VAULT_LIMITS.secretMax, 4096);
  assert.equal(VAULT_LIMITS.fieldMax, 256);
  assert.equal(VAULT_LIMITS.maxEntries, 500);
  assert.equal(VAULT_LIMITS.minIntervalMs, 10_000);
  assert.equal(SECRET_MASK, "••••••");
});

test("网关起在回环随机端口 + 随机 256 位令牌；HTTP 层能转发、校验令牌和路径", async () => {
  let captured;
  const bridge = await startFakeBridge((request) => {
    captured = request;
    return {
      id: request.id, ok: true,
      result: { entryId: "e1", name: request.name, overwrote: false, secret: request.secret },
    };
  }, "live-bridge");
  let service;
  try {
    service = await startVaultGateway({ abstract: false, socketName: bridge.socketPath, timeoutMs: 2000 });
    assert.ok(Number.isInteger(service.port) && service.port > 0);
    assert.match(service.token, /^[0-9a-f]{64}$/);
    const noAuth = await httpCall(service.port, { path: "/vault/save", body: { name: "a", secret: "b" } });
    assert.equal(noAuth.status, 401);
    const notFound = await httpCall(service.port, { path: "/vault/read", token: service.token, body: {} });
    assert.equal(notFound.status, 404);
    const saved = await httpCall(service.port, { path: "/vault/save", token: service.token, body: { name: "github", secret: "hunter2", kind: "login", extra: "no" } });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body, { id: captured.id, ok: true, result: { entryId: "e1", name: "github", overwrote: false } });
    assert.equal(saved.body.result.secret, undefined);
    assert.ok(!JSON.stringify(saved.body).includes("hunter2"));
    assert.match(captured.id, /^[0-9a-f]{32}$/);
    assert.deepEqual(captured, { id: captured.id, op: "save", name: "github", secret: "hunter2", kind: "login" });
  } finally {
    if (service) await service.close();
    await bridge.close();
  }
});

test("连不上桥 / 超时 / 回复格式不对：如实报错 ok:false，不伪造成功，不泄漏密码", async () => {
  const missingGateway = createVaultGateway({ abstract: false, socketName: join(root, "no-such.sock"), timeoutMs: 1000 });
  const missing = await respond(missingGateway, TOKEN, {
    method: "POST", url: "/vault/save", authorization: `Bearer ${TOKEN}`,
    body: JSON.stringify({ name: "github", secret: "hunter2" }),
  });
  assert.equal(missing.status, 200);
  assert.equal(missing.body.ok, false);
  assert.equal(missing.body.error, "internal");
  assert.match(missing.body.message, /连不上密码箱界面/);
  assert.ok(!JSON.stringify(missing.body).includes("hunter2"));

  // 桥收了请求但不回（模拟界面卡住 / 用户一直没输入）：超时如实报。
  const silent = await startFakeBridge(() => undefined, "silent-bridge");
  try {
    const gateway = createVaultGateway({ abstract: false, socketName: silent.socketPath, timeoutMs: 120 });
    const timedOut = await respond(gateway, TOKEN, {
      method: "POST", url: "/vault/list", authorization: `Bearer ${TOKEN}`, body: "{}",
    });
    assert.equal(timedOut.body.ok, false);
    assert.equal(timedOut.body.error, "internal");
    assert.match(timedOut.body.message, /没有回应|没有回复/);
  } finally {
    await silent.close();
  }

  // 协议不对（不是 JSON / id 对不上 / 带密码的错误行）：报格式不对，绝不把原文当成功。
  for (const reply of ["not-json secret=hunter2", JSON.stringify({ id: "wrong", ok: true, result: { deleted: true } })]) {
    const badBridge = await startFakeBridge(() => reply, `bad-bridge-${Math.random().toString(16).slice(2)}`);
    try {
      const gateway = createVaultGateway({ abstract: false, socketName: badBridge.socketPath, timeoutMs: 1000 });
      const res = await respond(gateway, TOKEN, {
        method: "POST", url: "/vault/delete", authorization: `Bearer ${TOKEN}`, body: JSON.stringify({ name: "a" }),
      });
      assert.equal(res.body.ok, false);
      assert.equal(res.body.error, "internal");
      assert.match(res.body.message, /回复格式不对/);
      assert.ok(!JSON.stringify(res.body).includes("hunter2"));
    } finally {
      await badBridge.close();
    }
  }
});

test("登记：写 zcode_vault 的 stdio 配置，三个工具全部 disallowTools；配置坏了不动原文件", async () => {
  const before = {
    keep: true,
    auth: { token: "keep-me" },
    mcp: { servers: { zcode_documents: { enabled: true }, zcode_vault: { command: "old" } } },
    permission: {
      mode: "build",
      allowedTools: ["Read", ...vaultAllToolNames()],
    },
  };
  const home = await makeHome("register-ok", JSON.stringify(before, null, 2));
  const logs = [];
  const registered = registerVaultServer({
    home, nodeBin: "/x/node", engineDir: "/engine", port: 43210, token: TOKEN, log: (line) => logs.push(line),
  });
  assert.deepEqual(registered, {
    command: "/x/node",
    args: ["/engine/vault/agent-server.mjs"],
    env: { ZCODE_VAULT_GATEWAY_PORT: "43210", ZCODE_VAULT_GATEWAY_TOKEN: TOKEN },
    enabled: true,
    timeoutMs: MCP_SERVER_TIMEOUT_MS,
  });
  const config = JSON.parse(readFileSync(zcodeConfigPath(home), "utf8"));
  assert.equal(config.mcp.servers[VAULT_SERVER_NAME].command, "/x/node");
  assert.deepEqual(config.mcp.servers.zcode_documents, { enabled: true });
  assert.deepEqual(config.auth, before.auth);
  assert.equal(config.keep, true);
  assert.deepEqual(config.permission.allowedTools, ["Read"], "三个密码箱工具都必须禁止免确认");
  assert.ok(logs.some((line) => line.includes("vault tools registered")));

  const brokenHome = await makeHome("register-broken", '{"auth":{"token":"sk-secret"},"mcp":');
  const brokenBefore = readFileSync(zcodeConfigPath(brokenHome));
  const brokenLogs = [];
  assert.equal(registerVaultServer({
    home: brokenHome, nodeBin: "/x/node", engineDir: "/engine", port: 43210, token: TOKEN, log: (line) => brokenLogs.push(line),
  }), undefined);
  assert.ok(readFileSync(zcodeConfigPath(brokenHome)).equals(brokenBefore), "配置坏了原文件一个字节都不能动");
  assert.ok(brokenLogs.some((line) => line.includes("left untouched")));
  assert.ok(!brokenLogs.join("\n").includes("sk-secret"));

  const noServiceHome = await makeHome("register-noservice", JSON.stringify({ mcp: { servers: { zcode_vault: { enabled: true } } } }));
  assert.equal(registerVaultServer({ home: noServiceHome, nodeBin: "", engineDir: "/engine", port: 0, token: "", log: () => {} }), undefined);
  assert.equal(JSON.parse(readFileSync(zcodeConfigPath(noServiceHome), "utf8")).mcp.servers.zcode_vault, undefined);
});

test("callTool：存 / 列 / 删只回该回的字段，密码不回到模型；出错如实 isError", async () => {
  const seen = [];
  const bridge = await startFakeBridge((request) => {
    seen.push(request);
    if (request.op === "save") return { id: request.id, ok: true, result: { entryId: "e1", name: request.name, overwrote: false, secret: request.secret } };
    if (request.op === "list") return { id: request.id, ok: true, result: { entries: [{ entryId: "e1", name: "github", kind: "login", username: "me", secret: "hunter2" }] } };
    if (request.name === "cancel") return { id: request.id, ok: false, error: "user_cancelled", message: "用户取消了密码箱输入" };
    if (request.name === "locked") return { id: request.id, ok: false, error: "locked_out", message: "密码输错太多次", retryAfterSeconds: 60 };
    return { id: request.id, ok: true, result: { deleted: true } };
  }, "call-bridge");
  let service;
  try {
    service = await startVaultGateway({ abstract: false, socketName: bridge.socketPath, timeoutMs: 2000 });
    const opts = { port: service.port, token: service.token };

    const saved = await callTool("vault_save", {
      name: "github", secret: "hunter2", kind: "login", username: "me", url: "https://x", notes: "n", extra: "model-extra",
    }, opts);
    assert.equal(saved.isError, undefined);
    const savedBody = JSON.parse(saved.content[0].text);
    assert.deepEqual(savedBody, { entryId: "e1", name: "github", overwrote: false });
    assert.ok(!saved.content[0].text.includes("hunter2"));
    const saveRequest = seen.pop();
    assert.match(saveRequest.id, /^[0-9a-f]{32}$/);
    assert.deepEqual(saveRequest, {
      id: saveRequest.id, op: "save", name: "github", secret: "hunter2", kind: "login", username: "me", url: "https://x", notes: "n",
    });
    assert.equal("extra" in saveRequest, false);
    const listed = await callTool("vault_list", {}, opts);
    assert.equal(listed.isError, undefined);
    const listedBody = JSON.parse(listed.content[0].text);
    assert.deepEqual(listedBody, { entries: [{ name: "github", kind: "login", username: "me" }] });
    assert.ok(!listed.content[0].text.includes("hunter2"));
    assert.deepEqual(Object.keys(seen[seen.length - 1]).sort(), ["id", "op"]);
    assert.equal(seen[seen.length - 1].op, "list");

    const deleted = await callTool("vault_delete", { name: "github" }, opts);
    assert.equal(deleted.isError, undefined);
    assert.deepEqual(JSON.parse(deleted.content[0].text), { deleted: true });

    const cancelled = await callTool("vault_delete", { name: "cancel" }, opts);
    assert.equal(cancelled.isError, true);
    assert.match(cancelled.content[0].text, /user_cancelled/);
    assert.match(cancelled.content[0].text, /用户取消了密码箱输入/);

    const locked = await callTool("vault_delete", { name: "locked" }, opts);
    assert.equal(locked.isError, true);
    assert.match(locked.content[0].text, /locked_out/);
    assert.match(locked.content[0].text, /60 秒后再试/);

    // 没给网关连接信息 / 网关连不上：如实报错。
    const notReady = await callTool("vault_list", {}, {});
    assert.equal(notReady.isError, true);
    assert.match(notReady.content[0].text, /没就绪/);
    const down = await callTool("vault_list", {}, { port: 1, token: "t" });
    assert.equal(down.isError, true);
    assert.match(down.content[0].text, /连不上密码箱服务/);
    assert.equal(await callTool("vault_read", { name: "github" }, opts), undefined);
  } finally {
    if (service) await service.close();
    await bridge.close();
  }
});

test("server 纯逻辑：gatewayBody 只转发文档字段，formatResult 只回文档字段", () => {
  assert.deepEqual(gatewayBody("vault_save", { name: "a", secret: "s", kind: "k", extra: "x" }), { name: "a", secret: "s", kind: "k" });
  assert.deepEqual(gatewayBody("vault_list", { name: "a", secret: "s" }), {});
  assert.deepEqual(gatewayBody("vault_delete", { name: "a", extra: "x" }), { name: "a" });
  const saved = formatResult("vault_save", { ok: true, result: { entryId: "e", name: "a", overwrote: true, secret: "s" } });
  assert.deepEqual(JSON.parse(saved.content[0].text), { entryId: "e", name: "a", overwrote: true });
  const list = formatResult("vault_list", { ok: true, result: { entries: [{ entryId: "e", name: "a", kind: "k", username: "u", secret: "s" }] } });
  assert.deepEqual(JSON.parse(list.content[0].text), { entries: [{ name: "a", kind: "k", username: "u" }] });
  const fail = formatResult("vault_list", { ok: false, error: "not_enabled", message: "密码箱没开" });
  assert.equal(fail.isError, true);
  assert.match(fail.content[0].text, /not_enabled/);
  assert.match(fail.content[0].text, /密码箱没开/);
  // 成功的回复缺字段也不假装成功。
  for (const [tool, reply] of [
    ["vault_save", { ok: true, result: {} }],
    ["vault_list", { ok: true, result: { entries: "nope" } }],
    ["vault_delete", { ok: true, result: { deleted: false } }],
  ]) {
    assert.equal(formatResult(tool, reply).isError, true, tool);
  }
});

test("agent-server.mjs：stdio 里能列出三个工具（没有读）并转发调用", async () => {
  const bridge = await startFakeBridge((request) => ({
    id: request.id, ok: true, result: { entries: [{ entryId: "e1", name: "github", kind: "login", username: "me", secret: "hunter2" }] },
  }), "agent-bridge");
  let service;
  try {
    service = await startVaultGateway({ abstract: false, socketName: bridge.socketPath, timeoutMs: 2000 });
    const child = spawn(process.execPath, [agentServerPath], {
      env: { ...process.env, ZCODE_VAULT_GATEWAY_PORT: String(service.port), ZCODE_VAULT_GATEWAY_TOKEN: service.token },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { err += chunk; });
    const write = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
    const waitFor = async (predicate) => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (predicate(out)) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`等不到 agent-server 的输出：${out}\nstderr: ${err}`);
    };
    write({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    write({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    await waitFor((text) => text.includes('"id":2'));
    const lines = out.trim().split("\n").map((line) => JSON.parse(line));
    const init = lines.find((line) => line.id === 1);
    assert.equal(init.result.serverInfo.name, "zcode_vault");
    const list = lines.find((line) => line.id === 2);
    assert.deepEqual(list.result.tools.map((tool) => tool.name), ["vault_save", "vault_list", "vault_delete"]);
    assert.ok(!list.result.tools.some((tool) => /read|get/.test(tool.name)));

    write({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "vault_list", arguments: {} } });
    await waitFor((text) => text.includes('"id":3'));
    const after = out.trim().split("\n").map((line) => JSON.parse(line));
    const called = after.find((line) => line.id === 3);
    assert.equal(called.result.isError, undefined);
    const text = called.result.content[0].text;
    assert.deepEqual(JSON.parse(text), { entries: [{ name: "github", kind: "login", username: "me" }] });
    assert.ok(!text.includes("hunter2"));

    write({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "vault_read", arguments: { name: "github" } } });
    await waitFor((errText) => errText.includes('"id":4'));
    const last = out.trim().split("\n").map((line) => JSON.parse(line)).find((line) => line.id === 4);
    assert.equal(last.error.code, -32602);

    child.stdin.end();
    await new Promise((resolve) => {
      const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 3000);
      child.once("exit", () => { clearTimeout(timer); resolve(); });
    });
  } finally {
    if (service) await service.close();
    await bridge.close();
  }
});

let passed = 0;
try {
  for (const { name, body } of tests) {
    try {
      let timer;
      await Promise.race([
        body(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("这一组 15 秒没有跑完（卡住了？）")), 15_000);
        }),
      ]).finally(() => clearTimeout(timer));
      passed += 1;
    } catch (error) {
      console.error(`失败：${name}\n${error && error.stack ? error.stack : error}`);
      rmSync(root, { recursive: true, force: true });
      process.exit(1);
    }
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log(`ok：${passed} 组检查全部通过`);
