// 借外置 Python 启动子工具（OCR / LaTeX 的增量）：JS 两条路（cli_run 的 runtimeLaunchArgs、shell 函数生成的 prepend）
// 和统一入口 zctool.c 的 runtimeLaunch 短写法补参。
//
//   node tools/test-python-launch.mjs
//
// 钉住的规矩：
//   - 清单 launch.mode: "python"：不含任何 JDK -D/-Xmx、不拼 -cp；顺序是展开后的 args → 工具目录/main 的绝对路径
//     → 用户没给的 defaults → 用户参数；{tool} / {home} 展开；defaults 用户给了 --名字 或 --名字=… 就不补。
//   - Java / SQLLine（mode 缺省）原样：JVM 通用参数 → launch.jvm → -cp → 主类 → defaults → 用户参数；堆参数照旧让用户。
//   - 规则文件 runtimeLaunch.<名字>：Python 模式 jvm 只装 args，classpath 允许空串或缺失（不拼 -cp），main 是入口脚本绝对路径。
//   - 主类 / 脚本去重：Java 主类名逐字比；Python 脚本路径认 /data/user/0/<包名> 与 /data/data/<包名> 两种写法、
//     真实路径（软链）和保守的无法确认情形（宁可不补，避免重复 main 把 Python 参数顺序搞坏）。
//   - zc-tool 借运行时工具仍要求 --program（不加短写例外）。
//
// 只在本机做纯逻辑 / 编译验证（统一入口的逻辑用 cc 编个小程序问出来）；不跑真机、不改原生库。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { installShellFunctions } from "../engine/cli-tools.mjs";
import { jdkLaunchArgs } from "../engine/cli/jdk-launch.mjs";
import {
  isPythonLaunch,
  launchArgs,
  launchClasspath,
  launchJvmArgs,
  launchScriptPath,
  missingDefaults,
  runtimeLaunchArgs,
  runtimeLaunchPrefix,
} from "../engine/cli/runtime-launch.mjs";
import { CATALOG, catalogEntry } from "../engine/cli/state.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const nativeDir = join(repoRoot, "tools", "native");
const root = mkdtempSync(join(tmpdir(), "zc-python-launch-"));

let passed = 0;
const failures = [];
function test(name, body) {
  passed += 1;
  return Promise.resolve()
    .then(body)
    .then(() => console.log(`  ok  ${name}`))
    .catch((error) => {
      failures.push(`${name}: ${error && error.message ? error.message : error}`);
      console.log(`  FAIL ${name}\n       ${error && error.message ? error.message : error}`);
    });
}

const q = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;

/** 假统一入口：把收到的参数和 LC_ALL 逐行打出来（shell 函数那条路用）。 */
function writeFakeLauncher(file) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    [
      "#!/bin/sh",
      'for a in "$@"; do printf "arg=%s\\n" "$a"; done',
      'printf "lc_all=%s\\n" "${LC_ALL-unset}"',
      "",
    ].join("\n"),
  );
  chmodSync(file, 0o755);
}

function writeRules(file, policy) {
  writeFileSync(file, JSON.stringify({ cliPolicy: policy }));
  return file;
}

