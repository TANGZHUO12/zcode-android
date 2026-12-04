// 用 ZCode 官方的客户端代码，从 Mac 连接 P26 上的 ZCode 服务端，调用任意服务方法并打印结果。
// 用来在写原生界面之前查清楚真实的请求 / 返回数据。
//
//   cd upstream/ZCode && pnpm exec tsx ../../tools/zcall.mts <服务属性名> <方法名> ['[参数 JSON 数组]']
//
// 例：pnpm exec tsx ../../tools/zcall.mts settingService get
//     pnpm exec tsx ../../tools/zcall.mts zcodeAgentService listSessions '[{"workspacePath":"/data/user/0/com.tangzhuo.zcode/files/home"}]'
// 环境变量：ZCODE_P26_PORT（默认 42626）、ZCODE_P26_TOKEN（访问令牌；不设则用默认开发令牌）。
// 运行前先 adb forward：tools/p26.sh forward tcp:42626 tcp:42626

import { connectToP26 } from "./lib/zconnect.mts";

const [serviceName, methodName, argsJson] = process.argv.slice(2);
if (!serviceName || !methodName) {
  console.error("用法：zcall.mts <服务属性名> <方法名> ['[参数 JSON 数组]']");
  process.exit(2);
}

const { services, close } = await connectToP26();

const service = services[serviceName] as Record<string, (...args: unknown[]) => unknown> | undefined;
if (!service || typeof service[methodName] !== "function") {
  console.error(`没有 ${serviceName}.${methodName}。可用服务：\n${Object.keys(services).sort().join("\n")}`);
  process.exit(1);
}

try {
  const result = await (service[methodName] as (...args: unknown[]) => unknown)(...(argsJson ? (JSON.parse(argsJson) as unknown[]) : []));
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error("调用失败：", error);
  process.exitCode = 1;
} finally {
  close();
  setTimeout(() => process.exit(), 200);
}
