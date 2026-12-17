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
// 别的 LD_*、glibc 的内部开关、GCONV_PATH / LOCPATH 这类能让 glibc 从别处加载东西的、护栏「只记录不拦」的开关，一律不带；
// 只有工具自己带的 locale 数据目录例外，见下面 1.6.9）→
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
// 1.6.9 加的一件事：工具自己带的 locale 数据。glibc 2.31 没有内置 UTF-8 locale，程序里由 nl_langinfo(CODESET) 定下来的东西
// （JVM 的 sun.jnu.encoding 就是）会是 ASCII，中文文件名会变成 ????。外置 JDK 的工具目录里带了一份 C.UTF-8 的 locale 数据
// （files/cli/<工具名>/locale/）：那是一个真实目录（不是软链）时，由这里把 LOCPATH 指到它。父进程给的 LOCPATH 照旧不带。
//
// 1.6.9 加的第二件事：清单里钉死的 pub 源。规则文件里 cliPolicy.tools.<工具名>.pubHosted 有值时（外置 Dart），由这里把
// PUB_HOSTED_URL 设成它——它不在 keep_for_tool 的白名单里，所以父进程（模型）给的一律不带；只有规则文件里的值算数
// （files/run 是受保护目录，模型和工具都写不了）。没带这个字段的工具完全不受影响。
//
// 1.7.0 加的第三件事：清单里钉死的环境变量。规则文件里 cliPolicy.tools.<工具名>.env 是一个「名字 -> 值」的对象
// （外置 R 用它设 R_HOME / R_SHARE_DIR / R_LIBS_SITE / R_LIBS_USER / FONTCONFIG_PATH / LC_ALL）。规矩和 pub 源一样：这些名字不在
// keep_for_tool 的白名单里，所以父进程（模型）给的一律不带；只有规则文件里的值算数；设完读回来核对，设不上就不运行（126）。
// 名字只认 [A-Za-z_][A-Za-z0-9_]*（最长 63）、值最长 511 且不许有控制字符，不合规矩的整条丢掉；最多 8 条。
// **启动器自己拥有的变量名不许出现在这个对象里**（env_name_forbidden 的名单：护栏和加载器那一组 LD_* / GCONV_PATH / LOCPATH、
// 启动器给工具定的位置 PATH / HOME / TMPDIR / PWD、启动器和护栏自己的变量族 ZCODE_* / ZC_* / XDG_*、证书 SSL_CERT_* /
// REQUESTS_CA_BUNDLE / CURL_CA_BUNDLE、Python / pip / pub / Node 的行为开关 PYTHON* / PYTHONDONTWRITEBYTECODE / PIP_* /
// PUB_HOSTED_URL / NODE_OPTIONS / NODE_EXTRA_CA_CERTS）：这些的值只能由上面那几段按自己的算法定，清单里写了也不认，解析到就丢掉。
// 名单和 engine/guard-rules.cjs 是同一组（那边从一开始就不写进规则文件）。允许的是 LC_ALL / LANG / R_* / FONTCONFIG_PATH
// 这类只管工具自己的。没带 env 的工具完全不受影响。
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
 * NODE_OPTIONS 这类能改变程序行为的、别的 LD_*、GLIBC_TUNABLES、GCONV_PATH、LOCPATH，都不在名单上，所以父进程给的都不带
 * （工具自己带 locale 数据的，由启动器指到工具目录里那一个固定的位置，见 main 里「工具自己带的 locale 数据」）。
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

/** [path] 是不是在 [dir] 下面（两边都是解析过的真实路径；[path] 正好等于 [dir] 不算）。 */
static int under_dir(const char *path, const char *dir) {
    size_t length = strlen(dir);
    return length > 0 && strncmp(path, dir, length) == 0 && path[length] == '/';
}

