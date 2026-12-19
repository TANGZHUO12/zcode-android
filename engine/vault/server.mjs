// 密码箱的模型侧工具表与调用逻辑（1.7.4）。只被 agent-server.mjs（stdio MCP 服务器）import。
//
// 三个工具：
//   vault_save    存一条密码 / 凭据（name + secret 必填，其余可选）→ 只回条目 id、名字、是否覆盖同名
//   vault_list    列条目 → 只回名字 / 类别 / 账号（绝不含密码）
//   vault_delete  按名字删一条 → 只回是否删掉
//
// **没有读密码的工具**：这里没有，网关（gateway.mjs）也没有，界面进程的桥也不回密码或任何解密材料。
// 三个工具都不在免确认清单里（register.mjs 对三个全调 disallowTools）：每次调用 ZCode 先弹工具确认；
// 确认之后界面还会自己再弹一个密码箱密码输入窗，由用户输入密码箱密码。同一时刻只允许一个请求，两次至少隔 10 秒。
// 说明里还要把「密码不要复述、不要写进文件 / 记忆 / git 配置」说清楚。
import { request as httpRequest } from "node:http";
import { VAULT_LIMITS, VAULT_TOOLS } from "./protocol.mjs";

export { VAULT_TOOLS };
export const TOOL_NAMES = VAULT_TOOLS;

/** 等网关的时限：要比网关等桥的时间（120 秒）长，让网关先自己回超时。 */
export const GATEWAY_TIMEOUT_MS = 150_000;
export const GATEWAY_PATHS = Object.freeze({
  save: "/vault/save",
  list: "/vault/list",
  delete: "/vault/delete",
});

const PRIVACY_NOTE =
  "密码箱里的密码模型读不到，接口里也没有读密码的工具；不要索要、猜测或复述已存的密码。" +
  "每次调用（存 / 列 / 删）界面都会自己弹出输入窗，要用户在弹窗里输入密码箱密码；同一时刻只允许一个请求，两次请求至少隔 10 秒。" +
  `上限：名字 ${VAULT_LIMITS.nameMin}–${VAULT_LIMITS.nameMax} 字、密码不超过 ${VAULT_LIMITS.secretMax} 字、其余字段各不超过 ${VAULT_LIMITS.fieldMax} 字、条目最多 ${VAULT_LIMITS.maxEntries} 条。` +
  "响应里永远不带密码或任何解密材料；密码不要复述，不要写进文件、记忆或 git 配置。";

/** 模型看到的三个工具（说明里写清没有读、每次弹窗、节奏和上限）。 */
export function toolDefinitions() {
  return [
    {
      name: "vault_save",
      description:
        "把一条密码或凭据存进手机的密码箱。name（条目名字）和 secret（密码）必填；kind（类别，如 登录 / 银行卡 / 密钥）、" +
        "username（账号）、url（网址）、notes（备注）可选。" +
        "用户给了密码（或 API Key、令牌等）时，提议存进密码箱；存的时候把用户给的密码原样放进 secret，" +
        "不要在回答里复述，也不要写进文件、记忆或 git 配置。返回只有条目 id（entryId）、名字、是否覆盖了同名条目（overwrote）。" +
        PRIVACY_NOTE,
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: `条目名字（${VAULT_LIMITS.nameMin}–${VAULT_LIMITS.nameMax} 字）` },
          secret: { type: "string", description: `要保存的密码（不超过 ${VAULT_LIMITS.secretMax} 字）；只交给密码箱，不要在回答里复述` },
          kind: { type: "string", description: `类别（例如 登录、银行卡、密钥），不超过 ${VAULT_LIMITS.fieldMax} 字` },
          username: { type: "string", description: `账号 / 用户名，不超过 ${VAULT_LIMITS.fieldMax} 字` },
          url: { type: "string", description: `网址，不超过 ${VAULT_LIMITS.fieldMax} 字` },
          notes: { type: "string", description: `备注，不超过 ${VAULT_LIMITS.fieldMax} 字` },
        },
        required: ["name", "secret"],
      },
      _meta: { "anthropic/alwaysLoad": true },
    },
    {
      name: "vault_list",
      description:
        "列出密码箱里有哪些条目：每条只有名字（name）、类别（kind）、账号（username）。绝不返回密码或任何解密材料。" +
        "列一次也要用户在弹窗里输入密码箱密码。要看某个密码是什么，这里没有读取工具——只能请用户在弹窗里输入密码。" +
        PRIVACY_NOTE,
      inputSchema: { type: "object", properties: {} },
      _meta: { "anthropic/alwaysLoad": true },
    },
    {
      name: "vault_delete",
      description:
        "按名字（name）删除密码箱里的一条记录。要用户在弹窗里输入密码箱密码；返回是否删掉了（deleted）。" +
        PRIVACY_NOTE,
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "要删除的条目名字" },
        },
        required: ["name"],
      },
      _meta: { "anthropic/alwaysLoad": true },
    },
  ];
}

function text(value) {
  return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] };
}

