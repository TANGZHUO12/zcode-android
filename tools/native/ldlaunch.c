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
//                            （清单里写了 glibc 字段的工具从这里推 files/engine/glibc<编号>，见文件头 1.7.x）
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
//
// 1.7.x 加的目录级路径重定向：清单条目的可选字段 redirect（对象：系统路径前缀 -> 工具目录或家目录里的路径；
// {tool} / {home} 在 guard-rules.cjs 里展开）写成 cliPolicy.tools.<工具名>.redirect。这里逐对核目标：lstat 是目录、
// 不是软链，真实路径必须正好在本工具的 files/cli/<工具名>/ 或 files/cli-home/<工具名>/ 下面（tools / home 已经是
// is_app_dir 核对过的真实路径）；然后设 ZC_PATH_REDIRECT="<前缀>|<真实目标>;..."（最多 4 对，父进程给的本来就不带，
// 清单的 env 也写不了它），设完读回来核对。没写这个字段的工具完全不受影响；垫片（glibc-shim.c）据此把前缀匹配的打开
// 改到工具目录里的只读数据（按路径段比，不做子串匹配）。
//
// 1.7.x 加的多套 glibc（编号表在 cli-policy.h：表里每一套有自己的 engine/glibc<编号>/ 和同目录的 libld<编号>.so）：
// 清单条目的可选字段 glibc 经 guard-rules.cjs 写成 cliPolicy.tools.<工具名>.glibc，这里照 pubHosted 的方式读它：
//   - 没写：一切照旧——加载器 libld231.so，库路径第一段是核对过的 ZCODE_CLI_GLIBC。
//   - 表里的编号：加载器换成 <启动器目录>/libld<编号>.so；运行库目录把核对过的 ZCODE_CLI_GLIBC 真实路径的最后一段
//     换成 glibc<编号>，再自己核一遍：必须在 App 的 files/engine/ 下面、真实路径和推出来的一字不差、里面有
//     libc.so.6；加载器必须存在且可执行。库搜索路径 = <那一套的目录>:<工具的 lib>[:嵌套时父进程那串]，里面不许
//     出现 2.31 那个目录。各套完全隔离：不同目录、不同加载器（加载器只认自己那一套的库）。
//   - 别的值：不运行（126），stderr 说清「规则里的 glibc 版本不认识」。
// 缺目录、缺 libc.so.6、缺加载器或加载器不能执行：都不运行（126），绝不退回去用 2.31——宁可不起，不能用错。
// rseq：2.35 起 glibc 启动时会注册 rseq，安卓的系统调用白名单也拦它，而且这一步在 LD_PRELOAD 的垫片装上之前
// （垫片救不了）。这些套的加载器都认 glibc.pthread.rseq=0 这个 tunable，所以给用了表里套的工具由这里设
// GLIBC_TUNABLES=glibc.pthread.rseq=0（它是启动器拥有的变量：白名单里本来就没有它，父进程给的不带；清单的 env
// 里也写不了它），设完读回来核对。真机验证完再决定这段去留（或者改用 tools/fetch-glibc-sets.py 里的二进制补丁）。
//
// 1.7.2 加的「跟设备的时区走」（清单条目的可选字段 systemTimezone，经 guard-rules.cjs 写成 cliPolicy.tools.<工具名>.systemTimezone）：
//   安卓 App 进程的环境里没有 TZ，也没有 /usr/share/zoneinfo，所以外置工具里的本地时间一直是 UTC（R 带时区名的换算还是错的）。
//   声明了这个字段的工具，启动时读安卓的系统时区（persist.sys.timezone，每次启动都现读，改了系统时区不用重启引擎），设
//   TZ=<时区名>，再把引擎目录里共用的时区库交给它：TZDIR=<引擎目录>/zoneinfo（glibc 认）、PYTHONTZPATH=<同一个目录>
//   （Python 的 zoneinfo 认）。时区库那个目录靠窄权限放行（cliPolicy.zoneinfoDir 进这一个工具的只读名单）。
//   时区名只认字母数字下划线加减斜杠（没有空段、没有 ..），库里必须真有这个时区的文件，三样设完都读回核对，设不上不运行（126）；
//   读不到系统时区、或者引擎没带时区库：三样都不设，工具照旧按 UTC 跑（和以前一样）。
//   **没声明这个字段的工具三样都不设**，环境、只读名单、规则文件对它们一个字节不变；要不要给老的 R / Python / Octave 开，由用户定。
//
// 1.7.4 加的「借别的工具当运行时」（清单条目的可选字段 runtime，经 guard-rules.cjs 写成 cliPolicy.tools.<工具名>.runtime）：
//   有的工具自己不带可执行文件，借另一个工具的程序跑（SQLLine（外置）只有几个 jar，靠外置 JDK 的 bin/java 启动）。
//   以前工具名取程序所在的 files/cli/<那一支>/，程序在别的工具目录里一律不运行；现在：
//   - 工具名一律取 ZCODE_CLI_HOME 的末段（以前成功的启动里它本来就必须和那一支相等）；
//   - 程序所在的那一支和工具名对不上时，只有规则文件里写明「这个工具借那一支当运行时」（runtime）才认，别的情况照旧不运行、
//     提示也和以前一样（趁还没建家目录先判，不留空目录）；
//   - 按解析好的规则再核一遍：runtime 只能是别的工具的名字；自己的工具目录 files/cli/<工具名>/ 必须在（装了才有东西可跑）；
//     运行时工具被停用（files/cli/.disabled/<它>）也不运行——它自己都跑不了，借它的更不该跑；
//   - 自己目录下没有 lib / locale 时，用运行时工具的（JVM 的运行库、C.UTF-8 的 locale 数据都在外置 JDK 的目录里）；
//     运行时工具的整个目录在护栏的只读名单里（cli-policy.h），所以库搜索路径不另外开口子；
//   - 家目录、停用标记、内存预留、glibc 的选择、环境、护栏都按这个工具自己的规则来，和运行时工具无关：它只是「借用程序」，
//     身份、权限、可写范围都还是它自己的（窄权限见 cli-policy.h 的 zc_cli_narrow_plan）。没写 runtime 的工具一个字节不变。
//
// 1.7.4 加的「本地用户信息」（清单条目的可选字段 passwd，经 guard-rules.cjs 写成 cliPolicy.tools.<工具名>.passwd）：
//   安卓没有 /etc/passwd，ssh 一启动就 getpwuid(getuid())，拿不到用户直接 exit(255)（OpenSSH 10.0 ssh.c:716-720）。
//   声明了 passwd: true 的工具，启动器设 ZC_PASSWD=<用户名>:<家>:<shell>（用户名固定 zcode，家就是 ZCODE_CLI_HOME，
//   shell 写 /system/bin/sh），设完读回来核对，设不上不运行（126）。垫片（glibc-shim.c 的 5）据此如实回答
//   getpwuid / getpwnam：pw_uid / pw_gid 用调用者的 getuid() / getgid()，~ 展开走 pw_dir。父进程给的 ZC_PASSWD 不在
//   白名单里，本来就不带。没声明这个字段的工具完全不受影响，规则文件和环境一个字节不变。
//
// 1.7.4 改的一件事：嵌套启动不再看继承来的 ZCODE_CLI_TOOL（环境变量，模型能改：`ZCODE_CLI_TOOL=x 工具` 或先 export，
// 就能让内存预算按 256 MB 预留通过，还能把 passthrough 前缀注入平时被白名单丢掉的变量），改成看内核记的父进程事实：
// 父进程（getppid()）的 /proc/<ppid>/exe 是本安装库目录里的 glibc 加载器（libld231.so / libld<编号>.so）、启动器自己
// （libzccli.so），或者这个 App 的 files/cli/<工具名>/ 下面的程序，才算嵌套；父进程是 bash / sh / node / 引擎 / 别的 App /
// 终端，都不算。读不到 /proc/<ppid>/exe（判定失败）按不嵌套处理（更严：按整个工具的预留算，不透传）。启动器自己最后设的
// ZCODE_CLI_TOOL=<工具名>（main 里 setenv 的那一份，给工具子进程和护栏认这一支）照旧，不参与判定。

#define _GNU_SOURCE
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#ifdef __BIONIC__
#include <sys/system_properties.h>
#endif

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
 *   ZCODE_P26_APP_DIR / ZCODE_ENGINE_DIR / ZCODE_NATIVE_DIR / ZCODE_PROJECT_DIR /
 *   ZCODE_PROTOC / ZCODE_PROTOC_INCLUDE：
 *     启动器自己、shell 函数、项目目录和 protoc 认路用的（逐项白名单，不再按 ZCODE_ 前缀整族放行；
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
        "ZCODE_PROTOC=", "ZCODE_PROTOC_INCLUDE=",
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

/* ── 借别的工具当运行时（1.7.4，见文件头）────────────────────────────────── */

/**
 * 规则里这个工具的 runtime：借来当运行时的另一个工具的名字。没写返回 0；写了但不是规矩的工具名返回 -1
 * （调用方按「规则不对，不运行」处理）。[out] 放不下也算 -1。
 */
static int runtime_field(const char *tool_open, const char *tool_close, char *out, size_t capacity) {
    out[0] = 0;
    const char *value = zc_json_key(tool_open, tool_close, "runtime");
    if (!value) return 0;
    if (!zc_json_string(value, tool_close, out, capacity) || !plain_name(out)) {
        out[0] = 0;
        return -1;
    }
    return 1;
}

/** 从规则文件里读「[tool] 借谁当运行时」（main 里早一步的核对用）：读不到文件、文件里没有这个工具返回 -2；其它同 runtime_field。 */
static int runtime_of_tool(const char *rules, const char *tool, char *out, size_t capacity) {
    out[0] = 0;
    char *text = read_whole_file(rules);
    if (!text) return -2;
    const char *open = NULL, *close = NULL;
    int state = zc_cli_policy_tool(text, tool, &open, &close) ? runtime_field(open, close, out, capacity) : -2;
    free(text);
    return state;
}

