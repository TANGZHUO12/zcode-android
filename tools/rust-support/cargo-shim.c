// cargo-shim：外置 Rust 的 cargo 包装（1.6.8）。模型敲的 `cargo …` 和 cli_run 的 program: "cargo" 落到的都是它。
//
// 干什么：设好 cargo 要的几样东西，再 exec 真正的 cargo（<工具>/bin/cargo）。
//
// 为什么需要：cargo 靠环境变量找 rustc、找链接器、定自己的家。可是
//   ① 启动器给工具的环境是白名单（tools/native/ldlaunch.c 的 keep_for_tool），RUSTC / CARGO_HOME / RUSTFLAGS /
//      CARGO_TARGET_*_LINKER 都不在名单上——这几样只能在工具自己的进程里设；
//   ② 官方 rustc 直接驱动 lld（-C linker-flavor=ld.lld）时不传 crt 对象、也不传动态链接器（那是 cc 驱动的事），
//      所以链接器要换成 <工具>/bin/lld-wrapper（见 lld-wrapper.c），搜索路径要带上 <工具>/sysroot/lib。
//
// 设了五样环境（cargo 自己读）：
//   RUSTC=<工具>/bin/rustc                          起 rustc 用绝对路径（工具进程的 PATH 里没有 rustc）
//   CARGO_HOME=<本项目依赖目录>/rust-cache           没有就退回工具自己的家里的 .cargo
//   RUSTFLAGS="-C linker-flavor=ld.lld -L <工具>/sysroot/lib"
//   CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER=<工具>/bin/lld-wrapper
//   CARGO_BUILD_JOBS=1                              并行度默认 1（见下）
//
// 环境变量怎么活过 exec：这个包装 exec 真正的 cargo 时，护栏会把 glibc 程序的 exec 改道给启动器，启动器按白名单给环境。
//   1.6.8 起「父进程已经是工具进程」的嵌套启动，清单里这个工具的 passthrough 点了名的前缀（CARGO、RUST_ 这些，cargo 给
//   rustc / build script 的 CARGO_MANIFEST_DIR、OUT_DIR 也靠它）原样带着——所以上面五样都在 passthrough 的前缀里。
//
// 同样的几样还会以 cargo --config（命令行参数）再给一遍，外加「并行度默认 1」当兜底：命令行参数不受白名单影响，
//   哪天 passthrough 没生效，纯 Rust 的工程照样编得出来（只有 CARGO_HOME 没有命令行写法，那时 cargo 用工具自己的家）。
//   两样都在时 cargo 的规矩是环境变量优先，值相同，不打架。有个边角：用户在子命令后面自己给 --config（cargo build --config …）
//   时，cargo 只认子命令后面那一批、不认子命令前面的——那时兜底就没了，靠的是环境变量。
//
// 并行度默认 1：cargo 默认按核数并行起 rustc，每个几百 MB；而且 cargo 起的每个 rustc、rustc 起的链接器都要过一次
//   启动器的内存预算（嵌套启动按 256 MB 预留），并行多了不是被系统杀就是被预算挡下。用户明确写 -j N 时照用户的。
#include "shim-common.h"

/** 把 [text] 写成 TOML 的基本字符串（"…"）放进 [out]：只转义反斜杠和双引号（路径里不会有控制字符）。放不下返回 0。 */
static int zc_toml_string(char *out, size_t capacity, const char *text) {
    size_t used = 0;
    if (capacity < 3) return 0;
    out[used++] = '"';
    for (const char *p = text; *p; p++) {
        // 每一步之后还要放得下：可能有的转义符、这个字符、收尾的引号、结尾的 0。
        if (used + 4 > capacity) return 0;
        if (*p == '\\' || *p == '"') out[used++] = '\\';
        out[used++] = *p;
    }
    out[used++] = '"';
    out[used] = 0;
    return 1;
}

static int zc_format(char *out, size_t capacity, const char *format, ...) __attribute__((format(printf, 3, 4)));

static int zc_format(char *out, size_t capacity, const char *format, ...) {
    va_list items;
    va_start(items, format);
    int length = vsnprintf(out, capacity, format, items);
    va_end(items);
    return length > 0 && (size_t)length < capacity;
}

