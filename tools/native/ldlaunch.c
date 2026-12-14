// CLI 的启动器（编成安装库目录里的 libzccli.so）。1.6.6。
//
// 干什么：把「官方 Linux 版（glibc）的命令行工具」跑起来。安卓上不能直接执行数据目录里的程序，而 glibc 程序
// 又不能用系统的 linker64 加载（两者不兼容）。做法和 zc-run 同一个思路——由这里 exec 一个能干的加载器：
//
//   libzccli.so <程序> [参数…]
//
// **这里是「glibc 程序带护栏」的唯一出口**。glibc 的程序、glibc 的加载器，别的起法在护栏起进程那一步都会被转交到
// 这里（见 guard.c 的 plan_exec）。所以它不能信任环境——环境是模型能改的：
//   护栏库、垫片、加载器      按启动器自己的位置推（它们和启动器在同一个安装库目录里），环境里给了也不认。
//   ZCODE_CLI_GLIBC          glibc 2.31 的库目录。必须在这个 App 的 files/engine/ 下面（引擎目录，模型写不进去）
//   ZCODE_CLI_TOOLS           工具目录。必须正好是这个 App 的 files/cli（受保护目录，模型写不进去）
//   ZCODE_CLI_HOME            这个工具的家。必须正好是 files/cli-home/<工具名>（目录不在就建一个）
//   ZCODE_GUARD_RULES         护栏的规则文件。必须在这个 App 的 files/run/ 下面
// 哪一样被指到别处（比如模型自己的目录）都不运行。App 是哪个、包名是什么，从启动器自己的安装位置推，不从环境里拿。
//
// 做的事：核对上面几样 → 把环境换成白名单（只留工具用得着的：PATH、HOME、TMPDIR、语言和时区、代理、DNS 这些；
// 别的 LD_*、glibc 的内部开关、GCONV_PATH / LOCPATH 这类能让 glibc 从别处加载代码的、护栏「只记录不拦」的开关，一律不带）→
// 设 LD_LIBRARY_PATH / LD_PRELOAD / HOME / 路径重定向 → 读回来核对 → exec 加载器。
// 路径重定向是给 pkg 打包的那种程序（libtv 就是）：它按 process.execPath（/proc/self/exe）读自己，经加载器启动时
// 那个路径指向加载器，要垫片把它改回程序自己的路径（ZC_OPEN_REDIRECT="加载器|程序"）。
//
// 为什么环境是白名单、不是「挑出来清掉」：命令行那条路（模型 bash 里的 shell 函数，见 engine/cli-tools.mjs）启动器继承的是
// 模型 shell 的全部环境，里面有什么谁也说不全——引擎给的令牌类变量、模型自己 export 的任何东西，都会原样交给第三方工具。
// 白名单在 keep_for_tool 里；cli_run 那条（engine/cli/run.mjs 的 toolEnvironment）给的变量都在这份白名单里，两条路一个规矩。
// 工具的家目录不在就建一个：设置页「清除登录」会把家删掉，删完工具还得能跑（2026-12-13 之前启动器要求它已经存在）。
//
// 这个进程自己不带护栏（护栏执行它的时候会把预加载串里的自己去掉）：它要给工具换上另一层，身上带着安卓版护栏的话，
// 改 LD_PRELOAD 那一步会被「不许改写 LD_PRELOAD」拦掉——2026-12-13 查到过，结果是工具跑起来时护栏和垫片都没带上。
// 万一哪条路漏了、它身上还是带着护栏：下面「读回来核对」会发现设不上，直接不运行。
//
// 1.6.7 加的四件事（都在 exec 之前做完，任何一样不满足都不运行）：
//   ① 停用标记：files/cli/.disabled/<工具名> 存在就是用户在「设置 → CLI」里把这个工具关了，模型和终端都不能用。
//   ② 规则文件里必须有这个工具的权限规则（cliPolicy.tools.<工具名>，护栏按它收窄），并按它给的内存预估过 45% 后台内存预算。
//   ③ 当前工作区：ZCODE_PROJECT_DIR 必须是 <App>/files/home/.zcode/workspace/ 下面正好一层；不是就改成默认工作区。
//      工具、护栏、项目依赖目录都按这一个算（本项目依赖目录 = ~/.zcode/projects/<sha256(工作区) 前 16 位>/<工具专属子目录>）。
//   ④ 公共 CA 证书包（引擎包里的 cli-certs/cacert.pem）在就设 SSL_CERT_FILE / REQUESTS_CA_BUNDLE，工具联网才能校验证书。
// 另外给护栏留一个 ZCODE_CLI_TOOL=<工具名>（工具起的子进程靠它认自己这一支）。
//
// 1.6.6 写的那句「真机上没验证过」已经过期：1.6.6 发布前在平板上跑过（见 docs/1.6.6 第十至十二节）。

