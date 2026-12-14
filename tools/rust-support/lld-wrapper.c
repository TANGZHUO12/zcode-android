// lld-wrapper：rustc 的链接器包装（1.6.8）。
// cargo-shim / rustc-shim 让 rustc 用 -C linker=<工具>/bin/lld-wrapper -C linker-flavor=ld.lld 来调它。
//
// 为什么需要：rustc 用 -C linker-flavor=ld.lld 时把链接器当成裸的 ld，自己不传 crt 对象、也不传动态链接器
// （那两样是 cc 驱动的事），而手机上没有 cc。
//   ① crt 对象的顺序有讲究：Scrt1.o / crti.o / crtbeginS.o 要在所有目标文件之前，crtendS.o / crtn.o 要在所有库之后。
//      稳定版 rustc 只能往命令行末尾追加参数，没法把它们放到最前面，所以中间要有一个程序来摆。
//   ② 没有 PT_INTERP（程序头里的「动态链接器」），护栏认不出编出来的是 glibc 程序，就不会把它改道给启动器，
//      一执行就失败（1.6.8 前期真机实测）。这里补上标准的那个路径 /lib/ld-linux-aarch64.so.1；真正运行时由启动器把程序
//      交给 libld231.so，这个路径不用真的存在。
//   ③ 这一层的环境里要有启动器认的 ZCODE_PROJECT_DIR（见 shim-common.h 的 zc_restore_project_dir）。
//
// rustc 调它时的参数形如：-flavor gnu <目标文件…> <库…> -o <输出> …（argv[0] 是它自己的路径）。
// 它做的事：把 crt 对象和动态链接器按规矩插进去，末尾补上 <工具>/sysroot/lib 这个搜索路径，再 exec 真正的 rust-lld
// （<工具>/lib/rustlib/aarch64-unknown-linux-gnu/bin/rust-lld，rustc 自带的那一份，不另外带链接器）。
// 共享库的链接（cdylib、proc-macro：rustc 带 -shared）也是这一套参数：lld 在 -shared 下会把可执行文件那几个 crt 对象丢掉，
// 链出来的共享库没有解释器、没有 _start（电脑上核过）。
#include "shim-common.h"

#define INTERPRETER "/lib/ld-linux-aarch64.so.1"
#define RUST_LLD "lib/rustlib/aarch64-unknown-linux-gnu/bin/rust-lld"

static int is(const char *a, const char *b) { return a && strcmp(a, b) == 0; }

int main(int argc, char **argv) {
    char root[PATH_MAX], lld[PATH_MAX], lib[PATH_MAX];
    if (!zc_tool_root(root, sizeof root, argc > 0 ? argv[0] : NULL))
        zc_fail("lld-wrapper", "认不出工具目录（要经 CLI 启动器跑：环境里得有 ZCODE_CLI_TOOLS 和 ZCODE_CLI_TOOL）");
    if (!zc_join(lld, sizeof lld, root, RUST_LLD) || !zc_join(lib, sizeof lib, root, "sysroot/lib"))
        zc_fail("lld-wrapper", "路径太长（工具目录：%s）", root);

    static const char *const start[] = {"Scrt1.o", "crti.o", "crtbeginS.o"};
    static const char *const end[] = {"crtendS.o", "crtn.o"};
    char crt_start[3][PATH_MAX], crt_end[2][PATH_MAX];
    for (int i = 0; i < 3; i++) {
        if (!zc_join(crt_start[i], sizeof crt_start[i], lib, start[i])) zc_fail("lld-wrapper", "路径太长（工具目录：%s）", root);
    }
    for (int i = 0; i < 2; i++) {
        if (!zc_join(crt_end[i], sizeof crt_end[i], lib, end[i])) zc_fail("lld-wrapper", "路径太长（工具目录：%s）", root);
    }

    // rustc 传来的第一对是 -flavor gnu（ELF 的 ld）；我们自己会写这一对，原来的就不要了。
    int first = (argc >= 3 && is(argv[1], "-flavor") && is(argv[2], "gnu")) ? 3 : 1;

    // 新参数：rust-lld、-flavor gnu、三个开头的 crt 对象、动态链接器、原来的其余参数、两个结尾的 crt 对象、-L <sysroot>/lib。
    char **forwarded = calloc((size_t)argc + 12, sizeof(char *));
    if (!forwarded) zc_fail("lld-wrapper", "内存不够");
    size_t used = 0;
    forwarded[used++] = lld;
    forwarded[used++] = (char *)"-flavor";
    forwarded[used++] = (char *)"gnu";
    for (int i = 0; i < 3; i++) forwarded[used++] = crt_start[i];
    forwarded[used++] = (char *)"-dynamic-linker";
    forwarded[used++] = (char *)INTERPRETER;
    for (int i = first; i < argc; i++) forwarded[used++] = argv[i];
    for (int i = 0; i < 2; i++) forwarded[used++] = crt_end[i];
    forwarded[used++] = (char *)"-L";
    forwarded[used++] = lib;
    forwarded[used] = NULL;

    zc_restore_project_dir();
    zc_ensure_cli_tool(root);
    execv(lld, forwarded);
    zc_fail("lld-wrapper", "执行 %s 失败：%s", lld, strerror(errno));
}
