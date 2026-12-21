/*
 * ZCode CMake 工具链的稳定 Ninja 入口（1.7.6）。
 *
 * 真正的 Ninja 1.13.2 是安装库目录里的 libzcninja.so（不可改名替换）；这个包装器
 * 以 files/bin/ninja 的名字被调用（软链到 nativeLibraryDir/libzcninjawrap.so）：
 *   - 每次构建前调用受保护的 files/bin/zcode-build-env 取并行预算（0/1/2）；
 *   - 预算 1/2 时若用户没显式给 -j，就在参数前补 -j N；显式 -j 只在预算内允许；
 *   - 预算 0（连一路都不够）直接安全失败（exit 2），不启动 Ninja；
 *   - --version / --help / -h / -t 子工具等原样交给真 Ninja，不取预算、不加 -j；
 *   - 读不到 /proc 时 zcode-build-env 输出 1，按保守 1 路；helper 缺失/失败按 1 路并提示。
 *
 * 这样直接调用 files/bin/ninja、$ZCODE_NINJA、cmake --build（CMake 会把
 * CMAKE_MAKE_PROGRAM 指向 files/bin/ninja）都绕不过默认并行上限，行为与 shell 函数一致。
 *
 * 由 tools/build-native.sh 编译成 jniLibs/arm64-v8a/libzcninjawrap.so。
 */
#define _GNU_SOURCE
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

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

static int __attribute__((unused)) is_directory(const char *path) {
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
        if (is_executable_file(candidate)) return candidate;
        free(candidate);
        if (!colon) break;
        p = colon + 1;
    }
    return NULL;
}

/* files/bin 目录：argv[0] 有 / 就取父目录（不跟随最后一段软链），否则按 PATH 找。 */
static char *resolve_bin_dir(const char *argv0) {
    if (strchr(argv0, '/') != NULL) return absolute_dir_of(argv0);
    char *found = find_in_path(argv0);
    if (!found) return NULL;
    char *dir = absolute_dir_of(found);
    free(found);
    return dir;
}

/* 真 Ninja 所在的安装库目录：Android 只信 /proc/self/exe 或真实 argv[0]；
 * 宿主测试用 ZCODE_NATIVE_DIR 兼容（Android 构建绝不读取它）。 */
