// 给在这台手机上编出来的 App 签名用的密钥：第一次用时生成一对（RSA 2048）和一张自签名的证书。
// 作用和安卓开发里的 debug.keystore 一样——只求「同一台手机上编出来的 App 能覆盖安装自己」，不能拿去发布。
//
// 不用 keytool / openssl（手机上没有）：私钥由 Node 生成（PKCS #8 DER），证书用这里拼的一段 DER（X.509 v3，
// 用 SHA-256 with RSA 签）。apksigner 在这台手机上只认 DER 格式的 --key / --cert（PEM 读不进来）。
//
// 当库用：import { ensureSigningKey, certificateFingerprint } from "./signing-key.mjs"
// 当命令用：node signing-key.mjs <目录>（没有就生成，然后打印指纹）
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const KEY_FILE = "signing-key.pk8";
export const CERT_FILE = "signing-cert.x509";

// ── DER（ASN.1）编码：只放证书用得到的几种 ──────────────────────────────────

function length(n) {
  if (n < 0x80) return [n];
  const bytes = [];
  while (n > 0) { bytes.unshift(n & 0xff); n = Math.floor(n / 256); }
  return [0x80 | bytes.length, ...bytes];
}

const tlv = (tag, content) => Buffer.concat([Buffer.from([tag, ...length(content.length)]), content]);
const seq = (...parts) => tlv(0x30, Buffer.concat(parts));
const set = (...parts) => tlv(0x31, Buffer.concat(parts));

function integer(value) {
  let hex = value.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  let bytes = Buffer.from(hex, "hex");
  if (bytes[0] & 0x80) bytes = Buffer.concat([Buffer.from([0]), bytes]);
  return tlv(0x02, bytes);
}

/** 点分表示的对象标识符。 */
function oid(dotted) {
  const [first, second, ...rest] = dotted.split(".").map(Number);
  const body = [first * 40 + second];
  for (const n of rest) {
    const out = [n & 0x7f];
    for (let v = n >> 7; v > 0; v >>= 7) out.unshift((v & 0x7f) | 0x80);
    body.push(...out);
  }
  return tlv(0x06, Buffer.from(body));
}

const utcTime = (date) => {
  const pad = (n) => String(n).padStart(2, "0");
  const text = `${pad(date.getUTCFullYear() % 100)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return tlv(0x17, Buffer.from(text, "ascii"));
};

const cn = (value) => seq(set(seq(oid("2.5.4.3"), tlv(0x0c, Buffer.from(value, "utf8")))));
const SHA256_WITH_RSA = seq(oid("1.2.840.113549.1.1.11"), tlv(0x05, Buffer.alloc(0)));

/** 生成一对新密钥和一张自签名证书。返回 { keyDer, certDer }。 */
export function createSigningIdentity({ commonName = "ZCode on-device build", now = new Date(), serial = randomBytes(8) } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const keyDer = privateKey.export({ type: "pkcs8", format: "der" });
  const spki = publicKey.export({ type: "spki", format: "der" });
  // 序列号要是正整数：把最高位清掉，再保证不是 0。
  serial[0] &= 0x7f;
  serial[serial.length - 1] |= 1;
  const notBefore = new Date(now.getTime() - 24 * 3600 * 1000);
  // UTCTime 只能表示到 2049 年，够用了（debug 密钥）。
  const notAfter = new Date(Date.UTC(2049, 11, 31, 23, 59, 59));
  const name = cn(commonName);
  const tbs = seq(
    tlv(0xa0, integer(2)),                      // version: v3
    integer(BigInt(`0x${Buffer.from(serial).toString("hex")}`)),
    SHA256_WITH_RSA,
    name,                                       // issuer
    seq(utcTime(notBefore), utcTime(notAfter)),
    name,                                       // subject
    spki,
  );
  const signature = sign("sha256", tbs, privateKey);
  return { keyDer, certDer: seq(tbs, SHA256_WITH_RSA, tlv(0x03, Buffer.concat([Buffer.from([0]), signature]))) };
}

/** 证书的 SHA-256 指纹（安卓系统设置里「签名」显示的就是它）。 */
export function certificateFingerprint(certDer) {
  return createHash("sha256").update(certDer).digest("hex").match(/.{2}/g).join(":");
}

/**
 * 目录里没有密钥就生成一对。文件设成只读——装进智能体进程的文件护栏只让读不让改。
 * 返回 { dir, key, cert, created }；key、cert 是文件路径。
 * 只能在没有护栏的进程里调用（引擎进程）：护栏里连第一次生成都写不进去。
 */
export function ensureSigningKey(dir) {
  const key = join(dir, KEY_FILE);
  const cert = join(dir, CERT_FILE);
  if (existsSync(key) && existsSync(cert)) return { dir, key, cert, created: false };
  mkdirSync(dir, { recursive: true });
  const { keyDer, certDer } = createSigningIdentity();
  const tmp = `${key}.tmp`;
  writeFileSync(tmp, keyDer, { mode: 0o600 });
  renameSync(tmp, key);
  writeFileSync(cert, certDer, { mode: 0o644 });
  for (const file of [key, cert]) chmodSync(file, 0o444);
  return { dir, key, cert, created: true };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = ensureSigningKey(process.argv[2]);
  console.log(`${result.created ? "已生成" : "已存在"}：${result.key}\n证书指纹：${certificateFingerprint(readFileSync(result.cert))}`);
}