#define _GNU_SOURCE
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "cli-policy.h"
#include "mem-budget.h"

#ifndef ZC_SOURCE_FP
#define ZC_SOURCE_FP "unknown"
#endif

extern char **environ;

/** 这个进程真正在执行的程序是哪个文件（内核记的 /proc/self/exe）。 */
static int own_path(char *out, size_t capacity) {
    ssize_t length = readlink("/proc/self/exe", out, capacity - 1);
    if (length <= 0) return 0;
    out[length] = 0;
    return 1;
}

/** 包名：从启动器自己的安装位置推。安装库目录是 /data/app/…/<包名>-…/lib/<abi>/，去掉最后三段，再取最后一段里第一个减号前面的部分。 */
static int app_package(char *out, size_t capacity) {
    char self[PATH_MAX];
    if (!own_path(self, sizeof self) || strncmp(self, "/data/app/", 10) != 0) return 0;
    char copy[PATH_MAX];
    snprintf(copy, sizeof copy, "%s", self);
    for (int i = 0; i < 3; i++) {
        char *slash = strrchr(copy, '/');
        if (!slash || slash == copy) return 0;
        *slash = 0;
    }
    const char *last = strrchr(copy, '/');
    if (!last || !last[1]) return 0;
    last++;
    size_t length = strcspn(last, "-");
    if (length == 0 || length >= capacity) return 0;
    memcpy(out, last, length);
    out[length] = 0;
    return 1;
}

/**
 * [path] 的真实路径在这个 App 的数据目录下面吗？是就把「数据目录」之后的部分放进 [rest]（"files/…"）。
 * 数据目录的写法有两种：/data/data/<包名> 和 /data/user/<号>/<包名>，指的是同一处。
 */
static int real_in_app(const char *path, const char *package, char *real, const char **rest) {
    if (!path || !path[0] || !realpath(path, real)) return 0;
    static const char *const roots[] = {"/data/data/", "/data/user/"};
    for (size_t i = 0; i < sizeof roots / sizeof roots[0]; i++) {
        size_t used = strlen(roots[i]);
        if (strncmp(real, roots[i], used) != 0) continue;
        const char *cursor = real + used;
        if (i == 1) {  // /data/user/ 后面还有一个用户号
            while (*cursor >= '0' && *cursor <= '9') cursor++;
            if (*cursor != '/') continue;
            cursor++;
        }
        size_t length = strlen(package);
        if (strncmp(cursor, package, length) != 0 || cursor[length] != '/') continue;
        *rest = cursor + length + 1;
        return 1;
    }
    return 0;
}

static int starts_with(const char *text, const char *prefix) { return strncmp(text, prefix, strlen(prefix)) == 0; }

/** 这个目录是我们要的那个：真实路径在 App 数据目录下、后面正好是 [suffix]（不多不少）。 */
static int is_app_dir(const char *path, const char *package, const char *suffix, char *real) {
    const char *rest = NULL;
    if (!real_in_app(path, package, real, &rest) || strcmp(rest, suffix) != 0) return 0;
    struct stat info;
    return stat(real, &info) == 0 && S_ISDIR(info.st_mode);
}

/** 工具名的规矩：不空、不带斜杠、不是 . 或 ..（家目录是 files/cli-home/<工具名>，名字里带上这些就能指到别处去）。 */
static int plain_name(const char *name) {
    return name && name[0] && !strchr(name, '/') && strcmp(name, ".") != 0 && strcmp(name, "..") != 0;
}

/**
 * 把一个路径拆成「上一级目录」和「最后一段」：先去掉末尾多余的斜杠，再按最后一个斜杠切开。
 * 切不开（光一个根、没有斜杠）或者哪一段放不下，返回 0。
 */
static int split_parent(const char *path, char *parent, size_t parent_capacity, char *leaf, size_t leaf_capacity) {
    char copy[PATH_MAX];
    size_t length = strlen(path);
    while (length > 1 && path[length - 1] == '/') length--;
    if (length >= sizeof copy) return 0;
    memcpy(copy, path, length);
    copy[length] = 0;
    char *slash = strrchr(copy, '/');
    if (!slash || !slash[1]) return 0;
    size_t head = (size_t)(slash - copy);
    if (head + 2 > parent_capacity || strlen(slash + 1) + 1 > leaf_capacity) return 0;
    if (head == 0) snprintf(parent, parent_capacity, "/");
    else {
        memcpy(parent, copy, head);
        parent[head] = 0;
    }
    snprintf(leaf, leaf_capacity, "%s", slash + 1);
    return 1;
}

