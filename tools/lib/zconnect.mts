// 连接 P26 上的 ZCode 服务端（用 ZCode 官方的客户端代码）。供 zcall / zprobe 共用。
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const upstream = resolve(import.meta.dirname, "..", "..", "upstream", "ZCode");
const requireFromRepo = createRequire(join(upstream, "package.json"));
const WebSocket = requireFromRepo("ws") as typeof import("ws");
const { VSBuffer, SocketProtocol, Emitter } = await import(pathToFileURL(join(upstream, "packages/rpc/src/index.ts")).href);
const { connectViaProtocol } = await import(pathToFileURL(join(upstream, "packages/client/src/index.ts")).href);

export const P26_WORKSPACE = process.env.ZCODE_P26_WORKSPACE || "/data/user/0/com.tangzhuo.zcode/files/home";

export async function connectToP26(): Promise<{ services: any; ws: WebSocket; close: () => void }> {
  const port = Number(process.env.ZCODE_P26_PORT || 42626);
  const token = process.env.ZCODE_P26_TOKEN || "";
  const capability = await (
    await fetch(`http://127.0.0.1:${port}/api/rpc-host-capability`, { method: "POST", headers: { Authorization: `Bearer ${token}` } })
  ).json();
  if (typeof capability.capability !== "string") throw new Error(`换取凭证失败：${JSON.stringify(capability)}`);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/host`, {
    headers: { Authorization: `Bearer ${token}`, "x-zcode-rpc-host-capability": capability.capability },
  });
  const onData = new Emitter<VSBuffer>();
  const onClose = new Emitter<void>();
  const onEnd = new Emitter<void>();
  ws.on("message", (data) => onData.fire(VSBuffer.wrap(new Uint8Array(data as Buffer))));
  ws.on("close", () => {
    onClose.fire();
    onEnd.fire();
  });
  const socket = {
    onData: onData.event,
    onClose: onClose.event,
    onEnd: onEnd.event,
    write: (buffer: VSBuffer) => ws.send(buffer.buffer as Uint8Array),
    end: () => ws.close(),
    drain: () => Promise.resolve(),
    dispose: () => ws.close(),
  };
  await new Promise<void>((resolveOpen, reject) => {
    ws.once("open", resolveOpen);
    ws.once("error", reject);
  });
  const services = connectViaProtocol(new SocketProtocol(socket));
  return { services, ws, close: () => ws.close() };
}
