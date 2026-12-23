#!/usr/bin/env node
// 缺内容检查：引擎里回给设置页的文案（engine/i18n，中英两套）。会被全量测试循环跑到。
//
//   node tools/test-i18n.mjs
//
// 只读文件、不起引擎、不要手机。查这些：
//   1. 两套词条的键一致（英文缺的、多的、顺序不一样的都列出来；同一个键写两遍也算）；
//   2. 英文表里没有残留中文——品牌名「涂鸦zcode」例外，如实列在 EN_CJK_ALLOWED 里；
//   3. 占位符一致：同一个键，中文和英文里的 {name} 是同一套；
//   4. t() 缺词条回落中文、绝不露出 key；占位符没给值就换成空串，不把 {name} 露出来；
//   5. ZCODE_APP_LANG 没设、设了不认识的值 → 中文；设了 en-US → 英文。main.mjs 按它定语言，EngineEnv.kt 设的就是这个名字；
//   6. 给模型的那条路上 t() 一律中文（界面是英文也一样）：只有 toUser(() => …) 里面才按界面语言，跨 await 也带着；
//   7. 代码里用到的每个键都在中文表里，传的参数名和占位符对得上（扫 engine/ 下 import 了 i18n 的脚本）；
//   8. engine/i18n 在打包清单里（build-engine.mjs 的 cp 那一行），index.mjs import 的表都在；
//   9. CLI 的英文报错第一行里没有「timed out」「failed to connect」这类词：App 那边（CliStore.friendlyError）看到会把这句话
//      换成「等引擎超时 / 连不上引擎」，意思就不对了；
//  10. 真走一遍（四组）：CLI 的管理接口和无线调试的连接提示；本机钥匙解不开时设置页和模型各看各的语言；/cli/list 里工具的
//      名字、说明、许可、内存提醒；zip 安装包打不开时的失败原因。界面是英文时设置页拿到英文，同一段代码在模型那条路上还是中文，
//      界面是中文时和以前一字不差。
// 有三处中文原文在别的文件里（那边给模型看，不能动），检查的办法不一样：
//   - catalog.*：清单（cli/state.mjs 的 CATALOG）里给设置页看的字段，中文表里那几条要和 CATALOG 逐字一样，每个工具四条都要在；
//   - cli.zip.*：文档模块的 zip 读取器（documents/zip.mjs）的报错，中文表里就是一个 {error}（原话原样带过来），占位符不查是否一致；
//   - 两处的英文有没有、对不对，都靠「真走一遍」的那两组。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LANGUAGE_ENV, languageFromEnv, optionalText, setLanguage, t, toUser } from "../engine/i18n/index.mjs";
import enUS from "../engine/i18n/en-US.mjs";
import zhCN from "../engine/i18n/zh-CN.mjs";
import { respond as cliRespond } from "../engine/cli/http.mjs";
import { startInstallJob, waitForInstallJob } from "../engine/cli/install-job.mjs";
import { catalogEntry, CATALOG } from "../engine/cli/state.mjs";
import { listView, settingsSetEnabled } from "../engine/cli/server.mjs";
import { respond as adbwRespond } from "../engine/adbwifi/http.mjs";
import { createAdbwServer } from "../engine/adbwifi/server.mjs";
import { openZip } from "../engine/documents/zip.mjs";

const root = join(import.meta.dirname, "..");
const engineDir = join(root, "engine");
const i18nDir = join(engineDir, "i18n");
const SKIP_DIRS = new Set([".build", "out", "logs", "vendor", "node_modules"]);
const PLACEHOLDER = /\{(\w+)\}/g;
const placeholders = (text) => [...new Set([...text.matchAll(PLACEHOLDER)].map((match) => match[1]))].sort();
/** 汉字、中文标点、全角符号。 */
const CJK = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;
/** 英文里保留的中文：只有 App 自己的名字，对方设备「已配对的设备」里显示的就是它。键列在这里，别的出现一律算漏翻。 */
const EN_CJK_ALLOWED = new Set(["adbw.neverPaired", "adbw.connectFailed", "adbw.pairRefused"]);
const BRAND = "涂鸦zcode";
/** CliStore.friendlyError 在 CLI 报错第一行里找的词（原样照抄那边，改了那边这里要跟着改）。 */
const APP_REWRITES_FIRST_LINE = ["econnrefused", "connectexception", "failed to connect", "sockettimeoutexception", "timed out", "timeoutexception"];
const TINY_SCAN = { from: 30000, to: 30010, concurrency: 4, probeTimeoutMs: 50 };
/** 一条配对记录：配的是 127.0.0.1 的 1 号端口（没人听，一连就被拒）。和 tools/test-adbw.mjs 的 paired() 同一份。 */
const PAIRED = { guid: "TEST-GUID", host: "127.0.0.1", lastPort: 1, model: "", name: "", pairedAt: "2026-12-11T00:00:00Z", lastConnectedAt: "" };
/** 清单里给设置页看的四个字段（cli/catalog-text.mjs）。 */
const CATALOG_FIELDS = ["displayName", "description", "license", "memoryNote"];
/** 安装器给 zip 读取器的上限（cli/install.mjs 的 ZIP_LIMITS）。 */
const ZIP_LIMITS = { maxEntries: 64, maxEntryBytes: 256 * 1024 * 1024, maxTotalBytes: 256 * 1024 * 1024 };
const sha = (buffer) => createHash("sha256").update(buffer).digest("hex");

const tests = [];
const test = (name, body) => tests.push({ name, body });
/** 把语言临时换成 [language] 跑一段：跑完回到中文（这个测试一开始就是中文，每组检查都从中文出发）。 */
const withLanguage = async (language, body) => {
  setLanguage(language);
  try {
    return await body();
  } finally {
    setLanguage("zh-CN");
  }
};

// ── 读源码的小工具 ──────────────────────────────────────────────────────────

/**
 * 把注释换成等长的空格（字符串里的 // 不算；模板字面量 ${} 里的代码照常认），之后在源码上找 t("…") 不会被注释骗到。
 * 正则字面量里的引号这里不认：import 了 i18n 的那几个脚本里没有带引号的正则。
 */
