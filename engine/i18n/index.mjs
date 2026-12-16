// 引擎里回给设置页的文案，按界面语言取（1.6.9 加英文）。
//
// 收的只有「设置 → CLI」的安装 / 卸载 / 开关 / 换档的进度和报错、清单里给设置页看的字段（名字、说明、许可、内存提醒），
// 和「设置 → 权限 → 无线调试」里由引擎给出的提示。
// 给模型看的（工具说明、cli_run 的结果、护栏的拒绝、MCP 的报错、技能）不翻：中文技能靠那些话里的关键字判断，
// 翻了就对不上。只进日志的也不在这里。
//
// 语言从环境变量 ZCODE_APP_LANG 来：App 起引擎时设（EngineEnv.kt），值是「设置 → 外观 → 界面语言」里选的那种
// （zh-CN / en-US）。main.mjs 启动时读一次、定下来，后面起的服务都用这一份——所以切了界面语言要重启引擎才换得过来。
// 没设、或者不认识的值一律中文：老用户零变化。
//
// t() 分两条路，看这段代码是回给谁的：
//   - 在 toUser(() => …) 里面（设置页的请求）：按界面语言取；
//   - 在外面（模型的请求、启动、日志、测试直接调）：一律中文。无线调试的 tools.mjs / state.mjs 两条路共用，
//     所以不能只看「设没设英文」，要看这一次调用是替谁跑的。
//
// 加一种语言：照 zh-CN.mjs 的键另写一份 <语言>.mjs，在下面 TABLES 里登记一行。缺词条回落中文，绝不露出 key。
// 占位符写成 {name}，各语言用同一套名字。
import { AsyncLocalStorage } from "node:async_hooks";
import enUS from "./en-US.mjs";
import zhCN from "./zh-CN.mjs";

/** 界面语言的清单（数据，不是代码分支）。第一种是回落用的中文。 */
const TABLES = { "zh-CN": zhCN, "en-US": enUS };
const DEFAULT_LANGUAGE = "zh-CN";

/** 界面进程起引擎时放语言的环境变量。 */
export const LANGUAGE_ENV = "ZCODE_APP_LANG";

let current = DEFAULT_LANGUAGE;

/** 「这一次调用是回给设置页的」这个标记：设置页的请求进来时打上，它里面起的异步操作一路带着。 */
const audience = new AsyncLocalStorage();

const known = (tag) => typeof tag === "string" && Object.hasOwn(TABLES, tag);

/** App 设的语言；没设、或者清单里没有的（坏数据、以后才加的语言）回落中文。 */
export function languageFromEnv(env = process.env) {
  const tag = typeof env[LANGUAGE_ENV] === "string" ? env[LANGUAGE_ENV].trim() : "";
  return known(tag) ? tag : DEFAULT_LANGUAGE;
}

/** 定下当前语言（main.mjs 启动时调一次）。认不出的值回落中文。返回最后定下的语言。 */
export function setLanguage(tag) {
  current = known(tag) ? tag : DEFAULT_LANGUAGE;
  return current;
}

/** 在 [run] 里面，t() 按界面语言取：设置页的请求从这儿进去。返回 run 的结果（同步的值或 Promise 都行）。 */
export function toUser(run) {
  return audience.run(true, run);
}

/** 报过一次的问题不重复刷日志。 */
const reported = new Set();

function report(problem) {
  if (reported.has(problem)) return;
  reported.add(problem);
  console.error(`[i18n] ${problem}`);
}

function pick(table, key) {
  return table && Object.hasOwn(table, key) && typeof table[key] === "string" ? table[key] : undefined;
}

function fill(key, template, params) {
  if (!template.includes("{")) return template;
  return template.replace(/\{(\w+)\}/g, (all, name) => {
    if (!params || !Object.hasOwn(params, name) || params[name] === undefined) {
      report(`词条 ${key} 的占位符 {${name}} 没有给值`);
      return "";
    }
    return String(params[name]);
  });
}

/**
 * 取一条回给设置页的文案。[params] 的键就是占位符的名字。
 * 在 toUser 里按界面语言取，缺词条回落中文；在外面一律中文。两张表都没有（test-i18n 会拦）回空串，不露 key。
 */
export function t(key, params) {
  const template = pick(audience.getStore() ? TABLES[current] : undefined, key) ?? pick(zhCN, key);
  if (template === undefined) {
    report(`缺词条 ${key}`);
    return "";
  }
  return fill(key, template, params);
}

/**
 * 「有才换」的取法：和 t() 一样在 toUser 里才按界面语言取，但两张表里没有这一条时回 undefined、不记日志，调用方照用原文。
 * 给中文原文在别处的文案用——清单里给设置页看的字段（cli/catalog-text.mjs）：中文在 cli/state.mjs 的 CATALOG 里，那边是给
 * 模型看的；测试还会往清单里塞临时工具，表里本来就没有它们。和 t() 一样绝不露出 key。
 */
export function optionalText(key, params) {
  const template = pick(audience.getStore() ? TABLES[current] : undefined, key) ?? pick(zhCN, key);
  return template === undefined ? undefined : fill(key, template, params);
}
