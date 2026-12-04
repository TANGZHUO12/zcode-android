// 端到端探测：握手 → 建任务 → 订阅会话 → 发一条消息，把服务端推下来的真实数据帧存成样本。
//   cd upstream/ZCode && pnpm exec tsx ../../tools/zprobe.mts ["要发送的文字"] [等待秒数]
// 样本写到 docs/协议/samples/，是原生数据层（Kotlin）的实现依据和测试夹具。
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { connectToP26, P26_WORKSPACE } from "./lib/zconnect.mts";

const text = process.argv[2] ?? "你好，请只回复两个字：收到";
const waitSeconds = Number(process.argv[3] ?? 25);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const outDir = resolve(import.meta.dirname, "..", "docs", "协议", "samples");
mkdirSync(outDir, { recursive: true });

const { services, close } = await connectToP26();
const agent = services.zcodeAgentService as any;
const tasks = services.zcodeTaskService as any;
const clientId = `p26-probe-${randomUUID()}`;

const hello = await agent.helloConversationV4();
console.log("hello:", JSON.stringify(hello));
await agent.initializeConversationV4({ kind: "clientHello", protocolVersion: 3, clientId, clientKind: "desktop", appVersion: "4.0.0" });
console.log("clientHello accepted");

const frames: unknown[] = [];
const disposable = agent.onDynamicConversationFrame({ workspacePath: P26_WORKSPACE })((frame: unknown) => frames.push({ at: Date.now(), frame }));

// 和官方界面一样：会话 ID 由客户端生成，用 V4 的 createSession 命令建会话。
const sessionId = `sess_${randomUUID()}`;
const envelopeOf = (type: string, payload: unknown, sid: string | null = sessionId) => ({
  commandId: randomUUID(), clientId, sessionId: sid, type, payload, issuedAt: Date.now(),
});
const createAck = await agent.sendConversationCommandV4({
  workspacePath: P26_WORKSPACE,
  envelope: envelopeOf("createSession", { workspaceId: P26_WORKSPACE, sessionId }, null),
});
console.log("createSession ack:", JSON.stringify(createAck));
const subscribe = await agent.subscribeConversationV4({ workspacePath: P26_WORKSPACE, sessionId });
console.log("subscribe:", JSON.stringify(subscribe));
await sleep(1500);

const ack = await agent.sendConversationCommandV4({
  workspacePath: P26_WORKSPACE,
  envelope: envelopeOf("sendText", { text }),
});
console.log("ack:", JSON.stringify(ack));
for (let i = 0; i < waitSeconds; i += 5) {
  await sleep(5000);
  console.log(`  … ${frames.length} 帧已收到（${i + 5}s）`);
}
disposable.dispose();

const summarize = (entry: any) => {
  const f = entry.frame?.frame ?? entry.frame;
  const p = f?.payload;
  const deltas = Array.isArray(p?.deltas) ? p.deltas : [];
  const kinds = deltas.map((d: any) => d?.op ?? d?.kind ?? d?.type ?? Object.keys(d ?? {}).join("+")).slice(0, 6);
  return `${f?.topic} ${f?.deliveryKind ?? ""} ${p?.kind} seq ${f?.fromSeq}→${f?.toSeq} ${p?.kind === "snapshot" ? "rows=" + (p?.snapshot?.rows?.window?.length ?? "?") + " phase=" + p?.snapshot?.control?.phase : "deltas=" + deltas.length + " [" + kinds.join(",") + "]"}`;
};
frames.forEach((entry, i) => console.log(String(i).padStart(3), summarize(entry)));
const file = join(outDir, `probe-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
writeFileSync(file, JSON.stringify({ hello, sessionId, createAck, subscribe, ack, frames }, null, 2));
console.log("saved:", file);
close();
setTimeout(() => process.exit(0), 200);