/**
 * 环境里这一项留不留给工具（[entry] 是 "名字=值"）。白名单只有这一份（为什么是白名单，见文件头）：
 *   PATH、HOME、TMPDIR、PWD、SHELL、USER、LOGNAME、TERM、LANG、LC_*、TZ：程序找命令、找家、定语言和时区要用；
 *   ANDROID_ROOT、ANDROID_DATA：系统的程序要用；
 *   代理：HTTP_PROXY / HTTPS_PROXY / NO_PROXY / ALL_PROXY 和它们的小写；
 *   ZC_DNS：垫片发 DNS 查询用的服务器；
 *   ZCODE_CLI_GLIBC / ZCODE_CLI_TOOLS / ZCODE_CLI_HOME / ZCODE_GUARD_RULES /
 *   ZCODE_P26_APP_DIR / ZCODE_ENGINE_DIR / ZCODE_NATIVE_DIR / ZCODE_PROJECT_DIR：
 *     启动器自己、shell 函数和项目目录认路用的（逐项白名单，不再按 ZCODE_ 前缀整族放行；
 *     ZCODE_SERVER_AUTH_TOKEN、ZCODE_GUARD_MODE 等其余 ZCODE_* 一律不带）。
 * NODE_OPTIONS 这类能改变程序行为的、别的 LD_*、GLIBC_TUNABLES、GCONV_PATH、LOCPATH，都不在名单上，所以都不带。
 * NODE_EXTRA_CA_CERTS 也不带（2026-12-13 真机实测后去掉）：引擎把它指向 App 的 files/certs/android-ca.pem，
 * 那是护栏的秘密目录，工具的进程读不到（按「不存在」回答），Node 每次启动都打一行
 * 「Warning: Ignoring extra certs from …, load failed」。工具用自己带的根证书；用户自己在系统里装的证书它看不到。
 * （cli_run 那条路本来就不传这一项，两条路一致。）
 */
static int keep_for_tool(const char *entry) {
    static const char *const kept[] = {
        "PATH=", "HOME=", "TMPDIR=", "PWD=", "SHELL=", "USER=", "LOGNAME=", "TERM=", "LANG=", "TZ=",
        "ANDROID_ROOT=", "ANDROID_DATA=",
        "HTTP_PROXY=", "HTTPS_PROXY=", "NO_PROXY=", "ALL_PROXY=",
        "http_proxy=", "https_proxy=", "no_proxy=", "all_proxy=",
        "ZC_DNS=",
        "ZCODE_CLI_GLIBC=", "ZCODE_CLI_TOOLS=", "ZCODE_CLI_HOME=", "ZCODE_GUARD_RULES=",
        "ZCODE_P26_APP_DIR=", "ZCODE_ENGINE_DIR=", "ZCODE_NATIVE_DIR=", "ZCODE_PROJECT_DIR=",
    };
    const char *equal = strchr(entry, '=');
    if (!equal) return 0;  // 连 = 都没有的，不是环境变量
    size_t length = (size_t)(equal - entry) + 1;
    for (size_t i = 0; i < sizeof kept / sizeof kept[0]; i++) {
        if (strlen(kept[i]) == length && strncmp(entry, kept[i], length) == 0) return 1;
    }
    if (length > 4 && strncmp(entry, "LC_", 3) == 0) return 1;
    return 0;
}

/** 把整个文件读进内存（规则文件很小）。读不到返回 NULL。 */
static char *read_whole_file(const char *path) {
    FILE *file = fopen(path, "rb");
    if (!file) return NULL;
    if (fseek(file, 0, SEEK_END) != 0) { fclose(file); return NULL; }
    long size = ftell(file);
    if (size <= 0 || size > 4 * 1024 * 1024 || fseek(file, 0, SEEK_SET) != 0) { fclose(file); return NULL; }
    char *text = malloc((size_t)size + 1);
    if (!text) { fclose(file); return NULL; }
    size_t got = fread(text, 1, (size_t)size, file);
    fclose(file);
    text[got] = 0;
    return text;
}

/** 这个工具是不是在「设置 → CLI」里被停用了：files/cli/.disabled/<工具名> 存在就是停用（负向标记，老用户没有这个文件就不受影响）。 */
static int tool_is_disabled(const char *tools, const char *name) {
    char marker[PATH_MAX];
    if (snprintf(marker, sizeof marker, "%s/.disabled/%s", tools, name) >= (int)sizeof marker) return 0;
    return access(marker, F_OK) == 0;
}

