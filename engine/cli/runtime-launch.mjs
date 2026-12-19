// 借别的工具当运行时启动（1.7.4）：清单条目的 runtime（SQLLine 借外置 JDK 的 bin/java）。
//
// 参数顺序两条路共用这一份定义：
//   JVM 通用参数（jdk-launch.mjs 的 jdkLaunchArgs）→ launch.jvm（{tool} / {home} 展开成这个工具自己的目录 / 家）
//   → -cp <工具目录>/<classpath 各项>（逐个列出，用冒号连）→ 主类 → 默认参数 → 用户参数。
//
// 默认参数是工具自己的选项，写成 --名字=值。SQLLine 的选项是先出现的生效，所以默认参数放在用户参数前面，
// 只补「用户没有给」的（用户参数里有等于 --名字 的，或者以 --名字= 开头的，这一项就不补）——让用户的生效。
//
// cli_run（run.mjs）用 runtimeLaunchArgs 拿到整串；shell 函数（cli-tools.mjs）用 runtimeLaunchPrefix 和
// missingDefaults 生成同一套规则，避免两边各抄一遍。
import { join } from "node:path";
import { jdkLaunchArgs } from "./jdk-launch.mjs";

/** 把启动参数里的 {tool} / {home} 展开成这个工具自己的目录 / 家。 */
export function expandLaunchText(value, { tool, home }) {
  return String(value).replaceAll("{tool}", tool).replaceAll("{home}", home);
}

/** launch.jvm 展开后的参数（排在 JVM 通用参数之后、-cp 之前）。 */
export function launchJvmArgs(entry, { tool, home }) {
  const list = Array.isArray(entry?.launch?.jvm) ? entry.launch.jvm : [];
  return list.map((arg) => expandLaunchText(arg, { tool, home }));
}

/** -cp 的值：<工具目录>/<classpath 各项> 用冒号连起来；没写 classpath 返回 null。 */
export function launchClasspath(entry, { tool }) {
  const value = entry?.launch?.classpath;
  if (typeof value !== "string" || value.length === 0) return null;
  const parts = value.split(":").filter((part) => part.length > 0);
  if (parts.length === 0) return null;
  return parts.map((part) => join(tool, part)).join(":");
}

/** 用户参数里有没有 --名字 或 --名字=…；有就不补这一项默认参数。 */
export function hasUserOption(name, userArgs = []) {
  const flag = `--${name}`;
  return userArgs.some((arg) => typeof arg === "string" && (arg === flag || arg.startsWith(`${flag}=`)));
}

/** 默认参数里用户没有给的，按清单顺序返回 --名字=值。 */
export function missingDefaults(defaults, userArgs = []) {
  const result = [];
  for (const pair of Array.isArray(defaults) ? defaults : []) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const [name, value] = pair;
    if (!hasUserOption(name, userArgs)) result.push(`--${name}=${value}`);
  }
  return result;
}

/** 启动前置参数（不含 JVM 通用参数和默认参数）：launch.jvm → -cp <类路径> → 主类。 */
export function runtimeLaunchPrefix(entry, { tool, home }) {
  const args = [...launchJvmArgs(entry, { tool, home })];
  const classpath = launchClasspath(entry, { tool });
  if (classpath) args.push("-cp", classpath);
  if (typeof entry?.launch?.main === "string" && entry.launch.main.length > 0) args.push(entry.launch.main);
  return args;
}

/** cli_run 那条路的全部前置参数：JVM 通用参数 → 启动前置参数 → 默认参数（用户没给的）。用户参数由调用方接在后面。 */
export function runtimeLaunchArgs(entry, { tool, home, userArgs = [] }) {
  const args = [];
  if (entry?.jvm) args.push(...jdkLaunchArgs(home, userArgs, entry.heap));
  args.push(...runtimeLaunchPrefix(entry, { tool, home }));
  args.push(...missingDefaults(entry?.launch?.defaults, userArgs));
  return args;
}
