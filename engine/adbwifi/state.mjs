// 本机身份和配对记录的存放。目录从 ZCODE_ADBW_HOME 读（主程序指向 App 私有目录下一个受保护的位置），
// 读不到就拒绝启动——私钥等于对方设备的调试权限，不能落在临时目录或用户随便给的路径里。
//
// 私钥怎么存（1.6.5 定：配一次以后一直用，私钥用硬件密钥库加密）：
//   - 盘上只有加密后的 identity.enc。加密用的是安卓密钥库里的一把 AES 钥匙（在手机硬件里，取不出来），
//     要经 keyvault.mjs 那条通道让同一个进程里的 Kotlin 去加解密。明文只出现在引擎进程的内存里。
//   - 没有那条通道时（电脑上跑测试、直接起 stdio 服务）才明文存 identity.json。
//   - 老版本留下的明文身份：有通道时加密存盘、删掉明文。钥匙不变，配过的设备还能用。
//
// 配对记录只有一份：这台手机只连一台设备（用户 2026-12-11 定），在「设置 → 权限 → 对外调试」里配。
//
// 从经验总结来的一条规矩：「协议成功」和「状态保存」分开（第 6 节第 10 条）：配对握手成功但保存记录失败，
// 不能回报成配对失败——这一层只管存取，怎么回报在 tools.mjs。
//
// 这里的报错模型的工具和设置页都会看到，用 t() 取（engine/i18n）：给模型时中文，回设置页时按界面语言。
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { t } from "../i18n/index.mjs";
import { checkIdentity, fingerprint, issueCert, newIdentity } from "./lib/identity.mjs";

/** 证书名字的写法；和官方 adb 登记钥匙的格式一致。改这个值会让已保存的证书按新格式重签（钥匙不变，不用重新配对）。 */
const CERT_FORMAT = 3;

/** 明文的身份文件：只在没有密钥库通道时用（电脑上的测试）。 */
export const IDENTITY_FILE = "identity.json";
/** 加了密的身份文件：内容是密钥库加密过的字节。App 里用的是这一份。 */
export const SEALED_IDENTITY_FILE = "identity.enc";
/** 配对记录的位置。 */
export const DEVICES_FILE = "devices.json";

/**
 * 定位状态目录。显式传入的 home（测试、嵌入）优先；否则读 ZCODE_ADBW_HOME。
 * 读不到就抛错，调用方据此拒绝启动。
 */
export function resolveHome(home) {
  const value = String(home || process.env.ZCODE_ADBW_HOME || "").trim();
  if (!value) {
    throw new Error(
      "没有配置 ZCODE_ADBW_HOME。无线调试的本机身份（私钥）和配对记录要放在 App 私有目录下的一个受保护位置，" +
        "主程序没有给出这个位置，所以这个工具服务拒绝启动。",
    );
  }
  return value;
}

/** 建目录（0700）。已经存在时把权限收紧到 0700，不动里面的文件。 */
export function ensureHome(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // 文件系统不支持改权限时忽略：目录本身已经在 App 私有位置里。
  }
}

function readJson(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw new Error(t("adbw.readFileFailed", { file, error: error.message }));
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(t("adbw.notJson", { file }));
  }
}

/** 读二进制文件；不存在返回 undefined。 */
function readBytes(file) {
  try {
    return readFileSync(file);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw new Error(t("adbw.readFileFailed", { file, error: error.message }));
  }
}

/** 先写临时文件再改名：写一半断电也不会留下半个文件。文件权限 0600。 */
function writeBinary(file, data) {
  ensureHome(dirname(file));
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, data, { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // 同上：不支持时忽略。
  }
  renameSync(tmp, file);
  try {
    chmodSync(file, 0o600);
  } catch {
    // 同上。
  }
}

function writeJson(file, value) {
  writeBinary(file, Buffer.from(JSON.stringify(value, null, 2)));
}

/** 用密钥库的钥匙加密后落盘。 */
async function writeSealed(file, id, vault) {
  writeBinary(file, await vault.wrap(Buffer.from(JSON.stringify(id, null, 2))));
}

function assertIdentity(id, file) {
  if (!id || typeof id !== "object" || typeof id.privateKeyPem !== "string") {
    throw new Error(t("adbw.identityInvalid", { file }));
  }
}

/** 证书快过期了、或者还是旧格式：用同一把钥匙重签（已配对的设备不用重新配对）。不用动就返回 null。 */
function renewedIdentity(id) {
  const cert = checkIdentity(id);
  if (id.certFormat === CERT_FORMAT && new Date(cert.validTo).getTime() - Date.now() >= 30 * 86400e3) return null;
  return { ...id, ...issueCert(id.privateKeyPem), certFormat: CERT_FORMAT };
}

/**
 * 读回本机身份；第一次用时生成一把新钥匙。
 * @param {string} dir
 * @param {{ vault?: { wrap: Function, unwrap: Function } }} [options] vault 见 keyvault.mjs；不给就明文存。
 */
