// 项目 JDK 的启动器（编出来叫 libzcjava.so，命令名 java / javac / jar / keytool / jshell / jmod / jlink）。1.5.8。
//
// 为什么要有它：安卓不让 App 执行自己数据目录里的文件（SELinux 对 app_data_file 不给 execute），
// 所以项目里下载的 JDK 的 bin/java、bin/javac 一个都跑不起来。能执行的只有安装库目录
// （nativeLibraryDir，里面的文件 SELinux 标成 apk_data_file）里的东西。这个启动器就放在那里，
// 它只做一件事：dlopen 项目 JDK 目录里的 lib/libjli.so，取 JLI_Launch 调起来——JDK 自己会接着
// 加载 lib/server/libjvm.so（RTLD_GLOBAL）。所以这里**不要**自己去 dlopen libjvm.so / libjava.so，
// 也**不要**设 LD_LIBRARY_PATH（它一旦含 lib/server 字样，libjli 会重新 exec 自己，在安卓上等于自杀）。
//
// JDK 的目录由环境变量 ZCODE_JDK_HOME 给：它在 App 私有目录下的任意深度，所以这里不写死任何路径。
// 工具名看 argv[0] 的最后一段（App 用 files/bin/ 里同名的符号链接调到这里，和正式 App 里的做法一样），
// 环境变量 ZCODE_JAVA_TOOL 给了就以它为准；认不出来（比如名字是 libzcjava.so）就当 java。
//
// jmod / jlink（1.6.5）：目标是 Java 9 以上的安卓工程，安卓的构建插件会直接执行 <JDK>/bin/jmod 和 <JDK>/bin/jlink
// （JdkImageTransform：先用 jmod 把 android.jar 打成模块，再用 jlink 连成一个 jdk 镜像）。它们都在 jdk.jlink 模块里，
// 用 -m 启动（17.0.21.1 上验过能出版本号）。JDK 目录 bin/ 里那两个名字是指向本启动器的链接（engine/java-tools.mjs 刷新）。
//
// 启动前它要补三样东西（都是因为 JDK 的默认值是 Termux 的路径 / 整机内存的比例）：
//   1. JVM 参数：java.home、java.io.tmpdir、user.home、UTF-8 编码、headless、关掉 PerfData。
//      用户在参数里已经给了同一个 -D 键的就不重复加。
//   2. 堆上限：用户没给 -Xmx / -XX:MaxRAMPercentage / -XX:MaxRAM 时按工具补一个
//      （javac/jar/keytool/jshell/jmod/jlink 512m，java 1024m），ZCODE_JAVA_XMX 可以改这个数。
//      **ZCODE_JAVA_XMX=auto** 是给 Gradle 用的：按下面的内存预算在 1024–1536MB 之间自己定（放不下 1024 就拒绝启动）。
//   3. 内存预算：App 自己的全部进程（和 getuid() 同一个有效 uid）的 VmRSS 加起来，加上这次要用的
//      （堆 + 它的 25% + 64MB），不能超过设备内存的 45%（ZCODE_JAVA_BUDGET_MB 可以直接给一个上限，测试用）。
//      超了就不启动，往标准错误用中文说清楚为什么，退出码 126。任何一步读不到、算不出来就不拦——宁可漏拦。
//
// ZCODE_JAVA_CHECK=1：只按上面的规则算一遍（跟 auto 一起用），把结果打到标准输出、退出码 0；放不下时照样 126。
// zc doctor 的「内存预算」那一项就是这么问的——预算怎么算只有这一个地方，别处不重写。
//
// 环境变量：ZCODE_JDK_HOME（必需，JDK 根目录）、ZCODE_JAVA_TOOL（覆盖工具名）、ZCODE_JDK_TMP（临时目录，
// 默认 TMPDIR，再没有就是 <JDK>/../tmp）、HOME（家目录，默认 <JDK>/../home）、ZCODE_JAVA_XMX（默认堆，或 auto）、
// ZCODE_JAVA_BUDGET_MB（内存总上限，测试用，不给才按设备内存的 45% 算）、ZCODE_JAVA_CHECK（只算不启动）。
//
// 退出码：126 拒绝启动 / 加载 libjli 失败；127 找不到 JDK 或 lib/libjli.so。
#define _GNU_SOURCE
#include <ctype.h>
#include <dirent.h>
#include <dlfcn.h>
#include <errno.h>
#include <limits.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

