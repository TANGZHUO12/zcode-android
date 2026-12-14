// 外置 Rust 工具自带的三个小程序共用的一点东西（1.6.8）：cargo-shim.c、rustc-shim.c、lld-wrapper.c。
//
// 这三个程序是什么：普通的 glibc 程序（aarch64，只依赖 libc.so.6），由 build.sh 用 NDK 的 clang + Debian 11 的头文件编出来，
// 放在 engine/cli/rust-support/bin/。装 Rust 时安装器把它们拷进 files/cli/rust/bin/，和官方的 cargo / rustc 走同一条路：
// CLI 启动器（libzccli.so）→ glibc 2.31 的加载器 → 同一套窄权限。它们自己不带任何权限逻辑，只做
// 「把环境 / 参数改好，再 exec 真正的程序」这一件事。
//
// 为什么要有它们（详见同目录各 .c 的文件头）：
//   启动器给工具的环境是白名单（tools/native/ldlaunch.c 的 keep_for_tool），RUSTC / CARGO_HOME / RUSTFLAGS /
//   CARGO_TARGET_*_LINKER 都不在名单上，所以这几样只能在工具自己的进程里设——也就是这里。
//
// 工具进程里都有这几样（启动器设的，见 ldlaunch.c）：
//   ZCODE_CLI_TOOLS    工具目录 <App>/files/cli
//   ZCODE_CLI_TOOL     工具名（rust）      → 这个工具的目录 = $ZCODE_CLI_TOOLS/$ZCODE_CLI_TOOL
//   ZCODE_CLI_DEPS     本项目依赖目录里属于它的那一块（~/.zcode/projects/<哈希>/rust-cache）；规则里没有 deps 就没有这一项
//   HOME               这个工具自己的家（files/cli-home/rust）
//   ZCODE_PROJECT_DIR  当前工作区（<App>/files/home/.zcode/workspace/<名字>）
#ifndef ZC_RUST_SHIM_COMMON_H
#define ZC_RUST_SHIM_COMMON_H

#define _GNU_SOURCE
#include <errno.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <limits.h>
#include <sys/stat.h>
#include <unistd.h>

#ifndef ZC_SOURCE_FP
#define ZC_SOURCE_FP "unknown"
#endif

// 源码指纹（三个 .c 和这个头文件、build.sh 一起算）。build.sh --check 靠它核对编出来的程序和源码对不对得上。
__attribute__((used)) const char zc_rust_support_fp[] = "zc-rust-support-fp: " ZC_SOURCE_FP;

/** 跑不下去时说一句人话再退出。127：认不出 / 找不到，和「命令不存在」是同一个码。 */
__attribute__((noreturn, format(printf, 2, 3))) static void zc_fail(const char *who, const char *format, ...);

static inline void zc_fail(const char *who, const char *format, ...) {
    va_list items;
    va_start(items, format);
    fprintf(stderr, "%s：", who);
    vfprintf(stderr, format, items);
    fputc('\n', stderr);
    va_end(items);
    exit(127);
}

/** 名字的规矩：不空、不带斜杠、不是 . 或 ..（工具名、工作区名都按这个查）。 */
static inline int zc_plain_name(const char *name) {
    return name && name[0] && !strchr(name, '/') && strcmp(name, ".") != 0 && strcmp(name, "..") != 0;
}

/** [out] = [base]/[name]。放不下返回 0。 */
static inline int zc_join(char *out, size_t capacity, const char *base, const char *name) {
    int length = snprintf(out, capacity, "%s/%s", base, name);
    return length > 0 && (size_t)length < capacity;
}

/** [text] 里最后一次出现 [part] 的地方；没有就 NULL。 */
static inline const char *zc_last_part(const char *text, const char *part) {
    const char *found = NULL, *cursor = text;
    size_t used = strlen(part);
    while ((cursor = strstr(cursor, part)) != NULL) {
        found = cursor;
        cursor += used;
    }
    return found;
}

