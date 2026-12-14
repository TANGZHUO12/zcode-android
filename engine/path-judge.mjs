// 本机路径的范围判定（1.6.8）：媒体桥（:media 那个进程去打开的）和无线调试（引擎进程自己读写的）共用。
//
// 规则只有一个来源：file-guard.cjs 的判定函数（经 guard-rules.cjs 的 borrowRuleFunction 借出来），这里一个字不抄目录名单。
// 拿不到判定函数时 borrowPathRules 给回的 rules 是 null，调用方一律拒绝带路径的操作——判不了就不放，不能悄悄退成
// 「什么都不查」（媒体桥 1.6.6 起就是这么定的）。
//
// 无线调试的三个带本机路径的工具（adbw_push / adbw_pull / adbw_install）跑在引擎进程里，不受两层护栏约束；1.6.8 之前
// 它们只把路径 resolve 了一下，模型能把本机任意可读的文件（偏好里的令牌、无线调试的私钥）推到对方设备，或把文件写进
// 任意目录——而工具说明里写着「本机文件要在工作区或 Download 里」。1.6.8 起这三个也过这里的判定。
import { createRequire } from "node:module";
import { lstatSync, readlinkSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";

const require = createRequire(import.meta.url);

const MAX_LINK_HOPS = 40;
export const OUT_OF_SCOPE = "它在允许读写的范围之外";
export const PROTECTED = "它是受保护的目录";
export const READ_ONLY = "它是只读的位置（系统目录只许读）";
export const SCOPE_HINT = "能读写的是工作区和 Download 文件夹；范围在「设置 → 权限 → 文件访问范围」里调。";

const codeOf = (error) => (error && error.code ? error.code : error && error.message ? error.message : String(error));

/**
 * 这条路径有没有经过 /proc：字面上以 /proc 开头，或者中间某一级符号链接指到 /proc 下面。
 *
 * /proc/self/… 这类链接在两个进程里指向的不是同一处（各自的当前目录、打开的文件各是各的）：这里解析出来判过了，
 * 那边照原样打开的却可能是另一个文件——工作区里一个指向 /proc/self/cwd/… 的链接就能绕过判定。
 */
function viaProc(absolute) {
  // 已经走过的各级：都不是链接，或者链接已经解开了。
  let walked = [];
  let pending = absolute.split("/").filter(Boolean);
  for (let hops = 0; pending.length > 0; ) {
    const name = pending.shift();
    if (name === ".") continue;
    if (name === "..") {
      walked.pop();
      continue;
    }
    walked.push(name);
    if (walked[0] === "proc") return true;
    const prefix = `/${walked.join("/")}`;
    let info;
    try {
      info = lstatSync(prefix);
    } catch {
      return false; // 这一级不存在（或者看不到）：它下面不会再有链接
    }
    if (!info.isSymbolicLink()) continue;
    if (++hops > MAX_LINK_HOPS) return true;
    let target;
    try {
      target = readlinkSync(prefix);
    } catch {
      return true; // 是链接却读不到它指向哪：看不明白了，不放
    }
    // 这一级换成它的目标：绝对目标从头走，相对目标接在它所在的目录后面。
    if (target.startsWith("/")) walked = [];
    else walked.pop();
    pending = [...target.split("/").filter(Boolean), ...pending];
  }
  return false;
}

/** check() 已经拒了，这里只挑一句话说清为什么（放不放是 check() 定的，这里不动它的结论）。 */
function reasonFor(rules, real, writing) {
  if (rules.isProtected(real)) return PROTECTED;
  if (writing && rules.classify(real) !== "none") return READ_ONLY;
  return OUT_OF_SCOPE;
}

/**
 * 借文件护栏的判定函数。返回 { scope, rules, error }：rules 拿不到时是 null（error 里是原因的第一行），调用方按拒绝处理。
 */
export function borrowPathRules({ engineDir, env }) {
  const scope = env.ZCODE_P26_FILE_SCOPE || "downloads";
  try {
    if (!env.ZCODE_P26_APP_DIR) throw new Error("no app dir in the environment (ZCODE_P26_APP_DIR)");
    const { borrowRuleFunction } = require(join(engineDir, "guard-rules.cjs"));
    const create = borrowRuleFunction(engineDir, env);
    if (!create) throw new Error("file-guard.cjs did not provide its rule function");
    const created = create({ scope, appDir: env.ZCODE_P26_APP_DIR, env });
    for (const name of ["realPath", "check", "isProtected", "classify"]) {
      if (typeof created[name] !== "function") throw new Error(`the rule function has no ${name}()`);
    }
    return { scope, rules: created, error: null };
  } catch (error) {
    // 只取错误的第一行：找不到模块的错误带着整个 require 栈，多行。
    return { scope, rules: null, error: String(error && error.message).split("\n")[0] };
  }
}

/**
 * 判一个本机路径。返回 { problem, real }：problem 是拒绝的原因（大白话，给调用方看的），允许时是 null；
 * real 是解析后的真实路径（判过之后才有）。
 * [where] 是这句话里怎么称呼这个路径（比如「参数 path 的路径」）；[writing] 是按写判还是按读判。
 */
export function judgeLocalPath({ rules, scope, value, writing, where, cwd = process.cwd() }) {
  if (typeof value !== "string" || value === "") return { problem: `${where}不是一个路径（要是非空的字符串）`, real: null };
  if (!isAbsolute(value)) return { problem: `${where}「${value}」不是绝对路径（相对路径要先按项目目录解析成绝对路径）`, real: null };
  // 只认已经展开的绝对路径。带 .. 的在这里判的和在那边打开的可能不是同一个文件：判定函数先把 .. 按字面消掉再解析，
  // 内核却是先跟着链接走、再退一级——「指向秘密目录里面某一级的链接 /.. /密钥」字面上看在工作区里，打开的却是密钥。
  if (normalize(value) !== value) return { problem: `${where}「${value}」带着 . 或 ..：请写成展开后的绝对路径`, real: null };
  if (viaProc(value)) return { problem: `${where}「${value}」经过了 /proc：这种路径判不了（两个进程里指向的不是同一处）`, real: null };
  let real;
  try {
    real = rules.realPath(value);
  } catch (error) {
    return { problem: `${where}「${value}」解析不出真实路径（${codeOf(error)}）`, real: null };
  }
  let denial = null;
  if (scope === "storage") {
    // 「整个存储」那一档引擎护栏不限范围，这里只挡受保护的目录——秘密目录都在受保护名单里（做法同 go-wasi.mjs）。
    if (rules.isProtected(real)) denial = { code: "EACCES" };
  } else {
    try {
      // 'readFile' / 'writeFile' 不在判定函数的「只读探测」名单里：目录不会被当成「问在不在」放行，按范围判。
      rules.check(real, writing ? "rw" : "ro", writing ? "writeFile" : "readFile", cwd);
    } catch (error) {
      denial = error;
    }
  }
  if (denial) {
    const reason = denial && denial.code === "EACCES" ? reasonFor(rules, real, writing) : `护栏没能判定它（${codeOf(denial)}）`;
    return { problem: `${where}「${value}」${writing ? "写" : "读"}不了——${reason}。${reason === OUT_OF_SCOPE ? SCOPE_HINT : ""}`, real };
  }
  return { problem: null, real };
}
