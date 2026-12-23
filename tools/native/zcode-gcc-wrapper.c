/*
 * ZCode CMake 工具链的稳定编译器入口（1.7.6）。
 *
 * 在 Android App 里，真正可执行文件只能放在 nativeLibraryDir，而 GCC 的
 * 头/crt/sysroot 会随安装版本放在 files/gcc/<内容指纹>/。它们的位置不能在
 * CMakeCache 里固化，否则覆盖升级后旧 build 就会指着已删除的目录。
 *
 * 这个包装器以 files/bin/zc-gcc、files/bin/zc-g++（指向安装库目录里的
 * libzcwrap.so 的稳定符号链接）被调用：
 *   - 它通过 argv[0] 的所在目录找到 files/bin，再把 <files>/gcc/current
 *     当成稳定视图；安装器负责让 current 指向当前版本目录，升级时原子替换；
 *   - 它运行时按当前安装库目录找到真正的 GCC 驱动 libzcgcc.so/libzcgpp.so；
 *   - 它把 GCC 需要的 5 个路径参数固定加在用户参数之前，路径全部用稳定视图
 *     （files/bin 与 files/gcc/current），所以 CMake 的编译器检测、-v 输出和
 *     CMakeCache 里都不会出现 files/gcc/<旧指纹> 或 nativeLibraryDir；
 *   - 默认目标平台版本固定为 API 29（与 App minSdk 29 一致）：随包 GCC 16.2.0
 *     的驱动在未看到 -mandroid-version-min= 时会读 ro.build.version.sdk（如 API34 设备
 *     会默认按 34 编 __ANDROID_API__ 和链接 rosegment/relr 行为），即使 configure 写了
 *     --with-android-version-min=29 也一样。这里在用户没有显式给
 *     -mandroid-version-min=（含 @响应文件，递归最多 4 层、总扫描字节有上限）时补一个
 *     -mandroid-version-min=29；显式值原样透传给驱动自己校验（驱动要求 10–99 两位数字，
 *     否则报 invalid platform version），并保证展开后命令行至多只有这一个参数（避免
 *     spec %{mandroid-version-min=*: -D...=%*} 重复展开成宏重定义）。更高 API 属于用户
 *     显式 opt-in，产物最低运行 API 随用户所选值提高；旧产物本身不被改动。
 *
 * 构建（和 build-native.sh 里的 libzccc.so / libzcrun.so 一样是 PIE 可执行文件，
 * 只是按安卓安装库规则改名成 lib*.so）：
 *   NDK clang -std=c11 -Wall -Wextra -Werror -O2 -fPIE -pie \
 *       zcode-gcc-wrapper.c -o libzcwrap.so
 * 安装链接（由 EngineInstaller 每次启动核对）：
 *   files/bin/zc-gcc -> <nativeLibraryDir>/libzcwrap.so
 *   files/bin/zc-g++ -> <nativeLibraryDir>/libzcwrap.so
 *   files/gcc/current -> files/gcc/<当前版本>   （由 GccToolchain.install 维护）
 *
 * 由 tools/build-native.sh 编译成 jniLibs/arm64-v8a/libzcwrap.so。
 */
#define _GNU_SOURCE
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

/* 构建时由 tools/build-native.sh 传入；--check 用它核对二进制与当前源码。 */
#ifdef ZC_SOURCE_FP
__attribute__((used)) static const char zc_source_fp[] = "zc-native-fp: " ZC_SOURCE_FP;
#endif

#ifndef PATH_MAX
#define PATH_MAX 4096
#endif

static const char *base_name(const char *path) {
    const char *slash = strrchr(path, '/');
    return slash ? slash + 1 : path;
}

static int is_directory(const char *path) {
    struct stat st;
    return stat(path, &st) == 0 && S_ISDIR(st.st_mode);
}

static int is_executable_file(const char *path) {
    struct stat st;
    return stat(path, &st) == 0 && S_ISREG(st.st_mode) && access(path, X_OK) == 0;
}

static char *join_path(const char *a, const char *b) {
    size_t len = strlen(a) + 1 + strlen(b) + 1;
    char *out = (char *)malloc(len);
    if (!out) return NULL;
    snprintf(out, len, "%s/%s", a, b);
    return out;
}

static char *format_alloc(const char *fmt, const char *a, const char *b) {
    int need = snprintf(NULL, 0, fmt, a, b);
    if (need < 0) return NULL;
    char *out = (char *)malloc((size_t)need + 1);
    if (!out) return NULL;
    snprintf(out, (size_t)need + 1, fmt, a, b);
    return out;
}

