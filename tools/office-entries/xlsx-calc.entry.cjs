// xlsx-calc 的打包入口。tools/build-office-bundles.mjs 把它和 xlsx-calc、@formulajs/formulajs 一起用 esbuild 打成
// engine/vendor/office/node_modules/xlsx-calc/index.js，给文档服务的 xlsx_calc / xlsx_calc_write 用
// （engine/documents/calc-worker.cjs 按固定位置 require 这个包）。
//
// 这是我们自己的几十行胶水，不改任何一个库的代码（能不打补丁就不打）。三件事，每一件都对应一个实测踩到的坑：
//   1. 同名函数以 @formulajs/formulajs 为准。xlsx-calc 自带的那几十个里有几个是坏的：SUMIF(A1:A4,">2") 给 0（只做字符串相等）、
//      CORREL(x,x) 给 0.167、DAY(DATE(2026,12,14)) 在东八区给 13（用了 UTC 的取日函数）。
//   2. Excel 2010 把一批函数改成了带点的名字，@formulajs/formulajs 4 只导出去掉点的新名字（VAR.S → VARS、RANK.EQ → RANKEQ…）。
//      这里把公式里会出现的名字接到库真实的导出上，库里没有的宁可不给。
//   3. 要把参数里的错误接住的几个函数登记成 raw 函数（拿到的是没求值的参数对象，自己 try/catch）。
//      xlsx-calc 自带的 ISERROR 是靠「函数的 .name 是不是 iserror」来认的——esbuild --minify 一改名字就失效
//      （实测压缩后 ISERROR(1/0) 算成 #DIV/0!）；IFNA 两个库都没接住。
//
// 这个文件里只能按包名 require：esbuild 是从入口文件所在的目录往上找 node_modules 的，所以打包脚本先把它拷进
// 装好依赖的临时工程再打（直接打仓库里这一份会报找不到 xlsx-calc）。不要写任何路径，也不要有输出。
"use strict";

const XLSX_CALC = require("xlsx-calc");
const functions = require("@formulajs/formulajs");

// 1. 同名函数以 @formulajs/formulajs 为准。
XLSX_CALC.import_functions(functions, { override: true });

// 2. 新旧函数名的别名。左边是公式里会出现的名字，右边是库里真实的导出名（库里没有的就跳过）。
const ALIAS = {
  "VAR.S": "VARS", "VAR.P": "VARP", "VAR": "VARS",
  "STDEV.S": "STDEVS", "STDEV.P": "STDEVP",
  "RANK.EQ": "RANKEQ", "RANK.AVG": "RANKAVG", "RANK": "RANKEQ",
  "PERCENTILE.INC": "PERCENTILEINC", "PERCENTILE.EXC": "PERCENTILEEXC", "PERCENTILE": "PERCENTILEINC",
  "QUARTILE.INC": "QUARTILEINC", "QUARTILE.EXC": "QUARTILEEXC", "QUARTILE": "QUARTILEINC",
  "PERCENTRANK.INC": "PERCENTRANKINC", "PERCENTRANK.EXC": "PERCENTRANKEXC",
  "MODE.SNGL": "MODESNGL", "MODE.MULT": "MODEMULT", "MODE": "MODESNGL",
  "NORM.S.DIST": "NORMSDIST", "NORM.S.INV": "NORMSINV", "NORM.DIST": "NORMDIST", "NORM.INV": "NORMINV",
  "BETA.DIST": "BETADIST", "BETA.INV": "BETAINV", "BINOM.DIST": "BINOMDIST",
  "CHISQ.DIST.RT": "CHIDISTRT", "CHISQ.INV.RT": "CHIINVRT", "CHISQ.TEST": "CHITEST",
  "EXPON.DIST": "EXPONDIST", "F.DIST.RT": "FDISTRT", "F.INV.RT": "FINVRT", "F.TEST": "FTEST",
  "GAMMA.DIST": "GAMMADIST", "GAMMA.INV": "GAMMAINV", "GAMMA.LN": "GAMMALN", "GAMMA.LN.PRECISE": "GAMMALNPRECISE",
  "HYPGEOM.DIST": "HYPGEOMDIST", "LOGNORM.DIST": "LOGNORMDIST", "LOGNORM.INV": "LOGNORMINV",
  "NEGBINOM.DIST": "NEGBINOMDIST", "POISSON.DIST": "POISSONDIST", "T.DIST.RT": "TDISTRT", "T.TEST": "TTEST",
  "WEIBULL.DIST": "WEIBULLDIST", "Z.TEST": "ZTEST", "COVARIANCE.P": "COVARIANCEP", "COVARIANCE.S": "COVARIANCES",
  "CEILING.MATH": "CEILINGMATH", "FLOOR.MATH": "FLOORMATH", "CEILING.PRECISE": "CEILINGPRECISE", "FLOOR.PRECISE": "FLOORPRECISE",
};
// T.INV 故意不接：TINV(p, df) 是双尾的老含义，T.INV(p, df) 是单尾，接上会算错。
const registered = [];
for (const [excelName, libraryName] of Object.entries(ALIAS)) {
  const implementation = functions[libraryName];
  if (typeof implementation !== "function") continue;
  if (!excelName.includes(".") && Object.hasOwn(XLSX_CALC.xlsx_Fx, excelName)) continue; // 不带点的老名字库里本来就有，不动
  XLSX_CALC.set_fx(excelName, implementation);
  registered.push(excelName);
}
XLSX_CALC.XLSX_CALC_ALIASES = registered;

// 3. 要接住参数里错误的几个函数，登记成 raw 函数。求一个参数：出错了就 ok=false，不往上抛。
function quiet(arg) {
  try {
    const value = arg.calc();
    return value instanceof Error ? { ok: false, error: value } : { ok: true, value };
  } catch (error) {
    return { ok: false, error };
  }
}
const isNa = (error) => Boolean(error) && error.message === "#N/A";

XLSX_CALC.import_raw_functions({
  ISERROR: (value) => !quiet(value).ok,
  ISNA: (value) => {
    const result = quiet(value);
    return !result.ok && isNa(result.error);
  },
  ISERR: (value) => {
    const result = quiet(value);
    return !result.ok && !isNa(result.error);
  },
  ISBLANK: (value) => {
    const result = quiet(value);
    return result.ok && (result.value === null || result.value === undefined || result.value === "");
  },
  IFNA: (value, fallback) => {
    const result = quiet(value);
    if (result.ok) return result.value;
    if (isNa(result.error)) return fallback.calc();
    throw result.error;
  },
});

module.exports = XLSX_CALC;