/**
 * 当前工作区的写法对不对（只看字面）：必须是 <App 目录>/files/home/.zcode/workspace/ 下面正好一层（default 或 ws-…）。
 * App 目录的两种写法都认：解析后的 /data/data/<包名>，和 /data/user/0/<包名>（上游给命令行的是后者，Node 的 cwd 是前者；
 * 1.6.7 只认前者，命令行那条路上的工具于是静默退回默认工作区——在 A 工作区干活、却只能读写 B 工作区）。
 * 它是不是真的落在那儿（有没有被换成指向别处的链接）由 resolve_project_dir 里的 zc_workspace_real 再核一遍。
 */
static int project_dir_shape_ok(const char *raw, const char *data_dir) {
    if (!raw || !raw[0] || !data_dir || !data_dir[0]) return 0;
    char other[PATH_MAX];
    other[0] = 0;
    if (strncmp(data_dir, "/data/data/", 10) == 0) {
        int length = snprintf(other, sizeof other, "/data/user/0%s", data_dir + 10);
        if (length < 0 || (size_t)length >= sizeof other) other[0] = 0;
    }
    static const char tail[] = "/files/home/.zcode/workspace/";
    size_t tail_length = sizeof tail - 1;
    const char *prefixes[2] = { data_dir, other };
    for (int i = 0; i < 2; i++) {
        if (!prefixes[i][0]) continue;
        size_t used = strlen(prefixes[i]);
        if (strncmp(raw, prefixes[i], used) != 0 || strncmp(raw + used, tail, tail_length) != 0) continue;
        const char *leaf = raw + used + tail_length;
        return leaf[0] && !strchr(leaf, '/') && strcmp(leaf, ".") != 0 && strcmp(leaf, "..") != 0;
    }
    return 0;
}

/** realpath 包一层，签名对上 zc_workspace_real 要的 resolve。 */
static int launch_resolve(const char *path, char *out, size_t capacity) {
    (void)capacity;
    return realpath(path, out) != NULL;
}

/**
 * 当前工作区怎么定：0 = 没设，用默认工作区；1 = 设了而且合法（[project_dir] 原样保留，解析后的真实路径进 [workspace_real]）；
 * -1 = 设了但不合法，不运行。1.6.8 起「设了但不合法」不再静默退回默认工作区。
 */
static int resolve_project_dir(const char *given, const char *data_dir, char *project_dir, size_t project_capacity, char *workspace_real, size_t real_capacity) {
    char workspace_root[PATH_MAX];
    if (snprintf(workspace_root, sizeof workspace_root, "%s/files/home/.zcode/workspace", data_dir) >= (int)sizeof workspace_root) return -1;
    if (!given || !given[0]) {
        if (snprintf(project_dir, project_capacity, "%s/default", workspace_root) >= (int)project_capacity) return -1;
        if (snprintf(workspace_real, real_capacity, "%s", project_dir) >= (int)real_capacity) return -1;
        return 0;
    }
    if (!project_dir_shape_ok(given, data_dir)
        || !zc_workspace_real(given, workspace_root, workspace_real, real_capacity, launch_resolve)
        || snprintf(project_dir, project_capacity, "%s", given) >= (int)project_capacity) return -1;
    return 1;
}

/** 路径里有没有 `..` 这一段。调用方给的本来就是 realpath（不会有），这里再挡一道，让这个纯函数自己站得住。 */
static int has_dotdot(const char *path) {
    for (const char *cursor = path; cursor && *cursor;) {
        if (cursor[0] == '.' && cursor[1] == '.' && (cursor[2] == '/' || cursor[2] == 0) && (cursor == path || cursor[-1] == '/')) return 1;
        cursor = strchr(cursor, '/');
        if (cursor) cursor++;
    }
    return 0;
}

/**
 * 程序能不能跑、在哪儿：0 = 在已装的工具目录里；1 = 在当前工作区里（只对 builds 为真的工具）；-1 = 都不在，不运行。
 * 「当前工作区里编出来的程序」是用户 2026-12-14 定的放行（docs/01 的 A123）：还是同一把启动器、同一套窄权限，
 * 而且拿不到「工具自己的家」，比装好的工具更窄。
 */
