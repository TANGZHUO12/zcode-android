// 外置 JDK 的启动补参（1.6.9）。
//
// JVM 必需的参数只能拼进命令行：JDK_JAVA_OPTIONS 会被启动器的环境白名单丢掉（2026-12-15 真机实测，设 -Xmx256m
// 完全没生效）。所以两条路都靠这里这一份定义——cli_run（engine/cli/run.mjs）把它拼进 spawn 的参数，
// shell 函数（engine/cli-tools.mjs）在生成函数体时把它写进去，保证补出来的参数一致，不要两边各抄一遍。
//
// 环境这边只设 LC_ALL：启动器的白名单放行 LC_*，glibc 解析 locale 数据时用得上（locale 数据随工具带在
// jdk-support/locale/ 里，由启动器从工具目录的 locale/ 提供；LOCPATH 白名单不放行，引擎这边不用管）。
import { join } from "node:path";

/** JVM 临时目录在工具家里的子目录名。启动器也会把 TMPDIR 设到这里；-Djava.io.tmpdir 对齐成同一个地方。 */
export const JDK_TMP_SUBDIR = "tmp";

/** 给外置 JDK 进程设的 locale（App 的 glibc 2.31 没有内置 UTF-8 locale，中文文件名靠它）。 */
export const JDK_LOCALE = "C.UTF-8";

/** 清单没写 heap 时入口补的堆上限。用户参数里带了堆参数（-Xmx / -Xms / -XX:MaxRAM*）时这一项不补，让用户的生效。 */
const JDK_XMX = "-Xmx1024m";

/** 清单里写了 heap（形如 256m）就用它替换默认的 -Xmx1024m。 */
function heapFlag(heap) {
  return typeof heap === "string" && heap.length > 0 ? `-Xmx${heap}` : JDK_XMX;
}

/** 用户参数里只要带了任何一个堆参数，入口就不补 -Xmx（避免重复、让用户的生效）。 */
function hasHeapArg(userArgs) {
  return userArgs.some(
    (arg) => typeof arg === "string" && (arg.startsWith("-Xmx") || arg.startsWith("-Xms") || arg.startsWith("-XX:MaxRAM")),
  );
}

/**
 * 跑外置 JDK 时补的 JVM 参数。两条路都按「这里的参数 → 入口的前置参数（-m <模块>/<主类>）→ 用户参数」拼：
 * -m 之后的全部是传给主类的程序参数，所以 -D、-Xmx 这些 JVM 选项必须排在它前面。
 * [home] 是这个工具的家（ZCODE_CLI_HOME）；[userArgs] 是用户自己的参数，用来判断要不要让用户自己给堆；
 * [heap] 是清单里可选的 heap（形如 256m），不写就用 -Xmx1024m。
 */
export function jdkLaunchArgs(home, userArgs = [], heap) {
  return [
    `-Djava.io.tmpdir=${join(home, JDK_TMP_SUBDIR)}`,
    "-Djava.awt.headless=true",
    "-Dfile.encoding=UTF-8",
    "-Dsun.jnu.encoding=UTF-8",
    "-Dstdout.encoding=UTF-8",
    "-Dstderr.encoding=UTF-8",
    "-Djdk.lang.Process.launchMechanism=fork",
    ...(hasHeapArg(userArgs) ? [] : [heapFlag(heap)]),
  ];
}