/* 把 path 的父目录取出来并解析成绝对路径；不解析 path 本身的最后一段（保留符号链接所在目录）。 */
static char *absolute_dir_of(const char *path) {
    const char *slash = strrchr(path, '/');
    char *dir;
    char resolved[PATH_MAX];
    if (!slash) return NULL;
    if (slash == path) {
        dir = strdup("/");
    } else {
        size_t n = (size_t)(slash - path);
        dir = (char *)malloc(n + 1);
        if (!dir) return NULL;
        memcpy(dir, path, n);
        dir[n] = '\0';
    }
    if (!dir) return NULL;
    if (realpath(dir, resolved) == NULL) {
        free(dir);
        return NULL;
    }
    free(dir);
    return strdup(resolved);
}

/* 在 PATH 里找 argv[0]（没有 / 时用），返回找到的路径（保留符号链接所在位置）。 */
static char *find_in_path(const char *name) {
    const char *path_env = getenv("PATH");
    if (!path_env) return NULL;
    const char *p = path_env;
    while (1) {
        const char *colon = strchr(p, ':');
        size_t n = colon ? (size_t)(colon - p) : strlen(p);
        char *dir;
        if (n == 0) {
            dir = strdup(".");
        } else {
            dir = (char *)malloc(n + 1);
            if (!dir) return NULL;
            memcpy(dir, p, n);
            dir[n] = '\0';
        }
        if (!dir) return NULL;
        char *candidate = join_path(dir, name);
        free(dir);
        if (!candidate) return NULL;
        if (is_executable_file(candidate)) {
            return candidate;
        }
        free(candidate);
        if (!colon) break;
        p = colon + 1;
    }
    return NULL;
}

/* files/bin 目录：argv[0] 有 / 就取它父目录（不跟随最后一段的符号链接），否则按 PATH 找。 */
static char *resolve_bin_dir(const char *argv0) {
    if (strchr(argv0, '/') != NULL) {
        return absolute_dir_of(argv0);
    }
    char *found = find_in_path(argv0);
    if (!found) return NULL;
    char *dir = absolute_dir_of(found);
    free(found);
    return dir;
}

/* 可执行文件所在的真实目录：Android 只信 /proc/self/exe 或真实 argv[0] 路径；
 * Mac 宿主测试兼容路径（PATH / ZCODE_NATIVE_DIR）用 #ifndef __ANDROID__ 隔离。 */
static char *resolve_native_dir(const char *argv0) {
    char resolved[PATH_MAX];
    ssize_t n = readlink("/proc/self/exe", resolved, sizeof(resolved) - 1);
    if (n > 0) {
        resolved[n] = '\0';
        char *dir = absolute_dir_of(resolved);
        if (dir) return dir;
    }
#ifdef __ANDROID__
    /* 安全边界：模型可以改 ZCODE_NATIVE_DIR，所以 Android 构建里绝不读取它。
     * /proc/self/exe 读不到时只接受真实 argv[0] 路径解析（含斜杠的路径）；
     * 裸命令名或解析失败就失败，不回退 PATH / 环境变量。 */
    if (strchr(argv0, '/') != NULL && realpath(argv0, resolved) != NULL) {
        char *dir = absolute_dir_of(resolved);
        if (dir) return dir;
    }
    return NULL;
#else
    /* 仅宿主机测试的兼容路径：用于在 Mac 上以普通可执行文件运行同一份源码。 */
    if (strchr(argv0, '/') != NULL) {
        if (realpath(argv0, resolved) != NULL) {
            char *dir = absolute_dir_of(resolved);
            if (dir) return dir;
        }
    } else {
        char *found = find_in_path(argv0);
        if (found) {
            if (realpath(found, resolved) != NULL) {
                char *dir = absolute_dir_of(resolved);
                free(found);
                if (dir) return dir;
            } else {
                free(found);
            }
        }
    }
    const char *env = getenv("ZCODE_NATIVE_DIR");
    if (env && env[0] && is_directory(env)) return strdup(env);
    return NULL;
#endif
}

static int all_digits(const char *s) {
    if (!s || !*s) return 0;
    for (const char *p = s; *p; ++p) {
        if (!isdigit((unsigned char)*p)) return 0;
    }
    return 1;
}

/* 在 lib/gcc/aarch64-linux-android/<版本>/ 里找版本目录；取数字最大的那个。 */
static char *pick_gcc_version(const char *gcc_target_dir) {
    DIR *dir = opendir(gcc_target_dir);
    if (!dir) return NULL;
    char *best = NULL;
    unsigned long best_num = 0;
    struct dirent *entry;
    while ((entry = readdir(dir)) != NULL) {
        if (!all_digits(entry->d_name)) continue;
        char *full = join_path(gcc_target_dir, entry->d_name);
        if (!full) continue;
        int ok = is_directory(full);
        free(full);
        if (!ok) continue;
        unsigned long value = strtoul(entry->d_name, NULL, 10);
        if (!best || value > best_num) {
            free(best);
            best = strdup(entry->d_name);
            best_num = value;
        }
    }
    closedir(dir);
    return best;
}

