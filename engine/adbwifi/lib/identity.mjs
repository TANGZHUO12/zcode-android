// 我方身份：一把 RSA-2048 密钥，配上 adb 格式的公钥和一张自签名证书（和官方 adb 生成的一样的格式）。
//
// 三样东西长期保存（见经验总结 3.1）：RSA 私钥（丢了就得重新配对）、adb 格式公钥（配对时发给设备）、
// 自签名证书（TLS 握手时出示）。证书主题写什么不影响连接，这里用和设备登记钥匙一致的写法
// （O=AdbKey-0 和 CN=公钥指纹各一组），遇到更严格的 TLS 库也稳。
import { generateKeyPairSync, createHash, createPublicKey, createPrivateKey, sign, constants, X509Certificate } from "node:crypto";

// ---------- 最小 DER 编码器（Node 没有「生成证书」的接口） ----------
const lenBytes = (n) => {
  if (n < 0x80) return [n];
  const b = [];
  for (let x = n; x > 0; x = Math.floor(x / 256)) b.unshift(x & 0xff);
  return [0x80 | b.length, ...b];
};
const tlv = (tag, ...parts) => {
  const body = Buffer.concat(parts.flat(Infinity));
  return Buffer.concat([Buffer.from([tag, ...lenBytes(body.length)]), body]);
};
const SEQ = (...p) => tlv(0x30, ...p);
const SET = (...p) => tlv(0x31, ...p);
const INT = (v) => {
  let hex = BigInt(v).toString(16);
  if (hex.length % 2) hex = "0" + hex;
  let b = Buffer.from(hex, "hex");
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return tlv(0x02, b);
};
const BITSTR = (b, unused = 0) => tlv(0x03, Buffer.from([unused]), b);
const OCT = (b) => tlv(0x04, b);
const BOOL = (v) => tlv(0x01, Buffer.from([v ? 0xff : 0]));
const NULL_ = Buffer.from([0x05, 0x00]);
const OID = (s) => {
  const p = s.split(".").map(Number);
  const body = [p[0] * 40 + p[1]];
  for (const n of p.slice(2)) {
    const stack = [];
    for (let x = n; x > 0; x >>>= 7) stack.unshift(x & 0x7f);
    stack.forEach((v, i) => {
      if (i < stack.length - 1) stack[i] |= 0x80;
    });
    body.push(...stack);
  }
  return tlv(0x06, Buffer.from(body));
};
const CTX = (n, ...p) => tlv(0xa0 | n, ...p);
const PRINTABLE = (s) => tlv(0x13, Buffer.from(s));
const TIME = (s) => tlv(0x17, Buffer.from(s));
const u32 = (v) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(Number(BigInt.asUintN(32, BigInt(v))));
  return b;
};
const b64urlToBig = (s) => BigInt("0x" + Buffer.from(s, "base64url").toString("hex"));
const toLE = (v, len) => Buffer.from(v.toString(16).padStart(len * 2, "0").match(/../g).reverse().join(""), "hex");
const toBE = (b) => BigInt("0x" + b.toString("hex").match(/../g).reverse().join(""));
const pem = (label, der) => `-----BEGIN ${label}-----\n${der.toString("base64").match(/.{1,64}/g).join("\n")}\n-----END ${label}-----\n`;

// ---------- adb 格式公钥 ----------
// 结构：[模长(按 32 位字数)][n0inv][模数 n 小端][rr 小端][指数]，再做 base64，后面跟 " 名字"。
export function adbPublicKey(n, e, name) {
  const a = n & 0xffffffffn;
  let x = a;
  for (let i = 0; i < 5; i++) x = ((2n - a * x) * x) & 0xffffffffn; // 牛顿迭代：n[0] 模 2^32 的逆元
  const blob = Buffer.concat([u32(64), u32(-x), toLE(n, 256), toLE((1n << 4096n) % n, 256), u32(e)]);
  return blob.toString("base64") + " " + name;
}

// ---------- 自签名证书 ----------
// 设备登记钥匙时用的名字是 O=AdbKey-0 和 CN=公钥指纹。这里留三种写法供对照实验和不同实现选用。
export const keyId = (publicKey) => createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex").toUpperCase();

