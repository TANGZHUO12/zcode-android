// 公共 CA 根证书包：给外置 CLI 工具（官方 Linux 版的命令行工具）做 HTTPS 证书校验用。1.6.7。
//
//   node tools/fetch-ca-bundle.mjs           取 curl 官方的 cacert.pem，核对字节数和 sha256，写进 engine/cli-certs/cacert.pem
//   node tools/fetch-ca-bundle.mjs --check   只核对：文件在、sha256 对、里面是一份 PEM 根证书包
//
// 为什么要有它：安卓上没有 /etc/ssl/cert.pem，外置 Python 的 urllib、ffmpeg 拉 HTTPS 时证书校验必然失败
// （真机实测：报 certificate verify failed）。启动器把它设成 SSL_CERT_FILE / REQUESTS_CA_BUNDLE，工具就能正常校验，
// 不必去关校验。包里只有公开的根证书，不含任何秘密。
//
// 来源：https://curl.se/ca/cacert.pem（curl 官方从 Mozilla 的 certdata.txt 抽出来的）。许可证：MPL-2.0。
// 上游每隔几个月会更新一次；更新了之后这里的字节数和 sha256 就要跟着改（改之前 --check 仍然只核对本地的旧文件）。
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

const projectRoot = resolve(import.meta.dirname, "..");

export const CA_URL = "https://curl.se/ca/cacert.pem";
export const CA_SHA256 = "e356a5219f234da64b8589947e3a6f1ed9fc0906358c8d354d804bf3c0ff2f12";
export const CA_BYTES = 189475;
export const CA_FILE = join(projectRoot, "engine", "cli-certs", "cacert.pem");

const log = (message) => console.log(`[fetch-ca-bundle] ${message}`);

/** 里面是不是一份 PEM 根证书包：证书的个数像样（100 个以上）、开头和结尾配对。 */
export function pemProblem(bytes) {
  const text = bytes.toString("latin1");
  const begin = text.split("-----BEGIN CERTIFICATE-----").length - 1;
  const end = text.split("-----END CERTIFICATE-----").length - 1;
  if (begin < 100 || begin !== end) return `里面是 ${begin} 个证书开头、${end} 个结尾，不像一份根证书包`;
  return null;
}

/** 返回问题（字符串）或者 null（没问题）。 */
export async function verifyCaBundle(file = CA_FILE) {
  const shown = relative(projectRoot, file);
  let bytes;
  try {
    bytes = await readFile(file);
  } catch {
    return `缺少 ${shown}（先跑 node tools/fetch-ca-bundle.mjs）`;
  }
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (bytes.length !== CA_BYTES) return `${shown} 是 ${bytes.length} 字节，和钉死的 ${CA_BYTES} 不一样`;
  if (digest !== CA_SHA256) return `${shown} 的 sha256 是 ${digest}，和钉死的 ${CA_SHA256} 不一样`;
  const problem = pemProblem(bytes);
  if (problem) return `${shown} 不是预期的证书包：${problem}`;
  return null;
}

async function download() {
  const response = await fetch(CA_URL, { redirect: "follow", signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${CA_URL} 返回 ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length !== CA_BYTES) throw new Error(`下到的是 ${bytes.length} 字节，和钉死的 ${CA_BYTES} 不一样`);
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== CA_SHA256) throw new Error(`下到的 sha256 是 ${digest}，和钉死的 ${CA_SHA256} 不一样`);
  const problem = pemProblem(bytes);
  if (problem) throw new Error(`下到的不像一份根证书包：${problem}`);
  return bytes;
}

async function fetchCaBundle() {
  const bytes = await download();
  await mkdir(join(projectRoot, "engine", "cli-certs"), { recursive: true });
  await writeFile(CA_FILE, bytes);
  log(`engine/cli-certs/cacert.pem：${bytes.length} 字节，sha256 ${CA_SHA256.slice(0, 16)}`);
}

if (import.meta.main) {
  try {
    if (process.argv.includes("--check")) {
      const problem = await verifyCaBundle();
      if (problem) throw new Error(problem);
      log("engine/cli-certs/cacert.pem：文件在、校验值对、是 PEM 根证书包");
    } else {
      await fetchCaBundle();
      const problem = await verifyCaBundle();
      if (problem) throw new Error(problem);
    }
  } catch (error) {
    console.error(`[fetch-ca-bundle] ${error.message}`);
    process.exit(1);
  }
}