static char *resolve_native_dir(const char *argv0) {
    char resolved[PATH_MAX];
    ssize_t n = readlink("/proc/self/exe", resolved, sizeof(resolved) - 1);
    if (n > 0) {
        resolved[n] = '\0';
        char *dir = absolute_dir_of(resolved);
        if (dir) return dir;
    }
#ifdef __ANDROID__
    if (strchr(argv0, '/') != NULL && realpath(argv0, resolved) != NULL) {
        char *dir = absolute_dir_of(resolved);
        if (dir) return dir;
    }
    return NULL;
#else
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

static void fail(const char *message) {
    fprintf(stderr, "ninja：%s\n", message);
}

/* 执行受保护的 zcode-build-env，读取它输出的 0/1/2。缺失/执行失败/异常输出按保守 1 路。 */
static int read_budget(const char *helper) {
    if (!helper || !is_executable_file(helper)) {
        fprintf(stderr, "ninja：找不到并行预算入口 files/bin/zcode-build-env，按保守 1 路并行\n");
        return 1;
    }
    int pipefd[2];
    if (pipe(pipefd) != 0) {
        fprintf(stderr, "ninja：zcode-build-env 管道失败，按保守 1 路并行\n");
        return 1;
    }
    pid_t pid = fork();
    if (pid < 0) {
        close(pipefd[0]);
        close(pipefd[1]);
        fprintf(stderr, "ninja：zcode-build-env 启动失败，按保守 1 路并行\n");
        return 1;
    }
    if (pid == 0) {
        close(pipefd[0]);
        if (dup2(pipefd[1], STDOUT_FILENO) < 0) _exit(127);
        close(pipefd[1]);
        int devnull = open("/dev/null", O_WRONLY);
        if (devnull >= 0) {
            dup2(devnull, STDERR_FILENO);
            close(devnull);
        }
        execl(helper, helper, (char *)NULL);
        _exit(127);
    }
    close(pipefd[1]);
    char buffer[64];
    size_t used = 0;
    while (used + 1 < sizeof(buffer)) {
        ssize_t got = read(pipefd[0], buffer + used, sizeof(buffer) - 1 - used);
        if (got < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (got == 0) break;
        used += (size_t)got;
    }
    close(pipefd[0]);
    int status = 0;
    while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {
    }
    if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) {
        fprintf(stderr, "ninja：zcode-build-env 失败，按保守 1 路并行\n");
        return 1;
    }
    buffer[used] = '\0';
    char *start = buffer;
    while (*start && isspace((unsigned char)*start)) start++;
    char *end = start + strlen(start);
    while (end > start && isspace((unsigned char)end[-1])) *--end = '\0';
    if (strcmp(start, "0") == 0) return 0;
    if (strcmp(start, "1") == 0) return 1;
    if (strcmp(start, "2") == 0) return 2;
    fprintf(stderr, "ninja：zcode-build-env 输出无法识别，按保守 1 路并行\n");
    return 1;
}

/* 返回 1 表示要原样透传（不构建）：--version / --help / -h / -t 子工具。 */
static int is_passthrough(int argc, char **argv) {
    for (int i = 1; i < argc; i++) {
        const char *arg = argv[i];
        if (strcmp(arg, "--") == 0) break;
        if (strcmp(arg, "--version") == 0 || strcmp(arg, "--help") == 0 || strcmp(arg, "-h") == 0) return 1;
        if (strcmp(arg, "-t") == 0 || (arg[0] == '-' && arg[1] == 't' && arg[2] != '\0')) return 1;
    }
    return 0;
}

/* 组合短选项簇里夹带 j：Ninja 用 getopt_long("d:f:j:k:l:nt:vw:C:h")，支持短选项合并，
 * 例如 -nj0 会被解析成 -n -j 0（无限并行）。在启动 Ninja 之前按同一规则扫描：遇到带参数的
 * 短选项（d/f/k/l/t/w/C）后面的字符是它的参数，不再扫描；其它字符里出现 j 就拒绝。 */
static int reject_combined_j_clusters(int argc, char **argv) {
    for (int i = 1; i < argc; i++) {
        const char *arg = argv[i];
        if (strcmp(arg, "--") == 0) break;
        if (strcmp(arg, "-t") == 0) break; /* 之后是子工具参数，Ninja 不再解析顶层选项 */
        if (arg[0] != '-' || arg[1] == '-' || arg[1] == '\0') continue;
        if (arg[1] == 'j') continue; /* 合法 -j / -jN / -j= 由 parse_explicit_jobs 处理 */
        for (const char *p = arg + 1; *p; ++p) {
            if (*p == 'j') {
                fprintf(stderr, "ninja：组合短选项簇 %s 里含 j，请拆成独立的 -j N（例如 -n -j 1）\n", arg);
                return 2;
            }
            if (strchr("dfkltwC", *p) != NULL) break;
        }
    }
    return 0;
}

/* 解析显式并行参数：-j N / -jN / --jobs N / --jobs=N / --parallel N / --parallel=N。
 * 合法只允许 1 或 2；返回 0 成功（*explicit 置 1/0），非 0 表示已经打印错误并应拒绝（exit 2）。 */
static int parse_explicit_jobs(int argc, char **argv, int *explicit, int *limit) {
    *explicit = 0;
    for (int i = 1; i < argc; i++) {
        const char *arg = argv[i];
        const char *value = NULL;
        if (strcmp(arg, "-j") == 0 || strcmp(arg, "--jobs") == 0 || strcmp(arg, "--parallel") == 0) {
            if (i + 1 >= argc) {
                fprintf(stderr, "ninja：%s 缺少数值参数（拒绝无界并行）\n", arg);
                return 2;
            }
            value = argv[++i];
        } else if (strncmp(arg, "--jobs=", 7) == 0) {
            value = arg + 7;
        } else if (strncmp(arg, "--parallel=", 11) == 0) {
            value = arg + 11;
        } else if (strncmp(arg, "-j", 2) == 0) {
            if (arg[2] == '=') {
                fprintf(stderr, "ninja：-j= 写法不受 Ninja 支持，请写 -j 2 或 -j2\n");
                return 2;
            }
            value = arg + 2;
        } else {
            continue;
        }
        if (!value || !value[0]) {
            fprintf(stderr, "ninja：并行参数必须是正整数\n");
            return 2;
        }
        for (const char *p = value; *p; ++p) {
            if (!isdigit((unsigned char)*p)) {
                fprintf(stderr, "ninja：并行参数必须是正整数：%s\n", value);
                return 2;
            }
        }
        if (strcmp(value, "1") != 0 && strcmp(value, "2") != 0) {
            fprintf(stderr, "ninja：并行参数只允许 1 或 2：%s\n", value);
            return 2;
        }
        *explicit = 1;
        *limit = value[0] - '0';
    }
    return 0;
}

int main(int argc, char **argv) {
    if (argc < 1 || !argv[0]) return 127;

    char *native_dir = resolve_native_dir(argv[0]);
    if (!native_dir) {
        fail("无法确定 nativeLibraryDir（/proc/self/exe 或 argv[0] 解析失败）");
        return 127;
    }
    char *real_ninja = join_path(native_dir, "libzcninja.so");
    if (!real_ninja || !is_executable_file(real_ninja)) {
        fprintf(stderr, "ninja：找不到真正的 Ninja：%s\n", real_ninja ? real_ninja : "libzcninja.so");
        free(real_ninja);
        free(native_dir);
        return 127;
    }

    int cluster_result = reject_combined_j_clusters(argc, argv);
    if (cluster_result != 0) {
        free(real_ninja);
        free(native_dir);
        return cluster_result;
    }

    /* 信息类/子工具命令原样透传，不取预算也不加 -j。 */
    if (is_passthrough(argc, argv)) {
        argv[0] = real_ninja;
        execv(real_ninja, argv);
        fprintf(stderr, "ninja：启动 %s 失败：%s\n", real_ninja, strerror(errno));
        return 127;
    }

    char *bin_dir = resolve_bin_dir(argv[0]);
    if (!bin_dir || strcmp(base_name(bin_dir), "bin") != 0) {
        fail("无法确定 files/bin 目录（请用 files/bin/ninja 调用）");
        free(bin_dir);
        free(real_ninja);
        free(native_dir);
        return 127;
    }
    char *files_dir = absolute_dir_of(bin_dir);
    char *helper = files_dir ? join_path(files_dir, "bin/zcode-build-env") : NULL;
    int budget = read_budget(helper);
    free(helper);
    free(files_dir);
    free(bin_dir);
    if (budget == 0) {
        fail("内存预算连 1 路都不够，拒绝开始构建");
        free(real_ninja);
        free(native_dir);
        return 2;
    }

    int explicit = 0;
    int limit = 0;
    int parse_result = parse_explicit_jobs(argc, argv, &explicit, &limit);
    if (parse_result != 0) {
        free(real_ninja);
        free(native_dir);
        return parse_result;
    }
    if (explicit) {
        if (limit > budget) {
            fprintf(stderr,
                    "ninja：拒绝开始构建：显式并行 %d 超过当前预算 %d（zcode-build-env 给出，最多 2）\n",
                    limit, budget);
            free(real_ninja);
            free(native_dir);
            return 2;
        }
        argv[0] = real_ninja;
        execv(real_ninja, argv);
        fprintf(stderr, "ninja：启动 %s 失败：%s\n", real_ninja, strerror(errno));
        free(real_ninja);
        free(native_dir);
        return 127;
    }

    char jobs[8];
    snprintf(jobs, sizeof jobs, "%d", budget);
    char **new_argv = (char **)calloc((size_t)argc + 3, sizeof(char *));
    if (!new_argv) {
        fail("内存不足");
        free(real_ninja);
        free(native_dir);
        return 71;
    }
    size_t i = 0;
    new_argv[i++] = real_ninja;
    new_argv[i++] = "-j";
    new_argv[i++] = jobs;
    for (int a = 1; a < argc; a++) new_argv[i++] = argv[a];
    new_argv[i] = NULL;
    execv(real_ninja, new_argv);
    fprintf(stderr, "ninja：启动 %s 失败：%s\n", real_ninja, strerror(errno));
    return 127;
}
