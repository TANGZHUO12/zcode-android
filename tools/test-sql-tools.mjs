#!/usr/bin/env node
// 验证 sqlite3 命令这一套（1.6.4）：
//   engine/sql-cli.mjs     用 Node 内置 SQLite 的那个小命令行（切分语句、执行、输出）
//   engine/sql-tools.mjs   模型命令里的 shell 函数和 ~/.bashrc 里那一段
//
//   node tools/test-sql-tools.mjs
//
// 关于护栏：SQLite 打开数据库文件是在 Node 的底层做的，引擎护栏里「Node 文件接口」的硬墙看不见它。
// 在电脑上能验的是命令文本的检查（命令里写了范围外的路径，整条命令不执行）；原生护栏那一层
// （libc 门口按真实路径判）电脑上没有，放在设备上验：tools/test-native-guard-on-device.cjs。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { splitStatements } from "../engine/sql-cli.mjs";
import { prepareSqlTools } from "../engine/sql-tools.mjs";

const engineDir = resolve(import.meta.dirname, "..", "engine");
const cli = join(engineDir, "sql-cli.mjs");
const guardPath = join(engineDir, "file-guard.cjs");
const root = mkdtempSync(join(tmpdir(), "zcode-sql-tools-"));
let passed = 0;
const test = async (name, body) => {
  await body();
  passed += 1;
};
const run = (args, options = {}) =>
  spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", cwd: join(root, "work"), timeout: 60_000, ...options });