function blankComments(source) {
  let out = "";
  // 扫一段代码：遇到 stop（花括号的右半边）就停在它上面；stop 不给就是到文件尾。
  function code(at, stop) {
    let i = at;
    while (i < source.length) {
      if (stop && source[i] === stop) return i;
      const char = source[i];
      if (char === "/" && source[i + 1] === "/") {
        const end = source.indexOf("\n", i);
        const stopAt = end < 0 ? source.length : end;
        out += " ".repeat(stopAt - i);
        i = stopAt;
      } else if (char === "/" && source[i + 1] === "*") {
        const end = source.indexOf("*/", i + 2);
        const stopAt = end < 0 ? source.length : end + 2;
        out += source.slice(i, stopAt).replace(/[^\n]/g, " ");
        i = stopAt;
      } else if (char === '"' || char === "'") {
        i = quoted(i, char);
      } else if (char === "`") {
        i = template(i);
      } else {
        out += char;
        i += 1;
      }
    }
    return i;
  }
  function quoted(i, quote) {
    let j = i + 1;
    while (j < source.length && source[j] !== quote && source[j] !== "\n") j += source[j] === "\\" ? 2 : 1;
    out += source.slice(i, Math.min(j + 1, source.length));
    return Math.min(j + 1, source.length);
  }
  function template(i) {
    let j = i + 1;
    let textFrom = i;
    while (j < source.length) {
      if (source[j] === "\\") {
        j += 2;
      } else if (source[j] === "`") {
        out += source.slice(textFrom, j + 1);
        return j + 1;
      } else if (source[j] === "$" && source[j + 1] === "{") {
        out += source.slice(textFrom, j + 2);
        const close = code(j + 2, "}");
        out += source.slice(close, close + 1);
        textFrom = close + 1;
        j = close + 1;
      } else {
        j += 1;
      }
    }
    out += source.slice(textFrom);
    return source.length;
  }
  code(0);
  assert.equal(out.length, source.length, "注释换成空格后长度应该不变");
  return out;
}

/** 从开引号跳到闭引号之后；模板字面量 ${} 里的内容递归跳过。读不到闭引号回 -1。 */
function skipString(source, at) {
  const quote = source[at];
  let i = at + 1;
  while (i < source.length) {
    if (source[i] === "\\") {
      i += 2;
    } else if (source[i] === quote) {
      return i + 1;
    } else if (quote === "`" && source[i] === "$" && source[i + 1] === "{") {
      i = skipValue(source, i + 2);
      if (i < 0 || source[i] !== "}") return -1;
      i += 1;
    } else {
      i += 1;
    }
  }
  return -1;
}

/** 对象字面量里一个值的结尾：顶层的逗号或右花括号停在它上面。括号不配对回 -1。 */
function skipValue(source, at) {
  let depth = 0;
  let i = at;
  while (i < source.length) {
    const char = source[i];
    if (char === '"' || char === "'" || char === "`") {
      i = skipString(source, i);
      if (i < 0) return -1;
    } else if (char === "(" || char === "[" || char === "{") {
      depth += 1;
      i += 1;
    } else if (char === ")" || char === "]") {
      if (depth === 0) return -1;
      depth -= 1;
      i += 1;
    } else if (char === "}") {
      if (depth === 0) return i;
      depth -= 1;
      i += 1;
    } else if (char === "," && depth === 0) {
      return i;
    } else {
      i += 1;
    }
  }
  return -1;
}

/** 参数是一个变量（不是就地写的对象字面量）：里面的键名这里看不到，占位符那一步跳过。 */
const VARIABLE_PARAMS = Symbol("variable params");

/** 从实参的开头读到这次调用的右括号（中间的括号、字符串都要配对），回右括号的位置；读不到回 -1。 */
function callEnd(source, at) {
  let depth = 0;
  let i = at;
  while (i < source.length) {
    const char = source[i];
    if (char === '"' || char === "'" || char === "`") {
      i = skipString(source, i);
      if (i < 0) return -1;
    } else if (char === "(" || char === "[" || char === "{") {
      depth += 1;
      i += 1;
    } else if (char === ")" && depth === 0) {
      return i;
    } else {
      if (char === ")" || char === "]" || char === "}") depth -= 1;
      i += 1;
    }
  }
  return -1;
}

/**
 * 键的闭引号之后：没给参数回 []；参数是就地写的对象字面量，回它顶层的键名；参数是别的写法（变量、函数调用）回 VARIABLE_PARAMS。
 * 连右括号都读不到（写法变了）回 null。
 */
function paramsAfter(source, at) {
  let i = at;
  while (source[i] === " " || source[i] === "\n") i += 1;
  if (source[i] === ")") return [];
  if (source[i] !== ",") return null;
  i += 1;
  while (source[i] === " " || source[i] === "\n") i += 1;
  if (source[i] !== "{") return callEnd(source, i) < 0 ? null : VARIABLE_PARAMS;
  const names = [];
  i += 1;
  for (;;) {
    while (/\s/.test(source[i] ?? "")) i += 1;
    if (source[i] === "}") return names;
    const key = /^[\w$]+/.exec(source.slice(i, i + 64));
    if (!key) return null;
    names.push(key[0]);
    i += key[0].length;
    while (source[i] === " ") i += 1;
    if (source[i] === ":") {
      i = skipValue(source, i + 1);
      if (i < 0) return null;
    }
    while (/\s/.test(source[i] ?? "")) i += 1;
    if (source[i] === ",") {
      i += 1;
      continue;
    }
    return source[i] === "}" ? names : null;
  }
}

/** engine/ 下 import 了 i18n 的脚本里的每一处 t("键", …)：{ file, line, key, names }。names 是参数对象的键名、[]（没给参数）或 VARIABLE_PARAMS。 */
function callSites() {
  const files = [];
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name), `${prefix}${entry.name}/`);
      } else if (/\.(mjs|cjs|js)$/.test(entry.name)) files.push(`${prefix}${entry.name}`);
    }
  };
  walk(engineDir, "");
  const found = [];
  const unreadable = [];
  for (const file of files) {
    const source = readFileSync(join(engineDir, file), "utf8");
    if (!/from\s+"\S*i18n\/index\.mjs"/.test(source)) continue;
    const code = blankComments(source);
    const starts = [0];
    for (let at = source.indexOf("\n"); at >= 0; at = source.indexOf("\n", at + 1)) starts.push(at + 1);
    for (const match of code.matchAll(/(?<![\w$.])t\(\s*"([\w.]+)"/g)) {
      const names = paramsAfter(code, match.index + match[0].length);
      const line = starts.filter((at) => at <= match.index).length;
      if (names === null) unreadable.push(`${file}:${line}  ${source.slice(match.index, match.index + 80).split("\n")[0]}`);
      else found.push({ file, line, key: match[1], names });
    }}
  return { found, unreadable };
}

