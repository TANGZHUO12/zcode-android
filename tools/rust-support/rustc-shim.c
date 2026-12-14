// rustc-shim：直接调 rustc 时的包装（1.6.8）。模型敲的 `rustc …` 和 cli_run 的 program: "rustc" 落到的都是它。
//
// 干什么：给 rustc 补上链接器这三项，再 exec 真正的 rustc（<工具>/bin/rustc）：
//   -C linker=<工具>/bin/lld-wrapper -C linker-flavor=ld.lld -L <工具>/sysroot/lib
// 为什么需要见 cargo-shim.c 的文件头（rustc 自己不需要 RUSTC，其余一样）。
//
// 为什么是加在命令行上、不是设 RUSTFLAGS：这个包装 exec 真正的 rustc 时，护栏会把 glibc 程序的 exec 改道给启动器，
// 启动器按白名单重新给环境，RUSTFLAGS 会被筛掉；命令行参数不受影响。（cargo 那边 RUSTFLAGS 是 cargo 读的，cargo 会把它
// 变成 rustc 的命令行参数再传下去，所以 cargo-shim 设环境变量就够。）
//
// 为什么加在最后、不加在最前面：-C 的同名选项后写的赢。放最后，别人给的 linker / linker-flavor 覆盖不了——
// 在这台手机上只有这一套链接器能把程序链对（见 lld-wrapper.c）。
// 不链接的调用（--version、-vV、--print …、只出 metadata）多这几项没有影响。
#include "shim-common.h"

int main(int argc, char **argv) {
    char root[PATH_MAX], rustc[PATH_MAX], linker[PATH_MAX], lib[PATH_MAX], linker_flag[PATH_MAX * 2];
    if (!zc_tool_root(root, sizeof root, argv[0]))
        zc_fail("rustc-shim", "认不出工具目录（要经 CLI 启动器跑：环境里得有 ZCODE_CLI_TOOLS 和 ZCODE_CLI_TOOL）");
    if (!zc_join(rustc, sizeof rustc, root, "bin/rustc") || !zc_join(linker, sizeof linker, root, "bin/lld-wrapper")
        || !zc_join(lib, sizeof lib, root, "sysroot/lib"))
        zc_fail("rustc-shim", "路径太长（工具目录：%s）", root);
    if (snprintf(linker_flag, sizeof linker_flag, "linker=%s", linker) < 0
        || strlen(linker_flag) >= sizeof linker_flag)
        zc_fail("rustc-shim", "路径太长（工具目录：%s）", root);

    // 新参数：rustc、原来的参数、最后是我们那三项（6 个）。
    char **forwarded = calloc((size_t)argc + 7, sizeof(char *));
    if (!forwarded) zc_fail("rustc-shim", "内存不够");
    size_t used = 0;
    forwarded[used++] = rustc;
    for (int i = 1; i < argc; i++) forwarded[used++] = argv[i];
    forwarded[used++] = (char *)"-C";
    forwarded[used++] = linker_flag;
    forwarded[used++] = (char *)"-C";
    forwarded[used++] = (char *)"linker-flavor=ld.lld";
    forwarded[used++] = (char *)"-L";
    forwarded[used++] = lib;
    forwarded[used] = NULL;

    zc_ensure_cli_tool(root);
    execv(rustc, forwarded);
    zc_fail("rustc-shim", "执行 %s 失败：%s", rustc, strerror(errno));
}
