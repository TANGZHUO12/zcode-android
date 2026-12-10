#!/usr/bin/env node
// sqlite3 命令行（1.6.4）。模型命令里的 `sqlite3` 函数（engine/sql-tools.mjs）最后落到这里，
// 用的是 App 自带 Node 里的 SQLite（node:sqlite），不另带程序，不涨安装包。
//
//   node sql-cli.mjs [--json] [--no-headers] [--limit N] [--readonly] <数据库文件> [SQL…]
//
// SQL 不给、或者给的是 `-`，就从标准输入读（`sqlite3 库.db < 建表.sql`）。可以一次给多条语句（分号隔开），按顺序执行；
// 有结果集的把结果打出来，没有的（建表、插入、更新）不吭声——和电脑上的 sqlite3 一样。和电脑上不一样的地方：
//   - 不支持点命令（.tables、.schema、.import 这些），写 SQL；
//   - 默认显示列名，一页最多显示 1000 行（手机上内存有限；`--limit` 调整，或者写 LIMIT）。
//
// 这个脚本跑在模型的命令里，所以带着引擎的两层护栏。要知道的一点：SQLite 打开数据库文件是在 Node 的底层做的，
// 不经过 Node 的文件接口，所以引擎护栏里「按真实路径判文件」的硬墙看不见它——管它的是原生护栏
// （libc 门口那一层，按真实路径判）。实测见 tools/test-native-guard-on-device.cjs。
// 改完跑 node tools/test-sql-tools.cjs。
import { readFileSync } from "node:fs";

const DEFAULT_LIMIT = 1000;