/* 构建时由 tools/build-native.sh 用 -DZC_SOURCE_FP 传进来的源码指纹；--check 靠它核对二进制和源码对得上。 */
#ifdef ZC_SOURCE_FP
__attribute__((used)) static const char zc_source_fp[] = "zc-native-fp: " ZC_SOURCE_FP;
#endif

/* JDK 17 的 JLI_Launch 是 14 个参数（不是老版的 7 个）。jboolean 是 unsigned char，jint 是 int。 */
typedef int (*JLI_Launch_t)(int argc, char **argv, int jargc, const char **jargv,
                            int appclassc, const char **appclassv, const char *fullversion,
                            const char *dotversion, const char *pname, const char *lname,
                            unsigned char javaargs, unsigned char cpwildcard, unsigned char javaw,
                            int ergo_class);

static const char *program = "zcjava";

static const char *const known_tools[] = {"java", "javac", "jar", "keytool", "jshell", "jmod", "jlink", NULL};

/* Gradle 的堆：按内存预算在 [下限, 上限] 之间自己定（ZCODE_JAVA_XMX=auto）。两档就够了，也不容易算错。 */
#define HEAP_MIN_MB 1024L
#define HEAP_MAX_MB 1536L
/* 预算里给堆以外的开销留的余量：堆的 25% + 64MB（和下面的 need 算法一致）。 */
static long heap_need_mb(long heap_mb) {
    return heap_mb + (heap_mb + 3) / 4 + 64;
}

static int join_path(char *out, size_t size, const char *dir, const char *name) {
    int length = snprintf(out, size, "%s/%s", dir, name);
    return length > 0 && (size_t)length < size;
}

static int is_known_tool(const char *name) {
    for (int i = 0; known_tools[i]; i++) {
        if (strcmp(name, known_tools[i]) == 0) return 1;
    }
    return 0;
}

/* 取名字的最后一段，去掉 .so 和 lib 前缀：<files>/bin/java → java，libzcjava.so → zcjava。 */
static void normalize_name(const char *input, char *out, size_t size) {
    const char *base = strrchr(input, '/');
    base = base ? base + 1 : input;
    snprintf(out, size, "%s", base);
    size_t length = strlen(out);
    if (length > 3 && strcmp(out + length - 3, ".so") == 0) out[length - 3] = '\0';
    if (strncmp(out, "lib", 3) == 0) memmove(out, out + 3, strlen(out + 3) + 1);
}

static const char *choose_tool(int argc, char **argv, char *buffer, size_t size) {
    const char *source = getenv("ZCODE_JAVA_TOOL");
    if (!source || !*source) source = (argc > 0 && argv[0]) ? argv[0] : "";
    normalize_name(source, buffer, size);
    return is_known_tool(buffer) ? buffer : "java";
}

/* 从 <JDK>/release 里读 KEY="VALUE" 这种行。读到了返回 1，值写进 out。 */
static int release_value(const char *jdk, const char *key, char *out, size_t size) {
    char path[PATH_MAX];
    if (!join_path(path, sizeof path, jdk, "release")) return 0;
    FILE *file = fopen(path, "r");
    if (!file) return 0;
    size_t key_length = strlen(key);
    char line[4096];
    int found = 0;
    while (fgets(line, sizeof line, file)) {
        if (strncmp(line, key, key_length) != 0 || line[key_length] != '=') continue;
        const char *value = line + key_length + 1;
        if (*value != '"') continue;
        value++;
        const char *end = strchr(value, '"');
        if (!end) continue;
        size_t length = (size_t)(end - value);
        if (length >= size) length = size - 1;
        memcpy(out, value, length);
        out[length] = '\0';
        found = 1;
        break;
    }
    fclose(file);
    return found;
}