/** 表的源码里每个键作为「"键":」出现过几次。 */
function keyCounts(file) {
  const counts = new Map();
  for (const match of readFileSync(join(i18nDir, file), "utf8").matchAll(/^\s*"([\w.]+)":/gm)) counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
  return counts;
}

// ── 造测试用的东西 ──────────────────────────────────────────────────────────

/** 造最小 zip（不走压缩）：entries 是 [条目名, 内容]；flags 的第 0 位是「加密」，method 不是 0 / 8 读取器就不认。 */
function makeZip(entries, { method = 0, flags = 0 } = {}) {
  const locals = [];
  const centrals = [];
  for (const [name, content] of entries) {
    const fileName = Buffer.from(name, "utf8");
    const body = Buffer.from(content);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(flags, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt32LE(body.length, 18);
    header.writeUInt32LE(body.length, 22);
    header.writeUInt16LE(fileName.length, 26);
    locals.push(header, fileName, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(body.length, 24);
    central.writeUInt16LE(fileName.length, 28);
    centrals.push(central, fileName);
  }
  const local = Buffer.concat(locals);
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, directory, end]);
}

/** 文档模块的 zip 读取器自己对这份字节说什么（不经过安装器）：取的是安装器会取的那个条目。 */
function readerMessage(work, bytes, name) {
  const file = join(work, "reader.zip");
  writeFileSync(file, bytes);
  try {
    const zip = openZip(file, ZIP_LIMITS);
    try {
      zip.read(name);
    } finally {
      zip.close();
    }
  } catch (error) {
    return error.message;
  }
  return "读取器没报错";
}

/** 下载时每次都把这同一份字节交给安装器。 */
const serve = (bytes) => async () => new Response(bytes, { status: 200, headers: { "content-length": String(bytes.length) } });

/** 往清单里临时加一个 zip-single 的工具（照 tools/test-cli-install.mjs 的做法），[body] 跑完就删掉。 */
async function withTempZipTool(name, bytes, body) {
  const entry = {
    name,
    displayName: `测试-${name}`,
    kind: "glibc",
    version: "1.0.0",
    urls: ["test://bad.zip"],
    sha256: sha(bytes),
    bytes: bytes.length,
    downloadBytes: bytes.length,
    installedBytes: 1024,
    archive: "zip-single",
    entry: "tool-1.0/tool",
    executable: "bin/tzip",
    modes: null,
    defaultMode: null,
    skill: "cli-tzip",
  };
  CATALOG.push(entry);
  try {
    return await body(entry);
  } finally {
    CATALOG.splice(CATALOG.indexOf(entry), 1);
  }
}

const ADMIN = "a".repeat(64);
const PLENTY_OF_SPACE = () => ({ bavail: 1e9, bsize: 4096 });

/**
 * 发起安装、等任务结束，把失败的原因取回来——设置页就是这样读的（GET /cli/install-status 的 job.error）。
 * 任务是在 toUser 里起的（设置页点「安装」走的那条路），取的时候也经管理接口。
 */
async function installError(appDir, name, options = {}) {
  const started = toUser(() => startInstallJob(name, { appDir, cacheDir: appDir, statfsImpl: PLENTY_OF_SPACE, speedtestTimeoutMs: 300, ...options }));
  assert.equal(started.ok, true, JSON.stringify(started));
  const job = await waitForInstallJob();
  assert.equal(job.phase, "failed");
  const reply = await cliRespond(ADMIN, { method: "GET", url: "/cli/install-status", authorization: `Bearer ${ADMIN}` }, { appDir });
  return reply.body.job?.error;
}

// ── 检查 ────────────────────────────────────────────────────────────────────

test("两张表的键一一对应，顺序也一样，没有写两遍的键", () => {
  const zhKeys = Object.keys(zhCN);
  const enKeys = Object.keys(enUS);
  assert.deepEqual(enKeys.filter((key) => !Object.hasOwn(zhCN, key)), [], "英文表里多出来的键");
  assert.deepEqual(zhKeys.filter((key) => !Object.hasOwn(enUS, key)), [], "英文表里缺的键");
  assert.deepEqual(enKeys, zhKeys, "英文表的键顺序要和中文表一样（对着看方便）");
  for (const file of ["zh-CN.mjs", "en-US.mjs"]) {
    const twice = [...keyCounts(file)].filter(([, count]) => count > 1).map(([key]) => key);
    assert.deepEqual(twice, [], `${file} 里写了两遍的键`);
  }
  for (const [key, value] of [...Object.entries(zhCN), ...Object.entries(enUS)]) {
    assert.equal(typeof value, "string", `${key} 的值不是字符串`);
    // catalog.* 空不空照清单（内存提醒没有的工具就是空串），由清单那一组对着 CATALOG 查。
    if (!key.startsWith("catalog.")) assert.notEqual(value.trim(), "", `${key} 的值是空的`);
  }
  // 中文是整句的原文，首尾不该有空格（分隔符那一条本身就是「、」，不算）。英文不查：拼在句子中间的片段
  // （「 ({text})」「…, and 」）英文里本来就带空格。
  for (const [key, value] of Object.entries(zhCN)) {
    if (key !== "cli.listSeparator") assert.equal(value, value.trim(), `${key} 的中文原文首尾有空格`);
  }
});

test("英文表里没有残留中文（只有品牌名「涂鸦zcode」）", () => {
  const leftover = [];
  const keptBrand = [];
  for (const [key, value] of Object.entries(enUS)) {
    const rest = value.split(BRAND).join("");
    if (CJK.test(rest)) leftover.push(`${key}：${value.match(/[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]+/g).join(" ")}`);
    if (value.includes(BRAND)) keptBrand.push(key);
  }
  assert.deepEqual(leftover, [], "英文表里有中文");
  assert.deepEqual(keptBrand.sort(), [...EN_CJK_ALLOWED].sort(), "保留品牌名的键要如实列在 EN_CJK_ALLOWED 里");
  for (const key of EN_CJK_ALLOWED) assert.ok(zhCN[key].includes(BRAND), `EN_CJK_ALLOWED 里的 ${key} 中文原文里其实没有品牌名`);
});