function usage(stream) {
  stream.write(
    "用法：sqlite3 [--json] [--no-headers] [--limit N] [--readonly] <数据库文件> [SQL…]\n" +
      "  SQL 不给或给 - 就从标准输入读；多条语句用分号隔开。\n" +
      "  --json       结果按 JSON 数组输出\n" +
      "  --no-headers 不显示列名（默认第一行是列名）\n" +
      "  --limit N    最多显示多少行（默认 1000）\n" +
      "  --readonly   只读打开：文件不存在时直接报错，也不会建出新库\n",
  );
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

/** 解析命令行。[sql] 是拼起来的 SQL（还没切分）。 */
function parse(argv) {
  const options = { json: false, headers: true, limit: DEFAULT_LIMIT, readonly: false, database: null, sql: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (options.database === null && arg.startsWith("-") && arg !== "-") {
      if (arg === "--json") options.json = true;
      else if (arg === "--no-headers") options.headers = false;
      else if (arg === "--readonly") options.readonly = true;
      else if (arg === "--limit") {
        const value = Number(argv[++i]);
        if (!Number.isInteger(value) || value < 1) fail("--limit 后面要跟一个正整数");
        options.limit = value;
      } else if (arg === "--help" || arg === "-h") {
        usage(process.stdout);
        process.exit(0);
      } else fail(`不认识的选项：${arg}`);
      continue;
    }
    if (options.database === null) options.database = arg;
    else options.sql.push(arg);
  }
  return options;
}

/**
 * 把一段脚本切成一条条语句。分号只有在「最外层」才算结束：字符串（'…'）、带引号的名字（"…"、`…`、[…]）、
 * 注释（-- …、/* … *\/）里的不算；触发器里的 BEGIN … END 之间也不算（CREATE TRIGGER … BEGIN …; …; END）。
 */
export function splitStatements(sql) {
  const statements = [];
  // 分号之间只有空白或注释的不算一条语句。
  const push = (text) => {
    if (text.trim()) statements.push(text);
  };
  const length = sql.length;
  const isWord = (at, word) => {
    const end = at + word.length;
    return sql.slice(at, end).toUpperCase() === word && !/[\w$]/.test(sql[at - 1] || "") && !/[\w$]/.test(sql[end] || "");
  };
  let start = 0;
  let quote = null;
  let depth = 0;
  let trigger = false;
  for (let i = 0; i < length; i++) {
    const c = sql[i];
    if (quote) {
      if (quote === "[") {
        if (c === "]") quote = null;
      } else if (c === quote) {
        if (sql[i + 1] === quote) i++;
        else quote = null;
      }
      continue;
    }
    if (c === "-" && sql[i + 1] === "-") {
      const end = sql.indexOf("\n", i);
      i = end < 0 ? length : end;
      continue;
    }
    if (c === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end < 0 ? length : end + 1;
      continue;
    }
    if (c === "'" || c === '"' || c === "`" || c === "[") {
      quote = c;
      continue;
    }
    if (i === start) trigger = /^\s*CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i.test(sql.slice(i));
    if (trigger && isWord(i, "BEGIN")) depth++;
    else if (trigger && depth > 0 && isWord(i, "END")) depth--;
    else if (c === ";" && depth === 0) {
      push(sql.slice(start, i));
      start = i + 1;
    }
  }
  push(sql.slice(start));
  return statements;
}

function format(value) {
  if (value === null || value === undefined) return "";
  if (Buffer.isBuffer(value)) return `<BLOB ${value.length} 字节>`;
  return String(value);
}

function print(rows, { json, headers, limit }) {
  if (!rows.length) return;
  if (json) {
    // 提示走标准错误：标准输出上只有 JSON，调用的人才解析得了。
    process.stdout.write(`${JSON.stringify(rows.slice(0, limit))}\n`);
    if (rows.length > limit) process.stderr.write(`（--json 最多输出 ${limit} 行，还有 ${rows.length - limit} 行没输出：加 LIMIT，或者用 --limit）\n`);
    return;
  }
  const names = Object.keys(rows[0]);
  const lines = [];
  if (headers) lines.push(names.join(" | "));
  for (const row of rows.slice(0, limit)) lines.push(names.map((name) => format(row[name])).join(" | "));
  process.stdout.write(`${lines.join("\n")}\n`);
  if (rows.length > limit) process.stderr.write(`（只显示了前 ${limit} 行，还有 ${rows.length - limit} 行：加 LIMIT，或者用 --limit）\n`);
}

async function main() {
  const options = parse(process.argv.slice(2));
  if (!options.database) {
    usage(process.stderr);
    process.exit(2);
  }
  // node:sqlite 还带着「实验性功能」的提示，每条命令都会在标准错误里多一行。这里只收掉这一条，别的警告照常打。
  process.removeAllListeners("warning");
  process.on("warning", (warning) => {
    if (warning.name === "ExperimentalWarning" && /SQLite/i.test(warning.message)) return;
    process.stderr.write(`警告：${warning.message}\n`);
  });
  const { DatabaseSync } = await import("node:sqlite");
  let db;
  try {
    db = new DatabaseSync(options.database, { readOnly: options.readonly });
  } catch (error) {
    fail(`打不开数据库 ${options.database}：${error.message}`);
  }
  // SQL 没给、或者只给了一个 `-`，都从标准输入读。
  const given = options.sql.join(" ").trim();
  const script = given === "" || given === "-" ? readFileSync(0, "utf8") : given;
  for (const text of splitStatements(script)) {
    const sql = text.trim();
    if (!sql) continue;
    if (sql.startsWith(".")) {
      fail(
        `这里不支持点命令（${sql.split(/\s/, 1)[0]}），要写 SQL。常用的几个：看有哪些表 → SELECT name FROM sqlite_master WHERE type='table';` +
          "；看表结构 → SELECT sql FROM sqlite_master WHERE name='表名'; 或者 PRAGMA table_info(表名);",
      );
    }
    let statement;
    try {
      statement = db.prepare(sql);
    } catch (error) {
      fail(`SQL 错误：${error.message}`);
    }
    try {
      if (statement.columns().length) print(statement.all(), options);
      else statement.run();
    } catch (error) {
      fail(`SQL 错误：${error.message}`);
    }
  }
  db.close();
}

// 只在被直接运行时执行（测试要导入上面的 splitStatements）。
if (import.meta.main) main().catch((error) => fail(`sqlite3：${error.message}`));