static void fail(const char *prog, const char *message) {
    fprintf(stderr, "%s：%s\n", prog, message);
}

static void fail_path(const char *prog, const char *prefix, const char *path) {
    fprintf(stderr, "%s：%s %s\n", prog, prefix, path);
}

#define ANDROID_VERSION_MIN_PREFIX "-mandroid-version-min="

static int rsp_has_version_min(const char *path, int depth, size_t *budget);

static int token_is_version_min(const char *tok, int depth, size_t *budget) {
    if (strncmp(tok, ANDROID_VERSION_MIN_PREFIX, sizeof(ANDROID_VERSION_MIN_PREFIX) - 1) == 0) return 1;
    /* 与 libiberty expandargv 一样支持嵌套 @file；相对路径按当前工作目录交给驱动/这里各自打开。 */
    if (tok[0] == '@' && tok[1] != '\0' && depth < 4) {
        return rsp_has_version_min(tok + 1, depth + 1, budget);
    }
    return 0;
}

/* 按 GCC 响应文件（libiberty buildargv）的空白 / 引号 / 反斜杠规则切词；
 * 用固定 4KB token 缓冲（超长 token 只在比对时截断）+ 总读取字节预算，避免在手机上分配大内存。 */
static int rsp_has_version_min(const char *path, int depth, size_t *budget) {
    if (!path || depth > 4) return 0;
    FILE *fp = fopen(path, "rb");
    if (!fp) return 0; /* 打不开交给真正的驱动按原样报错；这里不替驱动下结论。 */

    char tok[4096];
    size_t tlen = 0;
    int in_token = 0;
    int quote = 0;
    int found = 0;

    while (*budget > 0) {
        int c = fgetc(fp);
        if (c == EOF) break;
        (*budget)--;
        if (quote == 0) {
            if (isspace((unsigned char)c)) {
                if (in_token) {
                    tok[tlen] = '\0';
                    if (token_is_version_min(tok, depth, budget)) { found = 1; break; }
                    in_token = 0;
                    tlen = 0;
                }
                continue;
            }
            if (c == '\'' || c == '"') {
                in_token = 1;
                quote = c;
                continue;
            }
            if (c == '\\') {
                in_token = 1;
                if (*budget == 0) break;
                int next = fgetc(fp);
                if (next == EOF) break;
                (*budget)--;
                if (tlen < sizeof(tok) - 1) tok[tlen++] = (char)next;
                continue;
            }
            in_token = 1;
            if (tlen < sizeof(tok) - 1) tok[tlen++] = (char)c;
        } else {
            if (c == quote) {
                quote = 0;
            } else if (c == '\\' && quote == '"') {
                if (*budget == 0) break;
                int next = fgetc(fp);
                if (next == EOF) break;
                (*budget)--;
                if (tlen < sizeof(tok) - 1) tok[tlen++] = (char)next;
            } else {
                if (tlen < sizeof(tok) - 1) tok[tlen++] = (char)c;
            }
        }
    }
    if (!found && in_token) {
        tok[tlen] = '\0';
        found = token_is_version_min(tok, depth, budget);
    }
    fclose(fp);
    return found;
}

static int has_explicit_version_min(int argc, char **argv) {
    size_t budget = 64u * 1024u * 1024u;
    for (int a = 1; a < argc; ++a) {
        const char *arg = argv[a];
        if (!arg) continue;
        if (strncmp(arg, ANDROID_VERSION_MIN_PREFIX, sizeof(ANDROID_VERSION_MIN_PREFIX) - 1) == 0) return 1;
        if (arg[0] == '@' && arg[1] != '\0' && rsp_has_version_min(arg + 1, 0, &budget)) return 1;
    }
    return 0;
}