/**
 * 当前工作区的写法对不对：必须是 <App 目录>/files/home/.zcode/workspace/ 下面正好一层（default 或 ws-…）。
 * 只看字面；它是不是真的落在那儿（有没有被换成指向别处的链接）由护栏按解析后的真实路径再核一遍。
 * [prefixes] 是 App 目录的几种写法（/data/data/<包名>、/data/user/0/<包名>）。
 */
static int project_dir_shape_ok(const char *raw, const char *const *prefixes, int count) {
    if (!raw || !raw[0]) return 0;
    for (int i = 0; i < count; i++) {
        char prefix[PATH_MAX];
        int length = snprintf(prefix, sizeof prefix, "%s/files/home/.zcode/workspace/", prefixes[i]);
        if (length <= 0 || (size_t)length >= sizeof prefix) continue;
        size_t used = (size_t)length;
        if (strncmp(raw, prefix, used) != 0) continue;
        const char *leaf = raw + used;
        return leaf[0] && !strchr(leaf, '/') && strcmp(leaf, ".") != 0 && strcmp(leaf, "..") != 0;
    }
    return 0;
}

/**
 * 本项目的缓存目录 <projects_root>/<sha256(工作区) 前 16 位>：不在就建，并让里面的 project 文件记着它属于哪个项目
 * （和 shell 函数 zc_project_cache 一样，界面「项目管理 → 项目依赖」靠这个文件把目录对回项目）。
 */
static int ensure_project_cache(const char *projects_root, const char *workspace_raw, char *dir, size_t capacity) {
    char hash[17];
    zc_sha256_hex16(workspace_raw, hash);
    if (mkdir(projects_root, 0700) != 0 && errno != EEXIST) return 0;
    int length = snprintf(dir, capacity, "%s/%s", projects_root, hash);
    if (length <= 0 || (size_t)length >= capacity) return 0;
    if (mkdir(dir, 0700) != 0 && errno != EEXIST) return 0;
    char marker[PATH_MAX], temporary[PATH_MAX], wanted[PATH_MAX], current[PATH_MAX];
    if (snprintf(marker, sizeof marker, "%s/project", dir) >= (int)sizeof marker) return 0;
    if (snprintf(wanted, sizeof wanted, "%s\n", workspace_raw) >= (int)sizeof wanted) return 0;
    FILE *file = fopen(marker, "rb");
    if (file) {
        size_t got = fread(current, 1, sizeof current - 1, file);
        fclose(file);
        current[got] = 0;
        if (strcmp(current, wanted) == 0) return 1;
    }
    if (snprintf(temporary, sizeof temporary, "%s/project.tmp", dir) >= (int)sizeof temporary) return 0;
    file = fopen(temporary, "wb");
    if (!file) return 0;
    size_t wanted_length = strlen(wanted);
    int written = fwrite(wanted, 1, wanted_length, file) == wanted_length;
    if (fclose(file) != 0 || !written || rename(temporary, marker) != 0) {
        unlink(temporary);
        return 0;
    }
    return 1;
}