static void ensure_dir(const char *path) {
    char temporary[PATH_MAX];
    if (snprintf(temporary, sizeof temporary, "%s", path) >= (int)sizeof temporary) return;
    for (char *cursor = temporary + 1; *cursor; cursor++) {
        if (*cursor != '/') continue;
        *cursor = '\0';
        mkdir(temporary, 0700);
        *cursor = '/';
    }
    mkdir(temporary, 0700);
}

/* -Xmx 这种尺寸：纯字节数，或带 k/m/g/t 后缀（大小写都行）。结果按 MB 向上取整到至少 1。 */
static int parse_size_mb(const char *text, long *result) {
    if (!text || !*text) return 0;
    char *end = NULL;
    errno = 0;
    unsigned long long value = strtoull(text, &end, 10);
    if (errno != 0 || end == text) return 0;
    unsigned long long multiplier = 1;
    if (*end != '\0') {
        if (end[1] != '\0') return 0;
        switch (tolower((unsigned char)*end)) {
            case 'k': multiplier = 1024ULL; break;
            case 'm': multiplier = 1024ULL * 1024; break;
            case 'g': multiplier = 1024ULL * 1024 * 1024; break;
            case 't': multiplier = 1024ULL * 1024 * 1024 * 1024; break;
            default: return 0;
        }
    }
    if (value > ULLONG_MAX / multiplier) return 0;
    unsigned long long bytes = value * multiplier;
    *result = (long)(bytes / (1024ULL * 1024));
    if (*result == 0) *result = 1;
    return 1;
}

/* ZCODE_JAVA_BUDGET_MB：纯数字就是 MB（变量名里写着 MB），也接受 512m / 2g 这种写法。 */
static int parse_budget_mb(const char *text, long *result) {
    if (!text || !*text) return 0;
    if (strpbrk(text, "kKmMgGtT") == NULL) {
        char *end = NULL;
        errno = 0;
        long value = strtol(text, &end, 10);
        if (errno != 0 || end == text || *end != '\0' || value <= 0) return 0;
        *result = value;
        return 1;
    }
    return parse_size_mb(text, result);
}

/* 用户是不是已经给了 -D<key>=… */
static int user_has_property(int argc, char **argv, const char *key) {
    size_t length = strlen(key);
    for (int i = 1; i < argc; i++) {
        if (strncmp(argv[i], "-D", 2) != 0) continue;
        if (strncmp(argv[i] + 2, key, length) == 0 && argv[i][2 + length] == '=') return 1;
    }
    return 0;
}

static long mem_total_kb(void) {
    FILE *file = fopen("/proc/meminfo", "r");
    if (!file) return -1;
    char line[256];
    long value = -1;
    while (fgets(line, sizeof line, file)) {
        if (strncmp(line, "MemTotal:", 9) != 0) continue;
        char *end = NULL;
        value = strtol(line + 9, &end, 10);
        if (end == line + 9 || value <= 0) value = -1;
        break;
    }
    fclose(file);
    return value;
}

static int read_text_file(const char *path, char *buffer, size_t size) {
    FILE *file = fopen(path, "r");
    if (!file) return 0;
    size_t length = fread(buffer, 1, size - 1, file);
    fclose(file);
    buffer[length] = '\0';
    return 1;
}

/* /proc/<pid>/status：有效 uid（Uid: 那行的第二个数）和 VmRSS（kB）。读不到的项给 -1。 */
static long parse_status(const char *text, int *out_uid) {
    long rss = -1;
    int uid = -1;
    const char *line = text;
    while (line && *line) {
        const char *next = strchr(line, '\n');
        size_t length = next ? (size_t)(next - line) : strlen(line);
        if (length > 4 && strncmp(line, "Uid:", 4) == 0) {
            const char *cursor = line + 4;
            while (*cursor == '\t' || *cursor == ' ') cursor++;
            char *end = NULL;
            (void)strtol(cursor, &end, 10); /* 第一个是真实 uid，跳过 */
            if (end != cursor) {
                cursor = end;
                while (*cursor == '\t' || *cursor == ' ') cursor++;
                char *effective_end = NULL;
                long effective = strtol(cursor, &effective_end, 10);
                if (effective_end != cursor) uid = (int)effective;
            }
        } else if (length > 6 && strncmp(line, "VmRSS:", 6) == 0) {
            char *end = NULL;
            long value = strtol(line + 6, &end, 10);
            if (end != line + 6) rss = value;
        }
        line = next ? next + 1 : NULL;
    }
    *out_uid = uid;
    return rss;
}