function errorText(message) {
  return { content: [{ type: "text", text: message }], isError: true };
}

function connectionError() {
  return new Error("密码箱服务没就绪（引擎没有给出密码箱网关的端口或令牌）。");
}

function requestGateway({
  port,
  token,
  pathname,
  body,
  host = "127.0.0.1",
  timeoutMs = GATEWAY_TIMEOUT_MS,
  request = httpRequest,
}) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body ?? {}), "utf8");
    const req = request({
      host,
      port,
      path: pathname,
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "content-length": payload.length,
      },
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) {
          req.destroy(new Error("密码箱服务的回复太大"));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => {
        let parsed;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        } catch {
          reject(new Error(`密码箱服务的回复读不懂（HTTP ${res.statusCode}）`));
          return;
        }
        if (res.statusCode === 401) {
          reject(new Error("密码箱服务拒绝了这个请求（令牌不对）"));
          return;
        }
        if (res.statusCode !== 200) {
          reject(new Error(parsed && typeof parsed.error === "string" ? parsed.error : `密码箱服务出错（HTTP ${res.statusCode}）`));
          return;
        }
        resolve(parsed);
      });
      res.on("error", reject);
    });
    req.on("error", (error) => {
      reject(new Error(`连不上密码箱服务（引擎里的密码箱网关可能没起来）：${error && error.message ? error.message : error}`));
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`密码箱服务超过 ${Math.round(timeoutMs / 1000)} 秒没有回应`));
    });
    req.write(payload);
    req.end();
  });
}

/** 工具调用参数 → 发给网关的请求体（只带文档里列出的字段）。 */
export function gatewayBody(name, args) {
  const input = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  if (name === "vault_list") return {};
  if (name === "vault_delete") return { name: input.name };
  const body = { name: input.name, secret: input.secret };
  for (const field of ["kind", "username", "url", "notes"]) {
    if (input[field] !== undefined) body[field] = input[field];
  }
  return body;
}

/** 网关回应 → 给模型的 MCP result。只留文档里写的字段，响应永远不带密码。 */
export function formatResult(name, reply) {
  if (!reply || typeof reply !== "object") return errorText("密码箱服务的回复格式不对。");
  if (reply.ok === true) {
    const result = reply.result && typeof reply.result === "object" ? reply.result : null;
    if (!result) return errorText("密码箱服务的回复格式不对。");
    if (name === "vault_save") {
      if (typeof result.entryId !== "string" || !result.entryId || typeof result.name !== "string" || typeof result.overwrote !== "boolean") {
        return errorText("密码箱服务的回复格式不对。");
      }
      return text({ entryId: result.entryId, name: result.name, overwrote: result.overwrote });
    }
    if (name === "vault_list") {
      if (!Array.isArray(result.entries)) return errorText("密码箱服务的回复格式不对。");
      const entries = [];
      for (const entry of result.entries) {
        if (!entry || typeof entry !== "object" || typeof entry.name !== "string") return errorText("密码箱服务的回复格式不对。");
        entries.push({
          name: entry.name,
          kind: typeof entry.kind === "string" ? entry.kind : "",
          username: typeof entry.username === "string" ? entry.username : "",
        });
      }
      return text({ entries });
    }
    if (name === "vault_delete") {
      if (result.deleted !== true) return errorText("密码箱服务的回复格式不对。");
      return text({ deleted: true });
    }
    return errorText("密码箱服务的回复格式不对。");
  }
  if (reply.ok === false) {
    const code = typeof reply.error === "string" && reply.error ? reply.error : "internal";
    const message = typeof reply.message === "string" && reply.message ? reply.message : "密码箱没有完成这个操作。";
    const retry = code === "locked_out" && Number.isFinite(reply.retryAfterSeconds)
      ? `（${reply.retryAfterSeconds} 秒后再试）`
      : "";
    return errorText(`密码箱操作没有完成（${code}）：${message}${retry}`);
  }
  return errorText("密码箱服务的回复格式不对。");
}

/**
 * 处理一个 MCP 工具调用（给 agent-server.mjs 用）。返回 MCP 的 result 对象，或者 undefined（不是我们管的工具）。
 * [port] / [token] 是引擎里网关的连接信息（agent-server 从 MCP 服务器配置的 env 里拿）。
 */
export async function callTool(name, args, { port, token, host = "127.0.0.1", timeoutMs = GATEWAY_TIMEOUT_MS, request = httpRequest } = {}) {
  if (!VAULT_TOOLS.includes(name)) return undefined;
  try {
    if (!Number.isInteger(port) || port <= 0 || typeof token !== "string" || !token) throw connectionError();
    const op = name.slice("vault_".length);
    const pathname = GATEWAY_PATHS[op];
    if (!pathname) return errorText(`密码箱没有这个工具：${name}`);
    const reply = await requestGateway({
      port,
      token,
      pathname,
      body: gatewayBody(name, args),
      host,
      timeoutMs,
      request,
    });
    return formatResult(name, reply);
  } catch (error) {
    return errorText(`出错了：${error && error.message ? error.message : String(error)}`);
  }
}