static int program_place(const char *program, const char *tools, const char *workspace_real, int builds) {
    if (has_dotdot(program)) return -1;
    if (under_dir(program, tools)) return 0;
    if (builds && under_dir(program, workspace_real)) return 1;
    return -1;
}

/** 嵌套启动时工具自己设的环境变量留不留：规则文件里这个工具的 passthrough 列的前缀（见 main）。 */
static int passthrough_for_tool(const char *entry, const char passthrough[][64], int count) {
    const char *equal = strchr(entry, '=');
    if (!equal || count <= 0) return 0;
    size_t length = (size_t)(equal - entry);
    for (int i = 0; i < count; i++) {
        size_t width = strlen(passthrough[i]);
        if (width && width <= length && strncmp(entry, passthrough[i], width) == 0) return 1;
    }
    return 0;
}

/**
 * 清单的 env 里不许出现的变量名（1.7.0）：这些是启动器自己拥有的——护栏、加载器、给工具定的位置和路径、启动器和护栏
 * 自己的变量族、证书、Python / pip / pub / Node 的行为开关。它们的值只由 main 里那几段按启动器自己的算法定；清单要是写了
 * （以后有人手滑），engine/guard-rules.cjs 不写进规则文件，这里解析到就丢掉，启动器自己的值原样留着。
 * [name] 是变量名（不带 '='），[length] 是它的长度。名单和 guard-rules.cjs 的 envNameForbidden 是同一组，tools/test-cli.mjs、
 * tools/test-native-guard.cjs 两边钉着。按名字整段比、区分大小写（环境变量名本来就区分大小写，keep_for_tool 也是这么比的）。
 */
static int env_name_forbidden(const char *name, size_t length) {
    static const char *const exact[] = {
        "GCONV_PATH", "LOCPATH", "PATH", "HOME", "TMPDIR", "PWD",
        "PYTHONDONTWRITEBYTECODE", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE",
        "PUB_HOSTED_URL", "NODE_OPTIONS", "NODE_EXTRA_CA_CERTS",
        // glibc 自己的三个：GLIBC_TUNABLES 改运行库的行为，NLSPATH / HOSTALIASES 让它去指定的地方读文件。
        "GLIBC_TUNABLES", "NLSPATH", "HOSTALIASES",
    };
    static const char *const families[] = {"LD_", "ZCODE_", "ZC_", "XDG_", "PYTHON", "PIP_", "SSL_CERT_"};
    for (size_t i = 0; i < sizeof exact / sizeof exact[0]; i++) {
        if (strlen(exact[i]) == length && strncmp(name, exact[i], length) == 0) return 1;
    }
    for (size_t i = 0; i < sizeof families / sizeof families[0]; i++) {
        size_t width = strlen(families[i]);
        // 名字正好就是前缀本身（"LD_"、"PYTHON"）也算：宁可多丢一条。
        if (width <= length && strncmp(name, families[i], width) == 0) return 1;
    }
    return 0;
}

/**
 * 规则文件里这个工具的 env 对象（按清单设死的环境变量，名字 -> 值）有几条、都是什么。
 * 名字只认 [A-Za-z_][A-Za-z0-9_]*（最长 63）；值最长 511、不许有控制字符；不合规矩的整条丢掉——
 * 宁可少设一条，也不要把一个怪值设进工具的环境里。值的转义和 zc_json_string 一个规矩（只认 \" \\ \n \t）。
 */
