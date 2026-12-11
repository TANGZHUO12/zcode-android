// Ed25519 的最小点运算，给 SPAKE2 用。大整数实现，只求正确，不做常数时间。
//
// 为什么自己写：Node 没有 SPAKE2，也拿不到 Ed25519 的点运算；配对一次只算几千次点加，
// 用 BigInt 完全够（真机上实测一次配对几十毫秒）。公式逐行对照 BoringSSL 的
// crypto/curve25519（见经验总结附录 A1），不要按自己的理解改。
const P = 2n ** 255n - 19n;
/** Ed25519 基点的阶。 */
export const L = 2n ** 252n + 27742317777372353535851937790883648493n;

const m = (x) => ((x % P) + P) % P;
const pow = (x, e) => {
  let r = 1n, b = m(x);
  while (e > 0n) {
    if (e & 1n) r = m(r * b);
    b = m(b * b);
    e >>= 1n;
  }
  return r;
};
const inv = (x) => pow(x, P - 2n);
const D = m(-121665n * inv(121666n));
const SQRT_M1 = pow(2n, (P - 1n) / 4n);

// 扩展坐标 (X, Y, Z, T)，x = X/Z，y = Y/Z，T = XY/Z
const Gx = 0x216936d3cd6e53fec0a4e231fdd6dc5c692cc7609525a7b2c9562d608f25d51an;
const Gy = m(4n * inv(5n));
export const G = { X: Gx, Y: Gy, Z: 1n, T: m(Gx * Gy) };
const IDENT = { X: 0n, Y: 1n, Z: 1n, T: 0n };

// 统一加法公式（a = -1），对重合点、单位元都成立
export function add(p, q) {
  const A = (p.Y - p.X) * (q.Y - q.X);
  const B = (p.Y + p.X) * (q.Y + q.X);
  const C = 2n * p.T * q.T * D;
  const E = 2n * p.Z * q.Z;
  const F = B - A, H = E - C, I = E + C, J = B + A;
  return { X: m(F * H), Y: m(I * J), Z: m(H * I), T: m(F * J) };
}
export const neg = (p) => ({ X: m(-p.X), Y: p.Y, Z: p.Z, T: m(-p.T) });

export function mul(k, p) {
  let r = IDENT;
  for (const bit of k.toString(2)) {
    r = add(r, r);
    if (bit === "1") r = add(r, p);
  }
  return r;
}

const toLE = (v, len) => Buffer.from(v.toString(16).padStart(len * 2, "0").match(/../g).reverse().join(""), "hex");
const fromLE = (b) => BigInt("0x" + b.toString("hex").match(/../g).reverse().join(""));

export function encode(p) {
  const zi = inv(p.Z);
  const b = toLE(m(p.Y * zi), 32);
  if (m(p.X * zi) & 1n) b[31] |= 0x80;
  return b;
}

// 对应 BoringSSL 的 x25519_ge_frombytes_vartime：不在曲线上返回 null
export function decode(s) {
  const sign = s[31] >> 7;
  const y = m(fromLE(s) & ((1n << 255n) - 1n));
  const y2 = m(y * y);
  const u = m(y2 - 1n), v = m(D * y2 + 1n);
  // x = u·v³·(u·v⁷)^((p-5)/8)，不对就再乘 sqrt(-1)，还不对说明不在曲线上
  const v3 = m(v * v * v), v7 = m(v3 * v3 * v);
  let x = m(u * v3 * pow(m(u * v7), (P - 5n) / 8n));
  if (m(v * x * x) !== u) {
    x = m(x * SQRT_M1);
    if (m(v * x * x) !== u) return null;
  }
  if ((x & 1n) !== BigInt(sign)) x = P - x;
  return { X: x, Y: y, Z: 1n, T: m(x * y) };
}

// 仿射坐标。自检要拿它和 BoringSSL 注释里写的 M、N 坐标对照。
export const affine = (p) => {
  const zi = inv(p.Z);
  return { x: m(p.X * zi), y: m(p.Y * zi) };
};