test("同一个键，中文和英文的占位符是同一套", () => {
  for (const key of Object.keys(zhCN)) {
    // cli.zip.* 例外：中文是把读取器那句话整个带过来的一个 {error}，英文按 code 重新说一遍，占位符各用各的（真走一遍的那组两头都对）。
    if (key.startsWith("cli.zip.")) continue;
    assert.deepEqual(placeholders(enUS[key]), placeholders(zhCN[key]), `${key} 的占位符对不上`);
  }
});

test("清单里给设置页看的字段：每个工具四条都在，中文和 CATALOG 逐字一样，带中文的都翻了", () => {
  const expected = CATALOG.flatMap((entry) => CATALOG_FIELDS.map((field) => `catalog.${entry.name}.${field}`)).sort();
  const present = Object.keys(zhCN).filter((key) => key.startsWith("catalog.")).sort();
  assert.deepEqual(present, expected, "表里的 catalog.* 要正好是清单里每个工具的四条：清单里删了工具这里要跟着删，新加的工具这里要跟着加");
  for (const entry of CATALOG) {
    for (const field of CATALOG_FIELDS) {
      const key = `catalog.${entry.name}.${field}`;
      const original = entry[field] ?? "";
      assert.equal(zhCN[key], original, `${key} 的中文要和 CATALOG 逐字一样（改了清单这里要跟着改）`);
      // 本来就不带中文的（许可名、libtv 这种名字、空的内存提醒）英文照用；带汉字的英文必须换掉。
      if (CJK.test(original)) assert.notEqual(enUS[key], original, `${key} 的中文带汉字，英文不能照抄`);
      else assert.equal(enUS[key], original, `${key} 不带中文，英文照用原文`);
    }
  }
});

test("SQLLine（1.7.4）：catalog.sqlline 中英和清单逐字一样；requires / 卸载保护的报错中英都能拿到", async () => {
  const entry = catalogEntry("sqlline");
  assert.equal(
    entry.description,
    "SQLLine 1.12.0：命令行里的 SQL 控制台（JDBC），自带 SQLite、MySQL、PostgreSQL 三个 JDBC 驱动（sqlite-jdbc 3.55.0.0、mysql-connector-j 8.4.0、postgresql 42.7.15），能直接打开工作区里的 .sqlite / .db 文件，也能连 MySQL / PostgreSQL，是内置 SQLite 的高阶替代。它借外置 JDK 的 java 运行，要先装好并打开 JDK（外置）。下载约 19 MB、装好约 20 MB。",
  );
  assert.equal(zhCN["catalog.sqlline.displayName"], "SQLLine（外置）");
  assert.equal(zhCN["catalog.sqlline.description"], entry.description);
  assert.equal(zhCN["catalog.sqlline.license"], entry.license);
  assert.equal(
    entry.license,
    "BSD-3-Clause（SQLLine、JLine）+ Apache-2.0（sqlite-jdbc、jansi、JNA）+ GPL-2.0 with FOSS License Exception（mysql-connector-j）+ BSD-2-Clause（postgresql）",
  );
  assert.equal(zhCN["catalog.sqlline.memoryNote"], "建议 12 GB 内存及以上的手机使用。");
  assert.equal(enUS["catalog.sqlline.displayName"], "SQLLine (external)");
  assert.equal(
    enUS["catalog.sqlline.description"],
    "SQLLine 1.12.0: a command-line SQL console over JDBC with three JDBC drivers built in — SQLite (sqlite-jdbc 3.55.0.0), MySQL (mysql-connector-j 8.4.0) and PostgreSQL (postgresql 42.7.15). It opens .sqlite / .db files in the workspace directly, can connect to MySQL / PostgreSQL, and is a more capable alternative to the built-in SQLite. It runs on the external JDK's java, so install and switch on JDK (external) first. About 19 MB to download and about 20 MB installed.",
  );
  assert.equal(
    enUS["catalog.sqlline.license"],
    "BSD-3-Clause (SQLLine, JLine) + Apache-2.0 (sqlite-jdbc, jansi, JNA) + GPL-2.0 with FOSS License Exception (mysql-connector-j) + BSD-2-Clause (postgresql)",
  );
  assert.equal(enUS["catalog.sqlline.memoryNote"], "Recommended for phones with 12 GB of RAM or more.");
  const zhParams = { name: "SQLLine（外置）", requires: "JDK（外置）" };
  assert.match(toUser(() => t("cli.requiresMissing", zhParams)), /要先在「设置 → CLI」里装好并打开「JDK（外置）」/);
  assert.match(toUser(() => t("cli.requiresDisabled", zhParams)), /被停用/);
  assert.match(
    toUser(() => t("cli.removeBlocked", { name: "JDK（外置）", dependents: "SQLLine（外置）" })),
    /先.*卸载「SQLLine（外置）」/,
  );
  await withLanguage("en-US", async () => {
    assert.equal(
      toUser(() => t("cli.requiresMissing", { name: "SQLLine (external)", requires: "JDK (external)" })),
      "\"SQLLine (external)\" needs \"JDK (external)\" installed and switched on first: install and switch it on under Settings → CLI (it is not installed yet).",
    );
    assert.equal(
      toUser(() => t("cli.removeBlocked", { name: "JDK (external)", dependents: "SQLLine (external)" })),
      "\"JDK (external)\" is still used by \"SQLLine (external)\". Uninstall \"SQLLine (external)\" under Settings → CLI first, then remove \"JDK (external)\".",
    );
  });
});

test("ImageMagick：catalog.imagemagick 中英与清单一致，普通 PDF 优先内置路由、只补 PS/EPS 与页面图复杂后处理", async () => {
  const entry = catalogEntry("imagemagick");
  assert.equal(zhCN["catalog.imagemagick.description"], entry.description);
  assert.match(entry.description, /PS \/ EPS/);
  assert.match(entry.description, /PDF 页面图复杂后处理/);
  assert.match(entry.description, /pdftoppm/);
  assert.ok(!entry.description.includes("SVG / PDF"), "CATALOG 简介不应把 SVG / PDF 并列当普通 PDF 格式卖点");
  assert.ok(!/(?<!image)magick/i.test(entry.description), "CATALOG 简介不该写裸 magick 主入口");
  for (const needle of ["PS / EPS", "complex post-processing of PDF page images", "document_screenshot", "pdftoppm"]) {
    assert.ok(enUS["catalog.imagemagick.description"].includes(needle), `en-US imagemagick 简介缺少 ${needle}`);
  }
  assert.ok(!enUS["catalog.imagemagick.description"].includes("SVG / PDF"));
  assert.equal(toUser(() => t("catalog.imagemagick.description")), entry.description);
  await withLanguage("en-US", async () => {
    assert.equal(toUser(() => t("catalog.imagemagick.description")), enUS["catalog.imagemagick.description"]);
  });
});

