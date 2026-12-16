// 本机私钥的「保险箱」：引擎里的 Node 和同一个进程里的系统密钥库之间的通道。
// 密钥库那一头是 Kotlin（android/app/src/main/java/com/tangzhuo/zcode/engine/AdbwKeyVault.kt）。
//
// 为什么要它：无线调试的本机私钥落盘前，要用安卓密钥库里的那把 AES 钥匙加密（那把钥匙在手机的硬件里，取不出来），
// 而密钥库只有 Java 那一侧调得到。两边在同一个进程（:engine）里，所以走一个本机套接字：
//   - Kotlin 那头每来一个连接先看来连的进程号，不是本进程的一律不理（模型起的进程连上来什么也拿不到）；
//   - 这头只发两种请求：wrap（加密一段字节）、unwrap（解密一段字节）。
// 私钥的明文只出现在这一个进程的内存里；盘上只有加密后的字节。
//
// 一行一个 JSON：
//   请求  {"op":"wrap","data":"<base64>"}      回应 {"ok":true,"data":"<base64>"}
//   请求  {"op":"unwrap","data":"<base64>"}    出错时 {"ok":false,"error":"…"}
//
// 有没有这条通道由环境变量 ZCODE_ADBW_KEYVAULT 给出（通道的名字，EngineService 在启动 Node 之前设好）。
// App 里一定有；没有的话（电脑上跑测试、直接起 stdio 服务）私钥照旧明文存，见 state.mjs。
//
// 通道是「抽象命名空间」里的本机套接字（安卓的 LocalServerSocket 就是这么建的，2026-12-11 模拟器上实测：
// 给它一个文件路径，它并不会在磁盘上建文件，而是把这个路径当成名字放进抽象命名空间）。Node 连它要把名字写成
// 一个空字节打头的字符串。磁盘上没有文件，别的进程连「有这么个东西」都看不到；看到了也过不了那头的进程号检查。
//
// 这里的报错模型的工具和设置页都会看到，用 t() 取（engine/i18n）：给模型时中文，回设置页时按界面语言。

import { createConnection } from "node:net";
import { t } from "../i18n/index.mjs";

/** 一次请求最多等多久：密钥库里的运算在一秒内，给宽一点。 */
export const KEYVAULT_TIMEOUT_MS = 5_000;

/** 从环境变量里找保险箱；没配置就返回 null（明文存）。 */
export function keyVaultFromEnv(env = process.env) {
  const name = typeof env.ZCODE_ADBW_KEYVAULT === "string" ? env.ZCODE_ADBW_KEYVAULT.trim() : "";
  return name ? createKeyVault(name) : null;
}

/**
 * 保险箱客户端。[name] 是 Kotlin 那头监听的本机套接字的名字。
 * [abstract]：默认按抽象命名空间连（App 里安卓的 LocalServerSocket 建在那里）；电脑上的测试用普通文件套接字时传 false。
 */
export function createKeyVault(name, { abstract = true } = {}) {
  const target = abstract ? `\0${name}` : name;

  function ask(op, data) {
    return new Promise((resolve, reject) => {
      const payload = Buffer.isBuffer(data) ? data : Buffer.from(data);
      let settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        if (error) reject(error);
        else resolve(value);
      };
      const socket = createConnection(target);
      const timer = setTimeout(
        () => finish(new Error(t("adbw.vaultNoReply", { op, ms: KEYVAULT_TIMEOUT_MS }))),
        KEYVAULT_TIMEOUT_MS,
      );
      let buffer = "";
      socket.setEncoding("utf8");
      socket.once("connect", () => {
        socket.end(`${JSON.stringify({ op, data: payload.toString("base64") })}\n`);
      });
      socket.on("data", (chunk) => {
        buffer += chunk;
        const newline = buffer.indexOf("\n");
        if (newline === -1) return;
        let reply;
        try {
          reply = JSON.parse(buffer.slice(0, newline));
        } catch {
          return finish(new Error(t("adbw.vaultBadReply", { op })));
        }
        if (!reply || reply.ok !== true || typeof reply.data !== "string") {
          return finish(
            new Error(t("adbw.vaultRefused", { op, reason: reply && reply.error ? reply.error : t("adbw.vaultNoReason") })),
          );
        }
        finish(null, Buffer.from(reply.data, "base64"));
      });
      socket.once("error", (error) => finish(new Error(t("adbw.vaultUnreachable", { name, error: error.message }))));
      socket.once("end", () => finish(new Error(t("adbw.vaultDisconnected", { op }))));
    });
  }

  return {
    name,
    /** 加密一段字节，返回加密后的字节。 */
    wrap: (plain) => ask("wrap", plain),
    /** 解密一段字节，返回原来的字节。 */
    unwrap: (sealed) => ask("unwrap", sealed),
  };
}