static int parse_env_object(const char *open, const char *close, char names[][64], char values[][512], int capacity) {
    int count = 0;
    const char *cursor = open;
    while (count < capacity) {
        cursor = zc_json_skip_space(cursor, close);
        if (cursor >= close || *cursor == '}') break;
        if (*cursor == ',') { cursor++; continue; }
        if (*cursor != '"') break;
        const char *name_start = cursor + 1;
        const char *name_end = memchr(name_start, '"', (size_t)(close - name_start));
        if (!name_end) break;
        size_t name_length = (size_t)(name_end - name_start);
        cursor = zc_json_skip_space(name_end + 1, close);
        if (cursor >= close || *cursor != ':') break;
        cursor = zc_json_skip_space(cursor + 1, close);
        if (cursor >= close || *cursor != '"') break;
        char value[512];
        size_t used = 0;
        int parsed = 1;
        const char *scan = cursor + 1;
        while (scan < close && *scan != '"') {
            char piece = *scan++;
            if (piece == '\\' && scan < close) {
                piece = *scan++;
                if (piece == 'n') piece = '\n';
                else if (piece == 't') piece = '\t';
            }
            if (used + 1 >= sizeof value) { parsed = 0; break; }
            value[used++] = piece;
        }
        if (!parsed || scan >= close) break;
        value[used] = 0;
        cursor = scan + 1;
        // 空值不收（guard-rules.cjs 那一边也不写空值）：两边一个规矩。
        int acceptable = name_length > 0 && name_length < 64 && used > 0;
        for (size_t i = 0; acceptable && i < name_length; i++) {
            char letter = name_start[i];
            int alpha = (letter >= 'A' && letter <= 'Z') || (letter >= 'a' && letter <= 'z') || letter == '_';
            int digit = (letter >= '0' && letter <= '9');
            if (!(alpha || (digit && i > 0))) acceptable = 0;
        }
        // 启动器自己拥有的变量名：清单里写了也丢掉（见 env_name_forbidden）。
        if (acceptable && env_name_forbidden(name_start, name_length)) acceptable = 0;
        for (size_t i = 0; acceptable && i < used; i++) {
            unsigned char byte = (unsigned char)value[i];
            if (byte < 0x20 || byte == 0x7f) acceptable = 0;
        }
        if (acceptable) {
            memcpy(names[count], name_start, name_length);
            names[count][name_length] = 0;
            memcpy(values[count], value, used + 1);
            count++;
        }
    }
    return count;
}

