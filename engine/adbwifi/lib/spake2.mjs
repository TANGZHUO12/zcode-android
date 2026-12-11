// 安卓无线调试配对用的 SPAKE2，逐行对照 BoringSSL 的 crypto/curve25519/spake25519.cc。
//
// 角色：客户端（alice，我们）用点 M 做掩码，设备（bob）用点 N。密码是「6 位配对码 + TLS 导出的 64 字节」。
// 三个容易写错的地方（都照源码写死了，不要动）：
//   1. password_hash 字段是 64 字节（整个 SHA-512 输出），不是 32；
//   2. 密码系数少了一次「左移三位」，BoringSSL 用「按需加 L / 2L / 4L」补；
//   3. 点乘不对系数做裁剪（裁剪在调用方做，SPAKE2 内部没有）。
import { createHash, randomBytes } from "node:crypto";
import { L, G, add, neg, mul, encode, decode } from "./ed25519.mjs";

/** 名字带结尾的 \0，各 16 字节。 */
const ALICE = "adb pair client\0";
const BOB = "adb pair server\0";
/** 两个固定点，坐标和 BoringSSL 注释里写的一致。 */
export const M = decode(Buffer.from("5ada7e4bf6ddd9adb6626d32131c6b5c51a1e347a3478f53cfcf441b88eed12e", "hex"));
export const N = decode(Buffer.from("10e3df0ae37d8e7a99b5fe74b44672103dbddcbd06af680d71329a11693bc778", "hex"));

// x25519_sc_reduce：64 字节小端整数对 L 取余
const reduce64 = (b) => BigInt("0x" + b.toString("hex").match(/../g).reverse().join("")) % L;

// 第一步：生成要发给对方的消息（32 字节）。iAmAlice = true 是客户端（我们），false 是设备端。
export function start(password, iAmAlice = true) {
  const privateKey = reduce64(randomBytes(64)) * 8n; // 乘上余因子 8
  const hash = createHash("sha512").update(password).digest();
  let passwordScalar = reduce64(hash);
  // BoringSSL 当年漏了左移三位，为了兼容，改成按需加 L / 2L / 4L 把低三位补成 0
  if (passwordScalar & 1n) passwordScalar += L;
  if (passwordScalar & 2n) passwordScalar += 2n * L;
  if (passwordScalar & 4n) passwordScalar += 4n * L;
  const mask = mul(passwordScalar, iAmAlice ? M : N);
  const msg = encode(add(mul(privateKey, G), mask));
  return { privateKey, passwordScalar, passwordHash: hash, msg, iAmAlice };
}

// 第二步：用对方的消息算出 64 字节共享密钥。对方给的点不在曲线上时抛错。
export function finish(st, theirMsg) {
  const qstar = decode(theirMsg);
  if (!qstar) throw new Error("对方发来的点不在曲线上");
  const qext = add(qstar, neg(mul(st.passwordScalar, st.iAmAlice ? N : M)));
  const dh = encode(mul(st.privateKey, qext));
  const sha = createHash("sha512");
  const put = (b) => {
    const len = Buffer.alloc(8);
    len.writeBigUInt64LE(BigInt(b.length));
    sha.update(len).update(b);
  };
  const myName = Buffer.from(st.iAmAlice ? ALICE : BOB);
  const theirName = Buffer.from(st.iAmAlice ? BOB : ALICE);
  if (st.iAmAlice) {
    put(myName); put(theirName); put(st.msg); put(theirMsg);
  } else {
    put(theirName); put(myName); put(theirMsg); put(st.msg);
  }
  put(dh);
  put(st.passwordHash);
  return sha.digest();
}