/** 统一入口（zctool.c）的纯逻辑：电脑上编成小程序，直接问 runtime_launch_plan / run_plan / 环境。 */
function zctoolLogic() {
  const source = join(root, "zctool-logic.c");
  const program = join(root, "zctool-logic");
  writeFileSync(
    source,
    [
      "/* 由 tools/test-python-launch.mjs 生成：电脑上问统一入口的 runtimeLaunch 纯逻辑；不跑 main。 */",
      "#define main zctool_main",
      '#include "zctool.c"',
      "#undef main",
      "#include <stdio.h>",
      "#include <stdlib.h>",
      "static char *slurp(const char *path) {",
      '    FILE *file = fopen(path, "rb");',
      "    if (!file) return NULL;",
      "    fseek(file, 0, SEEK_END);",
      "    long size = ftell(file);",
      "    fseek(file, 0, SEEK_SET);",
      "    char *text = malloc((size_t)size + 1);",
      "    size_t got = fread(text, 1, (size_t)size, file);",
      "    fclose(file);",
      "    text[got] = 0;",
      "    return text;",
      "}",
      "int main(int argc, char **argv) {",
      "    if (argc < 2) return 64;",
      '    if (strcmp(argv[1], "runtime-args") == 0) {',
      "        if (argc < 4) return 64;",
      "        char *json = slurp(argv[2]);",
      "        if (!json) return 66;",
      "        runtime_launch_info plan;",
      "        char message[8192] = \"\";",
      "        int code = runtime_launch_plan(json, argv[3], argv + 4, argc - 4, &plan, message, sizeof message);",
      "        printf(\"code=%d\\npresent=%d\\napply=%d\\nmessage=%s\\nlocale=%s\\n\", code, plan.present, plan.apply, message, code == 0 ? plan.locale : \"\");",
      "        if (code == 0) {",
      "            for (int i = 0; i < plan.prefix_count; i++) printf(\"prefix=%s\\n\", plan.prefix[i]);",
      "            for (int i = 0; i < plan.prefix_count; i++) printf(\"final=%s\\n\", plan.prefix[i]);",
      "            for (int i = 4; i < argc; i++) printf(\"final=%s\\n\", argv[i]);",
      "        }",
      "        free(json);",
      "        return 0;",
      "    }",
      '    if (strcmp(argv[1], "runtime-env") == 0) {',
      "        if (argc < 7) return 64;",
      "        char *json = slurp(argv[5]);",
      "        if (!json) return 66;",
      "        runtime_launch_info plan;",
      "        char message[8192] = \"\";",
      "        int code = runtime_launch_plan(json, argv[6], argv + 7, argc - 7, &plan, message, sizeof message);",
      "        env_list list;",
      "        int ok = tool_environment(argv[2], argv[3], argv[4], argv[6], environ, &list);",
      "        if (ok && code == 0) ok = apply_runtime_launch_env(&list, &plan);",
      "        printf(\"code=%d\\nok=%d\\napply=%d\\nmessage=%s\\n\", code, ok, plan.apply, message);",
      "        if (ok) for (size_t i = 0; i < list.count; i++) printf(\"entry=%s\\n\", list.items[i]);",
      "        env_list_free(&list);",
      "        free(json);",
      "        return 0;",
      "    }",
      '    if (strcmp(argv[1], "run-plan") == 0) {',
      "        if (argc < 5) return 64;",
      "        char *json = slurp(argv[4]);",
      "        if (!json) return 66;",
      "        char program[PATH_MAX] = \"\";",
      "        char message[8192] = \"\";",
      "        int code = run_plan(argv[2], argv[3], argc >= 6 ? argv[5] : NULL, json, program, sizeof program, message, sizeof message);",
      "        printf(\"code=%d\\nprogram=%s\\nmessage=%s\\n\", code, code == 0 ? program : \"\", message);",
      "        free(json);",
      "        return 0;",
      "    }",
      "    return 65;",
      "}",
      "",
    ].join("\n"),
  );
  const built = spawnSync("cc", ["-std=gnu11", "-O2", "-Wall", "-Wextra", `-I${nativeDir}`, source, "-o", program], {
    encoding: "utf8",
  });
  if (built.error) throw new Error(`找不到 C 编译器 cc，编不出 zctool 的逻辑测试：${built.error.message}`);
  assert.equal(built.status, 0, `编不出 zctool 的逻辑测试：\n${built.stderr}`);
  assert.equal(built.stderr, "", `编 zctool 逻辑测试有警告：\n${built.stderr}`);
  const ask = (env, ...args) => {
    const result = spawnSync(program, args.map(String), { encoding: "utf8", env });
    assert.ok(result.status === 0 || result.status === 1, `zctool 逻辑程序没答上来（${args.join(" ")}）：${result.stderr}`);
    return result;
  };
  const parse = (stdout) => {
    const out = {};
    for (const line of stdout.split("\n")) {
      const at = line.indexOf("=");
      if (at < 0) continue;
      const key = line.slice(0, at);
      const value = line.slice(at + 1);
      if (key === "entry" || key === "prefix" || key === "final") (out[key] ||= []).push(value);
      else out[key] = value;
    }
    return out;
  };
  return {
    runtimeArgs: (file, tool, ...userArgs) => parse(ask(process.env, "runtime-args", file, tool, ...userArgs).stdout),
    runtimeEnv: (env, app, engine, native, file, tool, ...userArgs) =>
      parse(ask(env, "runtime-env", app, engine, native, file, tool, ...userArgs).stdout),
    runPlan: (app, tool, file, program) => {
      const args = ["run-plan", app, tool, file];
      if (program !== undefined) args.push(program);
      return parse(ask(process.env, ...args).stdout);
    },
  };
}