test("SSH（1.7.4）：catalog.ssh 中英和清单逐字一样；设置页拿到的中文 / 英文和清单一致", async () => {
  const entry = catalogEntry("ssh");
  assert.equal(entry.displayName, "SSH（外置）");
  assert.equal(
    entry.description,
    "OpenSSH 10.0p2 客户端（Debian 13 官方包）：ssh / scp / sftp / ssh-keygen / ssh-keyscan / ssh-add / ssh-agent，能连远程主机执行命令、传文件、做端口转发，也能让 git 走 SSH；只能密钥认证、没有交互终端、只能连 IPv4。下载约 5 MB、装好约 15 MB。",
  );
  assert.equal(zhCN["catalog.ssh.displayName"], "SSH（外置）");
  assert.equal(zhCN["catalog.ssh.description"], entry.description);
  assert.equal(zhCN["catalog.ssh.license"], entry.license);
  assert.equal(zhCN["catalog.ssh.memoryNote"], "");
  assert.equal(enUS["catalog.ssh.displayName"], "SSH (external)");
  assert.equal(
    enUS["catalog.ssh.description"],
    "OpenSSH 10.0p2 client (official Debian 13 package): ssh / scp / sftp / ssh-keygen / ssh-keyscan / ssh-add / ssh-agent — run commands on remote hosts, transfer files, set up port forwarding, and let git use SSH; key-based authentication only, no interactive terminal, IPv4 only. About 5 MB to download and about 15 MB installed.",
  );
  assert.equal(enUS["catalog.ssh.license"], "OpenSSH license (BSD-style) + dependency licenses in LICENSES/");
  assert.equal(enUS["catalog.ssh.memoryNote"], "");
  assert.equal(entry.passwd, true);
  assert.equal(entry.skill, "cli-ssh");
  assert.equal(entry.glibc, "241");
  assert.equal(entry.version, "10.0p2");
  assert.equal(entry.downloadBytes, 5505680);
  assert.equal(entry.installedBytes, 15933391);
  assert.deepEqual(entry.programs, {
    scp: "bin/scp",
    sftp: "bin/sftp",
    "ssh-keygen": "bin/ssh-keygen",
    "ssh-keyscan": "bin/ssh-keyscan",
    "ssh-add": "bin/ssh-add",
    "ssh-agent": "bin/ssh-agent",
  });
  assert.deepEqual(Object.keys(entry).filter((key) => key.startsWith("catalog.")), []);
  assert.equal(entry.sha256, "45b395b589343e84b7562a78ee71851affc95515a63b85babb975af21dfb59cb");
  await withLanguage("en-US", async () => {
    assert.equal(toUser(() => t("catalog.ssh.displayName")), "SSH (external)");
    assert.equal(toUser(() => t("catalog.ssh.description")), enUS["catalog.ssh.description"]);
  });
  assert.equal(t("catalog.ssh.displayName"), "SSH（外置）");
});

test("t() 缺词条回落中文，绝不露出 key；占位符没给值就换成空串", async () => {
  const key = "cli.badRequest";
  const original = enUS[key];
  delete enUS[key];
  const quiet = console.error;
  console.error = () => {};
  try {
    await withLanguage("en-US", async () => {
      assert.equal(toUser(() => t(key)), zhCN[key], "英文缺这条时要回落中文");
      assert.equal(toUser(() => t("no.such.key")), "", "两张表都没有：回空串，不露 key");
      assert.equal(toUser(() => t("cli.notInstalled")), "\"\" is not installed", "没传参数：占位符换成空串，不露 {name}");
      assert.equal(toUser(() => t("cli.notInstalled", { name: undefined })), "\"\" is not installed");
      assert.equal(toUser(() => t("cli.notInstalled", { name: "curl" })), "\"curl\" is not installed");
      assert.equal(toUser(() => t("cli.noSuchMode", { name: "x", mode: "y", modes: "a, b" })), "\"x\" has no \"y\" mode (available: a, b)");
    });
  } finally {
    console.error = quiet;
    enUS[key] = original;
  }
  assert.equal(toUser(() => t(key)), zhCN[key]);
});