/* 这个 App 的所有进程（有效 uid 和 getuid() 相同的）的 VmRSS 加起来。一个都读不到就返回 0（不拦）。 */
/* 界面进程不算进内存预算（A73：只算 App 的后台进程）。安卓把它启动成
 * app_process … --nice-name=<包名>；引擎、智能体这些是 --nice-name=<包名>:engine 这种（有冒号）。 */
static int is_ui_process(const char *pid) {
    char path[PATH_MAX];
    int length = snprintf(path, sizeof path, "/proc/%s/cmdline", pid);
    if (length <= 0 || (size_t)length >= sizeof path) return 0;
    FILE *file = fopen(path, "rb");
    if (!file) return 0;
    char buffer[4096];
    size_t size = fread(buffer, 1, sizeof buffer, file);
    fclose(file);
    static const char marker[] = "--nice-name=";
    const size_t marker_length = sizeof marker - 1;
    for (size_t i = 0; i + marker_length < size; i++) {
        if (memcmp(buffer + i, marker, marker_length) != 0) continue;
        const char *name = buffer + i + marker_length;
        size_t limit = size - (i + marker_length);
        size_t name_length = 0;
        while (name_length < limit && name[name_length] != '\0') name_length++;
        if (name_length == 0) continue;
        /* 有冒号的不是界面进程（界面进程就是包名本身）。 */
        return memchr(name, ':', name_length) == NULL;
    }
    return 0;
}

static int processes_rss_kb(long *total) {
    DIR *directory = opendir("/proc");
    if (!directory) return 0;
    char *buffer = malloc(32768);
    if (!buffer) {
        closedir(directory);
        return 0;
    }
    long sum = 0;
    int seen = 0;
    int uid = (int)getuid();
    struct dirent *entry;
    while ((entry = readdir(directory))) {
        if (!isdigit((unsigned char)entry->d_name[0])) continue;
        char path[PATH_MAX];
        int length = snprintf(path, sizeof path, "/proc/%s/status", entry->d_name);
        if (length <= 0 || (size_t)length >= sizeof path) continue;
        if (!read_text_file(path, buffer, 32768)) continue;
        int process_uid = -1;
        long rss = parse_status(buffer, &process_uid);
        if (process_uid != uid || rss < 0) continue;
        if (is_ui_process(entry->d_name)) continue;
        if (rss > LONG_MAX - sum) {
            sum = LONG_MAX;
            break;
        }
        sum += rss;
        seen++;
    }
    free(buffer);
    closedir(directory);
    if (!seen) return 0;
    *total = sum;
    return 1;
}

static int push_format(char **list, int *count, const char *format, ...) {
    char *text = NULL;
    va_list arguments;
    va_start(arguments, format);
    int length = vasprintf(&text, format, arguments);
    va_end(arguments);
    if (length < 0) return 0;
    list[(*count)++] = text;
    return 1;
}

