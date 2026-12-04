// 调试用：把一个会话快照里指定种类的行原样打印出来（看真实字段）。
//   cd upstream/ZCode && pnpm exec tsx ../../tools/rows-raw.mts <会话ID> <工作区路径> <行种类，逗号分隔>
import { randomUUID } from "node:crypto";
import { connectToP26 } from "./lib/zconnect.mts";

const [sessionId, workspacePath, kinds = "reasoning,assistantText,turnHeader"] = process.argv.slice(2);
if (!sessionId || !workspacePath) throw new Error("用法：rows-raw.mts <会话ID> <工作区路径> [行种类]");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const { services, close } = await connectToP26();
const agent = services.zcodeAgentService as any;
const clientId = `p26-rows-raw-${randomUUID()}`;
await agent.helloConversationV4();
await agent.initializeConversationV4({ kind: "clientHello", protocolVersion: 3, clientId, clientKind: "desktop", appVersion: "4.0.0" });
const frames: any[] = [];
agent.onDynamicConversationFrame({ workspacePath })((frame: unknown) => frames.push(frame));
await agent.subscribeConversationV4({ workspacePath, sessionId });
await sleep(3000);
const want = new Set(kinds.split(",").map((k) => k.trim()).filter(Boolean));
const printed = new Map<string, number>();
for (const entry of frames) {
  const frame = entry.frame ?? entry;
  const payload = frame.payload ?? frame.frame?.payload;
  if (payload?.kind !== "snapshot") continue;
  for (const row of payload.snapshot?.rows?.window ?? []) {
    if (!want.has(row.kind)) continue;
    const shape = row.state ?? "";
    const count = printed.get(`${row.kind}:${shape}`) ?? 0;
    if (count >= 1) continue;
    printed.set(`${row.kind}:${shape}`, count + 1);
    const copy = { ...row };
    if (typeof copy.text === "string" && copy.text.length > 80) copy.text = copy.text.slice(0, 80) + `…(共 ${row.text.length} 字)`;
    console.log(JSON.stringify(copy, null, 1));
  }
}
close();
setTimeout(() => process.exit(0), 200);