function selfSign(n, e, privateKey, notBefore, notAfter, id, style) {
  const rsaAlg = SEQ(OID("1.2.840.113549.1.1.1"), NULL_);
  const sha256Rsa = SEQ(OID("1.2.840.113549.1.1.11"), NULL_);
  const attr = (oid, value) => SEQ(OID(oid), PRINTABLE(value)); // 一个属性：OID + 值
  const rdn = (...attrs) => SET(...attrs); // 一组：一个 SET 里有若干属性
  const names = {
    adbkey: SEQ(rdn(attr("2.5.4.10", "AdbKey-0"), attr("2.5.4.3", id))), // 两个属性在同一组
    adbkey2: SEQ(rdn(attr("2.5.4.10", "AdbKey-0")), rdn(attr("2.5.4.3", id))), // 各一组（和设备端的写法一样）
    official: SEQ(rdn(attr("2.5.4.6", "US")), rdn(attr("2.5.4.10", "Android")), rdn(attr("2.5.4.3", "Adb"))), // 官方 adb 客户端
  };
  const name = names[style];
  if (!name) throw new Error(`不认识的证书名字写法：${style}`);
  const rsaPub = SEQ(INT(n), INT(e));
  const ext = (...p) => SEQ(...p);
  const tbs = SEQ(
    CTX(0, INT(2)), INT(1), sha256Rsa, name,
    SEQ(TIME(notBefore), TIME(notAfter)), name,
    SEQ(rsaAlg, BITSTR(rsaPub)),
    CTX(3, SEQ(
      ext(OID("2.5.29.19"), BOOL(true), OCT(SEQ(BOOL(true)))), // CA:TRUE
      ext(OID("2.5.29.15"), BOOL(true), OCT(BITSTR(Buffer.from([0x86]), 1))), // digitalSignature, keyCertSign, cRLSign
      ext(OID("2.5.29.14"), OCT(OCT(createHash("sha1").update(rsaPub).digest()))), // subjectKeyIdentifier
    )),
  );
  const sig = sign("sha256", tbs, { key: privateKey, padding: constants.RSA_PKCS1_PADDING });
  return pem("CERTIFICATE", SEQ(tbs, sha256Rsa, BITSTR(sig)));
}

// UTCTime：年年月月时时分分秒秒Z，共 13 位。写成 15 位 Node 能接受，安卓的 BoringSSL 会拒绝（第 5 条坑）。
const utc = (d) => d.toISOString().slice(2, 19).replace(/[-:T]/g, "") + "Z";

// 给一把已有的钥匙签一张有效期十年的证书。钥匙不变，重签不用重新配对。
export function issueCert(privateKeyPem, style = "adbkey2") {
  const privateKey = createPrivateKey(privateKeyPem);
  const publicKey = createPublicKey(privateKey);
  const jwk = publicKey.export({ format: "jwk" });
  const now = new Date(), until = new Date(now.getTime() + 10 * 365 * 24 * 3600 * 1000);
  const id = keyId(publicKey);
  return { certPem: selfSign(b64urlToBig(jwk.n), b64urlToBig(jwk.e), privateKey, utc(now), utc(until), id, style), keyId: id, certStyle: style };
}

export function newIdentity(name = "zcode@android") {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" });
  const n = b64urlToBig(jwk.n), e = b64urlToBig(jwk.e);
  const id = { name, privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }), adbPublicKey: adbPublicKey(n, e, name) };
  Object.assign(id, issueCert(id.privateKeyPem));
  checkIdentity(id, publicKey);
  return id;
}

// 从磁盘读回身份后自检：证书能用、签名对得上、adb 公钥和证书是同一把钥匙。
// 读回来的身份不对时不要悄悄换钥匙——换了所有配对都失效。
export function checkIdentity(id, publicKey = createPublicKey(id.privateKeyPem)) {
  const cert = new X509Certificate(id.certPem);
  if (cert.ca !== true) throw new Error("证书的 CA 标志不对");
  if (!cert.verify(publicKey)) throw new Error("证书签名验不过");
  const certJwk = cert.publicKey.export({ format: "jwk" });
  const blob = Buffer.from(id.adbPublicKey.split(" ")[0], "base64");
  if (blob.length !== 524 || blob.readUInt32LE(0) !== 64) throw new Error("adb 公钥的长度或模长字段不对");
  if (toBE(blob.subarray(8, 264)) !== b64urlToBig(certJwk.n)) throw new Error("adb 公钥里的模数和证书对不上");
  if (BigInt(blob.readUInt32LE(520)) !== b64urlToBig(certJwk.e)) throw new Error("adb 公钥里的指数和证书对不上");
  // n0inv 要满足 n0inv × n[0] ≡ -1 (mod 2^32)；rr 要满足 rr × R⁻² ≡ 1 (mod n)，R = 2^2048
  const n = toBE(blob.subarray(8, 264));
  const n0inv = toBE(blob.subarray(4, 8));
  if ((n0inv * (n & 0xffffffffn) + 1n) % (1n << 32n) !== 0n) throw new Error("n0inv 不对");
  const rr = toBE(blob.subarray(264, 520));
  const rInv = modInverse(1n << 2048n, n);
  if (rr * rInv % n * rInv % n !== 1n) throw new Error("rr 不对");
  return cert;
}

// 扩展欧几里得求模逆元
function modInverse(a, m) {
  let [old, cur] = [a % m, m], [x, y] = [1n, 0n];
  while (cur > 0n) {
    const q = old / cur;
    [old, cur] = [cur, old - q * cur];
    [x, y] = [y, x - q * y];
  }
  return ((x % m) + m) % m;
}

// 指纹：公钥 DER 的 MD5，冒号分隔，和安卓系统显示的一致。它不是秘密（和设备的钥匙名单里那串对得上）。
export function fingerprint(id) {
  const cert = new X509Certificate(id.certPem);
  return createHash("md5").update(cert.publicKey.export({ type: "spki", format: "der" })).digest("hex").toUpperCase().match(/../g).join(":");
}