export async function loadIdentity(dir, { vault } = {}) {
  ensureHome(dir);
  const plainFile = join(dir, IDENTITY_FILE);
  const sealedFile = join(dir, SEALED_IDENTITY_FILE);
  if (vault) {
    const sealed = readBytes(sealedFile);
    if (sealed !== undefined) {
      let text;
      try {
        text = (await vault.unwrap(sealed)).toString("utf8");
      } catch (error) {
        throw new BrokenIdentityError(t("adbw.keyUnreadable", { error: error.message }));
      }
      let id;
      try {
        id = JSON.parse(text);
      } catch {
        throw new BrokenIdentityError(t("adbw.sealedIdentityInvalid", { file: sealedFile }));
      }
      assertIdentity(id, sealedFile);
      const renewed = renewedIdentity(id);
      if (renewed) {
        await writeSealed(sealedFile, renewed, vault);
        return renewed;
      }
      return id;
    }
    // 还没有加密的那份：老版本留下的是明文就接着用那把钥匙，都没有就新生成一把。
    const legacy = readJson(plainFile);
    let id = legacy === undefined ? { ...newIdentity("zcode@android"), certFormat: CERT_FORMAT } : legacy;
    assertIdentity(id, legacy === undefined ? sealedFile : plainFile);
    const renewed = renewedIdentity(id);
    if (renewed) id = renewed;
    await writeSealed(sealedFile, id, vault);
    if (legacy !== undefined) unlinkSync(plainFile);
    return id;
  }
  let id = readJson(plainFile);
  if (id === undefined) {
    id = { ...newIdentity("zcode@android"), certFormat: CERT_FORMAT };
    writeJson(plainFile, id);
    return id;
  }
  assertIdentity(id, plainFile);
  const renewed = renewedIdentity(id);
  if (renewed) {
    id = renewed;
    writeJson(plainFile, id);
  }
  return id;
}

/** 本机钥匙坏了（解不开、读不了）：要重新配对；重新配对之前先把它清掉（见 [resetIdentity]）。 */
export class BrokenIdentityError extends Error {
  constructor(message) {
    super(t("adbw.identityBroken", { error: message }));
    this.name = "BrokenIdentityError";
  }
}

/** 把本机身份清掉（明文和加密的两份都清）。下一次用的时候会生成一把新钥匙，以前的配对全部作废。 */
export function resetIdentity(dir) {
  ensureHome(dir);
  for (const name of [IDENTITY_FILE, SEALED_IDENTITY_FILE]) {
    for (const file of [join(dir, name), join(dir, `${name}.tmp`)]) {
      try {
        unlinkSync(file);
      } catch (error) {
        if (error.code !== "ENOENT") throw new Error(t("adbw.deleteFailed", { file, error: error.message }));
      }
    }
  }
}

/** 读配对记录。文件不存在就是还没有配过对。最多一条。 */
export function loadDevices(dir) {
  ensureHome(dir);
  const value = readJson(join(dir, DEVICES_FILE));
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(t("adbw.notDevicesFile", { file: join(dir, DEVICES_FILE) }));
  return value.filter((item) => item && typeof item === "object" && typeof item.guid === "string").map((item) => ({
    guid: item.guid,
    host: typeof item.host === "string" ? item.host : "",
    name: typeof item.name === "string" ? item.name : "",
    model: typeof item.model === "string" ? item.model : "",
    lastPort: Number.isInteger(item.lastPort) ? item.lastPort : undefined,
    pairedAt: typeof item.pairedAt === "string" ? item.pairedAt : "",
    lastConnectedAt: typeof item.lastConnectedAt === "string" ? item.lastConnectedAt : "",
  }));
}

export function saveDevices(dir, devices) {
  writeJson(join(dir, DEVICES_FILE), devices);
}

/**
 * 记下配对的那台设备。**只留这一台**：新的记录顶掉旧的。调试端口每次打开「无线调试」都会变，所以不留旧端口。
 */
export function upsertDevice(dir, record) {
  const previous = loadDevices(dir).find((item) => item.guid === record.guid);
  const next = { ...record, pairedAt: (previous && previous.pairedAt) || record.pairedAt || new Date().toISOString() };
  saveDevices(dir, [next]);
  return next;
}

/** 只更新地址/端口/型号/连上的时间；没有记录时什么都不做（不凭空造一条「已配对」）。 */
export function touchDevice(dir, { guid, host, port, model }) {
  const devices = loadDevices(dir);
  let index = guid ? devices.findIndex((item) => item.guid === guid) : -1;
  if (index === -1 && host) index = devices.findIndex((item) => item.host === host);
  if (index === -1) return undefined;
  const next = { ...devices[index] };
  if (host) next.host = host;
  if (Number.isInteger(port)) next.lastPort = port;
  if (model) next.model = model;
  next.lastConnectedAt = new Date().toISOString();
  saveDevices(dir, [next]);
  return next;
}

/** 丢弃配对记录。 */
export function clearDevices(dir) {
  saveDevices(dir, []);
}

/** 本机钥匙的指纹（公钥 DER 的 MD5，和安卓系统显示的一致）。不是秘密，可以给用户看。 */
export function identityFingerprint(id) {
  return fingerprint(id);
}