int main(int argc, char **argv) {
    char tool_buffer[64];
    const char *tool = choose_tool(argc, argv, tool_buffer, sizeof tool_buffer);

    const char *jdk_environment = getenv("ZCODE_JDK_HOME");
    if (!jdk_environment || !*jdk_environment) {
        fprintf(stderr, "%s：没有设 ZCODE_JDK_HOME（项目 JDK 的目录，里面有 bin/ lib/ release）\n", program);
        return 127;
    }
    char jdk[PATH_MAX];
    if (snprintf(jdk, sizeof jdk, "%s", jdk_environment) >= (int)sizeof jdk) {
        fprintf(stderr, "%s：ZCODE_JDK_HOME 太长\n", program);
        return 127;
    }
    size_t jdk_length = strlen(jdk);
    while (jdk_length > 1 && jdk[jdk_length - 1] == '/') jdk[--jdk_length] = '\0';

    char libjli[PATH_MAX];
    if (!join_path(libjli, sizeof libjli, jdk, "lib/libjli.so")) {
        fprintf(stderr, "%s：ZCODE_JDK_HOME 太长\n", program);
        return 127;
    }
    if (access(libjli, R_OK) != 0) {
        fprintf(stderr, "%s：找不到 %s（%s）：ZCODE_JDK_HOME 要指向含 bin/ lib/ release 的那一层\n", program,
                libjli, strerror(errno));
        return 127;
    }

    /* 临时目录 / 家目录：JDK 的默认值是 Termux 的路径，必须换成 App 自己的。 */
    char tmpdir[PATH_MAX];
    const char *value = getenv("ZCODE_JDK_TMP");
    if (!value || !*value) value = getenv("TMPDIR");
    if (value && *value) {
        if (snprintf(tmpdir, sizeof tmpdir, "%s", value) >= (int)sizeof tmpdir) {
            fprintf(stderr, "%s：临时目录路径太长\n", program);
            return 126;
        }
    } else if (!join_path(tmpdir, sizeof tmpdir, jdk, "../tmp")) {
        fprintf(stderr, "%s：临时目录路径太长\n", program);
        return 126;
    }
    ensure_dir(tmpdir);

    char homedir[PATH_MAX];
    value = getenv("HOME");
    if (value && *value) {
        if (snprintf(homedir, sizeof homedir, "%s", value) >= (int)sizeof homedir) {
            fprintf(stderr, "%s：家目录路径太长\n", program);
            return 126;
        }
    } else if (!join_path(homedir, sizeof homedir, jdk, "../home")) {
        fprintf(stderr, "%s：家目录路径太长\n", program);
        return 126;
    }
    ensure_dir(homedir);

    /* -version 的文案要这两个值；从 release 读，读不到就按 17 的默认值。 */
    char fullversion[64] = "17.0.21.1";
    char dotversion[64] = "17";
    release_value(jdk, "JAVA_RUNTIME_VERSION", fullversion, sizeof fullversion);
    release_value(jdk, "JAVA_VERSION", dotversion, sizeof dotversion);

    /* 堆：用户给了 -Xmx 就按他的；给了比例类的就完全不补；都没有才按工具补默认值。 */
    long heap_mb = -1;
    int heap_given = 0;
    int ratio_given = 0;
    for (int i = 1; i < argc; i++) {
        if (strncmp(argv[i], "-Xmx", 4) == 0) {
            long parsed = 0;
            if (parse_size_mb(argv[i] + 4, &parsed)) {
                heap_given = 1;
                heap_mb = parsed;
            }
        } else if (strncmp(argv[i], "-XX:MaxRAMPercentage=", 21) == 0 ||
                   strncmp(argv[i], "-XX:MaxRAM=", 11) == 0) {
            ratio_given = 1;
        }
    }

    char xmx_text[64] = "1024m";
    if (strcmp(tool, "javac") == 0 || strcmp(tool, "jar") == 0 || strcmp(tool, "keytool") == 0 ||
        strcmp(tool, "jshell") == 0 || strcmp(tool, "jmod") == 0 || strcmp(tool, "jlink") == 0) {
        snprintf(xmx_text, sizeof xmx_text, "512m");
    }
    long default_heap_mb = 0;
    if (!parse_size_mb(xmx_text, &default_heap_mb)) default_heap_mb = 1024;
    /* ZCODE_JAVA_XMX=auto：堆不写死，按下面的预算自己定（Gradle 用；policy 就这一处，别处不重复算）。 */
    int heap_auto = 0;
    const char *xmx_environment = getenv("ZCODE_JAVA_XMX");
    if (xmx_environment && *xmx_environment) {
        long parsed = 0;
        if (strcmp(xmx_environment, "auto") == 0) {
            heap_auto = 1;
        } else if (parse_size_mb(xmx_environment, &parsed)) {
            snprintf(xmx_text, sizeof xmx_text, "%s", xmx_environment);
            default_heap_mb = parsed;
        } else {
            fprintf(stderr, "%s：ZCODE_JAVA_XMX=%s 看不懂，按 %s 算\n", program, xmx_environment, xmx_text);
        }
    }
    long budget_heap_mb = heap_given ? heap_mb : default_heap_mb;

    /* 内存预算：这个 App 的全部进程 + 这次要用的，不能超过总上限（默认设备内存的 45%）。 */
    long budget_mb = 0;
    int budget_from_environment = 0;
    const char *budget_environment = getenv("ZCODE_JAVA_BUDGET_MB");
    if (budget_environment && *budget_environment) {
        long parsed = 0;
        if (parse_budget_mb(budget_environment, &parsed)) {
            budget_mb = parsed;
            budget_from_environment = 1;
        }
    }
    if (!budget_from_environment) {
        long memory_kb = mem_total_kb();
        if (memory_kb > 0) budget_mb = memory_kb * 45 / 100 / 1024;
    }
    long used_mb = 0;
    int used_known = 0;
    /* ZCODE_JAVA_USED_MB：测试用——直接给「App 后台进程已经用了多少 MB」，不真去扫 /proc
     * （电脑上没有 /proc，测不了两档堆的选择和拒绝；和 ZCODE_JAVA_BUDGET_MB 一样只在测试里给）。 */
    const char *used_environment = getenv("ZCODE_JAVA_USED_MB");
    if (used_environment && *used_environment) {
        long parsed = 0;
        if (parse_budget_mb(used_environment, &parsed)) {
            used_mb = parsed;
            used_known = 1;
        }
    } else if (budget_mb > 0) {
        long used_kb = 0;
        if (processes_rss_kb(&used_kb)) {
            used_mb = (used_kb + 1023) / 1024;
            used_known = 1;
        }
    }
    const char *budget_where = budget_from_environment ? "ZCODE_JAVA_BUDGET_MB 指定的" : "设备内存的 45%";

    if (heap_auto && !heap_given && !ratio_given) {
        if (budget_mb > 0 && used_known) {
            if (used_mb + heap_need_mb(HEAP_MAX_MB) <= budget_mb) {
                budget_heap_mb = HEAP_MAX_MB;
            } else if (used_mb + heap_need_mb(HEAP_MIN_MB) <= budget_mb) {
                budget_heap_mb = HEAP_MIN_MB;
            } else {
                budget_heap_mb = -1;
            }
        } else {
            /* 设备内存或进程占用读不到：不拦（宁可漏拦），按上限来——和以前写死的 1536 一样。 */
            budget_heap_mb = HEAP_MAX_MB;
        }
    }
    if (budget_mb > 0 && used_known) {
        if (budget_heap_mb < 0) {
            fprintf(stderr,
                    "内存不够，没有启动 Gradle：这个 App 的后台进程现在一共用 %ld MB，给 Gradle 最少要 %ld MB 的堆"
                    "（连它的临时开销一共 %ld MB），加起来会超过总上限 %ld MB（%s）。关掉别的任务（别的对话、"
                    "后台应用）再试。\n",
                    used_mb, HEAP_MIN_MB, heap_need_mb(HEAP_MIN_MB), budget_mb, budget_where);
            return 126;
        }
        long need_mb = heap_need_mb(budget_heap_mb);
        if (used_mb + need_mb > budget_mb) {
            fprintf(stderr,
                    "内存预算不够，没有启动 Java：这个 App 的后台进程现在一共用 %ld MB，再开一个最多要 %ld "
                    "MB 的 Java，会超过总上限 %ld MB（%s）。关掉其它正在跑的任务再试，或者用 -Xmx 给 Java "
                    "一个更小的堆。\n",
                    used_mb, need_mb, budget_mb, budget_where);
            return 126;
        }
    }
    if (heap_auto && !heap_given && !ratio_given) snprintf(xmx_text, sizeof xmx_text, "%ldm", budget_heap_mb);

    /* ZCODE_JAVA_CHECK=1：只按上面的规则算一遍，不启动 JVM（zc doctor 用它报内存预算，规则不重复写一份）。 */
    const char *check_environment = getenv("ZCODE_JAVA_CHECK");
    if (check_environment && *check_environment) {
        printf("heap=%ld budget=%ld used=%ld\n", budget_heap_mb, budget_mb, used_known ? used_mb : -1);
        return 0;
    }

    /* 拼参数：java 的名字 → 我们补的 -D 和堆 → 工具自己的入口 → 用户原样的参数。 */
    size_t capacity = (size_t)argc + 32;
    char **launch_argv = calloc(capacity, sizeof(char *));
    if (!launch_argv) return 71;
    int count = 0;
    launch_argv[count++] = (char *)"java";
    if (!user_has_property(argc, argv, "java.home") &&
        !push_format(launch_argv, &count, "-Djava.home=%s", jdk))
        return 71;
    if (!user_has_property(argc, argv, "java.io.tmpdir") &&
        !push_format(launch_argv, &count, "-Djava.io.tmpdir=%s", tmpdir))
        return 71;
    if (!user_has_property(argc, argv, "user.home") &&
        !push_format(launch_argv, &count, "-Duser.home=%s", homedir))
        return 71;
    if (!user_has_property(argc, argv, "file.encoding") &&
        !push_format(launch_argv, &count, "-Dfile.encoding=UTF-8"))
        return 71;
    if (!user_has_property(argc, argv, "sun.jnu.encoding") &&
        !push_format(launch_argv, &count, "-Dsun.jnu.encoding=UTF-8"))
        return 71;
    if (!user_has_property(argc, argv, "java.awt.headless") &&
        !push_format(launch_argv, &count, "-Djava.awt.headless=true"))
        return 71;
    /* 安卓不让执行数据目录里的程序，JDK 的 jspawnhelper 用 exec 起子进程会失败；fork 模式不需要 exec。 */
    if (!user_has_property(argc, argv, "jdk.lang.Process.launchMechanism") &&
        !push_format(launch_argv, &count, "-Djdk.lang.Process.launchMechanism=fork"))
        return 71;
    if (!ratio_given && !heap_given && !push_format(launch_argv, &count, "-Xmx%s", xmx_text)) return 71;
    if (strcmp(tool, "javac") == 0) {
        launch_argv[count++] = (char *)"--add-modules";
        launch_argv[count++] = (char *)"ALL-DEFAULT";
        launch_argv[count++] = (char *)"-m";
        launch_argv[count++] = (char *)"jdk.compiler/com.sun.tools.javac.Main";
    } else if (strcmp(tool, "jar") == 0) {
        launch_argv[count++] = (char *)"-m";
        launch_argv[count++] = (char *)"jdk.jartool/sun.tools.jar.Main";
    } else if (strcmp(tool, "keytool") == 0) {
        launch_argv[count++] = (char *)"-m";
        launch_argv[count++] = (char *)"java.base/sun.security.tools.keytool.Main";
    } else if (strcmp(tool, "jshell") == 0) {
        launch_argv[count++] = (char *)"-m";
        launch_argv[count++] = (char *)"jdk.jshell/jdk.internal.jshell.tool.JShellToolProvider";
    } else if (strcmp(tool, "jmod") == 0) {
        /* 安卓构建插件的 JdkImageTransform 用它把 android.jar 打成模块（jdk.jlink 模块里）。 */
        launch_argv[count++] = (char *)"-m";
        launch_argv[count++] = (char *)"jdk.jlink/jdk.tools.jmod.Main";
    } else if (strcmp(tool, "jlink") == 0) {
        /* 紧接着用 jlink 把那个模块连成一个 jdk 镜像（同样是 jdk.jlink 模块）。 */
        launch_argv[count++] = (char *)"-m";
        launch_argv[count++] = (char *)"jdk.jlink/jdk.tools.jlink.internal.Main";
    }
    for (int i = 1; i < argc; i++) launch_argv[count++] = argv[i];

    void *handle = dlopen(libjli, RTLD_NOW | RTLD_GLOBAL);
    if (!handle) {
        fprintf(stderr, "%s：加载 %s 失败：%s\n", program, libjli, dlerror());
        return 126;
    }
    dlerror();
    JLI_Launch_t launch = (JLI_Launch_t)dlsym(handle, "JLI_Launch");
    const char *error = dlerror();
    if (!launch || error) {
        fprintf(stderr, "%s：%s 里没有 JLI_Launch：%s\n", program, libjli, error ? error : "符号是空的");
        return 126;
    }
    return launch(count, launch_argv, 0, NULL, 0, NULL, fullversion, dotversion, "java", "java", 0, 1, 0, 0);
}