int main(int argc, char **argv) {
    char root[PATH_MAX], rustc[PATH_MAX], cargo[PATH_MAX], linker[PATH_MAX], lib[PATH_MAX];
    if (!zc_tool_root(root, sizeof root, argv[0]))
        zc_fail("cargo-shim", "认不出工具目录（要经 CLI 启动器跑：环境里得有 ZCODE_CLI_TOOLS 和 ZCODE_CLI_TOOL）");
    if (!zc_join(rustc, sizeof rustc, root, "bin/rustc") || !zc_join(cargo, sizeof cargo, root, "bin/cargo")
        || !zc_join(linker, sizeof linker, root, "bin/lld-wrapper") || !zc_join(lib, sizeof lib, root, "sysroot/lib"))
        zc_fail("cargo-shim", "路径太长（工具目录：%s）", root);

    // 1. rustc 的位置
    setenv("RUSTC", rustc, 1);

    // 2. cargo 的家：本项目依赖目录里属于它的那一块（用户在「项目管理 → 项目依赖」里看得到、清得掉）；
    //    启动器只建到 <projects>/<哈希>/ 这一层，rust-cache 这一层不在就建一个。没有这一项就退回工具自己的家。
    const char *deps = getenv("ZCODE_CLI_DEPS");
    if (deps && deps[0]) {
        if (mkdir(deps, 0700) != 0 && errno != EEXIST)
            zc_fail("cargo-shim", "建不出 cargo 的缓存目录（%s）：%s", deps, strerror(errno));
        setenv("CARGO_HOME", deps, 1);
    } else {
        const char *home = getenv("HOME");
        char cargo_home[PATH_MAX];
        if (home && home[0] && zc_join(cargo_home, sizeof cargo_home, home, ".cargo")) setenv("CARGO_HOME", cargo_home, 1);
    }

    // 3. 链接器。RUSTFLAGS 是按空白切开的，路径里有空白就没法写——那种情况只靠下面的 --config。
    char flags[PATH_MAX * 2];
    if (!strpbrk(lib, " \t\r\n")) {
        if (!zc_format(flags, sizeof flags, "-C linker-flavor=ld.lld -L %s", lib)) zc_fail("cargo-shim", "路径太长（工具目录：%s）", root);
        setenv("RUSTFLAGS", flags, 1);
    }
    setenv("CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER", linker, 1);
    setenv("CARGO_BUILD_JOBS", "1", 1);

    // 4. 同样的几样走 --config（文件头说了为什么）。
    char q_rustc[PATH_MAX * 2], q_lib[PATH_MAX * 2], linker_flag[PATH_MAX * 2], q_linker_flag[PATH_MAX * 4];
    char config[3][PATH_MAX * 8];
    if (!zc_toml_string(q_rustc, sizeof q_rustc, rustc) || !zc_toml_string(q_lib, sizeof q_lib, lib)
        || !zc_format(linker_flag, sizeof linker_flag, "linker=%s", linker)
        || !zc_toml_string(q_linker_flag, sizeof q_linker_flag, linker_flag)
        || !zc_format(config[0], sizeof config[0], "build.rustc=%s", q_rustc)
        || !zc_format(config[1], sizeof config[1], "build.rustflags=[\"-C\",%s,\"-C\",\"linker-flavor=ld.lld\",\"-L\",%s]", q_linker_flag, q_lib)
        || !zc_format(config[2], sizeof config[2], "build.jobs=1"))
        zc_fail("cargo-shim", "路径太长（工具目录：%s）", root);

    // 新参数：cargo、三对 --config、原来的参数。--config 是 cargo 的全局选项，放在子命令前面。
    // 顺序上我们写的在前、用户的在后：用户在子命令前面也给了 --config 的话，后写的算数。
    char **forwarded = calloc((size_t)argc + 7, sizeof(char *));
    if (!forwarded) zc_fail("cargo-shim", "内存不够");
    size_t used = 0;
    forwarded[used++] = cargo;
    for (int i = 0; i < 3; i++) {
        forwarded[used++] = (char *)"--config";
        forwarded[used++] = config[i];
    }
    for (int i = 1; i < argc; i++) forwarded[used++] = argv[i];
    forwarded[used] = NULL;

    zc_ensure_cli_tool(root);
    execv(cargo, forwarded);
    zc_fail("cargo-shim", "执行 %s 失败：%s", cargo, strerror(errno));
}
