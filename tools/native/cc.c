// cc / gcc / tcc 的垫片（编出来叫 libzccc.so）。1.5.8。
//
// 这台手机上的 C 编译器是 TinyCC（Termux 的 tcc 包）。Makefile 里写的是 gcc 的参数，tcc 不全认，
// 而且它自己的 crt 文件在 Termux 的目录里、运行时改不了路径。这个垫片把 gcc 风格的调用翻成 tcc 能懂的：
//
//   - 编目标文件（-c）：原样交给 tcc，补上它自己的目录和安卓的系统头；
//   - 链接：tcc 找不到它的启动文件，就不走它的标准启动流程（-nostdlib），直接对系统的 libc / libm；
//     而且**一律产出共享库**：安卓不让执行数据目录里的文件，程序只能编成「导出了 main 的 .so」，
//     文件名还是用户要的那个（cc -o app a.o 得到的 app 就是它），运行时由 zc-run 接管，用户不用改写法；
//   - tcc 不认、也不影响结果的参数丢掉（-O、-g、依赖文件的生成、-std=、-pthread、各种 -f）；
//   - 不支持的直接说清楚：C++、汇编文件。
//
// 用环境变量找东西（引擎起子进程时放好的）：ZCODE_BUILD_TOOLS_DIR（工具包目录，里面有 c/）、ZCODE_NATIVE_DIR（安装包的库目录）。

/* 构建时由 tools/build-native.sh 用 -DZC_SOURCE_FP 传进来的源码指纹；--check 靠它核对二进制和源码对得上。 */
#ifdef ZC_SOURCE_FP
__attribute__((used)) static const char zc_source_fp[] = "zc-native-fp: " ZC_SOURCE_FP;
#endif

#define _GNU_SOURCE
#include <errno.h>
#include <limits.h>
#include <libgen.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define MAX_ARGS 4096

static const char *program = "cc";

static void usage(const char *message) {
    fprintf(stderr, "%s：%s\n", program, message);
    fprintf(stderr, "用法：%s [-c] [-o 输出] [-I 目录] [-D 宏] 文件.c|文件.o|文件.a … [-l 库]\n", program);
    exit(1);
}

static int ends_with(const char *text, const char *suffix) {
    size_t length = strlen(text), tail = strlen(suffix);
    // 区分大小写：.c 是 C，.C 是 C++。
    return length >= tail && strcmp(text + length - tail, suffix) == 0;
}

static int is_cplusplus_source(const char *path) {
    static const char *const suffixes[] = {".cpp", ".cc", ".cxx", ".c++", ".C", ".hpp", ".hh", ".hxx", ".mm", ".mpp"};
    for (size_t i = 0; i < sizeof suffixes / sizeof suffixes[0]; i++) if (ends_with(path, suffixes[i])) return 1;
    return 0;
}

static int is_cplusplus_library(const char *name) {
    return strcmp(name, "stdc++") == 0 || strcmp(name, "c++") == 0 || strcmp(name, "c++abi") == 0 || strcmp(name, "supc++") == 0;
}

/** 是不是输入文件（源码、目标文件、库）。 */
static int is_input(const char *path) {
    static const char *const suffixes[] = {".c", ".i", ".o", ".a", ".so", ".s", ".S"};
    for (size_t i = 0; i < sizeof suffixes / sizeof suffixes[0]; i++) if (ends_with(path, suffixes[i])) return 1;
    return 0;
}

