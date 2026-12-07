// 调试用：打印一个会话当前的行结构（每行的 rowId、类型、所属轮次、状态、文本长度）。
//   cd upstream/ZCode && pnpm exec tsx ../../tools/rows.mts <会话ID> [工作区路径]
// 会话 ID 省略时取「默认工作区」项目里的第一个任务。
import { randomUUID } from "node:crypto";
import { connectToP26 } from "./lib/zconnect.mts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const defaultWorkspace = "/data/user/0/com.tangzhuo.zcode.android/files/home/.zcode/workspace/default";
const { services, close } = await connectToP26();
const agent = services.zcodeAgentService as any;
const project = services.projectService as any;
const clientId = `p26-rows-${randomUUID()}`;
const hello = await agent.helloConversationV4();
await agent.initializeConversationV4({ kind: "clientHello", protocolVersion: 3, clientId, clientKind: "desktop", appVersion: "4.0.0" });

let sessionId = process.argv[2];
let workspacePath = process.argv[3] ?? defaultWorkspace;
if (!sessionId) {
  const tree = await project.readTree({});
  const task = tree.tasks.find((t: any) => t.workspacePath === workspacePath && !t.archived);
  if (!task) throw new Error(`默认工作区里没有任务：${JSON.stringify(tree.tasks.map((t: any) => [t.taskId, t.workspacePath]))}`);
  sessionId = task.taskId;
}
console.log("会话:", sessionId, "协议版本:", hello.protocolVersion);

const frames: any[] = [];
agent.onDynamicConversationFrame({ workspacePath })((frame: unknown) => frames.push(frame));
await agent.subscribeConversationV4({ workspacePath, sessionId });
await sleep(3000);
const wire = frames.map((entry) => entry.frame ?? entry);
let snapshot: any = null;
for (const frame of wire) {
  const payload = frame.payload ?? frame.frame?.payload;
  if (payload?.kind === "snapshot" && payload.snapshot) snapshot = payload.snapshot;
}
if (!snapshot) {
  console.log("没收到快照；收到的帧:", wire.map((f) => JSON.stringify(f).slice(0, 160)));
} else {
  console.log("顶层键:", Object.keys(snapshot).join(", "));
  console.log("usage:", JSON.stringify(snapshot.usage ?? null).slice(0, 600));
  const rows = snapshot.rows?.window ?? [];
  console.log(`行数 ${rows.length}，atSeq ${snapshot.atSeq ?? ""} hasMore=${snapshot.rows?.hasMore}`);
  for (const row of rows) {
    const text = typeof row.text === "string" ? row.text : JSON.stringify(row.content ?? row.blocks ?? "");
    console.log(
      String(row.rowId).padStart(7),
      (row.kind ?? row.type ?? "?").padEnd(16),
      (row.turnId ?? "-").slice(0, 13).padEnd(14),
      (row.state ?? "").padEnd(10),
      `len=${String(text?.length ?? 0).padStart(6)}`,
      JSON.stringify((text ?? "").slice(0, 28)),
    );
  }
}
close();
setTimeout(() => process.exit(0), 200);