test("ZCODE_APP_LANG：没设、不认识的值一律中文，设了 en-US 才是英文", () => {
  assert.equal(LANGUAGE_ENV, "ZCODE_APP_LANG");
  assert.equal(languageFromEnv({}), "zh-CN");
  assert.equal(languageFromEnv({ ZCODE_APP_LANG: "" }), "zh-CN");
  assert.equal(languageFromEnv({ ZCODE_APP_LANG: "fr-FR" }), "zh-CN");
  assert.equal(languageFromEnv({ ZCODE_APP_LANG: "EN-US" }), "zh-CN", "大小写不对也算不认识");
  assert.equal(languageFromEnv({ ZCODE_APP_LANG: " en-US " }), "en-US");
  assert.equal(languageFromEnv({ ZCODE_APP_LANG: "zh-CN" }), "zh-CN");
  assert.equal(setLanguage("fr-FR"), "zh-CN");
  assert.equal(setLanguage("en-US"), "en-US");
  setLanguage("zh-CN");

  // 真起一个进程、按 main.mjs 的办法定语言：环境里没有这个变量时进程里取到的就是中文。
  const entry = JSON.stringify(pathToFileURL(join(i18nDir, "index.mjs")).href);
  const probe = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const i18n = await import(${entry}); const language = i18n.setLanguage(i18n.languageFromEnv()); console.log(JSON.stringify([language, i18n.toUser(() => i18n.t("cli.badRequest"))]));`,
    ],
    { env: { PATH: process.env.PATH }, encoding: "utf8" },
  );
  assert.equal(probe.status, 0, probe.stderr);
  assert.deepEqual(JSON.parse(probe.stdout), ["zh-CN", zhCN["cli.badRequest"]]);

  // 链路两头用的都是这个名字：main.mjs 启动时定语言，EngineEnv.kt 起引擎时设变量。
  const main = readFileSync(join(engineDir, "main.mjs"), "utf8");
  assert.match(main, /import \{[^}]*\blanguageFromEnv\b[^}]*\} from "\.\/i18n\/index\.mjs";/);
  assert.match(main, /const uiLanguage = setLanguage\(languageFromEnv\(\)\);/);
  const env = readFileSync(join(root, "android", "app", "src", "main", "java", "com", "tangzhuo", "zcode", "engine", "EngineEnv.kt"), "utf8");
  assert.ok(env.includes(`vars["${LANGUAGE_ENV}"]`), `EngineEnv.kt 里没有设 ${LANGUAGE_ENV}`);
});

test("给模型的那条路上 t() 一律中文，toUser 里面才按界面语言（跨 await 也带着，和模型的调用交错也不串）", async () => {
  await withLanguage("en-US", async () => {
    const tick = () => new Promise((done) => setTimeout(done, 5));
    assert.equal(t("cli.badRequest"), zhCN["cli.badRequest"]);
    assert.equal(toUser(() => t("cli.badRequest")), enUS["cli.badRequest"]);
    assert.equal(await toUser(async () => { await tick(); await tick(); return t("cli.badRequest"); }), enUS["cli.badRequest"]);
    assert.equal(t("cli.badRequest"), zhCN["cli.badRequest"], "出了 toUser 就恢复");
    const [user, model, userAgain] = await Promise.all([
      toUser(async () => { await tick(); return t("cli.badRequest"); }),
      (async () => { await tick(); return t("cli.badRequest"); })(),
      toUser(() => t("cli.noUrls")),
    ]);
    assert.deepEqual([user, model, userAgain], [enUS["cli.badRequest"], zhCN["cli.badRequest"], enUS["cli.noUrls"]]);
  });
  assert.equal(toUser(() => t("cli.badRequest")), zhCN["cli.badRequest"], "界面是中文时 toUser 里面也是中文");
});

test("optionalText：表里有才给（toUser 里按界面语言），没有回 undefined、不记日志", async () => {
  const quiet = console.error;
  const lines = [];
  console.error = (line) => lines.push(line);
  try {
    await withLanguage("en-US", async () => {
      assert.equal(toUser(() => optionalText("cli.badRequest")), enUS["cli.badRequest"]);
      assert.equal(optionalText("cli.badRequest"), zhCN["cli.badRequest"], "toUser 外面一律中文");
      // 测试往清单里塞的临时工具：表里没有它，要回 undefined 让调用方照用原文，而不是像 t() 那样报「缺词条」。
      assert.equal(toUser(() => optionalText("catalog.tzip.displayName")), undefined);
      assert.equal(toUser(() => optionalText("catalog.tzip.displayName", {})), undefined);
    });
    assert.deepEqual(lines, [], "optionalText 缺词条不记日志");
  } finally {
    console.error = quiet;
  }
});

test("代码里用到的键都在中文表里，传的参数名和占位符对得上", () => {
  const { found, unreadable } = callSites();
  assert.deepEqual(unreadable, [], "这几处 t(…) 的写法这个检查认不出：改一下写法，或者改这里的 paramsAfter");
  assert.ok(found.length > 100, `只找到 ${found.length} 处 t(…)，多半是扫描出了问题`);
  for (const site of found) {
    assert.ok(Object.hasOwn(zhCN, site.key), `${site.file}:${site.line} 用了表里没有的键 ${site.key}`);
    if (site.names === VARIABLE_PARAMS) continue; // 参数是个变量，键名看不到；真走一遍的那几组会走到这些地方
    assert.deepEqual([...site.names].sort(), placeholders(zhCN[site.key]), `${site.file}:${site.line} t("${site.key}") 的参数和占位符对不上`);
  }
  // catalog.* 的键是拼出来的（catalog.<工具名>.<字段>），这个扫描看不到：全不全由下面清单那一组对着 CATALOG 查。
  const used = new Set(found.map((site) => site.key));
  const unused = Object.keys(zhCN).filter((key) => !used.has(key) && !key.startsWith("catalog."));
  assert.deepEqual(unused, [], "表里有、代码里没人用的键");
  console.log(`      扫了 ${new Set(found.map((site) => site.file)).size} 个脚本、${found.length} 处 t(…)，键 ${used.size} 个都用到`);
});

test("engine/i18n 在打包清单里，index.mjs import 的表都在", () => {
  const build = readFileSync(join(engineDir, "build-engine.mjs"), "utf8");
  const line = 'await cp(join(engineDir, "i18n"), join(stageDir, "i18n"), { recursive: true });';
  // 单独一行、前面只有 await（test-engine-package 的规矩：写进 if / for 里的拷贝它不认）。行尾可以带一句注释。
  assert.ok(
    build.split("\n").some((text) => text.trim() === line || text.trim().startsWith(`${line} //`)),
    `build-engine.mjs 里少了这一行（要单独写在一行上）：${line}`,
  );
  const index = readFileSync(join(i18nDir, "index.mjs"), "utf8");
  const tables = [...index.matchAll(/import \w+ from "\.\/([\w-]+)\.mjs";/g)].map((match) => match[1]);
  assert.deepEqual(tables, ["en-US", "zh-CN"]);
  for (const table of tables) assert.ok(existsSync(join(i18nDir, `${table}.mjs`)), `engine/i18n 里没有 ${table}.mjs`);
  assert.match(index, /const TABLES = \{ "zh-CN": zhCN, "en-US": enUS \};/, "登记语言的清单：加一种语言就在这里加一项");
});

test("CLI 的英文报错不会撞上 App 那边按词改写的规则（CliStore.friendlyError 只看第一行）", () => {
  for (const [key, value] of Object.entries(enUS)) {
    if (!/^(cli|tar|deb)\./.test(key)) continue;
    const firstLine = value.split("\n")[0];
    const lower = firstLine.toLowerCase();
    for (const word of APP_REWRITES_FIRST_LINE) assert.equal(lower.includes(word), false, `${key} 的第一行里有「${word}」`);
    for (const prefix of ["java.", "javax.", "kotlin.", "kotlinx.", "android.", "org.json.", "error:", "typeerror:", "syntaxerror:"]) {
      assert.equal(lower.startsWith(prefix), false, `${key} 的第一行以「${prefix}」开头`);
    }
    assert.equal(firstLine.includes("Exception:"), false, key);
    assert.equal(firstLine.includes("Unexpected JSON token"), false, key);
  }
});