int main(int argc, char **argv) {
    program = basename(argv[0]);
    const char *tools = getenv("ZCODE_BUILD_TOOLS_DIR");
    const char *native = getenv("ZCODE_NATIVE_DIR");
    if (!tools || !tools[0] || !native || !native[0]) {
        fprintf(stderr, "%s：不在这个 App 的工具环境里（ZCODE_BUILD_TOOLS_DIR / ZCODE_NATIVE_DIR 没有设置）\n", program);
        return 127;
    }
    char tcc[PATH_MAX], tccdir[PATH_MAX], include[PATH_MAX], include_arch[PATH_MAX];
    snprintf(tcc, sizeof tcc, "%s/libtccbin.so", native);
    snprintf(tccdir, sizeof tccdir, "%s/c/tcc", tools);
    snprintf(include, sizeof include, "%s/c/sysroot/include", tools);
    snprintf(include_arch, sizeof include_arch, "%s/c/sysroot/include/aarch64-linux-android", tools);
    if (access(tcc, X_OK) != 0 || access(include, R_OK) != 0) {
        fprintf(stderr, "%s：找不到 C 编译器（%s）。到「设置 → 项目管理」里看一眼，或者重启一次 App 让工具包重新解压\n", program, tcc);
        return 127;
    }

    // 直接叫 tcc：原样转过去，只补上它自己的目录和系统头。
    if (strcmp(program, "tcc") == 0) {
        char **forward = calloc((size_t)argc + 8, sizeof(char *));
        if (!forward) return 71;
        int count = 0;
        forward[count++] = tcc;
        forward[count++] = "-B";
        forward[count++] = tccdir;
        forward[count++] = "-I";
        forward[count++] = include;
        forward[count++] = "-I";
        forward[count++] = include_arch;
        for (int i = 1; i < argc; i++) forward[count++] = argv[i];
        execv(tcc, forward);
        fprintf(stderr, "%s：起不了 tcc（%s）\n", program, strerror(errno));
        return 127;
    }

    const char *output = NULL;
    int compile = 0, preprocess = 0, assemble = 0;
    int inputs = 0;
    int need_m = 0, need_dl = 0;
    char message[512] = "";
    // 分三类收：先目录和宏，再输入文件，最后库；链接的时候按这个顺序交给 tcc。
    const char **flags = calloc((size_t)argc + 16, sizeof(char *));
    const char **files = calloc((size_t)argc + 1, sizeof(char *));
    const char **libraries = calloc((size_t)argc + 1, sizeof(char *));
    if (!flags || !files || !libraries) return 71;
    int flag_count = 0, file_count = 0, library_count = 0;

    for (int i = 1; i < argc && !message[0]; i++) {
        const char *argument = argv[i];
        if (argument[0] != '-' || !argument[1]) {
            if (is_cplusplus_source(argument)) snprintf(message, sizeof message, "不支持 C++（%s）：这台手机上的编译器只编 C", argument);
            else if (ends_with(argument, ".s") || ends_with(argument, ".S")) snprintf(message, sizeof message, "不支持汇编文件（%s）", argument);
            else if (is_input(argument)) files[file_count++] = argument;
            else snprintf(message, sizeof message, "不认识的输入文件：%s（支持 .c .i .o .a .so）", argument);
            continue;
        }
        if (!strcmp(argument, "-c")) compile = 1;
        else if (!strcmp(argument, "-E")) preprocess = 1;
        else if (!strcmp(argument, "-S")) assemble = 1;
        else if (!strcmp(argument, "-o")) { if (++i >= argc) usage("-o 后面要跟输出文件的名字"); output = argv[i]; }
        else if (!strcmp(argument, "-I") || !strcmp(argument, "-isystem") || !strcmp(argument, "-idirafter") || !strcmp(argument, "-iquote")) {
            if (++i >= argc) usage("目录参数后面要跟目录");
            flags[flag_count++] = "-I";
            flags[flag_count++] = argv[i];
        } else if (!strcmp(argument, "-include")) { if (++i >= argc) usage("-include 后面要跟文件"); flags[flag_count++] = "-include"; flags[flag_count++] = argv[i]; }
        else if (!strcmp(argument, "-L")) { if (++i >= argc) usage("-L 后面要跟目录"); libraries[library_count++] = "-L"; libraries[library_count++] = argv[i]; }
        else if (!strcmp(argument, "-l")) {
            if (++i >= argc) usage("-l 后面要跟库名");
            if (is_cplusplus_library(argv[i])) snprintf(message, sizeof message, "不支持 C++（-l%s）", argv[i]);
            else if (!strcmp(argv[i], "m")) need_m = 1;
            else if (!strcmp(argv[i], "dl")) need_dl = 1;
            else if (strcmp(argv[i], "pthread") && strcmp(argv[i], "rt") && strcmp(argv[i], "util")) { libraries[library_count++] = "-l"; libraries[library_count++] = argv[i]; }
        }
        else if (!strncmp(argument, "-I", 2) || !strncmp(argument, "-D", 2) || !strncmp(argument, "-U", 2)) flags[flag_count++] = argument;
        else if (!strncmp(argument, "-L", 2)) libraries[library_count++] = argument;  // 和分开写的 -L 目录 放在同一处（输入文件之后）
        else if (!strncmp(argument, "-l", 2)) {
            const char *name = argument + 2;
            if (is_cplusplus_library(name)) snprintf(message, sizeof message, "不支持 C++（%s）", argument);
            else if (!strcmp(name, "m")) need_m = 1;
            else if (!strcmp(name, "dl")) need_dl = 1;
            else if (strcmp(name, "pthread") && strcmp(name, "rt") && strcmp(name, "util")) libraries[library_count++] = argument;
        }
        else if (!strcmp(argument, "-x")) {
            if (++i >= argc) usage("-x 后面要跟语言");
            if (strstr(argv[i], "c++")) snprintf(message, sizeof message, "不支持 C++：这台手机上的编译器只编 C");
        }
        else if (!strcmp(argument, "--version") || !strcmp(argument, "-v")) {
            printf("cc（涂鸦zcode 的 C 编译器垫片，背后是 TinyCC）\n只支持 C。编出来的可执行文件是一个共享库，运行时由 zc-run 接管，用法和普通程序一样。\n");
            return 0;
        }
        else if (!strcmp(argument, "-dumpmachine")) { puts("aarch64-unknown-linux-android"); return 0; }
        else if (!strcmp(argument, "-dumpversion") || !strcmp(argument, "--dumpversion")) { puts("tcc-0.9.28"); return 0; }
        else if (!strcmp(argument, "-fPIC") || !strcmp(argument, "-fpic")) flags[flag_count++] = argument;
        else if (!strcmp(argument, "-MF") || !strcmp(argument, "-MT") || !strcmp(argument, "-MQ") || !strcmp(argument, "-aux-info") || !strcmp(argument, "-Xlinker")) {
            // 这些带一个我们要丢掉的参数：把它也吃掉。
            if (++i >= argc) usage("这个参数后面还跟一个值");
        }
        // 其余一律丢掉（-O* -g* -W* -f* -M -MD -MMD -std= -pipe -pthread -nostdlib -rdynamic -Wl,* -Wa,* -Wp,* -static …）：
        // 要么是优化和调试信息（tcc 不做），要么是我们已经替它决定了的（位置无关、启动流程）。
    }
    if (message[0]) usage(message);
    inputs = file_count;

    if (!inputs && !preprocess) usage("没有要编译的文件");

    const char **out = calloc((size_t)argc + 48, sizeof(char *));
    if (!out) return 71;
    int count = 0;
    out[count++] = tcc;
    out[count++] = "-B";
    out[count++] = tccdir;
    out[count++] = "-I";
    out[count++] = include;
    out[count++] = "-I";
    out[count++] = include_arch;
    // 安卓的系统头里有几处是写给 clang 看的指令（#pragma clang …），tcc 每编一个文件都要为此抱怨三声；都压掉。
    out[count++] = "-w";
    if (preprocess) out[count++] = "-E";
    if (compile) out[count++] = "-c";
    if (assemble) out[count++] = "-S";
    // 不是「只编目标文件 / 只预处理 / 只出汇编」，就是在链接：产物一律是共享库。没说输出叫什么就是 a.out（gcc 的规矩）。
    int linking = !compile && !preprocess && !assemble;
    if (linking) {
        out[count++] = "-nostdlib";
        out[count++] = "-shared";
        if (!output) output = "a.out";
    }
    if (output && (compile || linking)) {
        out[count++] = "-o";
        out[count++] = output;
    }
    for (int i = 0; i < flag_count; i++) out[count++] = flags[i];
    for (int i = 0; i < file_count; i++) out[count++] = files[i];
    if (linking) {
        for (int i = 0; i < library_count; i++) out[count++] = libraries[i];
        out[count++] = "-lc";
        if (need_m || need_dl) out[count++] = "-lm";
    }
    out[count] = NULL;

    // 护栏不在的时候（比如模型那边关了增强保护）这个程序不能直接 ./ 运行，要把办法告诉用户；护栏在的时候它自己会接管，不用啰嗦。
    const char *quiet = getenv("ZCODE_CC_QUIET");
    if (linking && !getenv("ZCODE_GUARD_RULES") && !(quiet && quiet[0])) {
        fprintf(stderr, "cc：已生成 %s。这台手机上不能直接执行它——用 `zc-run %s` 运行，或者在终端里 ./%s。\n", output, output, output);
    }
    execv(tcc, (char *const *)out);
    fprintf(stderr, "%s：起不了 tcc（%s）\n", program, strerror(errno));
    return 127;
}
