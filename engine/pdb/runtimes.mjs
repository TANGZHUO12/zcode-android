import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { toolEnvironment } from "../cli/run.mjs";
import { catalogEntry, isDisabled, readRegistry, toolDir } from "../cli/state.mjs";
import { JsonChild } from "../debug-session.mjs";
import { resolveRegisteredExecutable } from "../debug-runtime.mjs";
import { startBuiltinPdb } from "./bridge-client.mjs";

export { startBuiltinPdb } from "./bridge-client.mjs";

export const EXTERNAL_PDB_HELPER_RELATIVE = "zcode-debug/driver.py";

/** 轻量可用性检查（读 registry.json 一个文件，不递归统计整个工具目录大小）。 */
export function externalPythonAvailability(appDir, { helperRequired = false } = {}) {
  const entry = catalogEntry("python");
  const record = readRegistry(appDir)?.python;
  const { executable, valid } = resolveRegisteredExecutable(record, entry, "bin/python3.13");
  const dir = toolDir(appDir, "python");
  const exeOk = Boolean(record && valid && executable && existsSync(join(dir, executable)));
  const helperPath = join(dir, EXTERNAL_PDB_HELPER_RELATIVE);
  const helperOk = existsSync(helperPath);
  const installed = exeOk && (!helperRequired || helperOk);
  const enabled = installed && record?.enabled !== false && !isDisabled(appDir, "python");
  return {
    installed,
    enabled,
    // 版本取 registry 安装记录的 version（真实已装版本），不拿 catalog displayVersion 顶替。
    version: typeof record?.version === "string" && record.version ? record.version : "unknown",
    ...(helperOk ? {} : { helperMissing: true }),
    ...(!valid ? { code: "runtime.badExecutable", message: "外置 Python 安装记录入口路径不合法" } : {}),
  };
}

export function pdbAvailability({ appDir, workspace: _workspace } = {}) {
  return {
    builtin: { installed: true, enabled: true, version: "3.13" },
    external: externalPythonAvailability(appDir, { helperRequired: true }),
  };
}

/** 外置 Python 的真实启动参数（经 libzctool run --program bin/python3.13 python，控制走 fd3）。 */
export function externalPdbLaunchSpec({ appDir, nativeDir, workspace, target, args, env = process.env }) {
  const { executable, valid } = resolveRegisteredExecutable(readRegistry(appDir)?.python, catalogEntry("python"), "bin/python3.13");
  if (!valid || !executable) throw new Error("外置 Python 安装记录的 executable 入口路径不合法，拒绝启动");
  const driver = join(appDir, "files", "cli", "python", EXTERNAL_PDB_HELPER_RELATIVE);
  return {
    command: join(nativeDir, "libzctool.so"),
    executable,
    args: [
      "run", "--program", executable, "python", driver,
      "--workspace", workspace, "--target", target, "--", ...args,
    ],
    options: {
      cwd: workspace,
      env: toolEnvironment({ name: "python", base: env, workspaceRaw: workspace }),
      controlFd: 3,
      name: "pdb-external",
    },
  };
}

export async function startExternalPdb({ appDir, nativeDir, workspace, target, args, env = process.env }) {
  const driver = join(appDir, "files", "cli", "python", EXTERNAL_PDB_HELPER_RELATIVE);
  if (!existsSync(driver) || lstatSync(driver).isSymbolicLink() || !lstatSync(driver).isFile()) {
    throw new Error(`外置 Python 调试助手未就位（${driver}）；请重启一次 App 让引擎同步 helper 后再试，不会切到内置运行时`);
  }
  const spec = externalPdbLaunchSpec({ appDir, nativeDir, workspace, target, args, env });
  const child = new JsonChild(spec.command, spec.args, spec.options);
  try {
    const ready = await child.waitEvent("ready", () => true, 25_000);
    if (!ready || ready.target !== target) {
      throw new Error(`外置调试助手就绪目标不一致（期望 ${target}，实际 ${ready?.target ?? "无"}）`);
    }
    return child;
  } catch (error) {
    const stderr = (child.stderr || "").trim().slice(-2000);
    const message = error && error.message ? error.message : String(error);
    await child.close();
    throw new Error(`外置 Python 调试启动失败：${message}${stderr ? `；启动器/驱动输出：${stderr}` : ""}`);
  }
}

export function createPdbAdapters({ appDir, nativeDir, pythonBridge, env = process.env }) {
  return {
    external: ({ workspace, target, args }) => startExternalPdb({ appDir, nativeDir, workspace, target, args, env }),
    builtin: ({ workspace, target, args }) => {
      const debugMcpToken = pythonBridge?.debugMcpToken || "";
      if (!pythonBridge || !(pythonBridge.port > 0) || !debugMcpToken) {
        throw new Error("内置 Python 调试桥尚未就绪（引擎 Python 调试 MCP 凭证缺失或桥未启动），不会改用外置 Python");
      }
      return startBuiltinPdb({ port: pythonBridge.port, token: debugMcpToken, workspace, target, args });
    },
  };
}