/**
 * 程序算不算这个工具自己的：在自己的目录 files/cli/<工具名>/ 下面；或者规则里写了 runtime、在 files/cli/<runtime>/ 下面；
 * 或者根本不在工具目录里（「当前工作区里编出来的程序」，在不在工作区由 program_place 判）。在别的工具的目录里就不算。
 * [runtime] 没有时是空串。
 */
static int program_owned(const char *program, const char *tools, const char *name, const char *runtime) {
    if (!under_dir(program, tools)) return 1;
    char own[PATH_MAX], borrowed[PATH_MAX];
    if (snprintf(own, sizeof own, "%s/%s", tools, name) < (int)sizeof own && under_dir(program, own)) return 1;
    return runtime[0] && snprintf(borrowed, sizeof borrowed, "%s/%s", tools, runtime) < (int)sizeof borrowed && under_dir(program, borrowed);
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
        // 1.7.5：这些由 depsEnv 白名单通过启动器设死，清单静态 env 不许再写。
        "R_LIBS_USER", "PUB_CACHE", "NUGET_PACKAGES", "NUGET_HTTP_CACHE_PATH", "COMPOSER_CACHE_DIR",
        "GRADLE_USER_HOME", "MAVEN_OPTS", "ANDROID_USER_HOME",
        "TEXMFROOT", "TEXMFDIST", "TEXMF", "TEXMFVAR", "TEXFORMATS", "TEXMFCNF", "FONTCONFIG_FILE",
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

/* ── 1.7.5：项目级依赖环境变量（depsEnv） ───────────────────────────────── */

#define DEPS_ENV_MAX 8
#define DEPS_NAME_CAP 64
#define DEPS_VALUE_CAP 512
#define DEPS_VALUE_MAX 511

static int same_or_under(const char *path, const char *root);

/** depsEnv 的变量名白名单（独立于 env_name_forbidden；LaTeX 的七个先留名）。 */
static int deps_env_name_allowed(const char *name, size_t length) {
    static const char *const allowed[] = {
        "R_LIBS_USER", "PUB_CACHE", "NUGET_PACKAGES", "NUGET_HTTP_CACHE_PATH", "COMPOSER_CACHE_DIR",
        "GRADLE_USER_HOME", "MAVEN_OPTS", "ANDROID_USER_HOME",
        "TEXMFROOT", "TEXMFDIST", "TEXMF", "TEXMFVAR", "TEXFORMATS", "TEXMFCNF", "FONTCONFIG_FILE",
    };
    for (size_t i = 0; i < sizeof allowed / sizeof allowed[0]; i++) {
        if (strlen(allowed[i]) == length && strncmp(name, allowed[i], length) == 0) return 1;
    }
    return 0;
}

/** depsEnv 里值是文件（不是目录）的变量：目前只有 FONTCONFIG_FILE。 */
static int deps_env_is_file_var(const char *name) {
    return strcmp(name, "FONTCONFIG_FILE") == 0;
}

static int deps_segment_ok(const char *text, size_t length) {
    if (length == 0) return 0;
    if (length == 1 && text[0] == '.') return 0;
    if (length == 2 && text[0] == '.' && text[1] == '.') return 0;
    for (size_t i = 0; i < length; i++) {
        unsigned char c = (unsigned char)text[i];
        int ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-';
        if (!ok) return 0;
    }
    return 1;
}

/** 值模板：恰好一个 {deps}；除 MAVEN_OPTS 的固定前缀外只能是 {deps} 或 {deps}/干净相对路径。 */
static int deps_value_ok(const char *name, const char *value, char *why, size_t why_capacity) {
    if (!value || !value[0]) {
        snprintf(why, why_capacity, "depsEnv 的值不能是空的");
        return 0;
    }
    if (strlen(value) > DEPS_VALUE_MAX) {
        snprintf(why, why_capacity, "depsEnv 的值太长（上限 %d 字节）", DEPS_VALUE_MAX);
        return 0;
    }
    int found = 0;
    for (const char *scan = value; *scan;) {
        if (strncmp(scan, "{deps}", 6) == 0) {
            found++;
            scan += 6;
            continue;
        }
        unsigned char c = (unsigned char)*scan++;
        if (c < 0x20 || c == 0x7f) {
            snprintf(why, why_capacity, "depsEnv 的值里有控制字符");
            return 0;
        }
        if (c == '{' || c == '}') {
            snprintf(why, why_capacity, "depsEnv 的值里除 {deps} 外不能有别的花括号");
            return 0;
        }
    }
    if (found != 1) {
        snprintf(why, why_capacity, "depsEnv 的值必须恰好含一个 {deps}");
        return 0;
    }
    const char *path = value;
    if (strcmp(name, "MAVEN_OPTS") == 0) {
        const char *prefix = "-Dmaven.repo.local=";
        size_t length = strlen(prefix);
        if (strncmp(value, prefix, length) != 0) {
            snprintf(why, why_capacity, "MAVEN_OPTS 只允许 -Dmaven.repo.local={deps}[/...]");
            return 0;
        }
        path += length;
    }
    if (strncmp(path, "{deps}", 6) != 0) {
        snprintf(why, why_capacity, "depsEnv 的值必须以 {deps} 开头（MAVEN_OPTS 前缀除外）");
        return 0;
    }
    const char *suffix = path + 6;
    if (*suffix == 0) {
        if (deps_env_is_file_var(name)) {
            snprintf(why, why_capacity, "文件型 depsEnv 的值必须指向 {deps} 下面的文件");
            return 0;
        }
        return 1;
    }
    if (*suffix != '/') {
        snprintf(why, why_capacity, "depsEnv 的 {deps} 后面要么没有内容，要么以 / 开头");
        return 0;
    }
    const char *segment = suffix + 1;
    if (!*segment) {
        snprintf(why, why_capacity, "depsEnv 的 {deps} 后面不能是空段");
        return 0;
    }
    for (;;) {
        const char *end = segment;
        while (*end && *end != '/') end++;
        if (!deps_segment_ok(segment, (size_t)(end - segment))) {
            snprintf(why, why_capacity, "depsEnv 的相对路径段不合规矩（不允许 . / .. / 空段或特殊字符）");
            return 0;
        }
        if (*end == 0) return 1;
        segment = end + 1;
        if (!*segment) {
            snprintf(why, why_capacity, "depsEnv 的 {deps} 后面不能以 / 结尾");
            return 0;
        }
    }
}

static int parse_deps_env_object(const char *open, const char *close,
                                 char names[][DEPS_NAME_CAP], char values[][DEPS_VALUE_CAP],
                                 int capacity, char *why, size_t why_capacity) {
    int count = 0;
    const char *cursor = open;
    for (;;) {
        cursor = zc_json_skip_space(cursor, close);
        if (cursor >= close || *cursor == '}') return count;
        if (*cursor == ',') {
            cursor++;
            continue;
        }
        if (*cursor != '"') {
            snprintf(why, why_capacity, "depsEnv 不是「名字:值」的样子");
            return -1;
        }
        const char *name_start = cursor + 1;
        const char *name_end = memchr(name_start, '"', (size_t)(close - name_start));
        if (!name_end) {
            snprintf(why, why_capacity, "depsEnv 的名字没有收尾");
            return -1;
        }
        size_t name_length = (size_t)(name_end - name_start);
        if (!deps_env_name_allowed(name_start, name_length)) {
            snprintf(why, why_capacity, "depsEnv 里的变量名不在白名单里");
            return -1;
        }
        for (int i = 0; i < count; i++) {
            if (strlen(names[i]) == name_length && strncmp(names[i], name_start, name_length) == 0) {
                snprintf(why, why_capacity, "depsEnv 的变量名重复了");
                return -1;
            }
        }
        if (count >= capacity) {
            snprintf(why, why_capacity, "depsEnv 超过 %d 条", capacity);
            return -1;
        }
        cursor = zc_json_skip_space(name_end + 1, close);
        if (cursor >= close || *cursor != ':') {
            snprintf(why, why_capacity, "depsEnv 的名字后面不是冒号");
            return -1;
        }
        cursor = zc_json_skip_space(cursor + 1, close);
        if (cursor >= close || *cursor != '"') {
            snprintf(why, why_capacity, "depsEnv 的值必须是字符串");
            return -1;
        }
        char value[DEPS_VALUE_CAP];
        if (!zc_json_string(cursor, close, value, sizeof value)) {
            snprintf(why, why_capacity, "depsEnv 的值解不出来（太长或没收尾）");
            return -1;
        }
        char name[DEPS_NAME_CAP];
        if (name_length >= sizeof name) {
            snprintf(why, why_capacity, "depsEnv 的变量名太长");
            return -1;
        }
        memcpy(name, name_start, name_length);
        name[name_length] = 0;
        if (!deps_value_ok(name, value, why, why_capacity)) return -1;
        const char *scan = cursor + 1;
        while (scan < close && *scan != '"') {
            if (*scan == '\\' && scan + 1 < close) scan++;
            scan++;
        }
        if (scan >= close) {
            snprintf(why, why_capacity, "depsEnv 的值没有收尾");
            return -1;
        }
        memcpy(names[count], name, name_length + 1);
        memcpy(values[count], value, strlen(value) + 1);
        count++;
        cursor = scan + 1;
    }
}

static int expand_deps_env_value(const char *name, const char *template, const char *deps,
                                 char *out, size_t capacity, char *why, size_t why_capacity) {
    if (!deps || deps[0] != '/') {
        snprintf(why, why_capacity, "项目依赖目录必须是绝对路径");
        return 0;
    }
    if (!deps_value_ok(name, template, why, why_capacity)) return 0;
    const char *path = template;
    size_t prefix_length = 0;
    if (strcmp(name, "MAVEN_OPTS") == 0) {
        const char *prefix = "-Dmaven.repo.local=";
        prefix_length = strlen(prefix);
        path += prefix_length;
    }
    const char *suffix = path + 6; /* after {deps} */
    int written = snprintf(out, capacity, "%.*s%s%s", (int)prefix_length, template, deps, suffix);
    if (written < 0 || (size_t)written >= capacity) {
        snprintf(why, why_capacity, "depsEnv 展开后太长");
        return 0;
    }
    if (strlen(out) > DEPS_VALUE_MAX) {
        snprintf(why, why_capacity, "depsEnv 展开后超过 %d 字节", DEPS_VALUE_MAX);
        return 0;
    }
    const char *expanded_path = out + prefix_length;
    if (strncmp(expanded_path, deps, strlen(deps)) != 0
        || (expanded_path[strlen(deps)] != 0 && expanded_path[strlen(deps)] != '/')) {
        snprintf(why, why_capacity, "depsEnv 展开后不在项目依赖目录下面");
        return 0;
    }
    for (const char *scan = expanded_path; *scan; scan++) {
        if ((unsigned char)*scan < 0x20 || (unsigned char)*scan == 0x7f) {
            snprintf(why, why_capacity, "depsEnv 展开后有控制字符");
            return 0;
        }
        if (*scan == '{' || *scan == '}') {
            snprintf(why, why_capacity, "depsEnv 展开后还剩花括号");
            return 0;
        }
    }
    return 1;
}

/** 建好 deps 根目录和 [suffix]（如 /packages、/gradle-home）的每一级；逐级拒软链/非目录，且 realpath 必须在项目缓存下面。 */
static int ensure_deps_directory(const char *deps, const char *project_cache, const char *suffix,
                                 char *why, size_t why_capacity) {
    if (!deps || deps[0] != '/' || !project_cache || project_cache[0] != '/') {
        snprintf(why, why_capacity, "项目依赖目录必须是绝对路径");
        return 0;
    }
    char cache_real[PATH_MAX];
    if (!realpath(project_cache, cache_real)) {
        snprintf(why, why_capacity, "项目缓存目录解析不出真实路径");
        return 0;
    }
    struct stat info;
    if (lstat(deps, &info) == 0) {
        if (S_ISLNK(info.st_mode)) {
            snprintf(why, why_capacity, "依赖目录是软链，不认");
            return 0;
        }
        if (!S_ISDIR(info.st_mode)) {
            snprintf(why, why_capacity, "依赖目录不是目录");
            return 0;
        }
    } else if (errno == ENOENT) {
        if (mkdir(deps, 0700) != 0) {
            snprintf(why, why_capacity, "建不出依赖目录（%s）", strerror(errno));
            return 0;
        }
    } else {
        snprintf(why, why_capacity, "看不到依赖目录（%s）", strerror(errno));
        return 0;
    }
    char deps_real[PATH_MAX];
    if (!realpath(deps, deps_real)) {
        snprintf(why, why_capacity, "依赖目录解析不出真实路径");
        return 0;
    }
    if (!same_or_under(deps_real, cache_real)) {
        snprintf(why, why_capacity, "依赖目录不在项目缓存目录下面");
        return 0;
    }
    if (!suffix || !suffix[0]) return 1;
    if (suffix[0] != '/') {
        snprintf(why, why_capacity, "依赖子目录必须从 / 开始");
        return 0;
    }
    const char *segment = suffix + 1;
    if (!*segment) {
        snprintf(why, why_capacity, "依赖子目录不能为空");
        return 0;
    }
    char current[PATH_MAX];
    if (snprintf(current, sizeof current, "%s", deps_real) >= (int)sizeof current) {
        snprintf(why, why_capacity, "依赖目录路径太长");
        return 0;
    }
    for (;;) {
        const char *end = segment;
        while (*end && *end != '/') end++;
        if (!deps_segment_ok(segment, (size_t)(end - segment))) {
            snprintf(why, why_capacity, "依赖子目录里有不合规矩的路径段");
            return 0;
        }
        char next[PATH_MAX];
        int written = snprintf(next, sizeof next, "%s/%.*s", current, (int)(end - segment), segment);
        if (written < 0 || (size_t)written >= sizeof next) {
            snprintf(why, why_capacity, "依赖子目录路径太长");
            return 0;
        }
        if (lstat(next, &info) == 0) {
            if (S_ISLNK(info.st_mode)) {
                snprintf(why, why_capacity, "依赖子目录是软链，不认");
                return 0;
            }
            if (!S_ISDIR(info.st_mode)) {
                snprintf(why, why_capacity, "依赖子目录不是目录");
                return 0;
            }
        } else if (errno == ENOENT) {
            if (mkdir(next, 0700) != 0) {
                snprintf(why, why_capacity, "建不出依赖子目录（%s）", strerror(errno));
                return 0;
            }
        } else {
            snprintf(why, why_capacity, "看不到依赖子目录（%s）", strerror(errno));
            return 0;
        }
        char next_real[PATH_MAX];
        if (!realpath(next, next_real) || !same_or_under(next_real, cache_real)) {
            snprintf(why, why_capacity, "依赖子目录不在项目缓存目录下面");
            return 0;
        }
        snprintf(current, sizeof current, "%s", next_real);
        if (*end == 0) return 1;
        segment = end + 1;
        if (!*segment) {
            snprintf(why, why_capacity, "依赖子目录不能以 / 结尾");
            return 0;
        }
    }
}

/**
 * 文件型 depsEnv（目前是 FONTCONFIG_FILE）：只把父目录逐级建好（0700、拒软链/非目录），
 * 最后一段是文件，不创建；已经存在时必须是普通文件（目录、软链都拒绝）。
 */
static int ensure_deps_file_path(const char *deps, const char *project_cache, const char *suffix,
                                 char *why, size_t why_capacity) {
    if (!suffix || suffix[0] != '/') {
        snprintf(why, why_capacity, "文件型依赖路径必须从 / 开始");
        return 0;
    }
    size_t suffix_length = strlen(suffix);
    if (suffix_length == 1 || suffix[suffix_length - 1] == '/') {
        snprintf(why, why_capacity, "文件型依赖路径不能是空路径或以 / 结尾");
        return 0;
    }
    const char *leaf = strrchr(suffix, '/');
    if (!leaf || !leaf[1]) {
        snprintf(why, why_capacity, "文件型依赖路径缺文件名");
        return 0;
    }
    size_t parent_length = (size_t)(leaf - suffix);
    if (parent_length >= PATH_MAX) {
        snprintf(why, why_capacity, "文件型依赖路径太长");
        return 0;
    }
    if (!deps_segment_ok(leaf + 1, strlen(leaf + 1))) {
        snprintf(why, why_capacity, "文件型依赖路径的文件名不合规矩");
        return 0;
    }
    char parent_suffix[PATH_MAX];
    memcpy(parent_suffix, suffix, parent_length);
    parent_suffix[parent_length] = 0;
    if (!ensure_deps_directory(deps, project_cache, parent_suffix, why, why_capacity)) return 0;
    char parent_path[PATH_MAX], parent_real[PATH_MAX], leaf_path[PATH_MAX];
    int written = snprintf(parent_path, sizeof parent_path, "%s%s", deps, parent_suffix);
    if (written < 0 || (size_t)written >= sizeof parent_path || !realpath(parent_path, parent_real)) {
        snprintf(why, why_capacity, "文件型依赖路径的父目录解析不出真实路径");
        return 0;
    }
    written = snprintf(leaf_path, sizeof leaf_path, "%s/%s", parent_real, leaf + 1);
    if (written < 0 || (size_t)written >= sizeof leaf_path) {
        snprintf(why, why_capacity, "文件型依赖路径太长");
        return 0;
    }
    struct stat info;
    if (lstat(leaf_path, &info) == 0) {
        if (S_ISLNK(info.st_mode)) {
            snprintf(why, why_capacity, "文件型依赖路径是软链，不认");
            return 0;
        }
        if (!S_ISREG(info.st_mode)) {
            snprintf(why, why_capacity, "文件型依赖路径已存在但不是普通文件");
            return 0;
        }
        return 1;
    }
    if (errno == ENOENT) return 1;
    snprintf(why, why_capacity, "看不到文件型依赖路径（%s）", strerror(errno));
    return 0;
}

/** xdgDeps 的三个项目级目录：config / data / cache（工具家只留 tmp；不再把 XDG_CONFIG_HOME 留家）。 */
static int build_xdg_deps_paths(const char *deps, char *config, size_t config_capacity,
                                char *data, size_t data_capacity, char *cache, size_t cache_capacity,
                                char *why, size_t why_capacity) {
    if (!deps || deps[0] != '/') {
        snprintf(why, why_capacity, "项目依赖目录必须是绝对路径");
        return 0;
    }
    if (snprintf(config, config_capacity, "%s/config", deps) >= (int)config_capacity
        || snprintf(data, data_capacity, "%s/data", deps) >= (int)data_capacity
        || snprintf(cache, cache_capacity, "%s/cache", deps) >= (int)cache_capacity) {
        snprintf(why, why_capacity, "XDG 项目依赖目录路径太长");
        return 0;
    }
    return 1;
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

/* ── 目录级路径重定向（redirect 字段，见文件头 1.7.x） ───────────────────────── */

#define ZC_PATH_REDIRECT_MAX 4

/** 重定向前缀：以 / 开头、不以 / 结尾、非空，不含控制字符和分隔符（| ; 用来拼 ZC_PATH_REDIRECT）。 */
static int redirect_prefix_ok(const char *key) {
    if (!key || !key[0] || key[0] != '/') return 0;
    size_t length = strlen(key);
    if (length < 2 || key[length - 1] == '/') return 0;
    for (const char *scan = key; *scan; scan++) {
        unsigned char byte = (unsigned char)*scan;
        if (byte < 0x20 || byte == 0x7f || byte == '|' || byte == ';') return 0;
    }
    return 1;
}

/** 目标路径写法：非空、以 / 开头、不含控制字符和分隔符。 */
static int redirect_target_text_ok(const char *value) {
    if (!value || !value[0] || value[0] != '/') return 0;
    for (const char *scan = value; *scan; scan++) {
        unsigned char byte = (unsigned char)*scan;
        if (byte < 0x20 || byte == 0x7f || byte == '|' || byte == ';') return 0;
    }
    return 1;
}

/** [path] 是不是 [root] 本身或者在 [root] 下面（两边都是真实路径；按路径段比）。 */
static int same_or_under(const char *path, const char *root) {
    size_t length = root ? strlen(root) : 0;
    if (!path || length == 0) return 0;
    return strncmp(path, root, length) == 0 && (path[length] == 0 || path[length] == '/');
}

/**
 * 重定向目标要是一个真实的目录（lstat 看到的不是软链），解析后的真实路径必须在本工具的
 * files/cli/<工具名>/ 或 files/cli-home/<工具名>/ 下面。[tool_root] / [home_root] 是 main 里
 * is_app_dir 核对过的真实路径（测试里传普通临时目录，电脑上也能测）。
 */
static int redirect_target_real(const char *given, const char *tool_root, const char *home_root, char *real, size_t capacity) {
    if (!redirect_target_text_ok(given)) return 0;
    struct stat info;
    if (lstat(given, &info) != 0 || !S_ISDIR(info.st_mode)) return 0;
    char resolved[PATH_MAX];
    if (!realpath(given, resolved) || !redirect_target_text_ok(resolved)) return 0;
    if (!same_or_under(resolved, tool_root) && !same_or_under(resolved, home_root)) return 0;
    if (strlen(resolved) + 1 > capacity) return 0;
    snprintf(real, capacity, "%s", resolved);
    return 1;
}

/**
 * 解析规则里这个工具的 redirect 对象（"前缀": "目标"）。最多 ZC_PATH_REDIRECT_MAX 对；
 * 返回对数，格式不对或超过上限返回 -1。键/值按 zc_json_string 的规矩解码（只认 \" \\ \n \t）。
 */
static int parse_redirect_object(const char *open, const char *close, char keys[][PATH_MAX], char values[][PATH_MAX], int capacity) {
    int count = 0;
    const char *cursor = open;
    for (;;) {
        cursor = zc_json_skip_space(cursor, close);
        if (cursor >= close || *cursor == '}') return count;
        if (*cursor == ',') { cursor++; continue; }
        if (*cursor != '"' || count >= capacity) return -1;
        const char *key_start = cursor;
        const char *scan = cursor + 1;
        while (scan < close && *scan != '"') {
            if (*scan == '\\' && scan + 1 < close) scan++;
            scan++;
        }
        if (scan >= close) return -1;
        if (!zc_json_string(key_start, close, keys[count], PATH_MAX)) return -1;
        cursor = zc_json_skip_space(scan + 1, close);
        if (cursor >= close || *cursor != ':') return -1;
        cursor = zc_json_skip_space(cursor + 1, close);
        if (cursor >= close || *cursor != '"') return -1;
        const char *value_start = cursor;
        scan = cursor + 1;
        while (scan < close && *scan != '"') {
            if (*scan == '\\' && scan + 1 < close) scan++;
            scan++;
        }
        if (scan >= close) return -1;
        if (!zc_json_string(value_start, close, values[count], PATH_MAX)) return -1;
        cursor = scan + 1;
        count++;
    }
}

/**
 * 把规则里这个工具的 redirect 字段变成 ZC_PATH_REDIRECT 的值：
 *   返回 0：没写这个字段（或者空对象）——不设变量；
 *   返回 1：写好了，[out] 是 "<前缀>|<真实目标>;..."（最多 4 对）；
 *   返回 -1：格式不对、超过 4 对、目标不是工具目录/家下面的真实目录、或者放不下，原因在 [why]。
 * 目标核不过一律不运行（调用方返回 126），绝不带着半套重定向跑。
 */
static int build_redirect_env(const char *tool_open, const char *tool_close,
                              const char *tool_root, const char *home_root,
                              char *out, size_t capacity, const char **why) {
    *why = "";
    if (out && capacity) out[0] = 0;
    const char *value = zc_json_key(tool_open, tool_close, "redirect");
    if (!value) return 0;
    const char *open = NULL, *close = NULL;
    if (!zc_json_object(value, tool_close, &open, &close)) {
        *why = "redirect 不是对象";
        return -1;
    }
    static char keys[ZC_PATH_REDIRECT_MAX][PATH_MAX];
    static char values[ZC_PATH_REDIRECT_MAX][PATH_MAX];
    int count = parse_redirect_object(open, close, keys, values, ZC_PATH_REDIRECT_MAX);
    if (count < 0) {
        *why = "redirect 格式不对、或者超过 4 对";
        return -1;
    }
    if (count == 0) return 0;
    size_t used = 0;
    for (int i = 0; i < count; i++) {
        if (!redirect_prefix_ok(keys[i])) {
            *why = "redirect 的前缀不合规矩（要以 / 开头、不以 / 结尾）";
            return -1;
        }
        char real[PATH_MAX];
        if (!redirect_target_real(values[i], tool_root, home_root, real, sizeof real)) {
            *why = "redirect 的目标不是工具目录或家下面的真实目录（不能是软链）";
            return -1;
        }
        int written = snprintf(out + used, capacity - used, "%s%s|%s", i ? ";" : "", keys[i], real);
        if (written < 0 || (size_t)written >= capacity - used) {
            *why = "redirect 拼出来太长";
            return -1;
        }
        used += (size_t)written;
    }
    return 1;
}

/** 规则文件里这个工具的 glibc 字段（可选，见文件头 1.7.x）：没写返回 0；写了字符串放进 [out] 返回 1；写了但不是字符串返回 -1（[out] 清空）。 */
static int glibc_field(const char *tool_open, const char *tool_close, char *out, size_t capacity) {
    const char *value = zc_json_key(tool_open, tool_close, "glibc");
    if (!value) return 0;
    if (!zc_json_string(value, tool_close, out, capacity)) {
        out[0] = 0;
        return -1;
    }
    return 1;
}

/** 规则文件里这个工具的 selfExe 字段（可选，1.7.2）：没写、或者是 false 返回 0；是 true 返回 1；写了别的值返回 -1。 */
static int self_exe_field(const char *tool_open, const char *tool_close) {
    const char *value = zc_json_key(tool_open, tool_close, "selfExe");
    if (!value) return 0;
    const char *cursor = value;
    while (*cursor == ' ' || *cursor == '\t' || *cursor == '\n' || *cursor == '\r') cursor++;
    if (strncmp(cursor, "true", 4) == 0) return 1;
    if (strncmp(cursor, "false", 5) == 0) return 0;
    return -1;
}

/* ── 系统时区（systemTimezone 字段，见文件头 1.7.2） ───────────────────────── */

/** 规则文件里这个工具的 passwd 字段（可选，1.7.4）：没写或 false 返回 0；true 返回 1；写了别的值返回 -1。 */
static int passwd_field(const char *tool_open, const char *tool_close) {
    const char *value = zc_json_key(tool_open, tool_close, "passwd");
    if (!value) return 0;
    while (*value == ' ' || *value == '\t' || *value == '\n' || *value == '\r') value++;
    if (strncmp(value, "true", 4) == 0) return 1;
    if (strncmp(value, "false", 5) == 0) return 0;
    return -1;
}

/** 规则里这个工具的 systemTimezone 字段（可选）：没写或 false 返回 0；true 返回 1；写了别的值返回 -1。 */
static int system_timezone_field(const char *tool_open, const char *tool_close) {
    const char *value = zc_json_key(tool_open, tool_close, "systemTimezone");
    if (!value) return 0;
    while (*value == ' ' || *value == '\t' || *value == '\n' || *value == '\r') value++;
    if (strncmp(value, "true", 4) == 0) return 1;
    if (strncmp(value, "false", 5) == 0) return 0;
    return -1;
}

/** 规则里这个工具的 xdgDeps 字段（可选，1.7.5）：没写或 false 返回 0；true 返回 1；写了别的值返回 -1。 */
static int xdg_deps_field(const char *tool_open, const char *tool_close) {
    const char *value = zc_json_key(tool_open, tool_close, "xdgDeps");
    if (!value) return 0;
    while (*value == ' ' || *value == '\t' || *value == '\n' || *value == '\r') value++;
    if (strncmp(value, "true", 4) == 0) return 1;
    if (strncmp(value, "false", 5) == 0) return 0;
    return -1;
}

/**
 * 清单里声明了 passwd 的工具要设的 ZC_PASSWD（1.7.4）：<用户名>:<家>:<shell>。
 * 用户名固定 zcode（本地用户信息只决定 ssh 的默认远端用户名和 ~ 展开；远端用户名由 -l / user@host 给），
 * 家就是启动器核对过的 ZCODE_CLI_HOME（真实路径），shell 写 /system/bin/sh。家路径里有冒号 / 换行就返回 0（不运行）。
 */
static int build_passwd_env(const char *home, char *out, size_t capacity) {
    if (!home || !home[0] || !out || capacity == 0) return 0;
    if (strchr(home, ':') || strchr(home, '\n') || strchr(home, '\r')) return 0;
    int written = snprintf(out, capacity, "zcode:%s:/system/bin/sh", home);
    return written > 0 && (size_t)written < capacity;
}

/** 设备当前的时区名（安卓的 persist.sys.timezone，形如 Asia/Shanghai）：拿到了返回 1；读不到返回 0，调用方就什么都不设。 */
static int device_timezone(char *out, size_t capacity) {
#ifdef __BIONIC__
    char value[PROP_VALUE_MAX] = "";
    int length = __system_property_get("persist.sys.timezone", value);
    if (length <= 0 || (size_t)length >= capacity) return 0;
    snprintf(out, capacity, "%s", value);
    return 1;
#else
    // 不是安卓（在电脑上把这份文件编成测试小程序时）：从环境变量读，方便测试；安卓上编译不到这一支。
    const char *value = getenv("ZC_TEST_TIMEZONE");
    if (!value || !value[0] || strlen(value) >= capacity) return 0;
    snprintf(out, capacity, "%s", value);
    return 1;
#endif
}

/**
 * 时区名合不合规矩：1–63 个字符，只有字母、数字、下划线、加减号和斜杠；不以斜杠开头结尾、没有空段、没有「.」「..」段。
 * 它会拼成 <时区库目录>/<时区名> 去开文件，所以不许有办法走出那个目录。
 */
static int timezone_name_ok(const char *name) {
    size_t length = name ? strlen(name) : 0;
    if (length == 0 || length > 63 || name[0] == '/' || name[length - 1] == '/') return 0;
    const char *segment = name;
    for (size_t i = 0; i <= length; i++) {
        char current = name[i];
        if (current == '/' || current == '\0') {
            size_t size = (size_t)(name + i - segment);
            if (size == 0 || (size == 1 && segment[0] == '.') || (size == 2 && segment[0] == '.' && segment[1] == '.')) return 0;
            segment = name + i + 1;
        } else if (!((current >= 'A' && current <= 'Z') || (current >= 'a' && current <= 'z') || (current >= '0' && current <= '9')
                     || current == '_' || current == '+' || current == '-')) {
            return 0;
        }
    }
    return 1;
}

/**
 * 给声明了 systemTimezone 的工具算出要设的时区名（见文件头 1.7.2）。[zoneinfo_dir] 是引擎目录里共用的时区库
 * （<引擎目录>/zoneinfo，main 里已经按 App 目录核过）：这里再看它是不是真实目录（不是软链）、里面有没有时区名对应的普通文件。
 * 返回 1 = 都算好了，[zone] 是时区名；0 = 读不到系统时区、或者时区库 / 那个时区不在，什么都不设（工具照旧按 UTC 跑）；
 * -1 = 时区名不合法（[why]），调用方不运行。
 */
static int build_timezone_env(const char *zoneinfo_dir, char *zone, size_t zone_capacity, const char **why) {
    *why = "";
    zone[0] = 0;
    if (!device_timezone(zone, zone_capacity)) return 0;
    if (!timezone_name_ok(zone)) {
        *why = "系统时区的名字不合规矩";
        zone[0] = 0;
        return -1;
    }
    struct stat info;
    char file[PATH_MAX];
    if (!zoneinfo_dir || lstat(zoneinfo_dir, &info) != 0 || !S_ISDIR(info.st_mode)) {
        zone[0] = 0;
        return 0;
    }
    if (snprintf(file, sizeof file, "%s/%s", zoneinfo_dir, zone) >= (int)sizeof file || lstat(file, &info) != 0 || !S_ISREG(info.st_mode)) {
        // 库里没有这个时区：不设。只设 TZ 而库对不上，glibc 会悄悄回落 UTC、R 会停在半好的状态，不如不设。
        zone[0] = 0;
        return 0;
    }
    return 1;
}

/**
 * 这个工具用哪一套 glibc（编号表在 cli-policy.h）：
 *   [version] NULL = 没写（旧的一套 2.31）；表里的编号 = 对应的那一套；别的（包括空串、解析失败）= 不认识。
 *   [base] 是已经核对过的 ZCODE_CLI_GLIBC 的真实路径（旧的一套的库目录）；[loader_dir] 是启动器自己的目录。
 * 返回 0（旧的一套）或 1（表里的某一套）；选中时 [id_out] 是那一套的编号，选定的库目录和加载器放进
 * [dir_out] / [loader_out]；返回 -1 表示不运行，原因在 [why]。表里的这一套在这里检查目录是真实目录（不是软链）、
 * 里面有 libc.so.6，加载器存在且可执行；它是不是这个 App 的 files/engine/glibc<编号> 由 main 再核一遍
 * （这里不依赖 App 路径，电脑上也能直接测）。
 */
static int select_glibc(const char *version, const char *base, const char *loader_dir,
                        char *id_out, size_t id_capacity,
                        char *dir_out, size_t dir_capacity, char *loader_out, size_t loader_capacity,
                        const char **why) {
    *why = "";
    if (id_out && id_capacity) id_out[0] = 0;
    if (!version) {
        if (snprintf(dir_out, dir_capacity, "%s", base) >= (int)dir_capacity
            || snprintf(loader_out, loader_capacity, "%s/libld231.so", loader_dir) >= (int)loader_capacity) {
            *why = "路径太长";
            return -1;
        }
        return 0;
    }
    if (!zc_cli_glibc_set_known(version)) {
        *why = "规则里的 glibc 版本不认识";
        return -1;
    }
    char dir_name[32], loader_name[32];
    if (!zc_cli_glibc_set_dir_name(version, dir_name, sizeof dir_name)
        || !zc_cli_glibc_set_loader_name(version, loader_name, sizeof loader_name)) {
        *why = "规则里的 glibc 版本不认识";
        return -1;
    }
    char parent[PATH_MAX], leaf[256], candidate[PATH_MAX];
    if (!split_parent(base, parent, sizeof parent, leaf, sizeof leaf)
        || snprintf(candidate, sizeof candidate, "%s%s%s", parent, strcmp(parent, "/") == 0 ? "" : "/", dir_name) >= (int)sizeof candidate) {
        *why = "推导这一套 glibc 的库目录失败";
        return -1;
    }
    struct stat info;
    // 用 lstat：leaf 必须本身就是个目录，不能是指向别处的软链（软链可能把这一套指到别的套或 2.31 去）。
    if (lstat(candidate, &info) != 0 || !S_ISDIR(info.st_mode)) {
        *why = "这一套 glibc 的库目录不在（或者不是真实目录）";
        return -1;
    }
    char marker[PATH_MAX];
    if (snprintf(marker, sizeof marker, "%s/libc.so.6", candidate) >= (int)sizeof marker || access(marker, R_OK) != 0) {
        *why = "这一套 glibc 的库目录里没有 libc.so.6";
        return -1;
    }
    char loader[PATH_MAX];
    if (snprintf(loader, sizeof loader, "%s/%s", loader_dir, loader_name) >= (int)sizeof loader
        || access(loader, R_OK) != 0 || access(loader, X_OK) != 0) {
        *why = "少了这一套 glibc 的加载器（或者它不能执行）";
        return -1;
    }
    if ((id_out && id_capacity && snprintf(id_out, id_capacity, "%s", version) >= (int)id_capacity)
        || snprintf(dir_out, dir_capacity, "%s", candidate) >= (int)dir_capacity
        || snprintf(loader_out, loader_capacity, "%s", loader) >= (int)loader_capacity) {
        *why = "路径太长";
        return -1;
    }
    return 1;
}

/** 库搜索路径：选定的 glibc 目录，然后是工具自己的 lib，最后（只在嵌套且工具点了名时）是父进程给的那串。 */
static void library_path_for(const char *glibc_dir, const char *lib_dir, const char *parent, char *out, size_t capacity) {
    snprintf(out, capacity, "%s%s%s%s%s", glibc_dir, lib_dir[0] ? ":" : "", lib_dir, parent[0] ? ":" : "", parent);
}

/** 父进程已经是工具进程的嵌套启动：内存预算只按一个小值预留（见 main 里那一段）。 */
#define NESTED_RESERVE_MB 256

/**
 * [exe] 是不是 [launcher_dir] 里的 glibc 加载器（libld231.so，或者表里每一套的 libld<编号>.so）、启动器自己（libzccli.so），
 * 或者统一入口（libzctool.so：工具进程里经 `zc-tool run` 借另一个工具时，父进程就是它）？
 * 只认同一个安装库目录里的这些名字：别处放一个同名文件不算（模型在自己的工作区里造一个 libld231.so 也骗不过去）。
 */
static int launcher_sibling_exe(const char *exe, const char *launcher_dir) {
    char parent[PATH_MAX], leaf[256];
    if (!split_parent(exe, parent, sizeof parent, leaf, sizeof leaf)) return 0;
    size_t dir_length = strlen(launcher_dir);
    while (dir_length > 1 && launcher_dir[dir_length - 1] == '/') dir_length--;
    if (strlen(parent) != dir_length || strncmp(parent, launcher_dir, dir_length) != 0) return 0;
    if (strcmp(leaf, "libzccli.so") == 0) return 1;
    if (strcmp(leaf, "libzctool.so") == 0) return 1;
    if (strcmp(leaf, "libld231.so") == 0) return 1;
    for (int i = 0; i < ZC_CLI_GLIBC_SET_COUNT; i++) {
        char loader[32];
        if (zc_cli_glibc_set_loader_name(zc_cli_glibc_set_ids[i], loader, sizeof loader) && strcmp(leaf, loader) == 0) return 1;
    }
    return 0;
}

/**
 * 父进程的内核可见程序 [given]（从 /proc/<ppid>/exe 读出来的路径）能不能说明这是「嵌套启动」（见文件头 1.7.4）：
 *   ① 同一个安装库目录里的 glibc 加载器（libld231.so / libld241.so 等）——工具进程是经加载器起的，/proc/<pid>/exe 是加载器；
 *   ② 同一个安装库目录里的启动器自己（libzccli.so）；
 *   ③ 这个 App 的 files/cli/<工具名>/ 下面的程序（[tools] 是 main 里核对过的 files/cli 真实路径；先按读出来的路径比，
 *      再按解析后的真实路径比——/data/user/0/… 和 /data/data/… 是同一处的两种写法；软链解析到别处的、别处的同名文件都不算）。
 * 别的（bash / sh / node / 引擎 / 别的 App / 终端）返回 0。判定失败（空路径、放不下、读不出）也返回 0，按不嵌套处理（更严）。
 */
static int parent_exe_means_nested(const char *given, const char *launcher_dir, const char *tools) {
    if (!given || !given[0] || !launcher_dir || !launcher_dir[0] || !tools || !tools[0]) return 0;
    char exe[PATH_MAX];
    int written = snprintf(exe, sizeof exe, "%s", given);
    if (written <= 0 || (size_t)written >= sizeof exe) return 0;
    // 进程的可执行文件在执行中被删掉/替换时，内核会在路径后面加 " (deleted)"：去掉再判。
    static const char deleted[] = " (deleted)";
    const size_t deleted_length = sizeof deleted - 1;
    size_t length = (size_t)written;
    if (length > deleted_length && strcmp(exe + length - deleted_length, deleted) == 0) exe[length - deleted_length] = 0;
    if (launcher_sibling_exe(exe, launcher_dir)) return 1;
    // under_dir 要求根后面还有一段，所以 [tools] 自己不算。
    if (under_dir(exe, tools)) return 1;
    char real[PATH_MAX];
    if (realpath(exe, real) && under_dir(real, tools)) return 1;
    return 0;
}

/**
 * 这次启动是不是嵌套启动：看父进程（getppid()）的内核事实 /proc/<ppid>/exe，**不看继承来的 ZCODE_CLI_TOOL**
 * （环境变量模型能改：写一句 ZCODE_CLI_TOOL=x 就能让内存预算按 256 MB 预留、还能让 passthrough 前缀带进工具）。
 * [launcher_dir] 是本启动器的目录（安装库目录）；[tools] 是核对过的 files/cli 真实路径。
 * 读不到 /proc/<ppid>/exe（不是 Linux、父进程没了、没权限）按不嵌套处理（更严：按整个工具的预留算，不透传环境）。
 */
static int parent_is_tool_process(const char *launcher_dir, const char *tools) {
    pid_t parent = getppid();
    if (parent <= 1) return 0;
    char link[64], exe[PATH_MAX];
    int length = snprintf(link, sizeof link, "/proc/%ld/exe", (long)parent);
    if (length <= 0 || (size_t)length >= sizeof link) return 0;
    ssize_t got = readlink(link, exe, sizeof exe - 1);
    if (got <= 0) return 0;
    exe[got] = 0;
    return parent_exe_means_nested(exe, launcher_dir, tools);
}

/**
 * 本项目的缓存目录 <projects_root>/<sha256(工作区) 前 16 位>：不在就建，并让里面的 project 文件记着它属于哪个项目
 * （和 shell 函数 zc_project_cache 一样，界面「项目管理 → 项目依赖」靠这个文件把目录对回项目）。
 */
static int ensure_project_cache(const char *projects_root, const char *workspace_raw, char *dir, size_t capacity) {
    char normalized_root[PATH_MAX];
    if (!zc_project_root_normalize(workspace_raw, normalized_root, sizeof normalized_root)) return 0;
    char hash[17];
    zc_sha256_hex16(normalized_root, hash);
    struct stat info;
    if (lstat(projects_root, &info) == 0) {
        if (S_ISLNK(info.st_mode) || !S_ISDIR(info.st_mode)) return 0;
    } else if (errno == ENOENT) {
        if (mkdir(projects_root, 0700) != 0 && errno != EEXIST) return 0;
        if (lstat(projects_root, &info) != 0 || S_ISLNK(info.st_mode) || !S_ISDIR(info.st_mode)) return 0;
    } else {
        return 0;
    }
    int length = snprintf(dir, capacity, "%s/%s", projects_root, hash);
    if (length <= 0 || (size_t)length >= capacity) return 0;
    if (lstat(dir, &info) == 0) {
        if (S_ISLNK(info.st_mode) || !S_ISDIR(info.st_mode)) return 0;
    } else if (errno == ENOENT) {
        if (mkdir(dir, 0700) != 0 && errno != EEXIST) return 0;
        if (lstat(dir, &info) != 0 || S_ISLNK(info.st_mode) || !S_ISDIR(info.st_mode)) return 0;
    } else {
        return 0;
    }
    char project_real[PATH_MAX], cache_real[PATH_MAX];
    if (!realpath(dir, cache_real)) return 0;
    char marker[PATH_MAX], temporary[PATH_MAX], wanted[PATH_MAX], current[PATH_MAX];
    if (snprintf(marker, sizeof marker, "%s/project", dir) >= (int)sizeof marker) return 0;
    if (snprintf(wanted, sizeof wanted, "%s\n", normalized_root) >= (int)sizeof wanted) return 0;
    if (lstat(marker, &info) == 0) {
        if (S_ISLNK(info.st_mode) || !S_ISREG(info.st_mode)) return 0;
    } else if (errno != ENOENT) {
        return 0;
    }
    FILE *file = fopen(marker, "rb");
    if (file) {
        size_t got = fread(current, 1, sizeof current - 1, file);
        fclose(file);
        current[got] = 0;
        if (strcmp(current, wanted) == 0) return 1;
    }
    if (snprintf(temporary, sizeof temporary, "%s/project.tmp", dir) >= (int)sizeof temporary) return 0;
    if (lstat(temporary, &info) == 0) {
        if (S_ISDIR(info.st_mode)) return 0;
        unlink(temporary);
    } else if (errno != ENOENT) {
        return 0;
    }
    file = fopen(temporary, "wb");
    if (!file) return 0;
    size_t wanted_length = strlen(wanted);
    int written = fwrite(wanted, 1, wanted_length, file) == wanted_length;
    if (fclose(file) != 0 || !written || rename(temporary, marker) != 0) {
        unlink(temporary);
        return 0;
    }
    if (!realpath(dir, project_real) || !same_or_under(project_real, cache_real)) return 0;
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
    // 工具名：一律取 ZCODE_CLI_HOME 的末段（两边都是解析过的真实路径再比——安卓上 /data/user/0/… 和 /data/data/…
    // 是同一处的两种写法，不解析永远比不上）。程序在已装的工具目录 files/cli/<工具名>/ 下面时，它所在的那一支（branch）
    // 必须就是这个名字——1.7.4 起唯一的例外是规则里写明「借那一支当运行时」的工具（见文件头 1.7.4）。
    // 「当前工作区里编出来的程序」（1.6.8，只对规则里 builds 为真的工具放行）不在工具目录里，本来就从 ZCODE_CLI_HOME 的末段取。
    int in_tools = under_dir(program, tools);
    char name[128];
    char branch[128] = "";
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
        if (name_length >= sizeof branch) name_length = sizeof branch - 1;
        memcpy(branch, named, name_length);
        branch[name_length] = 0;
        if (!plain_name(branch)) {
            fprintf(stderr, "libzccli：程序的位置不对（%s）：应该在 files/cli/<工具名>/ 下面，工具名不能是 . 或 ..。\n", program);
            return 126;
        }
    }
    // 程序在别的工具的目录里（所在的那一支和工具名对不上）：只有规则文件里写明「这个工具借那一支当运行时」才认
    // （1.7.4：SQLLine 借外置 JDK 的 bin/java）；别的情况照旧不运行，提示也和以前一样。
    // 趁还没建家目录先判：不给一个跑不起来的名字留下空目录。规则文件的位置这里按同一个口径先核一遍。
    if (branch[0] && strcmp(branch, leaf) != 0) {
        char rules_early[PATH_MAX], declared[128] = "";
        const char *rest_early = NULL;
        int borrowed = real_in_app(rules_given, package, rules_early, &rest_early) && starts_with(rest_early, "files/run/")
                       && runtime_of_tool(rules_early, leaf, declared, sizeof declared) > 0 && strcmp(declared, branch) == 0;
        if (!borrowed) {
            fprintf(stderr, "libzccli：这个工具的家不对（%s）：必须是这个 App 的 files/cli-home/%s。\n", home_given, branch);
            return 126;
        }
    }
    snprintf(name, sizeof name, "%s", leaf);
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
    // 借别的工具当运行时（1.7.4，规则里的 runtime：SQLLine 借外置 JDK 的 bin/java）。只能是别的工具的名字。
    // 写了之后程序可以在那个工具的目录里（上面「家不对」那一步按规则核过一次，这里按解析好的规则再核一次）；
    // 自己的工具目录必须在（装了才有东西可跑），运行时工具也不能被停用。别的工具的目录照旧不许。
    char runtime[128] = "";
    int runtime_state = runtime_field(tool_open, tool_close, runtime, sizeof runtime);
    if (runtime_state < 0 || (runtime_state > 0 && strcmp(runtime, name) == 0)) {
        fprintf(stderr, "libzccli：规则文件里「%s」的 runtime 不对（只能是别的工具的名字），不运行。\n", name);
        free(rules_text);
        return 126;
    }
    if (!program_owned(program, tools, name, runtime)) {
        fprintf(stderr, "libzccli：不运行 %s：它在别的工具的目录里，不是「%s」自己的程序。\n", program, name);
        free(rules_text);
        return 126;
    }
    if (runtime[0]) {
        char own_dir[PATH_MAX], own_suffix[PATH_MAX], own_real[PATH_MAX];
        int sized = snprintf(own_dir, sizeof own_dir, "%s/%s", tools, name) < (int)sizeof own_dir
                    && snprintf(own_suffix, sizeof own_suffix, "files/cli/%s", name) < (int)sizeof own_suffix;
        if (!sized || !is_app_dir(own_dir, package, own_suffix, own_real)) {
            fprintf(stderr, "libzccli：「%s」没装（它的工具目录 %s 不在）。装工具请到「设置 → CLI」里装。\n", name, sized ? own_dir : "路径太长");
            free(rules_text);
            return 126;
        }
        if (tool_is_disabled(tools, runtime)) {
            fprintf(stderr, "libzccli：不运行「%s」：它借用的「%s」在「设置 → CLI」里被停用了。请到那里把「%s」的开关打开。\n", name, runtime, runtime);
            free(rules_text);
            return 126;
        }
    }
    // 这个工具用哪一套 glibc（规则文件里的可选字段 glibc，见文件头 1.7.x）：没写就是 2.31，一切照旧；
    // 表里的编号选对应那一套；别的值、缺目录、缺加载器都不运行（126），绝不退回去用 2.31。
    char glibc_version[16] = "";
    int glibc_present = glibc_field(tool_open, tool_close, glibc_version, sizeof glibc_version);
    char glibc_id[16] = "", chosen_glibc[PATH_MAX], chosen_loader[PATH_MAX];
    const char *glibc_why = "";
    int glibc_choice = select_glibc(glibc_present == 0 ? NULL : glibc_version, glibc, directory,
                                    glibc_id, sizeof glibc_id,
                                    chosen_glibc, sizeof chosen_glibc, chosen_loader, sizeof chosen_loader, &glibc_why);
    if (glibc_choice < 0) {
        fprintf(stderr, "libzccli：%s，不运行「%s」。\n", glibc_why, name);
        free(rules_text);
        return 126;
    }
    if (glibc_choice > 0) {
        // 再按 App 目录核一遍，和上面核对 ZCODE_CLI_GLIBC 是同一个口径：必须在这个 App 的 files/engine/ 下面——引擎目录
        // 带着版本号（真机上是 files/engine/<版本>/glibc）；另外解析后的真实路径要和推出来的那个一字不差（它是从核对过的
        // 旧目录推出来的，中间不许再有软链）。
        char dir_name[32], glibc_real[PATH_MAX];
        const char *glibc_rest = NULL;
        if (!zc_cli_glibc_set_dir_name(glibc_id, dir_name, sizeof dir_name)
            || !real_in_app(chosen_glibc, package, glibc_real, &glibc_rest) || !starts_with(glibc_rest, "files/engine/")
            || strcmp(glibc_real, chosen_glibc) != 0) {
            fprintf(stderr, "libzccli：glibc%s 的库目录不对（%s）：必须是这个 App 的 files/engine/ 下面、和旧的那一套并排的 glibc%s。\n", glibc_id, chosen_glibc, glibc_id);
            free(rules_text);
            return 126;
        }
        snprintf(chosen_glibc, sizeof chosen_glibc, "%s", glibc_real);
        snprintf(glibc, sizeof glibc, "%s", glibc_real);
        snprintf(loader, sizeof loader, "%s", chosen_loader);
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
    // 判定看内核记的父进程（getppid() 的 /proc/<ppid>/exe），不看继承来的 ZCODE_CLI_TOOL——那是模型能改的环境变量
    // （1.7.4）。读不到 /proc 按不嵌套处理（更严）。见 parent_is_tool_process。
    int nested = parent_is_tool_process(directory, tools);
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
    // 1.7.5：xdgDeps / depsEnv。规则文件是引擎按清单生成的，这里仍按防御式再核一遍；写错不运行（126）。
    int xdg_deps = xdg_deps_field(tool_open, tool_close);
    if (xdg_deps < 0) {
        fprintf(stderr, "libzccli：规则里这个工具的 xdgDeps 不对（只能是 true / false），不运行「%s」。\n", name);
        free(rules_text);
        return 126;
    }
    if ((xdg_deps > 0 || zc_json_key(tool_open, tool_close, "depsEnv")) && !deps_subdir[0]) {
        fprintf(stderr, "libzccli：这个工具声明了 xdgDeps / depsEnv，却没有 depsSubdir，不运行「%s」。\n", name);
        free(rules_text);
        return 126;
    }
    char deps_env_names[DEPS_ENV_MAX][DEPS_NAME_CAP];
    char deps_env_values[DEPS_ENV_MAX][DEPS_VALUE_CAP];
    int deps_env_count = 0;
    const char *deps_env_value = zc_json_key(tool_open, tool_close, "depsEnv");
    if (deps_env_value) {
        const char *deps_env_open = NULL, *deps_env_close = NULL;
        char deps_why[256] = "";
        if (!zc_json_object(deps_env_value, tool_close, &deps_env_open, &deps_env_close)
            || (deps_env_count = parse_deps_env_object(deps_env_open, deps_env_close, deps_env_names, deps_env_values,
                                                        DEPS_ENV_MAX, deps_why, sizeof deps_why)) <= 0) {
            fprintf(stderr, "libzccli：规则里这个工具的 depsEnv 不对（%s），不运行「%s」。\n",
                    deps_why[0] ? deps_why : "必须是对象且至少一条", name);
            free(rules_text);
            return 126;
        }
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
    // 目录级路径重定向（清单里可选的 redirect 对象，见文件头 1.7.x）：没写就不设 ZC_PATH_REDIRECT；
    // 写了就逐对核目标（必须是本工具目录/家里面的真实目录，不是软链），核不过不运行（126）。
    char tool_root[PATH_MAX];
    if (snprintf(tool_root, sizeof tool_root, "%s/%s", tools, name) >= (int)sizeof tool_root) {
        fprintf(stderr, "libzccli：工具目录路径太长（%s/%s）。\n", tools, name);
        free(rules_text);
        return 126;
    }
    static char path_redirect_env[PATH_MAX * 10];
    int redirect_state = 0;
    const char *redirect_why = "";
    redirect_state = build_redirect_env(tool_open, tool_close, tool_root, home,
                                        path_redirect_env, sizeof path_redirect_env, &redirect_why);
    if (redirect_state < 0) {
        fprintf(stderr, "libzccli：路径重定向不对（%s），不运行「%s」。\n", redirect_why, name);
        free(rules_text);
        return 126;
    }
    // 清单里声明了 selfExe 的工具（1.7.2）：让垫片如实回答 /proc/self/exe（见 glibc-shim.c 的 2.2）。写了别的值不运行（126）。
    int self_exe = self_exe_field(tool_open, tool_close);
    if (self_exe < 0) {
        fprintf(stderr, "libzccli：规则里这个工具的 selfExe 不对（只能是 true / false），不运行「%s」。\n", name);
        free(rules_text);
        return 126;
    }
    // 清单里声明了 passwd 的工具（1.7.4）：让垫片如实回答 getpwuid / getpwnam（见文件头）。写了别的值不运行（126）。
    int passwd = passwd_field(tool_open, tool_close);
    if (passwd < 0) {
        fprintf(stderr, "libzccli：规则里这个工具的 passwd 不对（只能是 true / false），不运行「%s」。\n", name);
        free(rules_text);
        return 126;
    }
    // 清单里声明了 systemTimezone 的工具（1.7.2）：把设备的时区交给它（见文件头）。写了别的值不运行（126）。
    int system_timezone = system_timezone_field(tool_open, tool_close);
    if (system_timezone < 0) {
        fprintf(stderr, "libzccli：规则里这个工具的 systemTimezone 不对（只能是 true / false），不运行「%s」。\n", name);
        free(rules_text);
        return 126;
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
    // 借了运行时的工具（1.7.4）：自己目录下没有 lib / locale 时用运行时工具的——SQLLine 的 JVM、它要的运行库和 C.UTF-8 的
    // locale 数据都在外置 JDK 的目录里。同样要是真实路径、是个目录才认；运行时工具的整个目录在护栏的只读名单里
    // （cli-policy.h 把它加进去了），所以放行库搜索路径不另外开口子。
    if (runtime[0]) {
        char candidate[PATH_MAX], suffix[PATH_MAX], found[PATH_MAX];
        if (!lib_dir[0]
            && snprintf(candidate, sizeof candidate, "%s/%s/lib", tools, runtime) < (int)sizeof candidate
            && snprintf(suffix, sizeof suffix, "files/cli/%s/lib", runtime) < (int)sizeof suffix
            && is_app_dir(candidate, package, suffix, found)) {
            snprintf(lib_dir, sizeof lib_dir, "%s", found);
        }
        if (!locale_dir[0]
            && snprintf(candidate, sizeof candidate, "%s/%s/locale", tools, runtime) < (int)sizeof candidate
            && snprintf(suffix, sizeof suffix, "files/cli/%s/locale", runtime) < (int)sizeof suffix
            && is_app_dir(candidate, package, suffix, found)) {
            snprintf(locale_dir, sizeof locale_dir, "%s", found);
        }
    }
    // 库搜索路径：glibc 在最前，然后是工具自己的 lib，最后（只在嵌套启动且工具点了名时）是父进程给的那串。
    // 选了表里某一套的工具，这里的 glibc 已经换成 engine/glibc<编号>（2.31 那个目录不会出现在这一串里）。
    // 先把原来的清掉再设：原来那串是给安卓程序看的，留给 glibc 的加载器只会捣乱。
    char library_path[PATH_MAX * 3];
    library_path_for(glibc, lib_dir, parent_library_path, library_path, sizeof library_path);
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
    char deps_root[PATH_MAX] = "";
    if (deps_subdir[0]) {
        char projects_root[PATH_MAX], cache_dir[PATH_MAX], deps[PATH_MAX];
        if (snprintf(projects_root, sizeof projects_root, "%s/files/home/.zcode/projects", data_dir) >= (int)sizeof projects_root
            || !ensure_project_cache(projects_root, project_dir, cache_dir, sizeof cache_dir)
            || !zc_project_deps(projects_root, project_dir, deps_subdir, deps, sizeof deps)) {
            fprintf(stderr, "libzccli：建不出这个项目的依赖目录（%s）。\n", projects_root);
            return 126;
        }
        snprintf(deps_root, sizeof deps_root, "%s", deps);
        for (int i = 0; i < deps_env_count; i++) {
            char expanded[DEPS_VALUE_CAP], why[256] = "";
            if (!expand_deps_env_value(deps_env_names[i], deps_env_values[i], deps,
                                       expanded, sizeof expanded, why, sizeof why)) {
                fprintf(stderr, "libzccli：这个工具的 %s 展开失败（%s），不运行「%s」。\n",
                        deps_env_names[i], why, name);
                return 126;
            }
            const char *target = expanded;
            if (strcmp(deps_env_names[i], "MAVEN_OPTS") == 0) target += strlen("-Dmaven.repo.local=");
            size_t deps_length = strlen(deps);
            if (strncmp(target, deps, deps_length) != 0) {
                fprintf(stderr, "libzccli：这个工具的 %s 不在项目依赖目录下面，不运行「%s」。\n", deps_env_names[i], name);
                return 126;
            }
            const char *suffix = target + deps_length;
            if (deps_env_is_file_var(deps_env_names[i])) {
                if (!ensure_deps_file_path(deps, cache_dir, suffix, why, sizeof why)) {
                    fprintf(stderr, "libzccli：这个工具的 %s 文件路径不可用（%s），不运行「%s」。\n",
                            deps_env_names[i], why, name);
                    return 126;
                }
            } else if (!ensure_deps_directory(deps, cache_dir, suffix, why, sizeof why)) {
                fprintf(stderr, "libzccli：这个工具的 %s 目录建不出来（%s），不运行「%s」。\n",
                        deps_env_names[i], why, name);
                return 126;
            }
            snprintf(deps_env_values[i], sizeof deps_env_values[i], "%s", expanded);
        }
        if (xdg_deps > 0) {
            const char *xdg_suffixes[] = {"/data", "/cache", "/config"};
            for (size_t i = 0; i < sizeof xdg_suffixes / sizeof xdg_suffixes[0]; i++) {
                char why[256] = "";
                if (!ensure_deps_directory(deps, cache_dir, xdg_suffixes[i], why, sizeof why)) {
                    fprintf(stderr, "libzccli：这个工具的 XDG 依赖目录建不出来（%s），不运行「%s」。\n", why, name);
                    return 126;
                }
            }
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
    // 表里这些套的 rseq（见文件头 1.7.x）：只给用了表里套的工具设，父进程给的一律不带。
    // 单独一小段，真机验完决定去留；设不上由下面「读回来核对」拦下。
    if (glibc_choice > 0) setenv("GLIBC_TUNABLES", "glibc.pthread.rseq=0", 1);
    // pkg 打包的程序按 /proc/self/exe 读自己；经加载器启动时那是加载器，让垫片改回程序自己的路径。
    setenv("ZC_OPEN_REDIRECT", mapping, 1);
    // 清单里声明了 selfExe 的工具：把程序自己的路径告诉垫片（ZC_SELF_EXE），垫片据此回答 /proc/self/exe；
    // 父进程给的本来就不带（不在白名单里），别的工具不设，行为不变。
    if (self_exe > 0) setenv("ZC_SELF_EXE", program, 1);
    // 清单里声明了 passwd 的工具：把「用户名:家:shell」告诉垫片（ZC_PASSWD），垫片据此如实回答 getpwuid / getpwnam；
    // 父进程给的本来就不带（不在白名单里），别的工具不设，行为不变。家路径里不许有冒号 / 换行，免得拼出来的格式被拆歪。
    char passwd_expected[PATH_MAX + 64];
    passwd_expected[0] = 0;
    if (passwd > 0) {
        if (!build_passwd_env(home, passwd_expected, sizeof passwd_expected)) {
            fprintf(stderr, "libzccli：这个工具的家路径不能放进 ZC_PASSWD（%s），不运行「%s」。\n", home, name);
            return 126;
        }
        setenv("ZC_PASSWD", passwd_expected, 1);
    }
    // 清单里给这个工具钉死的目录级路径重定向（只有规则里带 redirect 的工具才有）：设死，父进程给的本来就不带。
    if (redirect_state > 0) setenv("ZC_PATH_REDIRECT", path_redirect_env, 1);
    // 清单里钉死的 pub 源（只有规则里带 pubHosted 的工具才有）：设死，模型和工具自己都改不了。
    if (pub_hosted[0]) setenv("PUB_HOSTED_URL", pub_hosted, 1);
    // 清单里钉死的环境变量（只有规则里带 env 的工具才有）：同样设死。这些名字不会是上面那些启动器自己的
    // （env_name_forbidden 已经把它们筛掉了），所以盖不掉护栏、加载器、家目录、临时目录那些。
    for (int i = 0; i < env_count; i++) setenv(env_names[i], env_values[i], 1);
    // 1.7.5：depsEnv 排在静态 env 之后；xdgDeps 把三个 XDG 目录都放到项目依赖下（工具家只留启动器需要的 tmp）。
    for (int i = 0; i < deps_env_count; i++) setenv(deps_env_names[i], deps_env_values[i], 1);
    char xdg_config_path[PATH_MAX] = "", xdg_data_path[PATH_MAX] = "", xdg_cache_path[PATH_MAX] = "";
    if (xdg_deps > 0 && deps_root[0]) {
        char xdg_why[256] = "";
        if (!build_xdg_deps_paths(deps_root, xdg_config_path, sizeof xdg_config_path,
                                  xdg_data_path, sizeof xdg_data_path, xdg_cache_path, sizeof xdg_cache_path,
                                  xdg_why, sizeof xdg_why)) {
            fprintf(stderr, "libzccli：这个工具的 XDG 路径建不出来（%s），不运行「%s」。\n", xdg_why, name);
            return 126;
        }
        setenv("XDG_CONFIG_HOME", xdg_config_path, 1);
        setenv("XDG_DATA_HOME", xdg_data_path, 1);
        setenv("XDG_CACHE_HOME", xdg_cache_path, 1);
    }
    // 设备的时区（只有声明了 systemTimezone 的工具；见文件头 1.7.2）：排在清单的 env 之后——声明了「跟设备走」就以设备为准。
    // 时区库在引擎目录的 zoneinfo/，和上面核对 glibc 目录是同一个口径：必须在这个 App 的 files/engine/ 下面、解析后的真实路径一字不差。
    char tz_zone[64] = "";
    int tz_state = 0;
    const char *tz_why = "";
    if (system_timezone > 0) {
        const char *separator = strrchr(glibc, '/');
        char zoneinfo[PATH_MAX], zoneinfo_real[PATH_MAX];
        const char *zoneinfo_rest = NULL;
        if (separator) {
            size_t head = (size_t)(separator - glibc);
            if (head + sizeof "/zoneinfo" < sizeof zoneinfo) {
                memcpy(zoneinfo, glibc, head);
                snprintf(zoneinfo + head, sizeof zoneinfo - head, "/zoneinfo");
                if (real_in_app(zoneinfo, package, zoneinfo_real, &zoneinfo_rest) && starts_with(zoneinfo_rest, "files/engine/")
                    && strcmp(zoneinfo_real, zoneinfo) == 0) {
                    tz_state = build_timezone_env(zoneinfo, tz_zone, sizeof tz_zone, &tz_why);
                }
            }
        }
        if (tz_state < 0) {
            fprintf(stderr, "libzccli：%s，不运行 %s。\n", tz_why, name);
            return 126;
        }
        if (tz_state > 0) {
            setenv("TZDIR", zoneinfo, 1);
            setenv("PYTHONTZPATH", zoneinfo, 1);
            setenv("TZ", tz_zone, 1);
        }
    }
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
    // 表里这些套的 rseq 开关：设不上就不运行——带着没关的 rseq 启动会被系统杀掉，查不出为什么。
    if (glibc_choice > 0) {
        checked = getenv("GLIBC_TUNABLES");
        if (!checked || strcmp(checked, "glibc.pthread.rseq=0") != 0) {
            fprintf(stderr, "libzccli：glibc%s 的 rseq 开关设不上（GLIBC_TUNABLES 没有变成要求的值），不运行 %s。\n", glibc_id, name);
            return 126;
        }
    }
    // 目录级路径重定向设不上就不运行——不然工具会照旧去开系统路径（安卓上是只读的、打不开），悄悄坏掉。
    if (redirect_state > 0) {
        checked = getenv("ZC_PATH_REDIRECT");
        if (!checked || strcmp(checked, path_redirect_env) != 0) {
            fprintf(stderr, "libzccli：路径重定向设不上（ZC_PATH_REDIRECT 没有变成要求的值），不运行 %s。\n", name);
            return 126;
        }
    }
    // 声明了 selfExe 却设不上就不运行：dotnet 这类程序查到的是加载器就会直接退出，或者按错的路径找运行时，查不出为什么。
    if (self_exe > 0) {
        checked = getenv("ZC_SELF_EXE");
        if (!checked || strcmp(checked, program) != 0) {
            fprintf(stderr, "libzccli：ZC_SELF_EXE 设不上（没有变成程序自己的路径），不运行 %s。\n", name);
            return 126;
        }
    }
    // 声明了 passwd 却设不上就不运行：ssh 这类程序查不到本地用户会直接退出（或 ~ 展不开），不如不跑。
    if (passwd > 0) {
        checked = getenv("ZC_PASSWD");
        if (!checked || strcmp(checked, passwd_expected) != 0) {
            fprintf(stderr, "libzccli：ZC_PASSWD 设不上（没有变成「用户名:家:shell」），不运行 %s。\n", name);
            return 126;
        }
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
    // depsEnv / xdgDeps 设不上同样不运行，避免工具悄悄退回工具家或别处。
    for (int i = 0; i < deps_env_count; i++) {
        checked = getenv(deps_env_names[i]);
        if (!checked || strcmp(checked, deps_env_values[i]) != 0) {
            fprintf(stderr, "libzccli：这个工具的依赖环境变量 %s 设不上（没有变成要求的值），不运行 %s。\n",
                    deps_env_names[i], name);
            return 126;
        }
    }
    if (xdg_deps > 0) {
        const char *xdg_config = getenv("XDG_CONFIG_HOME");
        const char *xdg_data = getenv("XDG_DATA_HOME");
        const char *xdg_cache = getenv("XDG_CACHE_HOME");
        if (!xdg_config || !xdg_data || !xdg_cache
            || strcmp(xdg_config, xdg_config_path) != 0
            || strcmp(xdg_data, xdg_data_path) != 0
            || strcmp(xdg_cache, xdg_cache_path) != 0) {
            fprintf(stderr, "libzccli：这个工具的 XDG 项目依赖目录设不上（XDG_CONFIG_HOME / XDG_DATA_HOME / XDG_CACHE_HOME），不运行 %s。\n", name);
            return 126;
        }
    }
    // 设备的时区设不上就不运行：带着一半（比如有 TZ 没有时区库）跑，工具会悄悄按 UTC 算，查不出为什么。
    if (tz_state > 0) {
        checked = getenv("TZ");
        const char *zone_dir = getenv("TZDIR");
        const char *python_dir = getenv("PYTHONTZPATH");
        if (!checked || strcmp(checked, tz_zone) != 0 || !zone_dir || !python_dir || strcmp(zone_dir, python_dir) != 0) {
            fprintf(stderr, "libzccli：这个工具的时区设不上（TZ / TZDIR / PYTHONTZPATH 没有变成要求的值），不运行 %s。\n", name);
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