/** 父进程已经是工具进程的嵌套启动：内存预算只按一个小值预留（见 main 里那一段）。 */
#define NESTED_RESERVE_MB 256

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
    // App 的数据目录（解析后的真实写法）：工具目录去掉最后一段 /files/cli。
    const size_t cli_suffix = sizeof "/files/cli" - 1;
    char data_dir[PATH_MAX];
    if (tools_length <= cli_suffix || strcmp(tools + tools_length - cli_suffix, "/files/cli") != 0 || tools_length - cli_suffix >= sizeof data_dir) {
        fprintf(stderr, "libzccli：工具目录的形状不对（%s）。\n", tools);
        return 126;
    }
    memcpy(data_dir, tools, tools_length - cli_suffix);
    data_dir[tools_length - cli_suffix] = 0;
    // 工具名：程序在已装的工具目录 files/cli/<工具名>/ 下面就从路径取（两边都是解析过的真实路径再比——安卓上
    // /data/user/0/… 和 /data/data/… 是同一处的两种写法，不解析永远比不上）。
    // 「当前工作区里编出来的程序」（1.6.8，只对规则里 builds 为真的工具放行）不在工具目录里，名字从 ZCODE_CLI_HOME 的末段取。
    int in_tools = under_dir(program, tools);
    char name[128];
    char given[PATH_MAX], leaf[256];
    if (!split_parent(home_given, given, sizeof given, leaf, sizeof leaf) || !plain_name(leaf) || strlen(leaf) >= sizeof name) {
        fprintf(stderr, "libzccli：这个工具的家不对（%s）：必须是这个 App 的 files/cli-home/<工具名>。\n", home_given);
        return 126;
    }
    if (in_tools) {
        const char *named = program + tools_length + 1;
        size_t name_length = strcspn(named, "/");
        if (name_length == 0) {
            fprintf(stderr, "libzccli：程序的位置不对（%s）：应该在 files/cli/<工具名>/ 下面。\n", program);
            return 126;
        }
        if (name_length >= sizeof name) name_length = sizeof name - 1;
        memcpy(name, named, name_length);
        name[name_length] = 0;
        if (!plain_name(name)) {
            fprintf(stderr, "libzccli：程序的位置不对（%s）：应该在 files/cli/<工具名>/ 下面，工具名不能是 . 或 ..。\n", program);
            return 126;
        }
    } else {
        snprintf(name, sizeof name, "%s", leaf);
    }
    // 家目录：<App 数据目录>/files/cli-home/<工具名>。核的是它的上一级——ZCODE_CLI_HOME 的最后一段必须正好是工具名，
    // 上一级解析后的真实路径必须正好是这个 App 的 files/cli-home。不要求家目录本身已经存在：设置页「清除登录」会把它删掉，
    // 删完工具还得能跑。所以是「上一级对了，目录不在就建一个（0700，别人读不了里面的凭据）」。
    // 建好了再核一遍它解析后的真实路径还得是 files/cli-home/<工具名>：它要是被换成了一个指向别处的链接，这里过不了。
    char expected[PATH_MAX], base[PATH_MAX], real[PATH_MAX];
    snprintf(expected, sizeof expected, "files/cli-home/%s", name);
    if (strcmp(leaf, name) != 0 || !is_app_dir(given, package, "files/cli-home", base)) {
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
    // 启动前要给这个工具预留多少内存：规则里给了 memoryPercent 的按设备总内存的百分比算（Rust），否则按固定的 memoryMb。
    long total_kb = mem_total_kb();
    long tool_reserve_kb = zc_cli_reserve_kb(tool_open, tool_close, total_kb);
    if (tool_reserve_kb < 0) {
        fprintf(stderr, "libzccli：规则文件里「%s」的内存预估不对，不运行。\n", name);
        free(rules_text);
        return 126;
    }
    // 这个工具会不会编译（builds）：会的话，「当前工作区里编出来的程序」也放行（见下面「程序在哪」）。
    int builds = 0;
    const char *builds_value = zc_json_key(tool_open, tool_close, "builds");
    if (builds_value) {
        const char *cursor = zc_json_skip_space(builds_value, tool_close);
        builds = cursor < tool_close && strncmp(cursor, "true", 4) == 0;
    }
    // 嵌套启动时工具自己设的环境变量哪些原样传给子进程（见下面「环境换成白名单」）。
    char passthrough[8][64];
    int passthrough_count = 0;
    const char *passthrough_value = zc_json_key(tool_open, tool_close, "passthrough");
    if (passthrough_value) passthrough_count = zc_json_string_array(passthrough_value, tool_close, &passthrough[0][0], sizeof passthrough[0], 8);
    // 45% 后台内存预算（和 JDK 启动器同一个算法）：已占的 + 这次预留的，超过就不启动。
    // 嵌套启动（父进程已经是工具进程：rustc 起链接器、cargo 起 build script）不按整笔预留，只按一个小值——否则工具自己
    // 编译时一超过预算的一半，链接器和 build script 就被挡下起不来（docs/01 的 A124）。
    const char *parent_tool = getenv("ZCODE_CLI_TOOL");
    int nested = parent_tool && parent_tool[0];
    long reserve_kb = nested ? NESTED_RESERVE_MB * 1024 : tool_reserve_kb;
    long used_kb = -1, budget_kb = -1;
    if (zc_memory_budget_allows(reserve_kb, &used_kb, &budget_kb) == 0) {
        fprintf(stderr, "libzccli：内存不够，不启动「%s」：后台已占 %ld MB，加上这次预留的 %ld MB，超过设备内存 45%% 的预算（%ld MB）。"
                        "请先等别的重任务结束。\n",
                name, (used_kb + 512) / 1024, (reserve_kb + 512) / 1024, (budget_kb + 512) / 1024);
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
    // 清单里给这个工具钉死的 pub 源（外置 Dart 的 PUB_HOSTED_URL，见文件头）：只认规则文件里的值，模型和工具都改不了。
    char pub_hosted[256] = "";
    const char *pub_hosted_value = zc_json_key(tool_open, tool_close, "pubHosted");
    if (pub_hosted_value && !zc_json_string(pub_hosted_value, tool_close, pub_hosted, sizeof pub_hosted)) pub_hosted[0] = 0;
    // 只认 https、里面没有空白和控制字符的地址；写法不对就当没有（工具退回它自己的默认源），不因为它不运行。
    if (pub_hosted[0]) {
        int acceptable = strncmp(pub_hosted, "https://", 8) == 0;
        for (const char *scan = pub_hosted; acceptable && *scan; scan++) {
            unsigned char byte = (unsigned char)*scan;
            if (byte <= 0x20 || byte == 0x7f) acceptable = 0;
        }
        if (!acceptable) pub_hosted[0] = 0;
    }
    // 清单里给这个工具钉死的环境变量（env 对象，外置 R 的 R_HOME / FONTCONFIG_PATH / LC_ALL 这些）：同样只认规则文件里的值。
    // 名字不合规矩的、启动器自己拥有的（env_name_forbidden），parse_env_object 里就丢掉了。
    char env_names[8][64];
    char env_values[8][512];
    int env_count = 0;
    const char *env_value = zc_json_key(tool_open, tool_close, "env");
    if (env_value) {
        const char *env_open = NULL, *env_close = NULL;
        if (zc_json_object(env_value, tool_close, &env_open, &env_close)) {
            env_count = parse_env_object(env_open, env_close, env_names, env_values, 8);
        }
    }
    free(rules_text);
    // 当前工作区（1.6.8）：两种写法都认；设了但不是「workspace 下面正好一层、已经存在的目录」就拒绝（126），不再静默退回
    // 默认工作区——那会让工具在 A 工作区干活、却只能读写 B 工作区，而且不报错。没设就还是默认工作区（嵌套启动会走到这里：
    // 工具给链接器那一层的环境里可能没有这一项）。
    char workspace_real[PATH_MAX], project_dir[PATH_MAX];
    const char *project_given = getenv("ZCODE_PROJECT_DIR");
    if (resolve_project_dir(project_given, data_dir, project_dir, sizeof project_dir, workspace_real, sizeof workspace_real) < 0) {
        fprintf(stderr, "libzccli：当前工作区不对（%s）：它必须是 <App>/files/home/.zcode/workspace/ 下面正好一层、已经存在的目录（default 或 ws-…）。\n", project_given);
        return 126;
    }
    // 程序在哪：已装的工具目录里；或者（只对 builds 为真的工具）当前工作区里。别的目录一律不运行。
    if (program_place(program, tools, workspace_real, builds) < 0) {
        if (!builds) {
            fprintf(stderr, "libzccli：不运行 %s：它不在已装的工具目录（%s）里。装工具请到「设置 → CLI」里装。\n", program, tools);
        } else {
            fprintf(stderr, "libzccli：不运行 %s：它不在已装的工具目录（%s）里，也不在当前工作区（%s）里。「%s」只能运行自己编出来、放在当前工作区里的程序。\n",
                    program, tools, workspace_real, name);
        }
        return 126;
    }
    if (access(program, R_OK) != 0) {
        fprintf(stderr, "libzccli：%s 读不了（%s）\n", program, strerror(errno));
        return 127;
    }

    // 父进程给的 LD_LIBRARY_PATH：只在嵌套启动、且这个工具的 passthrough 里点了名时才接在后面（见下面）。
    char parent_library_path[PATH_MAX] = "";
    if (nested && passthrough_for_tool("LD_LIBRARY_PATH=", passthrough, passthrough_count)) {
        const char *inherited = getenv("LD_LIBRARY_PATH");
        if (inherited && inherited[0]) snprintf(parent_library_path, sizeof parent_library_path, "%s", inherited);
    }
    // 环境换成白名单（见文件头和 keep_for_tool）：只带工具用得着的那些，其余一律不带。
    // LD_LIBRARY_PATH、LD_PRELOAD、ZCODE_GUARD_RULES、HOME、XDG_*、ZC_OPEN_REDIRECT 下面由这里重新设，所以不用留原来的。
    // 嵌套启动（父进程已经是工具进程）时，这个工具的 passthrough 里点名的前缀原样带着：cargo 给 rustc / build script 的
    // RUSTFLAGS、OUT_DIR、CARGO_* 这些只走环境变量，白名单一丢，嵌套的那一层就不知道该怎么编、往哪儿写。
    // 护栏的配置不靠环境变量（LD_PRELOAD、ZCODE_GUARD_RULES 下面重新设；ZCODE_GUARD_MODE 不在名单上），所以这不是放宽。
    size_t count = 0;
    while (environ && environ[count]) count++;
    char **kept = calloc(count + 1, sizeof(char *));
    if (!kept) {
        fprintf(stderr, "libzccli：内存不够\n");
        return 71;
    }
    size_t used = 0;
    for (size_t i = 0; i < count; i++) {
        if (keep_for_tool(environ[i]) || (nested && passthrough_for_tool(environ[i], passthrough, passthrough_count))) kept[used++] = environ[i];
    }
    kept[used] = NULL;
    environ = kept;

    char preload[PATH_MAX * 2 + 2];
    char mapping[PATH_MAX * 2 + 2];
    char inner[PATH_MAX];
    snprintf(preload, sizeof preload, "%s:%s", guard, shim);
    snprintf(mapping, sizeof mapping, "%s|%s", loader, program);
    // 工具自己的库目录 files/cli/<工具名>/lib（curl 把它的依赖库放在这里）：是真实路径、是个目录才放进库搜索路径。
    // 整个工具目录本来就在护栏的只读名单里，所以不用另外放行；是软链或者不存在就当没有，行为和 1.6.7 一样。
    char lib_dir[PATH_MAX] = "";
    {
        char candidate[PATH_MAX], lib_suffix[PATH_MAX], lib_real[PATH_MAX];
        snprintf(candidate, sizeof candidate, "%s/%s/lib", tools, name);
        snprintf(lib_suffix, sizeof lib_suffix, "files/cli/%s/lib", name);
        if (is_app_dir(candidate, package, lib_suffix, lib_real)) snprintf(lib_dir, sizeof lib_dir, "%s", lib_real);
    }
    // 工具自己带的 locale 数据 files/cli/<工具名>/locale（外置 JDK 的 C.UTF-8，见文件头 1.6.9）：同样要是真实路径、是个目录才认。
    // 父进程给的 LOCPATH 不带（keep_for_tool 的名单里没有它），只认工具目录下这一个固定的位置：整个工具目录在护栏的只读名单里，
    // 模型和工具自己都改不了里面的东西；locale 是纯数据，glibc 读它不执行代码（能让 glibc 加载代码的 GCONV_PATH 照旧不带）。
    // 是软链或者不存在就当没有，行为和 1.6.8 一样。
    char locale_dir[PATH_MAX] = "";
    {
        char candidate[PATH_MAX], locale_suffix[PATH_MAX], locale_real[PATH_MAX];
        snprintf(candidate, sizeof candidate, "%s/%s/locale", tools, name);
        snprintf(locale_suffix, sizeof locale_suffix, "files/cli/%s/locale", name);
        if (is_app_dir(candidate, package, locale_suffix, locale_real)) snprintf(locale_dir, sizeof locale_dir, "%s", locale_real);
    }
    // 库搜索路径：glibc 在最前，然后是工具自己的 lib，最后（只在嵌套启动且工具点了名时）是父进程给的那串。
    // 先把原来的清掉再设：原来那串是给安卓程序看的，留给 glibc 的加载器只会捣乱。
    char library_path[PATH_MAX * 3];
    snprintf(library_path, sizeof library_path, "%s%s%s%s%s", glibc, lib_dir[0] ? ":" : "", lib_dir, parent_library_path[0] ? ":" : "", parent_library_path);
    setenv("LD_LIBRARY_PATH", library_path, 1);
    if (locale_dir[0]) setenv("LOCPATH", locale_dir, 1);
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
    // App 目录：统一用解析后的真实写法（工具目录推出来的那个）。环境里给的 ZCODE_P26_APP_DIR 不再参与——1.6.7 里那段
    // 「解析后必须正好是这个 App 的数据目录才认它」是个死分支（real_in_app 要求包名后面还有一段，而数据目录本身后面没有），
    // 认不认都是同一个结果；模型能改环境，索性不用它。之后工具和护栏看到的都是这一个。
    setenv("ZCODE_P26_APP_DIR", data_dir, 1);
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
    // 清单里钉死的 pub 源（只有规则里带 pubHosted 的工具才有）：设死，模型和工具自己都改不了。
    if (pub_hosted[0]) setenv("PUB_HOSTED_URL", pub_hosted, 1);
    // 清单里钉死的环境变量（只有规则里带 env 的工具才有）：同样设死。这些名字不会是上面那些启动器自己的
    // （env_name_forbidden 已经把它们筛掉了），所以盖不掉护栏、加载器、家目录、临时目录那些。
    for (int i = 0; i < env_count; i++) setenv(env_names[i], env_values[i], 1);
    // 读回来核对。护栏库和垫片设不上（身上带着别的东西拦住了改 LD_PRELOAD），就绝不能把工具跑起来。
    const char *checked = getenv("LD_PRELOAD");
    if (!checked || strcmp(checked, preload) != 0) {
        fprintf(stderr, "libzccli：护栏设不上（LD_PRELOAD 没有变成要求的值），不运行 %s——没有护栏的工具不能跑。\n", name);
        return 126;
    }
    checked = getenv("LD_LIBRARY_PATH");
    if (!checked || strcmp(checked, library_path) != 0) {
        fprintf(stderr, "libzccli：glibc 的库目录设不上（LD_LIBRARY_PATH 没有变成要求的值），不运行 %s。\n", name);
        return 126;
    }
    // 带了 locale 数据的工具：LOCPATH 设不上就不运行——带着 ASCII 的 locale 跑，中文文件名会悄悄坏掉，不如不跑。
    if (locale_dir[0]) {
        checked = getenv("LOCPATH");
        if (!checked || strcmp(checked, locale_dir) != 0) {
            fprintf(stderr, "libzccli：工具的 locale 数据目录设不上（LOCPATH 没有变成要求的值），不运行 %s。\n", name);
            return 126;
        }
    }
    // 清单里钉死了 pub 源的工具：设不上就不运行——不然工具会悄悄直连它自己的默认源（国内常常连不上），
    // 报出来的是「联网失败」，查不出是这里没设上。
    if (pub_hosted[0]) {
        checked = getenv("PUB_HOSTED_URL");
        if (!checked || strcmp(checked, pub_hosted) != 0) {
            fprintf(stderr, "libzccli：这个工具的 pub 源设不上（PUB_HOSTED_URL 没有变成要求的值），不运行 %s。\n", name);
            return 126;
        }
    }
    // 清单里钉死了环境变量的工具：设不上就不运行——R 这类程序少了 R_HOME 会去读 /usr/lib/R，报出来的是「找不到文件」。
    for (int i = 0; i < env_count; i++) {
        checked = getenv(env_names[i]);
        if (!checked || strcmp(checked, env_values[i]) != 0) {
            fprintf(stderr, "libzccli：这个工具的环境变量 %s 设不上（没有变成要求的值），不运行 %s。\n", env_names[i], name);
            return 126;
        }
    }

    // 加载器的参数：加载器 --library-path <库搜索路径> <程序> [参数…]。程序的 argv[0] 用它自己的路径。
    char **forwarded = calloc((size_t)argc + 4, sizeof(char *));
    if (!forwarded) {
        fprintf(stderr, "libzccli：内存不够\n");
        return 71;
    }
    forwarded[0] = loader;
    forwarded[1] = (char *)"--library-path";
    forwarded[2] = library_path;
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