test("真走一遍：界面是英文时设置页拿到英文，同一段代码在模型那条路上还是中文", async () => {
  const work = mkdtempSync(join(tmpdir(), "zcode-i18n-"));
  const servers = [];
  try {
    // CLI：经管理接口（设置页走的路）进来是英文；不经过接口直接调（模型那一侧、测试）是中文。
    const context = { appDir: join(work, "app"), engineDir, nativeDir: work, cacheDir: work, log: () => {} };
    const admin = "a".repeat(64);
    const request = { method: "POST", url: "/cli/set-enabled", authorization: `Bearer ${admin}`, body: JSON.stringify({ name: "nope", enabled: true }) };
    // 安装任务是异步的：设置页点「安装」时任务在 toUser 里起，之后自己一路 await 下去（测速、下载），失败原因照样按界面语言。
    // 这里每次网络请求都直接失败，走到「下载失败」那一步就停。
    const installFails = async () => {
      const started = toUser(() =>
        startInstallJob("curl", {
          appDir: context.appDir,
          cacheDir: work,
          fetchImpl: async () => {
            throw new Error("boom");
          },
          statfsImpl: () => ({ bavail: 1e9, bsize: 4096 }),
          speedtestTimeoutMs: 300,
        }),
      );
      assert.equal(started.ok, true);
      const job = await waitForInstallJob();
      assert.equal(job.phase, "failed");
      return job.error;
    };
    await withLanguage("en-US", async () => {
      const reply = await cliRespond(admin, request, context);
      assert.equal(reply.status, 200);
      assert.equal(reply.body.error, "\"nope\" is not installed");
      const garbage = await cliRespond(admin, { method: "POST", url: "/cli/remove", authorization: `Bearer ${admin}`, body: "{" }, context);
      assert.equal(garbage.body.error, "Malformed request.");
      assert.throws(() => settingsSetEnabled("nope", true, context), /没有装「nope」/);
      assert.equal(await installFails(), "Download failed: boom");
    });
    assert.equal((await cliRespond(admin, request, context)).body.error, "没有装「nope」");
    assert.equal(await installFails(), "下载失败：boom");

    // 无线调试：配过对、但那台设备不在（127.0.0.1 的 1 号端口没人听）。
    const home = join(work, "adbw");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "devices.json"), JSON.stringify([PAIRED]));
    const server = createAdbwServer({ home, log: () => {}, scanOptions: TINY_SCAN });
    servers.push(server);
    const token = "d".repeat(64);
    const pair = (body) => adbwRespond(server, token, { method: "POST", url: "/adbw/pair", authorization: `Bearer ${token}`, body: JSON.stringify(body) });
    await withLanguage("en-US", async () => {
      assert.equal((await pair({ host: "1.2.3.4:5", port: 1, code: "123456" })).body.error, "Enter only the IP address; the port is given separately. Got \"1.2.3.4:5\".");
      const only = await pair({ host: "127.0.0.1", port: 37000, code: "" });
      assert.equal(only.body.ok, false);
      assert.match(only.body.error, /^Cannot connect to 127\.0\.0\.1:37000 \(.+\)\.\nCheck: is the address the IP address & port/);
      // 同一个 server：模型那条路报的是中文。
      const outcome = await server.callTool("adbw_connect", {});
      assert.equal(outcome.isError, true);
      assert.match(outcome.text, /^无法完成：连不上 127\.0\.0\.1：上次用的端口 1 连不上，在这个地址上也没有找到能用的调试端口。/);
      assert.equal(outcome.text.includes("no usable debugging port"), false);
    });
    const zhOnly = await pair({ host: "127.0.0.1", port: 37000, code: "" });
    assert.match(zhOnly.body.error, /^连不上 127\.0\.0\.1:37000（.+）。\n检查：地址是不是那台手机「无线调试」主页上现在显示的 IP:端口/);
  } finally {
    for (const server of servers) server.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test("真走一遍：本机钥匙解不开时，设置页和模型各看各的语言", async () => {
  const work = mkdtempSync(join(tmpdir(), "zcode-i18n-"));
  const servers = [];
  try {
    const home = join(work, "adbw");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "devices.json"), JSON.stringify([PAIRED]));
    const xor = (buffer) => Buffer.from(buffer).map((byte) => byte ^ 0x5a);
    const good = { wrap: async (plain) => xor(plain), unwrap: async (sealed) => xor(sealed) };
    const first = createAdbwServer({ home, vault: good, log: () => {}, scanOptions: TINY_SCAN });
    assert.equal((await first.status()).identityOk, true);
    first.close();
    const broken = createAdbwServer({ home, vault: { ...good, unwrap: async () => { throw new Error("keystore said no"); } }, log: () => {}, scanOptions: TINY_SCAN });
    servers.push(broken);
    await withLanguage("en-US", async () => {
      const status = await broken.status();
      assert.equal(status.identityOk, false);
      assert.equal(
        status.identityError,
        "This phone's key cannot be decrypted: keystore said no. Most likely the system keystore changed (a factory reset or a different device). Pair again under Settings → Permissions → Remote debugging → Wireless debugging.",
      );
      assert.match((await broken.callTool("adbw_shell", { command: "id" })).text, /^无法完成：本机钥匙解不开：keystore said no。多半是系统密钥库变了/);
    });
    assert.match((await broken.status()).identityError, /^本机钥匙解不开：keystore said no。多半是系统密钥库变了/);
  } finally {
    for (const server of servers) server.close();
    rmSync(work, { recursive: true, force: true });
  }
});