int main(int argc, char **argv) {
    if (argc < 1 || !argv[0]) return 127;
    const char *prog = base_name(argv[0]);
    int is_cxx = strstr(prog, "++") != NULL || strstr(prog, "cxx") != NULL;

    char *bin_dir = resolve_bin_dir(argv[0]);
    if (!bin_dir) {
        fail(prog, "无法确定 files/bin 目录（请用绝对路径调用 zc-gcc / zc-g++）");
        return 127;
    }
    const char *bin_base = base_name(bin_dir);
    if (strcmp(bin_base, "bin") != 0) {
        fail_path(prog, "入口不在 files/bin 下：", bin_dir);
        free(bin_dir);
        return 127;
    }
    char *files_dir = absolute_dir_of(bin_dir);
    if (!files_dir) {
        fail(prog, "无法确定 files 目录");
        free(bin_dir);
        return 127;
    }

    char *stable_root = join_path(files_dir, "gcc/current");
    if (!stable_root || !is_directory(stable_root)) {
        fail_path(prog, "找不到稳定工具链视图（应由安装器维护软链）：", stable_root ? stable_root : "<files>/gcc/current");
        free(stable_root);
        free(files_dir);
        free(bin_dir);
        return 127;
    }
    char *gcc_target_dir = join_path(stable_root, "lib/gcc/aarch64-linux-android");
    char *version = gcc_target_dir ? pick_gcc_version(gcc_target_dir) : NULL;
    if (!version) {
        fail_path(prog, "稳定视图里没有 GCC 版本目录：", gcc_target_dir ? gcc_target_dir : "<invalid>");
        free(gcc_target_dir);
        free(stable_root);
        free(files_dir);
        free(bin_dir);
        return 127;
    }

    char *sysroot = join_path(stable_root, "sysroot");
    char *cxx_base = format_alloc("%s/aarch64-linux-android/include/c++/%s", stable_root, version);
    char *cxx_arch = cxx_base ? join_path(cxx_base, "aarch64-linux-android") : NULL;
    if (!sysroot || !is_directory(sysroot)) {
        fail_path(prog, "稳定视图缺少 sysroot：", sysroot ? sysroot : "<invalid>");
        free(cxx_arch);
        free(cxx_base);
        free(sysroot);
        free(version);
        free(gcc_target_dir);
        free(stable_root);
        free(files_dir);
        free(bin_dir);
        return 127;
    }
    if (!cxx_base || !is_directory(cxx_base) || !cxx_arch || !is_directory(cxx_arch)) {
        fail_path(prog, "稳定视图缺少 libstdc++ 头目录：", cxx_base ? cxx_base : "<invalid>");
        free(cxx_arch);
        free(cxx_base);
        free(sysroot);
        free(version);
        free(gcc_target_dir);
        free(stable_root);
        free(files_dir);
        free(bin_dir);
        return 127;
    }

    char *native_dir = resolve_native_dir(argv[0]);
    if (!native_dir) {
        fail(prog, "无法确定 nativeLibraryDir（/proc/self/exe 或 argv[0] 解析失败）");
        free(cxx_arch);
        free(cxx_base);
        free(sysroot);
        free(version);
        free(gcc_target_dir);
        free(stable_root);
        free(files_dir);
        free(bin_dir);
        return 127;
    }
    const char *driver_name = is_cxx ? "libzcgpp.so" : "libzcgcc.so";
    char *driver = join_path(native_dir, driver_name);
    if (!driver || !is_executable_file(driver)) {
        fail_path(prog, "找不到真正的 GCC 驱动：", driver ? driver : driver_name);
        free(driver);
        free(native_dir);
        free(cxx_arch);
        free(cxx_base);
        free(sysroot);
        free(version);
        free(gcc_target_dir);
        free(stable_root);
        free(files_dir);
        free(bin_dir);
        return 127;
    }

    char *flag_b_bin = format_alloc("-B%s/", bin_dir, "");
    char *flag_b_gcc = format_alloc("-B%s/lib/gcc/aarch64-linux-android/%s/", stable_root, version);
    char *flag_sysroot = format_alloc("--sysroot=%s", sysroot, "");
    if (!flag_b_bin || !flag_b_gcc || !flag_sysroot) {
        fail(prog, "内存不足");
        return 71;
    }

    /* 放在用户参数之前仅作默认：只有用户完全没给 -mandroid-version-min= 时才加，因此命令行始终只有这一个值。 */
    const char *api_default = has_explicit_version_min(argc, argv) ? NULL : ANDROID_VERSION_MIN_PREFIX "29";
    size_t fixed_extra = 8 + (api_default ? 1 : 0); /* 驱动 argv[0] + 5 个路径参数拆成的 7 项 + 可选默认 API 参数 */
    size_t new_argc = (size_t)argc - 1 + fixed_extra;
    char **new_argv = (char **)calloc(new_argc + 1, sizeof(char *));
    if (!new_argv) {
        fail(prog, "内存不足");
        return 71;
    }
    size_t i = 0;
    new_argv[i++] = driver;
    new_argv[i++] = flag_b_bin;
    new_argv[i++] = flag_b_gcc;
    new_argv[i++] = flag_sysroot;
    new_argv[i++] = strdup("-isystem");
    new_argv[i++] = cxx_base;
    new_argv[i++] = strdup("-isystem");
    new_argv[i++] = cxx_arch;
    if (api_default) new_argv[i++] = (char *)api_default;
    for (int a = 1; a < argc; ++a) new_argv[i++] = argv[a];
    new_argv[i] = NULL;

    execv(driver, new_argv);
    fprintf(stderr, "%s：启动 %s 失败：%s\n", prog, driver, strerror(errno));
    return 127;
}