/**
 * 这个工具的目录（files/cli/rust），放进 [out]；认不出来返回 0（调用方报错退出）。
 *
 * 顺序有讲究：
 *   1. 启动器留给工具的 ZCODE_CLI_TOOLS / ZCODE_CLI_TOOL——正式链路上一定有，而且都是启动器核对过 / 自己设的；
 *   2. 自己被调用时的 argv[0] 是绝对路径（rustc 把 -C linker= 的那个路径原样传过来）——它就在 <工具>/bin/ 下面；
 *   3. 最后才退回 /proc/self/exe，而且只认「<工具目录>/bin/ 下的程序」这一种形状：经启动器跑的程序，
 *      /proc/self/exe 是加载器（libld231.so），不是它自己——前期实测踩过，按它推会推出一个错的目录。
 */
static inline int zc_tool_root(char *out, size_t capacity, const char *argv0) {
    const char *tools = getenv("ZCODE_CLI_TOOLS");
    const char *tool = getenv("ZCODE_CLI_TOOL");
    if (tools && tools[0] && zc_plain_name(tool)) {
        size_t length = strlen(tools);
        while (length > 1 && tools[length - 1] == '/') length--;  // 末尾多余的斜杠不要
        int written = snprintf(out, capacity, "%.*s/%s", (int)length, tools, tool);
        return written > 0 && (size_t)written < capacity;
    }
    char self[PATH_MAX];
    if (argv0 && argv0[0] == '/') {
        if (strlen(argv0) >= sizeof self) return 0;
        strcpy(self, argv0);
    } else {
        ssize_t length = readlink("/proc/self/exe", self, sizeof self - 1);
        if (length <= 0) return 0;
        self[length] = 0;
    }
    char *slash = strrchr(self, '/');
    if (!slash || slash == self) return 0;
    *slash = 0;                                    // 现在是自己所在的目录：<工具目录>/bin
    char *parent = strrchr(self, '/');
    if (!parent || parent == self || strcmp(parent + 1, "bin") != 0) return 0;   // 只认「<工具目录>/bin/ 下的程序」这一种形状
    *parent = 0;
    if (!self[0] || strlen(self) >= capacity) return 0;
    strcpy(out, self);
    return 1;
}

/**
 * 把启动器要的 ZCODE_PROJECT_DIR 按当前目录补回去。
 *
 * 链接器这一层是 rustc 起的：rustc 起它要经一次护栏改道 + 启动器（glibc 程序的 exec 都走这一条），启动器按白名单重新给环境。
 * 当前目录正好是一个工作区的根（<App>/files/home/.zcode/workspace/ 下面一层）时，就把变量按当前目录写回去：
 *   - cli_run 和 shell 函数都以工作区为当前目录，cargo / rustc 也都在工作区根上起 rustc（cargo 对子目录里的成员包也是），
 *     所以对链接器来说「当前目录」和「工作区」是同一个目录；
 *   - getcwd 给的是内核解析过的真实写法（/data/data/…），不会带着 /data/user/0/… 这种别名——启动器两种写法都认，
 *     但别名写法在旧版上被悄悄换成默认工作区过（1.6.8 前期实测），这里直接给真实写法最稳。
 * 当前目录不是工作区的根（在更深的子目录里、或者在别处）就原样保留环境里的值，交给启动器自己判。
 */
static inline void zc_restore_project_dir(void) {
    static const char marker[] = "/files/home/.zcode/workspace/";
    char cwd[PATH_MAX];
    if (!getcwd(cwd, sizeof cwd)) return;
    const char *leaf = zc_last_part(cwd, marker);
    if (!leaf) return;
    leaf += sizeof marker - 1;
    if (zc_plain_name(leaf)) setenv("ZCODE_PROJECT_DIR", cwd, 1);
}

/** 环境里没有 ZCODE_CLI_TOOL 时按工具目录的最后一段补上（启动器靠它认「这一支是哪个工具的」）。 */
static inline void zc_ensure_cli_tool(const char *root) {
    const char *current = getenv("ZCODE_CLI_TOOL");
    if (current && current[0]) return;
    const char *slash = strrchr(root, '/');
    const char *name = slash ? slash + 1 : root;
    if (zc_plain_name(name)) setenv("ZCODE_CLI_TOOL", name, 1);
}

#endif