int main(int argc, char **argv) {
    if (argc < 2) {
        fprintf(stderr, "用法：libzccli <程序> [参数…]（通常不用手敲，由 libtv 这样的 shell 函数调用）\n");
        return 125;
    }
    char self[PATH_MAX], directory[PATH_MAX];
    if (!own_path(self, sizeof self)) {
        fprintf(stderr, "libzccli：认不出自己在哪儿（读不到 /proc/self/exe）\n");
        return 126;
    }
    snprintf(directory, sizeof directory, "%s", self);
    char *slash = strrchr(directory, '/');
    if (!slash) {
        fprintf(stderr, "libzccli：启动器的位置不对（%s）\n", self);
        return 126;
    }
    *slash = 0;
    // 护栏、垫片、加载器都和启动器在同一个目录里（安装包的库目录，模型改不了）
    char loader[PATH_MAX], guard[PATH_MAX], shim[PATH_MAX];
    snprintf(loader, sizeof loader, "%s/libld231.so", directory);
    snprintf(guard, sizeof guard, "%s/libzcguard31.so", directory);
    snprintf(shim, sizeof shim, "%s/libzcshim.so", directory);
    for (const char *const *needed = (const char *const[]){loader, guard, shim, NULL}; *needed; needed++) {
        if (access(*needed, R_OK) != 0) {
            fprintf(stderr, "libzccli：这一版安装包里缺 %s（%s）。CLI 环境用不了。\n", *needed, strerror(errno));
            return 127;
        }
    }
    if (access(loader, X_OK) != 0) {
        fprintf(stderr, "libzccli：加载器 %s 不能执行（%s）。它必须在安装库目录里，系统才让直接执行。\n", loader, strerror(errno));
        return 127;
    }
    char package[256];
    if (!app_package(package, sizeof package)) {
        fprintf(stderr, "libzccli：认不出这是哪个 App（启动器的位置不像安装库目录：%s）\n", self);
        return 126;
    }

    // 环境里给的四样，逐一核对：必须在这个 App 的受保护目录里
    const char *glibc_given = getenv("ZCODE_CLI_GLIBC");
    const char *tools_given = getenv("ZCODE_CLI_TOOLS");
    const char *home_given = getenv("ZCODE_CLI_HOME");
    const char *rules_given = getenv("ZCODE_GUARD_RULES");
    if (!glibc_given || !glibc_given[0] || !tools_given || !tools_given[0] || !home_given || !home_given[0] || !rules_given || !rules_given[0]) {
        fprintf(stderr, "libzccli：不在 App 的 CLI 环境里（缺 ZCODE_CLI_GLIBC / ZCODE_CLI_TOOLS / ZCODE_CLI_HOME / ZCODE_GUARD_RULES）。"
                        "跑已装的工具请用它的名字（比如 libtv …）或者 cli_run。\n");
        return 127;
    }
    char glibc[PATH_MAX], tools[PATH_MAX], home[PATH_MAX], rules[PATH_MAX], program[PATH_MAX];
    const char *rest = NULL;
    if (!real_in_app(glibc_given, package, glibc, &rest) || !starts_with(rest, "files/engine/")) {
        fprintf(stderr, "libzccli：glibc 的库目录不对（%s）：它必须在 App 的 files/engine/ 下面。\n", glibc_given);
        return 126;
    }
    char marker[PATH_MAX];
    snprintf(marker, sizeof marker, "%s/libc.so.6", glibc);
    if (access(marker, R_OK) != 0) {
        fprintf(stderr, "libzccli：%s 里没有 libc.so.6，不是一份完整的 glibc。\n", glibc);
        return 126;
    }
    if (!is_app_dir(tools_given, package, "files/cli", tools)) {
        fprintf(stderr, "libzccli：工具目录不对（%s）：必须是这个 App 的 files/cli。别的目录里的程序不跑。\n", tools_given);
        return 126;
    }
    if (!realpath(argv[1], program)) {
        fprintf(stderr, "libzccli：找不到 %s（%s）\n", argv[1], strerror(errno));
        return 127;
    }
    size_t tools_length = strlen(tools);
    // 两边都是解析过的真实路径再比（安卓上 /data/user/0/… 和 /data/data/… 是同一处的两种写法，不解析永远比不上）
    if (strncmp(program, tools, tools_length) != 0 || program[tools_length] != '/') {
        fprintf(stderr, "libzccli：不运行 %s：它不在已装的工具目录（%s）里。装工具请到「设置 → CLI」里装。\n", program, tools);
        return 126;
    }
    const char *named = program + tools_length + 1;
    size_t name_length = strcspn(named, "/");
    if (name_length == 0) {
        fprintf(stderr, "libzccli：程序的位置不对（%s）：应该在 files/cli/<工具名>/ 下面。\n", program);
        return 126;
    }
    char name[128];
    if (name_length >= sizeof name) name_length = sizeof name - 1;
    memcpy(name, named, name_length);
    name[name_length] = 0;
    if (!plain_name(name)) {
        fprintf(stderr, "libzccli：程序的位置不对（%s）：应该在 files/cli/<工具名>/ 下面，工具名不能是 . 或 ..。\n", program);
        return 126;
    }
    // 家目录：<App 数据目录>/files/cli-home/<工具名>。核的是它的上一级——ZCODE_CLI_HOME 的最后一段必须正好是工具名，
    // 上一级解析后的真实路径必须正好是这个 App 的 files/cli-home。不要求家目录本身已经存在：设置页「清除登录」会把它删掉，
    // 删完工具还得能跑。所以是「上一级对了，目录不在就建一个（0700，别人读不了里面的凭据）」。
    // 建好了再核一遍它解析后的真实路径还得是 files/cli-home/<工具名>：它要是被换成了一个指向别处的链接，这里过不了。
    char expected[PATH_MAX], given[PATH_MAX], base[PATH_MAX], real[PATH_MAX], leaf[256];
    snprintf(expected, sizeof expected, "files/cli-home/%s", name);
    if (!split_parent(home_given, given, sizeof given, leaf, sizeof leaf) || strcmp(leaf, name) != 0
        || !is_app_dir(given, package, "files/cli-home", base)) {
        fprintf(stderr, "libzccli：这个工具的家不对（%s）：必须是这个 App 的 files/cli-home/%s。\n", home_given, name);
        return 126;
    }
    snprintf(home, sizeof home, "%s/%s", base, name);
    if (mkdir(home, 0700) != 0 && errno != EEXIST) {
        fprintf(stderr, "libzccli：建不出这个工具的家（%s）：%s\n", home, strerror(errno));
        return 126;
    }
    if (!is_app_dir(home, package, expected, real)) {
        fprintf(stderr, "libzccli：这个工具的家不对（%s）：必须是这个 App 的 files/cli-home/%s。\n", home_given, name);
        return 126;
    }
    snprintf(home, sizeof home, "%s", real);
    if (!real_in_app(rules_given, package, rules, &rest) || !starts_with(rest, "files/run/")) {
        fprintf(stderr, "libzccli：护栏的规则文件不对（%s）：它必须在 App 的 files/run/ 下面。\n", rules_given);
        return 126;
    }
    struct stat info;
    if (stat(rules, &info) != 0 || !S_ISREG(info.st_mode)) {
        fprintf(stderr, "libzccli：读不到护栏的规则文件（%s）。没有规则，工具就不带护栏，不运行。\n", rules);
        return 126;
    }
    // 停用标记（「设置 → CLI」里的开关）：files/cli/.disabled/<工具名> 存在就不跑，模型和终端都一样。
    if (tool_is_disabled(tools, name)) {
        fprintf(stderr, "libzccli：「%s」在「设置 → CLI」里被停用了，现在不能用。请到那里把开关打开。\n", name);
        return 126;
    }
    // 规则文件里必须有这个工具的权限规则（cliPolicy.tools.<工具名>）：护栏按它把工具的读写范围收窄，并给出内存预估。
    char *rules_text = read_whole_file(rules);
    if (!rules_text) {
        fprintf(stderr, "libzccli：读不了护栏的规则文件（%s）。\n", rules);
        return 126;
    }
    const char *tool_open = NULL, *tool_close = NULL;
    if (!zc_cli_policy_tool(rules_text, name, &tool_open, &tool_close)) {
        fprintf(stderr, "libzccli：护栏的规则文件里没有「%s」的权限规则（%s）。没有规则的工具不带护栏，不运行。\n", name, rules);
        free(rules_text);
        return 126;
    }
    long memory_mb = 0;
    const char *memory_value = zc_json_key(tool_open, tool_close, "memoryMb");
    if (!memory_value || !zc_json_long(memory_value, tool_close, &memory_mb) || memory_mb < 0 || memory_mb > 65536) {
        fprintf(stderr, "libzccli：规则文件里「%s」的内存预估不对，不运行。\n", name);
        free(rules_text);
        return 126;
    }
    // 45% 后台内存预算（和 JDK 启动器同一个算法）：已占的 + 这次预估的，超过就不启动。
    long used_kb = -1, budget_kb = -1;
    if (zc_memory_budget_allows(memory_mb * 1024, &used_kb, &budget_kb) == 0) {
        fprintf(stderr, "libzccli：内存不够，不启动「%s」：后台已占 %ld MB，加上这次预估的 %ld MB，超过设备内存 45%% 的预算（%ld MB）。"
                        "请先等别的重任务结束。\n",
                name, (used_kb + 512) / 1024, memory_mb, (budget_kb + 512) / 1024);
        free(rules_text);
        return 126;
    }
    char deps_subdir[64] = "";
    const char *deps_value = zc_json_key(tool_open, tool_close, "deps");
    if (deps_value && !zc_json_string(deps_value, tool_close, deps_subdir, sizeof deps_subdir)) deps_subdir[0] = 0;
    int user_base = 0;
    const char *user_base_value = zc_json_key(tool_open, tool_close, "userBase");
    if (user_base_value) {
        const char *cursor = zc_json_skip_space(user_base_value, tool_close);
        user_base = cursor < tool_close && strncmp(cursor, "true", 4) == 0;
    }
    free(rules_text);
    if (access(program, R_OK) != 0) {
        fprintf(stderr, "libzccli：%s 读不了（%s）\n", program, strerror(errno));
        return 127;
    }

    // 环境换成白名单（见文件头和 keep_for_tool）：只带工具用得着的那些，其余一律不带。
    // LD_LIBRARY_PATH、LD_PRELOAD、ZCODE_GUARD_RULES、HOME、XDG_*、ZC_OPEN_REDIRECT 下面由这里重新设，所以不用留原来的。
    size_t count = 0;
    while (environ && environ[count]) count++;
    char **kept = calloc(count + 1, sizeof(char *));
    if (!kept) {
        fprintf(stderr, "libzccli：内存不够\n");
        return 71;
    }
    size_t used = 0;
    for (size_t i = 0; i < count; i++) {
        if (keep_for_tool(environ[i])) kept[used++] = environ[i];
    }
    kept[used] = NULL;
    environ = kept;

    char preload[PATH_MAX * 2 + 2];
    char mapping[PATH_MAX * 2 + 2];
    char inner[PATH_MAX];
    snprintf(preload, sizeof preload, "%s:%s", guard, shim);
    snprintf(mapping, sizeof mapping, "%s|%s", loader, program);
    // 先把 LD_LIBRARY_PATH 清掉再设：原来那串是给安卓程序看的，留给 glibc 的加载器只会捣乱
    setenv("LD_LIBRARY_PATH", glibc, 1);
    setenv("LD_PRELOAD", preload, 1);
    setenv("ZCODE_GUARD_RULES", rules, 1);
    setenv("HOME", home, 1);
    // 有些工具用 XDG 的目录；一起指到它的家里，别去碰 App 自己的配置。
    snprintf(inner, sizeof inner, "%s/.config", home); setenv("XDG_CONFIG_HOME", inner, 1);
    snprintf(inner, sizeof inner, "%s/.cache", home); setenv("XDG_CACHE_HOME", inner, 1);
    snprintf(inner, sizeof inner, "%s/.local/share", home); setenv("XDG_DATA_HOME", inner, 1);
    // 临时目录指到工具自己家里的 tmp（避免共用 App 的 cache/tmp，后续收窄权限时也能直接写）；不在就建一个。
    int tmp_length = snprintf(inner, sizeof inner, "%s/tmp", home);
    if (tmp_length < 0 || (size_t)tmp_length >= sizeof inner) {
        fprintf(stderr, "libzccli：临时目录路径太长（%s/tmp）\n", home);
        return 126;
    }
    if (mkdir(inner, 0700) != 0 && errno != EEXIST) {
        fprintf(stderr, "libzccli：建不出这个工具的临时目录（%s）：%s\n", inner, strerror(errno));
        return 126;
    }
    char expected_tmp[PATH_MAX], real_tmp[PATH_MAX];
    int expected_tmp_length = snprintf(expected_tmp, sizeof expected_tmp, "files/cli-home/%s/tmp", name);
    if (expected_tmp_length < 0 || (size_t)expected_tmp_length >= sizeof expected_tmp
        || !is_app_dir(inner, package, expected_tmp, real_tmp)) {
        fprintf(stderr, "libzccli：这个工具的临时目录不对（%s）：必须是这个 App 的 files/cli-home/%s/tmp。\n", inner, name);
        return 126;
    }
    setenv("TMPDIR", real_tmp, 1);
    // Python 不往受保护的安装目录里写 __pycache__（否则每次导入都被护栏拦下、刷屏 zcguard.log）。
    setenv("PYTHONDONTWRITEBYTECODE", "1", 1);
    // App 目录的可信写法：环境给的 ZCODE_P26_APP_DIR 解析后必须正好是这个 App 的数据目录才认它（模型能改环境）；
    // 不认就用工具目录推出来的那个（解析后的写法）。之后工具和护栏看到的都是这一个。
    const size_t cli_suffix = sizeof "/files/cli" - 1;
    size_t tools_used = strlen(tools);
    char data_dir[PATH_MAX], app_dir[PATH_MAX];
    if (tools_used <= cli_suffix || strcmp(tools + tools_used - cli_suffix, "/files/cli") != 0 || tools_used - cli_suffix >= sizeof data_dir) {
        fprintf(stderr, "libzccli：工具目录的形状不对（%s）。\n", tools);
        return 126;
    }
    memcpy(data_dir, tools, tools_used - cli_suffix);
    data_dir[tools_used - cli_suffix] = 0;
    const char *app_given = getenv("ZCODE_P26_APP_DIR");
    char app_real[PATH_MAX];
    const char *app_rest = NULL;
    if (app_given && app_given[0] && real_in_app(app_given, package, app_real, &app_rest) && app_rest[0] == 0
        && strlen(app_given) < sizeof app_dir) {
        size_t length = strlen(app_given);
        while (length > 1 && app_given[length - 1] == '/') length--;
        memcpy(app_dir, app_given, length);
        app_dir[length] = 0;
    } else {
        snprintf(app_dir, sizeof app_dir, "%s", data_dir);
    }
    setenv("ZCODE_P26_APP_DIR", app_dir, 1);
    // 当前工作区：必须是 <App>/files/home/.zcode/workspace/ 下面正好一层；不是（没设、指向 files/home、是 /、带 ..）就用默认工作区。
    const char *const app_prefixes[2] = { app_dir, data_dir };
    const char *project_given = getenv("ZCODE_PROJECT_DIR");
    char project_dir[PATH_MAX];
    if (project_dir_shape_ok(project_given, app_prefixes, 2)) snprintf(project_dir, sizeof project_dir, "%s", project_given);
    else snprintf(project_dir, sizeof project_dir, "%s/files/home/.zcode/workspace/default", app_dir);
    setenv("ZCODE_PROJECT_DIR", project_dir, 1);
    // 本项目依赖目录里属于这个工具的那一块：建好 <projects>/<哈希>/ 并记上 project 文件；
    // 工具装的第三方包（外置 Python 的 pip --user）就落在这里，和 node_modules、Go、JDK 一起在「项目管理 → 项目依赖」里管。
    if (deps_subdir[0]) {
        char projects_root[PATH_MAX], cache_dir[PATH_MAX], deps[PATH_MAX];
        if (snprintf(projects_root, sizeof projects_root, "%s/files/home/.zcode/projects", data_dir) >= (int)sizeof projects_root
            || !ensure_project_cache(projects_root, project_dir, cache_dir, sizeof cache_dir)
            || !zc_project_deps(projects_root, project_dir, deps_subdir, deps, sizeof deps)) {
            fprintf(stderr, "libzccli：建不出这个项目的依赖目录（%s）。\n", projects_root);
            return 126;
        }
        setenv("ZCODE_CLI_DEPS", deps, 1);
        if (user_base) {
            setenv("PYTHONUSERBASE", deps, 1);
            setenv("PIP_NO_CACHE_DIR", "1", 1);
        }
    }
    // 公共 CA 证书包（引擎包里的 cli-certs/cacert.pem）：工具联网时用它校验证书。读得到才设。
    {
        const char *separator = strrchr(glibc, '/');
        if (separator) {
            char certs[PATH_MAX], certs_real[PATH_MAX];
            size_t head = (size_t)(separator - glibc);
            if (head + sizeof "/cli-certs/cacert.pem" < sizeof certs) {
                memcpy(certs, glibc, head);
                snprintf(certs + head, sizeof certs - head, "/cli-certs/cacert.pem");
                const char *certs_rest = NULL;
                struct stat certs_info;
                if (real_in_app(certs, package, certs_real, &certs_rest) && starts_with(certs_rest, "files/engine/")
                    && stat(certs_real, &certs_info) == 0 && S_ISREG(certs_info.st_mode)) {
                    setenv("SSL_CERT_FILE", certs_real, 1);
                    setenv("REQUESTS_CA_BUNDLE", certs_real, 1);
                }
            }
        }
    }
    // 给护栏认「这是哪个外置工具这一支」（工具自己、它起的子进程都带着）。
    setenv("ZCODE_CLI_TOOL", name, 1);
    // pkg 打包的程序按 /proc/self/exe 读自己；经加载器启动时那是加载器，让垫片改回程序自己的路径。
    setenv("ZC_OPEN_REDIRECT", mapping, 1);
    // 读回来核对。护栏库和垫片设不上（身上带着别的东西拦住了改 LD_PRELOAD），就绝不能把工具跑起来。
    const char *checked = getenv("LD_PRELOAD");
    if (!checked || strcmp(checked, preload) != 0) {
        fprintf(stderr, "libzccli：护栏设不上（LD_PRELOAD 没有变成要求的值），不运行 %s——没有护栏的工具不能跑。\n", name);
        return 126;
    }
    checked = getenv("LD_LIBRARY_PATH");
    if (!checked || strcmp(checked, glibc) != 0) {
        fprintf(stderr, "libzccli：glibc 的库目录设不上（LD_LIBRARY_PATH 没有变成要求的值），不运行 %s。\n", name);
        return 126;
    }

    // 加载器的参数：加载器 --library-path <glibc 目录> <程序> [参数…]。程序的 argv[0] 用它自己的路径。
    char **forwarded = calloc((size_t)argc + 4, sizeof(char *));
    if (!forwarded) {
        fprintf(stderr, "libzccli：内存不够\n");
        return 71;
    }
    forwarded[0] = loader;
    forwarded[1] = (char *)"--library-path";
    forwarded[2] = glibc;
    forwarded[3] = program;
    for (int i = 2; i < argc; i++) forwarded[i + 2] = argv[i];
    forwarded[argc + 2] = NULL;
    execv(loader, forwarded);
    fprintf(stderr, "libzccli：启动加载器失败：%s\n", strerror(errno));
    free(forwarded);
    return 126;
}

// 源码指纹（build-native.sh 的 --check 靠它核对二进制和源码对不对得上）。
__attribute__((used)) const char zc_native_fp[] = "zc-native-fp: " ZC_SOURCE_FP;