test("真走一遍：英文界面下 /cli/list 里工具的名字、说明、许可、内存提醒是英文，报错里带的工具名也是；中文下和清单原文一字不差", async () => {
  const work = mkdtempSync(join(tmpdir(), "zcode-i18n-"));
  try {
    const appDir = join(work, "app");
    // 注册表里记着两台：jdk（清单里有，程序目录不在，算坏记录）和 ghost（清单里已经没有的工具）。名字那一栏两种都要对。
    mkdirSync(join(appDir, "files", "cli"), { recursive: true });
    const record = (name, version, executable, mode) => ({ name, version, kind: "glibc", executable, installedAt: "2026-12-16T00:00:00Z", sha256: null, enabled: true, mode, skill: null });
    writeFileSync(join(appDir, "files", "cli", "registry.json"), JSON.stringify({ jdk: record("jdk", "21.0.13.1", "bin/java", "necessary"), ghost: record("ghost", "0.0.1", "bin/ghost", null) }));
    const list = async () => (await cliRespond(ADMIN, { method: "GET", url: "/cli/list", authorization: `Bearer ${ADMIN}` }, { appDir })).body;
    const shown = ({ displayName, description, license, memoryNote }) => ({ displayName, description, license, memoryNote });
    const inTable = (language, entry) => Object.fromEntries(CATALOG_FIELDS.map((field) => [field, language[`catalog.${entry.name}.${field}`]]));
    const original = (entry) => ({ displayName: entry.displayName, description: entry.description, license: entry.license ?? null, memoryNote: entry.memoryNote ?? null });
    const jdk = catalogEntry("jdk");
    // 空间预检按「压缩包 + 解压后 + 100 MB」算，报错里带着工具名。
    const mbText = (bytes) => `${Math.ceil(bytes / 1048576)} MB`;
    const needs = mbText(jdk.downloadBytes + jdk.installedBytes + 100 * 1024 * 1024);
    const almostFull = { statfsImpl: () => ({ bavail: 10, bsize: 4096 }) };

    await withLanguage("en-US", async () => {
      const view = await list();
      assert.equal(view.installed.find((tool) => tool.name === "jdk").displayName, "JDK (external)");
      assert.equal(view.installed.find((tool) => tool.name === "ghost").displayName, "ghost", "清单里已经没有的工具照用它原来的名字");
      assert.deepEqual(view.available.map((tool) => tool.name).sort(), CATALOG.filter((entry) => entry.name !== "jdk").map((entry) => entry.name).sort());
      for (const tool of view.available) assert.deepEqual(shown(tool), inTable(enUS, catalogEntry(tool.name)), tool.name);
      // 给模型的那一份（listView）照旧是清单原文。
      assert.equal(listView(appDir).installed.find((tool) => tool.name === "jdk").displayName, "JDK（外置）");
      assert.equal(listView(appDir).available.find((tool) => tool.name === "rust").displayName, "Rust（外置）");
      assert.equal(await installError(appDir, "jdk", almostFull), `Not enough storage (about 1 MB free; "JDK (external)" needs at least ${needs}). Free up some space and try again.`);
      // 「正在装 X」：先让一个任务卡在下载上，再点一次。
      let release;
      const gate = new Promise((done) => {
        release = done;
      });
      const stalled = toUser(() => startInstallJob("jdk", { appDir, cacheDir: appDir, statfsImpl: PLENTY_OF_SPACE, fetchImpl: async () => { await gate; return new Response("nope", { status: 200 }); } }));
      assert.equal(stalled.ok, true);
      const again = toUser(() => startInstallJob("jdk", { appDir, cacheDir: appDir, statfsImpl: PLENTY_OF_SPACE }));
      assert.equal(again.error, '"JDK (external)" is being installed. Wait for it to finish; only one install can run at a time.');
      release();
      assert.equal((await waitForInstallJob()).phase, "failed");
    });
    const view = await list();
    for (const tool of view.available) assert.deepEqual(shown(tool), original(catalogEntry(tool.name)), `${tool.name} 的中文要和清单原文一字不差`);
    assert.equal(view.installed.find((tool) => tool.name === "jdk").displayName, "JDK（外置）");
    assert.equal(await installError(appDir, "jdk", almostFull), `存储空间不够（当前可用约 1 MB，安装「JDK（外置）」至少需要 ${needs}），请清理空间后再试。`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("真走一遍：zip 安装包打不开时，设置页拿到的失败原因英文按读取器的 code 说、中文和读取器的原话一字不差", async () => {
  const work = mkdtempSync(join(tmpdir(), "zcode-i18n-"));
  const appDir = join(work, "app");
  // 每一种：[说明, 安装包的字节, 期望的英文（参数是读取器的中文原话）]。前两种在打开安装包时就报，后两种在取条目时才报。
  const cases = [
    ["不是 zip", Buffer.from("this is not a zip file, just text that passes the size and sha256 check and then fails to open"), () => "The installer is not a valid zip file (no end-of-central-directory record was found); it may be damaged."],
    ["条目超过 64 个", makeZip(Array.from({ length: 70 }, (_, index) => [`tool-1.0/f${index}`, ""])), (raw) => `The installer has too many entries (the limit is 64). Details: ${raw}`],
    ["条目是加密的", makeZip([["tool-1.0/tool", "x"]], { flags: 0x1 }), () => 'The entry "tool-1.0/tool" in the installer is encrypted.'],
    ["压缩方式不支持", makeZip([["tool-1.0/tool", "x"]], { method: 99 }), (raw) => `The entry "tool-1.0/tool" in the installer uses a compression method that is not supported. Details: ${raw}`],
  ];
  try {
    for (const [index, [label, bytes, english]] of cases.entries()) {
      await withTempZipTool(`tbad${index}`, bytes, async (entry) => {
        // 读取器自己的原话：安装器在中文下要一个字不差地带到设置页。
        const raw = readerMessage(work, bytes, entry.entry);
        assert.match(raw, /[\u4e00-\u9fff]/, `${label}：读取器自己没报中文的错，这组用例失效了`);
        await withLanguage("en-US", async () => {
          assert.equal(await installError(appDir, entry.name, { fetchImpl: serve(bytes) }), english(raw), label);
        });
        assert.equal(await installError(appDir, entry.name, { fetchImpl: serve(bytes) }), raw, `${label}：中文要和读取器的原话一字不差`);
      });
    }
    assert.equal(CATALOG.some((entry) => entry.name.startsWith("tbad")), false, "临时加进清单的工具要删干净");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

let passed = 0;
let failure;
for (const { name, body } of tests) {
  try {
    await body();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    failure = `失败：${name}\n${error && error.stack ? error.stack : error}`;
    break;
  }
}
setLanguage("zh-CN");
if (failure) {
  console.error(failure);
  process.exit(1);
}
console.log(`ok：${passed} 组检查全部通过（中英各 ${Object.keys(zhCN).length} 条）`);
process.exit(0);
