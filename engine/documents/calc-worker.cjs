"use strict";
// 算 Excel 公式的 worker 线程：读 → 算 →（要写回的话）写到临时文件。结果只经 parentPort.postMessage 交给主线程
// （engine/documents/server.mjs 起它、等它、到点 terminate 它；写回时的 rename 由主线程做）。
//
// 为什么放 worker：xlsx-calc 是同步计算的，公式一重（几千个整列求和）会把线程卡住几十秒。放在 worker 里，到点 terminate，
// 文档服务的主线程照常回 ping、照常读文档。worker 用完就销毁，这一趟占的内存（几千行的表峰值 300 MB 上下）全还给系统。
//
// stdout 是 MCP 的协议通道，混进一行不是 JSON-RPC 的东西协议就坏了。两道保险：
//   1. 主线程起这个 worker 时给了 stdout: true——worker 的 stdout 不会被自动接到父进程的 stdout 上（不给这个选项的话默认是接的）；
//   2. calc.mjs 在算的那一段把 console.log 换走了（xlsx-calc 引用到错误格时会 console.log）。
// 这个文件里自己也不往 stdout 写任何东西；出错只用 parentPort.postMessage 回一句话。
const fs = require("node:fs");
const path = require("node:path");
const { parentPort, workerData } = require("node:worker_threads");

const { LIMITS } = require("./limits.mjs");
const { calculate, loadModel, showValue, writeBack } = require("./calc.mjs");
const { openZip } = require("./zip.mjs");

/** 报告里每一类最多列这么多条（总数在 totals 里）。 */
const LIST_LIMIT = 60;

function statOf(file) {
  try {
    return fs.statSync(file);
  } catch {
    return null;
  }
}

/** sheet 参数：工作表名，或者从 1 起的序号。返回表名；给了但找不到返回 undefined。 */
function resolveSheet(model, spec) {
  if (!spec) return null;
  const text = String(spec);
  const index = /^\d+$/.test(text) ? Number(text) : NaN;
  if (Number.isInteger(index) && index >= 1 && index <= model.sheets.length) return model.sheets[index - 1].name;
  return model.sheets.some((sheet) => sheet.name === text) ? text : undefined;
}

function main() {
  const { file, tempOut = null, sheet = null, maxRows = LIMITS.calcDefaultRows } = workerData;
  let engine;
  try {
    // 按引擎目录的固定位置找公式引擎，不靠 NODE_PATH（那是给模型脚本的；项目自己的 node_modules 也不该抢了这个名字）。
    engine = require(path.join(__dirname, "..", "vendor", "office", "node_modules", "xlsx-calc"));
  } catch (error) {
    throw new Error(`这个引擎包里没有公式引擎（vendor/office/node_modules/xlsx-calc），算不了公式：${error.message}`);
  }

  const before = statOf(file);
  if (!before) throw new Error(`找不到文件：${file}`);
  if (!before.isFile()) throw new Error(`不是一个文件：${file}`);
  if (before.size === 0) throw new Error(`这个文件是空的：${file}`);
  if (before.size > LIMITS.maxFileBytes) {
    throw new Error(`文件有 ${(before.size / 1048576).toFixed(0)} MB，超过能处理的上限（${LIMITS.maxFileBytes / 1048576} MB）`);
  }

  const loadAt = performance.now();
  const zip = openZip(file, LIMITS);
  // 读完再看一眼：读的过程中文件要是被别的程序改了，算出来的东西和文件对不上，这次就不算。
  const after = statOf(file);
  if (!after || after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
    throw new Error("读文件的时候它正在被别的程序改写，这次不算。等它存完再调一次");
  }
  const model = loadModel(zip);
  const loadMs = performance.now() - loadAt;
  const sheetFilter = resolveSheet(model, sheet);
  if (sheet && sheetFilter === undefined) {
    throw new Error(`没有叫「${sheet}」的工作表。有的是：${model.sheets.map((item) => item.name).join("、")}`);
  }
  const result = calculate(model, engine);
  const timing = { loadMs: Math.round(loadMs + result.buildMs), calcMs: Math.round(result.calcMs + result.diagnoseMs), writeMs: 0 };

  const t = {
    targets: result.targets.length,
    cached: result.cachedFormulas,
    skipped: result.skipped.length,
  };
  t.formulas = t.targets + t.cached + t.skipped;
  t.computed = result.counted.computed;
  t.errors = result.counted.errors;
  t.untouched = result.counted.untouched;
  t.unsupported = result.unsupported.length;

  // sheet 参数只影响「列出哪些格」：别的表照算（可能被引用到），只是结果不列出来。
  const errors = [];
  const unsupported = [];
  const untouched = [];
  const skipped = [];
  const rows = [];
  for (const item of result.skipped) {
    if (skipped.length < LIST_LIMIT) skipped.push({ cell: `${item.sheet}!${item.ref}`, reason: item.reason, formula: String(item.formula ?? "").slice(0, 120) });
  }
  for (const target of result.targets) {
    const cell = `${target.sheet}!${target.ref}`;
    const formula = String(target.cell.formula).slice(0, 120);
    const listed = sheetFilter === null || target.sheet === sheetFilter;
    if (target.unsupported) {
      if (listed && unsupported.length < LIST_LIMIT) unsupported.push({ cell, formula, functions: target.unsupported });
    } else if (target.engineError || target.entry.v === undefined) {
      // 没算出结果的：循环引用、引擎内部出错、认不了的写法。
      if (listed && untouched.length < LIST_LIMIT) untouched.push({ cell, formula, reason: target.reason });
    } else if (target.entry.t === "e") {
      if (listed && errors.length < LIST_LIMIT) errors.push({ cell, formula, value: target.entry.w || "#ERROR!" });
    } else if (listed && rows.length < maxRows) {
      rows.push({ cell, formula, value: showValue(target.entry) });
    }
  }

  const report = {
    file,
    name: path.basename(file),
    sheetFilter,
    totals: t,
    timing,
    errors,
    unsupported,
    untouched,
    untouchedOther: t.untouched - t.unsupported,
    skipped,
    rows,
    engineLogs: result.logs.length,
    wrote: false,
    writtenCells: 0,
    unwritable: 0,
    outBytes: 0,
  };

  if (tempOut) {
    // 只在真的有格子要写的时候才产生临时文件；一个都不用写就不落盘（主线程也就不会 rename）。
    const written = writeBack(model, result, tempOut);
    timing.writeMs = Math.round(written.writeMs);
    report.wrote = written.written.length > 0;
    report.writtenCells = written.written.length;
    report.unwritable = written.skippedValues;
    report.outBytes = written.bytes;
  }
  zip.close();
  return report;
}

try {
  parentPort.postMessage({ ok: true, report: main() });
} catch (error) {
  parentPort.postMessage({ ok: false, error: error && error.message ? error.message : String(error) });
}