async function main() {
  const baseEntry = {
    name: "latex",
    runtime: "python",
    launch: {
      mode: "python",
      program: "bin/python3.13",
      args: ["-I", "--data={tool}/share", "--home={home}/cache", "-Xtest"],
      main: "bin/latex_main.py",
      defaults: [
        ["format", "pdf"],
        ["shellEscape", "off"],
      ],
    },
  };
  const tool = "/data/data/com.example/files/cli/latex";
  const home = "/data/user/0/com.example/files/cli-home/latex";

  await test("JS Python 模式：args（{tool}/{home} 展开）→ 工具目录/main 绝对路径 → 未给 defaults；无 JDK 参数 / -cp / -Xmx", () => {
    const entry = { ...baseEntry, jvm: true, heap: "128m" };
    assert.equal(isPythonLaunch(entry), true);
    assert.deepEqual(launchArgs(entry, { tool, home }), [
      "-I",
      "--data=/data/data/com.example/files/cli/latex/share",
      "--home=/data/user/0/com.example/files/cli-home/latex/cache",
      "-Xtest",
    ]);
    assert.equal(launchScriptPath(entry, { tool }), join(tool, "bin/latex_main.py"));
    const prefix = runtimeLaunchPrefix(entry, { tool, home });
    assert.deepEqual(prefix, [
      "-I",
      "--data=/data/data/com.example/files/cli/latex/share",
      "--home=/data/user/0/com.example/files/cli-home/latex/cache",
      "-Xtest",
      join(tool, "bin/latex_main.py"),
    ]);
    const fixed = runtimeLaunchArgs(entry, { tool, home, userArgs: ["input.tex"] });
    assert.deepEqual(fixed, [...prefix, "--format=pdf", "--shellEscape=off"]);
    assert.deepEqual([...fixed, "input.tex"], [...prefix, "--format=pdf", "--shellEscape=off", "input.tex"]);
    assert.equal(fixed.includes("input.tex"), false, "runtimeLaunchArgs 只返回固定前缀，用户参数由调用方接在后面");
    for (const forbidden of ["-cp", "-Xmx1024m", "-Xmx128m", "-Djava.awt.headless=true", "-Dfile.encoding=UTF-8"]) {
      assert.equal(prefix.includes(forbidden) || fixed.includes(forbidden), false, `Python 模式不该出现 ${forbidden}`);
    }
    assert.equal(fixed.some((arg) => /^-Djava\./.test(arg)), false, "Python 模式不该出现任何 JDK -D");
    assert.equal(fixed.some((arg) => arg.includes("{tool}") || arg.includes("{home}")), false, "{tool}/{home} 都要展开");
    // 没写 jvm 也不影响 Python 模式。
    const plain = { name: "ocr", launch: { mode: "python", program: "bin/python3.13", main: "bin/ocr_main.py" } };
    assert.deepEqual(runtimeLaunchArgs(plain, { tool: "/t/ocr", home: "/h/ocr" }), ["/t/ocr/bin/ocr_main.py"]);
  });

  await test("JS Python 模式：defaults 只补用户没给的（--名字 或 --名字=… 都算给了）", () => {
    const prefix = runtimeLaunchPrefix(baseEntry, { tool, home });
    const both = runtimeLaunchArgs(baseEntry, { tool, home, userArgs: ["--format", "tex", "--shellEscape=on", "doc.tex"] });
    assert.deepEqual(both, prefix, "用户给了两个默认项就不该补任何一个");
    const one = runtimeLaunchArgs(baseEntry, { tool, home, userArgs: ["--format=ps", "doc.tex"] });
    assert.deepEqual(one, [...prefix, "--shellEscape=off"]);
  });

  await test("JS Java 回归（sqlline）：JVM 通用参数 → launch.jvm → -cp → 主类 → defaults；堆参数照旧让用户", () => {
    const sqlline = catalogEntry("sqlline");
    assert.ok(sqlline, "清单里要有 sqlline");
    assert.equal(isPythonLaunch(sqlline), false);
    const sqTool = "/data/data/pkg/files/cli/sqlline";
    const sqHome = "/data/data/pkg/files/cli-home/sqlline";
    const expected = [
      ...jdkLaunchArgs(sqHome, [], sqlline.heap),
      ...launchJvmArgs(sqlline, { tool: sqTool, home: sqHome }),
      "-cp",
      launchClasspath(sqlline, { tool: sqTool }),
      sqlline.launch.main,
      ...missingDefaults(sqlline.launch.defaults, []),
    ];
    assert.deepEqual(runtimeLaunchArgs(sqlline, { tool: sqTool, home: sqHome, userArgs: [] }), expected);
    assert.equal(expected.includes("-Xmx256m"), true);
    assert.equal(expected.includes("-cp"), true);
    assert.equal(expected.includes("sqlline.SqlLine"), true);
    const withHeap = runtimeLaunchArgs(sqlline, { tool: sqTool, home: sqHome, userArgs: ["-Xmx128m"] });
    assert.equal(withHeap.includes("-Xmx256m"), false, "用户带了 -Xmx 就不补规则里的 -Xmx");
    assert.equal(withHeap.includes("-Dfile.encoding=UTF-8"), true, "其余 JVM 参数照补");
    const custom = runtimeLaunchArgs(sqlline, {
      tool: sqTool,
      home: sqHome,
      userArgs: ["--maxWidth", "80", "--silent=false"],
    });
    assert.equal(custom.includes("--maxWidth=200"), false);
    assert.equal(custom.includes("--silent=true"), false);
    assert.equal(custom.includes("--connectInteractionMode=notAskCredentials"), true);
  });

  await test("shell 函数（Python 模式）：生成的前置参数和 cli_run 一致（不发 JDK 参数、不拼 -cp、不补 -Xmx），默认参数去重；Java 的 sqlline 照旧", () => {
    const pyEntry = {
      name: "zzpyocr",
      displayName: "测试 OCR（借 Python）",
      kind: "glibc",
      version: "1.0.0",
      executable: "bin/ocr_main.py",
      runtime: "python",
      requires: "python",
      // 故意写 jvm: true：Python 模式也不该被当成 JVM 工具补 -D / -Xmx。
      jvm: true,
      launch: {
        mode: "python",
        program: "bin/python3.13",
        args: ["-I", "--extra", "{tool}/share/data", "{home}/cache"],
        main: "bin/ocr_main.py",
        defaults: [
          ["outputFormat", "json"],
          ["silent", "true"],
        ],
      },
    };
    CATALOG.push(pyEntry);
    try {
      const app = join(root, "shell-app");
      const native = join(root, "shell-native");
      const shellHome = join(root, "shell-home");
      const engine = join(root, "shell-engine");
      for (const dir of [
        join(app, "files", "cli", "zzpyocr", "bin"),
        join(app, "files", "cli", "python", "bin"),
        join(app, "files", "cli-home", "zzpyocr"),
        join(app, "files", "cli", "sqlline", "lib"),
        join(app, "files", "cli", "jdk", "bin"),
        join(app, "files", "cli-home", "sqlline"),
        engine,
        native,
      ]) {
        mkdirSync(dir, { recursive: true });
      }
      writeFileSync(join(app, "files", "cli", "zzpyocr", "bin", "ocr_main.py"), "# marker\n");
      writeFileSync(join(app, "files", "cli", "python", "bin", "python3.13"), "#!/bin/sh\n");
      chmodSync(join(app, "files", "cli", "python", "bin", "python3.13"), 0o755);
      writeFileSync(join(app, "files", "cli", "sqlline", "lib", "sqlline-1.12.0-jar-with-dependencies.jar"), "jar\n");
      writeFileSync(join(app, "files", "cli", "jdk", "bin", "java"), "#!/bin/sh\n");
      chmodSync(join(app, "files", "cli", "jdk", "bin", "java"), 0o755);
      writeFakeLauncher(join(native, "libzctool.so"));

      installShellFunctions(shellHome);
      const script = readFileSync(join(shellHome, ".zcode", "cli-tools.sh"), "utf8");
      assert.match(script, /^zzpyocr\(\)/m, "少了 zzpyocr 函数");
      const blockOf = (label) => {
        const start = script.indexOf(label);
        assert.ok(start >= 0, `脚本里没有 ${label}`);
        const end = script.indexOf(";;", start);
        return script.slice(start, end + 2);
      };
      const pyBlock = blockOf("    zzpyocr:bin/ocr_main.py)");
      assert.equal(pyBlock.includes("jvm=1"), false, "Python 模式不该给 shell 函数设 jvm=1");
      assert.equal(/-Xmx|-cp|-Djava|jvm_heap/.test(pyBlock), false, `Python 模式的 prepend 里不该有 JVM / -cp：\n${pyBlock}`);
      assert.ok(
        pyBlock.includes(
          "prepend=\"-I --extra ${ZCODE_P26_APP_DIR}/files/cli/zzpyocr/share/data ${ZCODE_P26_APP_DIR}/files/cli-home/zzpyocr/cache ${ZCODE_P26_APP_DIR}/files/cli/zzpyocr/bin/ocr_main.py\"",
        ),
        `Python 模式的 prepend 不对：\n${pyBlock}`,
      );
      const javaBlock = blockOf("    sqlline:lib/sqlline-1.12.0-jar-with-dependencies.jar)");
      assert.ok(javaBlock.includes("jvm=1"), "sqlline 还要走 JVM 参数");
      assert.ok(javaBlock.includes("-cp "), "sqlline 还要拼 -cp");
      assert.ok(script.includes("Xmx"), "默认 JDK 参数的生成没受影响");

      const runShell = (line) => {
        const result = spawnSync("/bin/bash", ["-c", `. ${q(join(shellHome, ".zcode", "cli-tools.sh"))}; ${line}`], {
          encoding: "utf8",
          env: {
            PATH: process.env.PATH,
            ZCODE_P26_APP_DIR: app,
            ZCODE_ENGINE_DIR: engine,
            ZCODE_NATIVE_DIR: native,
            LC_ALL: "en_US.UTF-8",
          },
        });
        assert.equal(result.status, 0, `${line} 失败：${result.stderr}`);
        const args = result.stdout.split("\n").filter((l) => l.startsWith("arg=")).map((l) => l.slice(4));
        const lcAll = result.stdout.split("\n").find((l) => l.startsWith("lc_all="));
        return { args, lcAll };
      };
      const pyPrefix = [
        "-I",
        "--extra",
        join(app, "files", "cli", "zzpyocr", "share", "data"),
        join(app, "files", "cli-home", "zzpyocr", "cache"),
        join(app, "files", "cli", "zzpyocr", "bin", "ocr_main.py"),
      ];
      const pyHead = ["run", "--program", "bin/python3.13", "zzpyocr"];
      const plain = runShell("zzpyocr input.txt");
      assert.deepEqual(
        plain.args,
        [...pyHead, ...pyPrefix, "--outputFormat=json", "--silent=true", "input.txt"],
        "shell 的 Python 参数顺序不对",
      );
      assert.equal(plain.args.includes("-cp"), false);
      assert.equal(plain.args.some((a) => a === "-Xmx1024m" || a.startsWith("-Xmx") || a.startsWith("-Djava.")), false);
      assert.deepEqual(runShell("zc_cli zzpyocr input.txt").args, plain.args, "zc_cli 和直接函数调用的参数不一致");
      const custom = runShell("zzpyocr --outputFormat csv --silent=false input.txt");
      assert.deepEqual(
        custom.args,
        [...pyHead, ...pyPrefix, "--outputFormat", "csv", "--silent=false", "input.txt"],
        "用户给了默认项时不该重复补",
      );

      // Java 回归：sqlline 的 shell 函数补参和 runtimeLaunchArgs 逐项一致（包括 LC_ALL=C.UTF-8）。
      const sqlline = catalogEntry("sqlline");
      const sqTool = join(app, "files", "cli", "sqlline");
      const sqHome = join(app, "files", "cli-home", "sqlline");
      const sqUser = ["-e", "select 1;"];
      const expectedJava = [
        "run",
        "--program",
        "bin/java",
        "sqlline",
        ...runtimeLaunchArgs(sqlline, { tool: sqTool, home: sqHome, userArgs: sqUser }),
        ...sqUser,
      ];
      const javaShell = runShell("sqlline -e 'select 1;'");
      assert.deepEqual(javaShell.args, expectedJava, "sqlline 的 shell 函数和 cli_run 不一致");
      assert.equal(javaShell.lcAll, "lc_all=C.UTF-8", "JVM 工具的语言区域仍固定成 C.UTF-8");
    } finally {
      const at = CATALOG.indexOf(pyEntry);
      if (at >= 0) CATALOG.splice(at, 1);
    }
  });

  const pythonMain = "/data/data/com.example/files/cli/latex/bin/latex_main.py";
  const pythonMainOtherAlias = "/data/user/0/com.example/files/cli/latex/bin/latex_main.py";
  const pythonJvm = ["-I", "/data/data/com.example/files/cli/latex/share/latex"];
  const pythonRule = {
    jvm: pythonJvm,
    classpath: "",
    main: pythonMain,
    defaults: [
      ["format", "pdf"],
      ["shellEscape", "x"],
    ],
    locale: "C.UTF-8",
  };
  const pythonRulesFile = writeRules(join(root, "rules-python.json"), {
    tools: { latex: { memoryMb: 256, runtime: "python" } },
    runtimeLaunch: { latex: pythonRule },
  });

  await test("zctool.c（编译逻辑）：Python 规则 classpath 空串 → 不拼 -cp；jvm 数组当通用前缀；main（绝对路径）→ defaults → 用户参数", () => {
    const zt = zctoolLogic();
    const userArgs = ["input.tex"];
    const short = zt.runtimeArgs(pythonRulesFile, "latex", ...userArgs);
    assert.equal(short.code, "0", short.message);
    assert.equal(short.present, "1");
    assert.equal(short.apply, "1");
    assert.equal(short.locale, "C.UTF-8");
    const expectedPrefix = [...pythonJvm, pythonMain, "--format=pdf", "--shellEscape=x"];
    assert.deepEqual(short.prefix, expectedPrefix);
    assert.deepEqual(short.final, [...expectedPrefix, ...userArgs]);
    assert.equal(short.prefix.includes("-cp"), false, "classpath 空串不该拼 -cp");
    assert.equal(short.prefix.some((a) => a.startsWith("-Xmx") || a.startsWith("-Djava.")), false, "Python 模式不该补 JDK 参数");

    const custom = zt.runtimeArgs(pythonRulesFile, "latex", "--format", "tex", "--shellEscape=on", "input.tex");
    assert.equal(custom.apply, "1");
    assert.deepEqual(custom.prefix, [...pythonJvm, pythonMain], "用户给了的默认项不补");
    const one = zt.runtimeArgs(pythonRulesFile, "latex", "--format=ps", "input.tex");
    assert.deepEqual(one.prefix, [...pythonJvm, pythonMain, "--shellEscape=x"]);

    // classpath 缺失也允许。
    const noClasspathRule = { ...pythonRule };
    delete noClasspathRule.classpath;
    const noClasspathFile = writeRules(join(root, "rules-python-no-classpath.json"), {
      tools: { latex: { memoryMb: 256, runtime: "python" } },
      runtimeLaunch: { latex: noClasspathRule },
    });
    const noCp = zt.runtimeArgs(noClasspathFile, "latex", "input.tex");
    assert.equal(noCp.code, "0", noCp.message);
    assert.deepEqual(noCp.prefix, expectedPrefix);
    assert.equal(noCp.prefix.includes("-cp"), false);

    // classpath 写法不对（不是字符串）失败关闭。
    const badClasspathFile = writeRules(join(root, "rules-python-bad-classpath.json"), {
      runtimeLaunch: { latex: { ...pythonRule, classpath: 42 } },
    });
    const bad = zt.runtimeArgs(badClasspathFile, "latex", "input.tex");
    assert.equal(bad.code, "126");
    assert.match(bad.message, /runtimeLaunch\.classpath/);
  });

  await test("zctool.c（编译逻辑）：Python 入口脚本去重——/data/user/0 与 /data/data 两种写法、真实路径（软链）、无法确认时保守不补；无关路径照常补", () => {
    const zt = zctoolLogic();
    const passedArgs = ["-I", pythonJvm[1], pythonMainOtherAlias, "--format=pdf", "input.tex"];
    const alias = zt.runtimeArgs(pythonRulesFile, "latex", ...passedArgs);
    assert.equal(alias.code, "0", alias.message);
    assert.equal(alias.apply, "0", "参数里已有 /data/user/0 写法的脚本路径时不该再补 main");
    assert.equal(alias.prefix, undefined);
    assert.deepEqual(alias.final, passedArgs, "已有脚本路径时参数原样转发");

    const reverseMain = pythonMainOtherAlias;
    const reverseRuleFile = writeRules(join(root, "rules-python-reverse-alias.json"), {
      runtimeLaunch: { latex: { ...pythonRule, main: reverseMain } },
    });
    const reverseUser = ["-I", pythonJvm[1], pythonMain, "--format=pdf", "input.tex"];
    const reverse = zt.runtimeArgs(reverseRuleFile, "latex", ...reverseUser);
    assert.equal(reverse.apply, "0", "规则写 /data/user/0、参数里是 /data/data 写法时也该去重");
    assert.deepEqual(reverse.final, reverseUser);

    // 真实路径（软链）别名：两边都存在时按 realpath 去重。
    const realRoot = join(root, "real-tool");
    mkdirSync(join(realRoot, "bin"), { recursive: true });
    const realScript = join(realRoot, "bin", "ocr_main.py");
    writeFileSync(realScript, "# test entry\n");
    const linkRoot = join(root, "link-tool");
    symlinkSync(realRoot, linkRoot);
    const linkScript = join(linkRoot, "bin", "ocr_main.py");
    const realRuleFile = writeRules(join(root, "rules-python-realpath.json"), {
      runtimeLaunch: {
        ocr: { jvm: ["-I"], classpath: "", main: realScript, defaults: [], locale: "C.UTF-8" },
      },
    });
    const realUser = ["-I", linkScript, "input.png"];
    const real = zt.runtimeArgs(realRuleFile, "ocr", ...realUser);
    assert.equal(real.apply, "0", "软链指向同一个脚本时不该重复补 main");
    assert.deepEqual(real.final, realUser);

    // 无法确认真实路径（两边都不存在）但去掉 App 目录前缀后的相对路径完全一样：宁可不补，避免重复 main。
    const unknownAliasRuleFile = writeRules(join(root, "rules-python-unknown-alias.json"), {
      runtimeLaunch: {
        ocr: {
          jvm: ["-I"],
          classpath: "",
          main: "/data/data/com.example/files/cli/ocr/bin/ocr_main.py",
          defaults: [],
          locale: "C.UTF-8",
        },
      },
    });
    const unknownUser = ["-I", "/data/user/9/com.example/files/cli/ocr/bin/ocr_main.py", "input.png"];
    const unknown = zt.runtimeArgs(unknownAliasRuleFile, "ocr", ...unknownUser);
    assert.equal(unknown.apply, "0", "无法确认同一文件时保守按已带入口处理，不重复补 main");
    assert.deepEqual(unknown.final, unknownUser);

    // 无关的绝对路径（工作区里的输入文件）不能被当成 main：照常补前缀，用户参数保持顺序。
    const workspaceInput = "/data/data/com.example/files/home/.zcode/workspace/default/input.tex";
    const unrelated = zt.runtimeArgs(pythonRulesFile, "latex", workspaceInput);
    assert.equal(unrelated.apply, "1");
    const expectedPrefix = [...pythonJvm, pythonMain, "--format=pdf", "--shellEscape=x"];
    assert.deepEqual(unrelated.prefix, expectedPrefix);
    assert.deepEqual(unrelated.final, [...expectedPrefix, workspaceInput]);
  });

  await test("zctool.c（编译逻辑）：Java / SQLLine 回归——jvm → -cp → 主类名；堆参数让用户；主类名逐字去重；仍要求 --program", () => {
    const zt = zctoolLogic();
    const rule = {
      jvm: [
        "-Djava.io.tmpdir=/h/sqlline/tmp",
        "-Dfile.encoding=UTF-8",
        "-Xmx256m",
        "-Dorg.sqlite.lib.path=/tools/sqlline/lib/native",
      ],
      classpath: "/tools/sqlline/lib/a.jar:/tools/sqlline/lib/b.jar",
      main: "sqlline.SqlLine",
      defaults: [
        ["maxWidth", "200"],
        ["silent", "true"],
      ],
      locale: "C.UTF-8",
    };
    const ruleFile = writeRules(join(root, "rules-java.json"), {
      tools: { sqlline: { memoryMb: 256, runtime: "jdk" } },
      runtimeLaunch: { sqlline: rule },
    });
    const basePrefix = [...rule.jvm, "-cp", rule.classpath, "sqlline.SqlLine"];
    const short = zt.runtimeArgs(ruleFile, "sqlline", "-e", "select 1;");
    assert.equal(short.code, "0", short.message);
    assert.equal(short.apply, "1");
    assert.equal(short.locale, "C.UTF-8");
    assert.deepEqual(short.prefix, [...basePrefix, "--maxWidth=200", "--silent=true"]);
    assert.deepEqual(short.final, [...basePrefix, "--maxWidth=200", "--silent=true", "-e", "select 1;"]);

    const heap = zt.runtimeArgs(ruleFile, "sqlline", "-Xmx128m", "-e", "select 1;");
    assert.equal(heap.prefix.includes("-Xmx256m"), false, "用户带了堆参数就不补规则里的 -Xmx");
    assert.equal(heap.prefix.includes("-Dfile.encoding=UTF-8"), true);
    assert.deepEqual(heap.final, [...heap.prefix, "-Xmx128m", "-e", "select 1;"]);

    const custom = zt.runtimeArgs(ruleFile, "sqlline", "--maxWidth", "80", "--silent=false", "-e", "select 1;");
    assert.deepEqual(custom.prefix, basePrefix, "用户给了的默认项不补");

    const manual = ["-Xmx128m", "-cp", "/x/a.jar", "sqlline.SqlLine", "--silent=true", "-e", "select 1;"];
    const existing = zt.runtimeArgs(ruleFile, "sqlline", ...manual);
    assert.equal(existing.apply, "0", "参数里已有主类名（逐字）时一个字节都不改");
    assert.equal(existing.prefix, undefined);
    assert.deepEqual(existing.final, manual);

    // 借运行时工具（Python 模式）仍要求 --program，不新增短写例外。
    const required = zt.runPlan("/nonexistent-app", "latex", pythonRulesFile);
    assert.equal(required.code, "126");
    assert.match(required.message, /--program/);
    assert.match(required.message, /借另一个工具启动/);
  });

  await test("zctool.c（编译逻辑）：locale 仍按规则设置——短写法补 LC_ALL=C.UTF-8；参数里已有脚本路径时不动环境", () => {
    const zt = zctoolLogic();
    const app = "/data/data/pkg";
    const engine = `${app}/files/engine/v1`;
    const native = "/data/app/pkg/lib/arm64";
    const envWith = (lcAll) => {
      const env = { PATH: process.env.PATH, ZCODE_PROJECT_DIR: "/w" };
      if (lcAll !== undefined) env.LC_ALL = lcAll;
      return env;
    };
    const applied = zt.runtimeEnv(envWith("en_US.UTF-8"), app, engine, native, pythonRulesFile, "latex", "input.tex");
    assert.equal(applied.code, "0", applied.message);
    assert.equal(applied.ok, "1");
    assert.equal(applied.apply, "1");
    assert.deepEqual(applied.entry.filter((line) => line.startsWith("LC_ALL=")), ["LC_ALL=C.UTF-8"]);
    const appliedNoCaller = zt.runtimeEnv(envWith(), app, engine, native, pythonRulesFile, "latex", "input.tex");
    assert.deepEqual(appliedNoCaller.entry.filter((line) => line.startsWith("LC_ALL=")), ["LC_ALL=C.UTF-8"]);
    const existing = zt.runtimeEnv(
      envWith("en_US.UTF-8"),
      app,
      engine,
      native,
      pythonRulesFile,
      "latex",
      "-I",
      pythonJvm[1],
      pythonMain,
      "--format=pdf",
      "input.tex",
    );
    assert.equal(existing.apply, "0");
    assert.deepEqual(existing.entry.filter((line) => line.startsWith("LC_ALL=")), ["LC_ALL=en_US.UTF-8"]);
  });

  console.log(failures.length ? `\n${failures.length} 组没过：\n${failures.map((line) => `  - ${line}`).join("\n")}` : `\nok：${passed} 组全部通过`);
  process.exitCode = failures.length ? 1 : 0;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    rmSync(root, { recursive: true, force: true });
  });