try {
  await test("把脚本切成一条条语句：字符串、注释、触发器里的分号都不算结束", () => {
    assert.deepEqual(splitStatements("SELECT 1; SELECT 2"), ["SELECT 1", " SELECT 2"]);
    assert.deepEqual(splitStatements("SELECT ';' AS a; SELECT 2"), ["SELECT ';' AS a", " SELECT 2"]);
    assert.deepEqual(splitStatements("SELECT 'it''s;fine'"), ["SELECT 'it''s;fine'"]);
    assert.deepEqual(splitStatements("SELECT 1 -- 注释;里的分号\n; SELECT 2"), ["SELECT 1 -- 注释;里的分号\n", " SELECT 2"]);
    assert.deepEqual(splitStatements("SELECT /* 块注释; */ 1;SELECT 2"), ["SELECT /* 块注释; */ 1", "SELECT 2"]);
    assert.deepEqual(splitStatements('SELECT "a;b" FROM [t;1]'), ['SELECT "a;b" FROM [t;1]']);
    // 触发器里的 BEGIN … END 之间：分号不结束；最后的 END 后面那个才算。
    const trigger = "CREATE TRIGGER tr AFTER INSERT ON t BEGIN UPDATE u SET n = n + 1; DELETE FROM v WHERE 1; END; SELECT 3";
    assert.deepEqual(splitStatements(trigger), ["CREATE TRIGGER tr AFTER INSERT ON t BEGIN UPDATE u SET n = n + 1; DELETE FROM v WHERE 1; END", " SELECT 3"]);
    // CASE … END 不是触发器：它后面的分号照常结束语句。
    assert.deepEqual(splitStatements("SELECT CASE WHEN 1 THEN 2 END; SELECT 4"), ["SELECT CASE WHEN 1 THEN 2 END", " SELECT 4"]);
    assert.deepEqual(splitStatements(""), []);
    assert.deepEqual(splitStatements("  ;  ; "), []);
  });

  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  await test("把 sqlite3 函数写进函数文件和 ~/.bashrc，再跑一次不重写", () => {
    const first = prepareSqlTools({ home });
    assert.ok(first.functions.bashrcChanged, "第一次应当写 ~/.bashrc");
    const text = readFileSync(first.functions.functions, "utf8");
    assert.ok(/^sqlite3\(\) \{/m.test(text), "函数文件里要有 sqlite3()");
    assert.ok(text.includes('"$ZCODE_ENGINE_DIR/sql-cli.mjs" "$@"'), "函数要转给引擎里的 sql-cli.mjs");
    assert.ok(readFileSync(first.functions.bashrc, "utf8").includes("# zcode-android-sql-tools"));
    const second = prepareSqlTools({ home });
    assert.equal(second.functions.bashrcChanged, false, "内容没变时不该重写");
    const shell = spawnSync("bash", ["-c", 'source "$HOME/.bashrc"; type sqlite3'], { env: { ...process.env, HOME: home }, encoding: "utf8" });
    assert.equal(shell.status, 0, shell.stderr);
    assert.match(shell.stdout, /sqlite3 is a function/);
  });

  mkdirSync(join(root, "work"), { recursive: true });
  const database = "shop.sqlite";
  await test("建表、插入多条语句；查询默认带列名，空值是空的", async () => {
    const created = run([database, "CREATE TABLE items(id INTEGER PRIMARY KEY, name TEXT, price REAL);", "INSERT INTO items(name, price) VALUES('a;b', 1.5), ('它;说', NULL), (NULL, 3);"]);
    assert.equal(created.status, 0, created.stderr);
    assert.equal(created.stdout, "", "写操作不应当有输出");
    assert.equal(created.stderr, "", "正常情况下不该有任何输出（包括「实验性功能」的提示）");
    const query = run([database, "SELECT * FROM items ORDER BY id"]);
    assert.equal(query.status, 0, query.stderr);
    assert.equal(query.stdout, "id | name | price\n1 | a;b | 1.5\n2 | 它;说 | \n3 |  | 3\n");
    const plain = run(["--no-headers", database, "SELECT name FROM items WHERE id = 3"]);
    assert.equal(plain.stdout, "\n");
  });

  await test("--json 的标准输出只有能解析的 JSON", () => {
    const result = run(["--json", database, "SELECT id, name FROM items ORDER BY id LIMIT 2"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), [{ id: 1, name: "a;b" }, { id: 2, name: "它;说" }]);
  });

  await test("--limit：只显示前几行，提示走标准错误", () => {
    const result = run(["--limit", "2", database, "SELECT id FROM items"]);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "id\n1\n2\n");
    assert.match(result.stderr, /只显示了前 2 行，还有 1 行/);
    const json = run(["--json", "--limit", "2", database, "SELECT id FROM items"]);
    assert.deepEqual(JSON.parse(json.stdout), [{ id: 1 }, { id: 2 }]);
    assert.match(json.stderr, /还有 1 行/);
  });

  await test("SQL 从标准输入读（建表脚本文件），多条语句按顺序执行", () => {
    // 同一个脚本跑两遍（一遍不给 SQL、一遍给 -），所以要能重复执行。
    const script = "-- 建表脚本\nCREATE TABLE IF NOT EXISTS tags(item_id INTEGER, tag TEXT);\nDELETE FROM tags;\nINSERT INTO tags VALUES(1, 'x'), (2, 'y');\nSELECT tag FROM tags ORDER BY item_id;\n";
    for (const args of [[database], [database, "-"]]) {
      const result = run(args, { input: script });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "tag\nx\ny\n");
    }
  });

  await test("触发器脚本：BEGIN … END 里的分号不会被当成语句结束", () => {
    const result = run([database, "CREATE TRIGGER count_items AFTER INSERT ON items BEGIN UPDATE tags SET tag = 'changed' WHERE item_id = NEW.id; INSERT INTO tags VALUES(NEW.id, 'new'); END;", "INSERT INTO items(name) VALUES('c');", "SELECT tag FROM tags WHERE item_id = 4"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "tag\nnew\n");
  });

  await test("只读打开：读得了，写不了，库不存在时直接报错而不是建一个空的", () => {
    assert.equal(run(["--readonly", database, "SELECT COUNT(*) AS n FROM items"]).stdout.trim(), "n\n4");
    const write = run(["--readonly", database, "INSERT INTO items(name) VALUES('x')"]);
    assert.equal(write.status, 1);
    assert.match(write.stderr, /^SQL 错误：/);
    assert.ok(!existsSync(join(root, "work", "missing.sqlite")));
    const missing = run(["--readonly", "missing.sqlite", "SELECT 1"]);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /^打不开数据库 missing\.sqlite：/);
    assert.ok(!existsSync(join(root, "work", "missing.sqlite")), "只读打开不该建出文件");
  });

  await test("出错时说清楚原因、退出码是 1：SQL 错误、点命令、不认识的选项", () => {
    const bad = run([database, "SELECT * FROM no_such_table"]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /^SQL 错误：.*no_such_table/);
    const dot = run([database, ".tables"]);
    assert.equal(dot.status, 1);
    assert.match(dot.stderr, /这里不支持点命令（\.tables），要写 SQL/);
    assert.match(dot.stderr, /sqlite_master/);
    const option = run(["--bogus", database, "SELECT 1"]);
    assert.equal(option.status, 1);
    assert.match(option.stderr, /不认识的选项/);
    assert.equal(run(["--limit", "0", database, "SELECT 1"]).status, 1);
    assert.equal(run([]).status, 2);
    assert.equal(run(["--help"]).status, 0);
  });

  await test("带 RETURNING 的写语句会把结果打出来", () => {
    const result = run([database, "INSERT INTO items(name) VALUES('d') RETURNING id"]);
    assert.equal(result.stdout, "id\n5\n");
  });

  await test("App 自带的 Node 不引用「加固版本的打开」：所以原生护栏管得到 SQLite 打开数据库文件的那一下", () => {
    const libnode = join(engineDir, "..", "android/prebuilts/jniLibs/arm64-v8a/libnode.so");
    const bytes = readFileSync(libnode);
    for (const name of ["__open_2", "__openat_2"]) assert.ok(!bytes.includes(Buffer.from(`${name}\0`)), `libnode.so 里出现了 ${name}`);
  });

  await test("在真的引擎护栏下：命令里写了范围外的路径，整条命令不执行；范围内的照常", () => {
    const appDir = join(root, "app");
    const homeDir = join(appDir, "files", "home");
    const workspace = join(homeDir, ".zcode", "workspace", "ws");
    for (const dir of [workspace, join(root, "tmp")]) mkdirSync(dir, { recursive: true });
    prepareSqlTools({ home: homeDir });
    // 和 tools/test-file-guard.cjs 一样的环境：护栏装进这个子进程，它再起的 bash 命令在启动前被检查。
    const env = {
      ...process.env,
      ZCODE_P26_FILE_GUARD_DRY: "",
      ZCODE_P26_FILE_GUARD_ROOTS: "sdcard,storage,data",
      ZCODE_P26_APP_DIR: appDir,
      HOME: homeDir,
      TMPDIR: join(root, "tmp"),
      ZCODE_P26_FILE_SCOPE: "downloads",
      ZCODE_ENGINE_DIR: engineDir,
      ZCODE_NODE_BIN: process.execPath,
    };
    const command = (database) => spawnSync(
      process.execPath,
      ["--require", guardPath, "-e", `const { spawnSync } = require("node:child_process"); const r = spawnSync("bash", ["-c", ${JSON.stringify(`source "$HOME/.bashrc"; sqlite3 ${database} "SELECT 1 AS ok"; echo done`)}], { stdio: "inherit" }); process.exit(r.status ?? 1)`],
      { cwd: workspace, encoding: "utf8", env, timeout: 60_000 },
    );
    const inside = command("inside.sqlite");
    assert.equal(inside.status, 0, inside.stderr);
    assert.equal(inside.stdout, "ok\n1\ndone\n");
    const outside = command("/data/local/tmp/outside.sqlite");
    assert.equal(outside.status, 126, `应当拒绝，实际退出码 ${outside.status}\n${outside.stdout}${outside.stderr}`);
    assert.match(outside.stderr, /文件访问范围/);
    assert.ok(!outside.stdout.includes("done"), "被拒绝的命令一个字都不该执行");
  });

  console.log(`ok：${passed} 组检查全部通过`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
