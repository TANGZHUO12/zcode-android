// 用 ZCode 官方 @zcode/rpc 的序列化代码生成参考字节，供 Kotlin 的 RpcCodecTest 逐字节比对。
// 原生端的 RpcCodec 如果和官方不一致，连接会在握手时就断，而且很难看出原因，所以把它钉死在测试里。
//
//   source tools/env.sh && cd upstream/ZCode && pnpm exec tsx ../../tools/rpc-vectors.mts
//
// 输出的是 Kotlin 里可以直接粘贴的 `"名字" to "十六进制"`（要在 pnpm 能解析 ws 等依赖的 upstream/ZCode 目录下运行，
// 因为官方 rpc 包的源码从那里加载）。改了这个脚本的向量后，把输出同步到
// android/app/src/test/java/com/tangzhuo/zcode/rpc/RpcCodecTest.kt 的 official()。
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// 脚本在仓库之外，按绝对路径载入官方源码（和 tools/lib/zconnect.mts 的做法一致）。
const rpcIndex = resolve(import.meta.dirname, "..", "upstream", "ZCode", "packages", "rpc", "src", "index.ts");
const { BufferWriter, serialize } = await import(pathToFileURL(rpcIndex).href);

const vectors: Array<[string, unknown, unknown]> = [
  ["request", [100, 1, "zcode-agent", "helloConversationV4"], undefined],
  [
    "requestWithArgs",
    [100, 2_147_483_647, "zcode-agent", "sendConversationCommandV4"],
    [{ workspacePath: "/a/b", n: -5, big: Number.MAX_SAFE_INTEGER, flag: true, nil: null, list: [1, "x", false] }],
  ],
  ["listen", [102, 300, "zcode-agent", "onDynamicConversationFrame"], { workspacePath: "/data/user/0/com.tangzhuo.zcode/files/home" }],
  ["eventFire", [204, 300], { topic: "conversation/sess_1", text: "中文😀 emoji", nested: { a: [1, 2, { b: null }] } }],
  ["promiseError", [202, 1], { name: "Error", message: 'boom "quoted" \\ back', code: "X_1", data: { detail: [1, 2] } }],
  ["dispose", [103, 7], undefined],
  ["largeInt", [6, 123_456_789], undefined],
  ["negativeInt", [6, -1], undefined],
  ["vqlMulti", [6, 16_384], undefined],
];

for (const [name, header, body] of vectors) {
  const writer = new BufferWriter();
  serialize(writer, header);
  serialize(writer, body);
  console.log(`        "${name}" to "${Buffer.from(writer.buffer.buffer).toString("hex")}",`);
}
