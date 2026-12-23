// 原生护栏（libzcguard.so / 启动器 libzcrun.so 里带的也是这一份）。1.5.8。
//
// **同一个源码编两份（1.6.6）**：
//   libzcguard.so    安卓版（NDK 编，预加载进模型的命令、终端、Python、编出来的 C 程序）
//   libzcguard31.so  glibc 版（用 Debian 11 的头文件编，预加载进「官方 Linux 版」的命令行工具——它们跑在 glibc 2.31 上，
//                    安卓版护栏加载不了）。差别都在 #ifdef ZC_GLIBC 里：加 <stddef.h> 和 <link.h>、
//                    自己的路径不用 dladdr 取（glibc 2.31 的头文件里没有 Dl_info 的定义）改用 dl_iterate_phdr 按
//                    「本模块里一个函数的地址落在哪个已加载对象里」找。规则、判定、门口包装一个字不差。
//
// 子进程的环境里护栏的配置是多少，由**父进程**说了算（2026-12-13 补）：规则文件的位置、「只记录不拦」的开关、
// 预加载串，每次起子进程都按本进程加载时的可信值重新给出，环境里被改过的原样丢弃。以前只在「缺」的时候才补，
// 子进程自己把它们改成别的值就原样放过去：命令前面加一个 ZCODE_GUARD_MODE=observe，子进程的原生护栏就成了
// 只记录不拦；换成 ZCODE_GUARD_RULES=假文件，就读假规则。配置是护栏自己的事，不能是模型能改的环境变量。
//
// 为什么要有它（用户 2026-12-08：「护栏是红线……如果能绕开的话，可以再加一层护栏」）：
//   引擎里原有的护栏（engine/file-guard.cjs）能做硬墙的只有「经过 Node 文件接口的访问」；shell 命令只在启动前查命令文本，
//   而且只认 `bash -c`。交互式终端完全不经它；静态链接的程序、变量拼出来的路径、cd 出去再用相对路径，它都看不到；
//   现在随包的 bash 自己做的重定向（>、exec N>）在换成动态版之前也接不到。
//   这一层装进整棵进程树（LD_PRELOAD），在 libc 的门口按**真实路径**判，是给上面这些补的硬墙。
//
// 它做四件事：
//   1. 文件访问按真实路径判：允许的范围内可写、系统的东西只读、别处不许碰、App 目录里受保护的几处只许读。
//      规则不在代码里：读 files/run/guard-rules.json（由引擎用 file-guard.cjs 同一个判定函数算出来），两边永远一致。
//      libc 门口既有普通的 open / openat / fopen / readlink，也有它们的「加固版本」（__open_2、__openat_2、__readlink_chk、
//      __readlinkat_chk）：加固版本在 libc 里另走一条路，不经过普通的那几个，1.6.4 之前没拦（随包的 git、patch 都用到了；
//      验证见 tools/test-native-guard-on-device.cjs）。
//   2. 启动别的程序时过一遍「命令底线」里按动作判的那部分（重启、关机、格式化、卸载系统应用、删系统设置）。
//      这一层不看命令文本，所以变量拼出来的（r=reboot; $r）、套了几层 shell 的，到最后那一下都跑不掉。
//      起进程的入口都要包到（execve / execv / execvp / execvpe / execl / execle / execlp 一家、posix_spawn 一家、fexecve、execveat、system、popen）：漏一个，那一队就整个绕过去。
//      （1.7.0 补上 execl / execle / execlp：glibc 的 execl 在 libc 内部直接发 __execve、不走钩住的 execve，外置 Octave 的
//      system() 就是它——以前既绕过了这里的检查，子进程又拿到 glibc 版护栏而起不来。）
//   3. 子进程的环境里必须有这一层：env -i、exec -c 把它去掉的，exec 的时候补回去；unset LD_PRELOAD 无效。
//      护栏自己的配置（规则文件、「只记录」的开关）在进程里也不许改；system() / popen() 在 libc 里面起子进程，
//      起之前把全局的环境换成重新给出的那一份（见 swap_environ）。
//   4. 再叠一层系统调用过滤（seccomp）：重启、挂载、装内核模块、ptrace、建命名空间这些直接 EPERM。
//      这一层所有后代进程都继承、去不掉，静态链接的程序也逃不开。
//
// 另外一件事也在这里：C 工程编出来的「程序」其实是一个导出了 main 的共享库（安卓不让执行数据目录里的文件，只能加载）。
// 谁要执行这样的文件，这里把那一下转交给启动器（libzcrun.so），由它加载后调用 main。见 redirect_so_program。
//
// 挡得住什么、挡不住什么（对用户只能照这里说）：它挡得住误操作和一般的绕法，挡不住存心钻研的人——
// 静态链接、直接发系统调用的程序（rg、esbuild）不经过 libc 的门口；把「递归删光工作区」刻意用变量藏起来，
// 这里只能保住根目录本身和受保护目录里的内容。这和引擎护栏文件头写的是同一个强度。
//
// 环境变量：
//   ZCODE_GUARD_RULES  规则文件的路径；没有它这一层不判文件（只做 2、3、4）。
//   ZCODE_GUARD_MODE   enforce（默认）：拦；observe：只记录、不拦（刚上线时先这样跑一遍，看有没有误伤）。
//   ZCODE_GUARD_VERBOSE 设成 1 时每个进程启动都记一行（排查用）。


/* 构建时由 tools/build-native.sh 用 -DZC_SOURCE_FP 传进来的源码指纹；--check 靠它核对二进制和源码对得上。 */
#ifdef ZC_SOURCE_FP
__attribute__((used)) static const char zc_source_fp[] = "zc-native-fp: " ZC_SOURCE_FP;
#endif

#define _GNU_SOURCE
#include <dirent.h>
#include <dlfcn.h>
#ifdef ZC_GLIBC
#include <stddef.h>
#include <link.h>
#endif
#include <elf.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <unistd.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include "cli-policy.h"
#ifdef ZC_GLIBC
#include "next-symbol.h"
#endif

/** 本进程的全局环境。system() / popen() 起子进程用的就是它（见 swap_environ）。 */
extern char **environ;

#define VIS __attribute__((visibility("default")))

#define MODE_OFF 0
#define MODE_ENFORCE 1
#define MODE_OBSERVE 2

static int g_mode = MODE_OFF;
static int g_verbose;
static char g_log[PATH_MAX];
/** Node 文件护栏自己的拦截记录（规则文件里的 fileGuardLog）：只给「本 App 的 Node 进程、只追加、只这一个文件」放行，见 judge。 */
static char g_guard_log[PATH_MAX];
/** 这一下 open 用的原始标志：只有 open 那一族会在调 judge 之前设，judge 读完就清（别留给后面的调用）。 */
static __thread int t_open_flags;
/** 这一层自己的路径（补进子进程的环境时用）。 */
static char g_lib[PATH_MAX];
/** 启动器的路径（执行「编成共享库的程序」时转交给它）。 */
static char g_runner[PATH_MAX];
/** CLI 的启动器（glibc 程序只能经它跑：它核对程序在已装的工具目录里，并带上 glibc 版护栏和垫片；见 ldlaunch.c）。 */
static char g_cli_launcher[PATH_MAX];
/** glibc 的加载器（安装库目录里的 libld231.so 和表里每一套的 libld<编号>.so）。它们自己谁都能直接执行，所以「直接执行加载器」也归到启动器那里去（见 execve）。 */
/** 安卓版护栏（和这一份在同一个目录）。glibc 版起安卓程序时，子进程要带的是它。 */
static char g_android_guard[PATH_MAX];
/** CLI 的垫片（libzcshim.so，和这一份在同一个目录）。它是给 glibc 程序用的：起安卓程序时不能留在预加载串里。 */
static char g_shim[PATH_MAX];
/** 规则文件的位置（子进程的环境里被清掉的话，起它的时候要补回去，否则子进程成了「没有规则」的状态）。 */
static char g_rules[PATH_MAX];

static char **g_rw;
static int g_nrw;
static char **g_ro;
static int g_nro;
static char **g_protected;
static int g_nprotected;
/** 受保护目录里「连读都不许」的那几个（偏好、数据库、无线调试私钥、签名密钥、证书）：
 *  别的进程读一下就少一层风险；查到一个真事：用变量拼路径的 cat 能读到 shared_prefs 里的令牌，
 *  因为「受保护」原来只拦写（2026-12-12 在 16KB 模拟器上实测）。 */
static char **g_secret;
static int g_nsecret;

/** 正在自己内部用 libc（解析真实路径、写记录）：这时候门口的包装一律放行，不然会自己套自己。 */
static __thread int t_inside;

#define LOG_MAX_BYTES (1024 * 1024)

/* ── 记录：只用系统调用，不经过自己门口的包装 ───────────────────────────── */

static void raw_write_log(const char *text, size_t length) {
    if (g_log[0] == 0) return;
    int fd = (int)syscall(SYS_openat, AT_FDCWD, g_log, O_WRONLY | O_APPEND | O_CREAT | O_CLOEXEC, 0600);
    if (fd < 0) return;
    struct stat info;
    if (syscall(SYS_fstat, fd, &info) == 0 && info.st_size > LOG_MAX_BYTES) {
        syscall(SYS_close, fd);
        fd = (int)syscall(SYS_openat, AT_FDCWD, g_log, O_WRONLY | O_TRUNC | O_CLOEXEC, 0600);
        if (fd < 0) return;
    }
    syscall(SYS_write, fd, text, length);
    syscall(SYS_close, fd);
}

static void logf(const char *format, ...) {
    char buffer[2048];
    int prefix = snprintf(buffer, sizeof buffer, "pid %d ", (int)getpid());
    va_list arguments;
    va_start(arguments, format);
    int length = vsnprintf(buffer + prefix, sizeof buffer - prefix - 1, format, arguments);
    va_end(arguments);
    if (length < 0) return;
    size_t total = (size_t)prefix + (size_t)length;
    if (total >= sizeof buffer) total = sizeof buffer - 1;
    if (total == 0 || buffer[total - 1] != '\n') buffer[total++] = '\n';
    raw_write_log(buffer, total);
}

/* ── 路径 ───────────────────────────────────────────────────────────────── */

static int under(const char *path, const char *root) {
    size_t length = strlen(root);
    if (length == 0) return 0;
    if (length == 1 && root[0] == '/') return 1;
    return strncmp(path, root, length) == 0 && (path[length] == 0 || (path[length] == '/' && root[length - 1] != '/'));
}

/** 这些写法都是同一个目录：先归一，判定不依赖文件系统里有没有这些符号链接（和 file-guard.cjs 的 STORAGE_ALIASES 一致）。 */
static const char *const STORAGE_ALIASES[] = { "/storage/self/primary", "/mnt/pass_through/0/emulated", "/mnt/user/0/emulated", "/sdcard" };

/**
 * 把一条绝对路径理干净：归一共享存储的写法，收掉多余的斜杠。
 *
 * **不碰 `.` 和 `..`**（2026-12-13 改）。以前这里按字面把 `..` 退一级，再去解析链接；内核是逐段走的——
 * 先跟到符号链接指向的地方，再处理后面的 `..`。两边在「链接后面跟 `..`」的路径上不是同一个文件：工作区里一个指向
 * App 目录下 files 的链接 l，`l/../shared_prefs/engine.xml` 字面上是工作区上一层的某个文件（在可写范围里，放行），
 * 内核打开的却是偏好里的令牌；写同理（`l/../files/engine/x` 能写进引擎目录）。所以 `..` 原样留给 resolve_real 里的
 * realpath——它逐段跟链接，和内核一个规矩。多余的斜杠可以收：内核把连续的斜杠当一个，末尾的斜杠也不改变目标是哪个文件。
 *
 * 放不下（整条超过缓冲区）返回 -1，不再悄悄截断。以前截掉的是最后一段，`..` 已经折叠掉了，截完还是同一个目录区域里的东西；
 * 现在 `..` 留着，一条贴着 PATH_MAX 的长路径（工作区/sub/../ 重复几百次，最后退五级进秘密目录——每一段都真实存在，
 * 内核解析得了）被截掉尾部之后，护栏看到的是「工作区里的某条路径」，内核打开的却是秘密文件。
 */
static int normalize(const char *path, char *out, size_t capacity) {
    char buffer[PATH_MAX];
    size_t length = strlen(path);
    if (length >= sizeof buffer) return -1;
    memcpy(buffer, path, length);
    buffer[length] = 0;
    for (size_t i = 0; i < sizeof STORAGE_ALIASES / sizeof STORAGE_ALIASES[0]; i++) {
        const char *alias = STORAGE_ALIASES[i];
        size_t alias_length = strlen(alias);
        if (strncmp(buffer, alias, alias_length) == 0 && (buffer[alias_length] == 0 || buffer[alias_length] == '/')) {
            char rest[PATH_MAX];
            snprintf(rest, sizeof rest, "%s", buffer + alias_length);
            if (snprintf(buffer, sizeof buffer, "/storage/emulated/0%s", rest) >= (int)sizeof buffer) return -1;
            break;
        }
    }
    // 逐段拼：跳过空段（多余的斜杠、末尾的斜杠），其余的段——包括 `.` 和 `..`——原样照抄。
    out[0] = 0;
    size_t used = 0;
    const char *cursor = buffer;
    while (*cursor) {
        while (*cursor == '/') cursor++;
        if (!*cursor) break;
        const char *end = cursor;
        while (*end && *end != '/') end++;
        size_t part = (size_t)(end - cursor);
        if (used + 1 + part + 1 >= capacity) return -1;
        out[used++] = '/';
        memcpy(out + used, cursor, part);
        used += part;
        out[used] = 0;
        cursor = end;
    }
    if (out[0] == 0) strcpy(out, "/");
    return 0;
}

/**
 * 把一条路径参数变成绝对路径。相对路径的起点：给了目录描述符就是那个目录（/proc/self/fd/N 指到哪儿），
 * 没给就是当前目录。`.` 和 `..` 原样留着（见 normalize）：怎么解析是 resolve_real 的事，交给 realpath。
 * 返回 0 是算出来了；-1 是认不出起点（描述符关了之类），调用方不拦这一下；-2 是整条放不进缓冲区，调用方必须拦
 * （以前这种情况也按「认不出」放行：一条四千来字、带着 `../` 的相对路径就能从工作区爬进秘密目录——内核并不要求
 * 「当前目录 + 相对路径」合起来短于 PATH_MAX）。
 */
static int make_absolute(int dirfd, const char *path, char *out, size_t capacity) {
    if (path[0] == '/') return normalize(path, out, capacity) == 0 ? 0 : -2;
    char base[PATH_MAX];
    if (dirfd != AT_FDCWD) {
        char link[64];
        snprintf(link, sizeof link, "/proc/self/fd/%d", dirfd);
        ssize_t length = syscall(SYS_readlinkat, AT_FDCWD, link, base, sizeof base - 1);
        if (length <= 0) return -1;
        base[length] = 0;
    } else {
        if (!getcwd(base, sizeof base)) return -1;
    }
    char joined[PATH_MAX];
    int written = snprintf(joined, sizeof joined, "%s/%s", base, path);
    if (written >= (int)sizeof joined) return -2;
    return normalize(joined, out, capacity) == 0 ? 0 : -2;
}

/**
 * 真实路径：从完整路径往上找到第一个存在的目录，把它解析掉符号链接，再接上余下的部分。
 * 目标还不存在（要新建的文件）时也能算对；工作区里一个指向别处的符号链接骗不过去。
 */
/**
 * 同一个目录的几种写法，先换成规范的那一种再解析。
 * `/data/user/0/<包名>` 就是 `/data/data/<包名>`（同 inode，引擎的命令底线也是这么归一的）；
 * 但 App 进程里用前一种写法时 realpath() 可能走不通（系统策略不让读那一层链接），
 * 于是「列目录」这类不走「目标是目录就放行」的调用会被误判成范围外。不换的话 Python 用 $HOME 下的路径就会踩到。
 */
static int canonical_alias(const char *in, char *out, size_t capacity) {
    static const struct { const char *from; const char *to; } table[] = {
        {"/data/user/0", "/data/data"},
        {"/storage/self/primary", "/storage/emulated/0"},
    };
    for (size_t i = 0; i < sizeof table / sizeof table[0]; i++) {
        size_t length = strlen(table[i].from);
        if (strncmp(in, table[i].from, length) == 0 && (in[length] == '/' || in[length] == 0)) {
            int written = snprintf(out, capacity, "%s%s", table[i].to, in + length);
            return written > 0 && (size_t)written < capacity;
        }
    }
    return 0;
}

/**
 * [absolute] 里带着原样的 `.` 和 `..`（见 normalize）。先让 realpath 解析整条：它逐段跟链接，和内核一个规矩，
 * 目标存在时给出的就是内核真正会打开的那条路径。解析不出来（目标还不存在、中间有一级不在）才一级级往上截，
 * 找到第一个存在的目录把它解析掉，再把截掉的尾部**原样拼回去**（拼接，不折叠）。拼回来还带着 `..` 的，只可能是
 * 中间有一级不存在：内核打开它也是不存在，判错方向的可能性没有；字面上落在受保护目录里的照旧按受保护判，更严。
 *
 * 返回 0 是算出来了；-1 是说不清它真正指向哪儿，调用方必须拦（2026-12-13 起。以前这几种情形都是拿没解析的那条路径
 * 按字面前缀去判，然后照常放行）。说不清有三种：
 *   - realpath 报了意料之外的错（比如进程的文件描述符用光了，安卓的 realpath 自己也要开一个）；
 *   - 退到根还解析不了；
 *   - 拼回去放不下，或者要截的段数超过了存放的上限——截掉尾部再来判，判的就不是那条路径了。
 * `..` 折叠的时候这些还是「同目录区域里的另一条路径」，留着 `..` 之后就可能是「从可写范围爬进受保护目录」的那几级。
 */
static int resolve_real(const char *absolute, char *out, size_t capacity) {
    char current[PATH_MAX];
    char mapped[PATH_MAX];
    const char *start = absolute;
    if (canonical_alias(absolute, mapped, sizeof mapped)) start = mapped;
    if (snprintf(current, sizeof current, "%s", start) >= (int)sizeof current) return -1;
    const char *tail[96];
    int count = 0;
    t_inside = 1;
    for (;;) {
        if (realpath(current, out)) break;
        int code = errno;
        if (code != ENOENT && code != ENOTDIR && code != EACCES && code != EPERM && code != ELOOP && code != ENAMETOOLONG) {
            t_inside = 0;
            return -1;
        }
        char *slash = strrchr(current, '/');
        if (!slash || count >= (int)(sizeof tail / sizeof tail[0])) {
            t_inside = 0;
            return -1;
        }
        tail[count++] = slash + 1;
        if (slash == current) current[1] = 0;
        else *slash = 0;
        if (current[0] == 0) strcpy(current, "/");
        // 已经退到根还解析不了：没法再往上。
        if (strcmp(current, "/") == 0 && (!realpath(current, out))) {
            t_inside = 0;
            return -1;
        }
    }
    size_t used = strlen(out);
    while (count > 0) {
        count--;
        size_t part = strlen(tail[count]);
        if (used + 1 + part + 1 >= capacity) {
            t_inside = 0;
            return -1;
        }
        out[used++] = '/';
        memcpy(out + used, tail[count], part);
        used += part;
        out[used] = 0;
    }
    t_inside = 0;
    return 0;
}

enum { READ = 0, WRITE = 1 };
/** [judge] 的开关：目标是个已经存在的目录就放行（引擎护栏对「只读的探测」也是这么放的）；拒绝时回答「不存在」。 */
#define DIRS_OK 1
#define AS_MISSING 2
enum { GRADE_NONE = 0, GRADE_RO = 1, GRADE_RW = 2 };

static int grade_of(const char *real) {
    for (int i = 0; i < g_nrw; i++) if (under(real, g_rw[i])) return GRADE_RW;
    for (int i = 0; i < g_nro; i++) if (under(real, g_ro[i])) return GRADE_RO;
    return GRADE_NONE;
}

static int is_protected(const char *real) {
    for (int i = 0; i < g_nprotected; i++) if (under(real, g_protected[i])) return 1;
    return 0;
}

/** 是不是「连读都不许」的那几处。 */
static int is_secret(const char *real) {
    for (int i = 0; i < g_nsecret; i++) if (under(real, g_secret[i])) return 1;
    return 0;
}

/** CLI 的工具目录和它们的家（1.6.6）：例外只给「正在跑 files/cli 下某个工具」的进程。 */
static char g_cli_root[PATH_MAX];
static char g_cli_home[PATH_MAX];

#ifdef ZC_GLIBC
/* 外置工具的窄权限（1.6.7）：见「规则文件」一节里 narrow_for_cli_tool 的说明。 */
static int g_cli_narrow;                  /* 这个进程已经按外置工具收窄了（「目录就放行」只对允许范围的长辈成立） */
static int g_ncli_ancestors;
static char g_cli_ancestors[96][PATH_MAX];
static char g_cli_tmp[PATH_MAX];          /* <家>/<工具>/tmp：工具起的子进程可写 */
static char g_cli_tool[128];              /* 窄权限方案里核对过的工具名（ZCODE_CLI_TOOL）：见 cli_tool_name（1.7.4） */
static char g_cli_project_raw[PATH_MAX];  /* 本进程启动时的工作区（原始写法）：给子进程的环境里盖回去，见 fixed_environment */

static int is_cli_ancestor(const char *real) {
    for (int i = 0; i < g_ncli_ancestors; i++) if (under(real, g_cli_ancestors[i])) return 1;
    return 0;
}
#endif

/** 这个进程真正在执行的程序是哪个文件（内核记的 /proc/self/exe）。 */
static int process_executable(char *out, size_t capacity) {
    ssize_t length = syscall(SYS_readlinkat, AT_FDCWD, "/proc/self/exe", out, capacity - 1);
    if (length <= 0) return 0;
    out[length] = 0;
    return 1;
}

/** 记下一个文件的身份（设备号 + inode）：之后比对只要 stat 一回，起进程那条路上每次都要用。文件不存在返回 0。 */
static int remember_file(const char *path, dev_t *device, ino_t *inode) {
    struct stat info;
    if (!path || !path[0] || syscall(SYS_newfstatat, AT_FDCWD, path, &info, 0) != 0) return 0;
    *device = info.st_dev;
    *inode = info.st_ino;
    return 1;
}

/**
 * [path]（相对 [dirfd] 的那一个；AT_FDCWD 就是当前目录）指的是不是当初记下的那个文件
 * （符号链接、改了名都认得出来：比的是设备号和 inode）。
 * 让内核按它自己的规矩解析——跟着符号链接走、再退 `..`——和真正打开、真正执行时看到的是同一个文件。
 * 这里不用 make_absolute 收过 `..` 的那一条：按字面把 `..` 消掉，和内核的解析可能不是同一个文件。
 */
static int is_remembered(int dirfd, const char *path, int known, dev_t device, ino_t inode) {
    struct stat info;
    return known && path && path[0] && syscall(SYS_newfstatat, dirfd, path, &info, 0) == 0 && info.st_dev == device && info.st_ino == inode;
}

/** glibc 的全部加载器（libld231.so + 表里每一套的 libld<编号>.so，定长数组）和 CLI 的启动器（libzccli.so）。 */
static dev_t g_glibc_loader_device[ZC_GLIBC_LOADER_MAX], g_cli_device;
static ino_t g_glibc_loader_inode[ZC_GLIBC_LOADER_MAX], g_cli_inode;
static int g_glibc_loader_count;
static int g_loader_known, g_cli_known;  /* g_loader_known：至少认得一个加载器 */

/** 记下一个加载器（存在才记）；最多 ZC_GLIBC_LOADER_MAX 个（表里的套数 + 2.31 那一个够用）。 */
static void remember_loader(const char *path) {
    if (g_glibc_loader_count >= ZC_GLIBC_LOADER_MAX) return;
    dev_t device;
    ino_t inode;
    if (!remember_file(path, &device, &inode)) return;
    g_glibc_loader_device[g_glibc_loader_count] = device;
    g_glibc_loader_inode[g_glibc_loader_count] = inode;
    g_glibc_loader_count++;
}

/** 这个文件（相对 [dirfd]）是不是表里任何一个 glibc 加载器。 */
/* 各处的日志记的都是被执行或被查的路径本身（libld231.so 或 libld<编号>.so），所以能看出是哪一个。 */
static int is_glibc_loader(int dirfd, const char *path) {
    for (int i = 0; i < g_glibc_loader_count; i++) {
        if (is_remembered(dirfd, path, 1, g_glibc_loader_device[i], g_glibc_loader_inode[i])) return 1;
    }
    return 0;
}

/** 已经 stat 过的这个文件（fexecve 只有描述符）是不是表里任何一个 glibc 加载器。 */
static int is_glibc_loader_stat(const struct stat *info) {
    for (int i = 0; i < g_glibc_loader_count; i++) {
        if (info->st_dev == g_glibc_loader_device[i] && info->st_ino == g_glibc_loader_inode[i]) return 1;
    }
    return 0;
}

#define IS_GLIBC_LOADER(dirfd, path) is_glibc_loader(dirfd, path)
#define IS_CLI_LAUNCHER(dirfd, path) is_remembered(dirfd, path, g_cli_known, g_cli_device, g_cli_inode)

/**
 * maps 的一行是「起-止 权限 偏移 设备 inode  路径」。可执行的那一段（r-xp）路径在 root/ 下面：这个进程在执行的就是它。
 * 把 root/ 后面、下一个斜杠之前的那一段（工具名）放进 [name]。
 */
static int executable_line_names_tool(const char *line, const char *root, size_t used, char *name, size_t capacity) {
    const char *permissions = strchr(line, ' ');
    if (!permissions || strncmp(permissions, " r-xp ", 6) != 0) return 0;
    const char *cursor = permissions + 6;
    for (int field = 0; field < 3 && *cursor; field++) {  // 偏移、设备号、inode
        while (*cursor == ' ') cursor++;
        while (*cursor && *cursor != ' ') cursor++;
    }
    while (*cursor == ' ') cursor++;
    // 命令行（zc_cli）按 ZCODE_P26_APP_DIR 传进来的是 /data/user/0/<包名>，内核 maps 里记的也是这个前缀，
    // 而规则文件里的 cliRoot 已经归一成 /data/data/<包名>；先过一遍 canonical_alias 再比，和 resolve_real 同一个规矩。
    char mapped[PATH_MAX];
    const char *path = canonical_alias(cursor, mapped, sizeof mapped) ? mapped : cursor;
    if (strncmp(path, root, used) != 0 || path[used] != '/') return 0;
    const char *rest = path + used + 1;
    const char *slash = strchr(rest, '/');
    size_t length = slash ? (size_t)(slash - rest) : strlen(rest);
    if (length == 0 || length >= capacity) return 0;
    memcpy(name, rest, length);
    name[length] = 0;
    return 1;
}

/** 在内存映射里找「正在执行的那段代码」来自 root/<名字>/ 下的哪个文件。只用系统调用，不经过门口的包装。 */
static int tool_of_executable_mapping(const char *root, char *name, size_t capacity) {
    int fd = (int)syscall(SYS_openat, AT_FDCWD, "/proc/self/maps", O_RDONLY | O_CLOEXEC);
    if (fd < 0) return 0;
    size_t used = strlen(root);
    char text[8192];
    char line[PATH_MAX];
    size_t kept = 0;
    int found = 0;
    while (!found) {
        ssize_t got = syscall(SYS_read, fd, text, sizeof text);
        if (got <= 0) break;
        size_t at = 0;
        while (at < (size_t)got && !found) {
            char *end = memchr(text + at, '\n', (size_t)got - at);
            size_t take = end ? (size_t)(end - (text + at)) : (size_t)got - at;
            if (kept + take < sizeof line) {
                memcpy(line + kept, text + at, take);
                kept += take;
                line[kept] = 0;
                if (end) {
                    found = executable_line_names_tool(line, root, used, name, capacity);
                    kept = 0;
                }
            } else {
                kept = 0;  // 这一行放不下：不是要找的那种，丢掉
            }
            at += take + (end ? 1 : 0);
        }
    }
    syscall(SYS_close, fd);
    return found;
}

/**
 * 这个进程是不是正在跑 files/cli 下的某个工具？是就把工具名放进 [name]。
 * 认两件事，都是内核记的、模型伪造不了：
 *   ① 这个进程是经 glibc 加载器起来的（/proc/self/exe 就是加载器）；
 *   ② 它正在执行的那段代码来自 files/cli/<名字>/ 下面的文件（看内存映射）。
 * 不看命令行参数。以前认的是「参数里出现过 files/cli/<名字>/」：cat 带一个这样的参数，就被当成了那个工具的进程。
 */
static int cli_tool_name(char *name, size_t capacity) {
#ifdef ZC_GLIBC
    // 1.7.4：借运行时工具的工具（SQLLine 借外置 JDK 的 bin/java）程序在别的工具目录里，按映射推出来的是运行时工具的名字
    // （jdk）——会认错：自己的家读不了（护栏读拒绝报 ENOENT），反倒把运行时工具的家放给了它。窄权限方案里那个工具名
    // （plan.tool，来自启动器设的 ZCODE_CLI_TOOL，父进程给的进不来、不在白名单里）才是这个进程真正以谁的身份在跑。
    // 没走窄权限方案的（收窄失败、或不是启动器拉起来的 glibc 进程）g_cli_tool 是空的，照旧按映射推。
    if (g_cli_tool[0]) {
        snprintf(name, capacity, "%s", g_cli_tool);
        return 1;
    }
#endif
    static int looked;  // 一个进程只看一次：它在执行什么代码，启动之后不会再变
    static char found[128];
    if (!g_cli_root[0]) return 0;
    if (!looked) {
        looked = 1;
        found[0] = 0;
        char executable[PATH_MAX];
        if (process_executable(executable, sizeof executable) && IS_GLIBC_LOADER(AT_FDCWD, executable)) {
            tool_of_executable_mapping(g_cli_root, found, sizeof found);
        }
    }
    if (!found[0]) return 0;
    snprintf(name, capacity, "%s", found);
    return 1;
}

/** 这个路径（或者相对 dirfd 的那个）是不是一个已经存在的目录。只用系统调用，不经过门口的包装。 */
static int existing_directory(int dirfd, const char *path) {
    struct stat info;
    if (!path || !path[0]) return 0;
    return syscall(SYS_newfstatat, dirfd, path, &info, 0) == 0 && S_ISDIR(info.st_mode);
}

/** 这个路径指向的东西在不在（文件、目录、链接都算）。只用系统调用。 */
static int existing_file(const char *path) {
    struct stat info;
    return path && path[0] && syscall(SYS_newfstatat, AT_FDCWD, path, &info, 0) == 0;
}

/** 被拒的那一下要不要真的拦：observe 模式下只记录。 */
static int verdict(int allowed_errno) {
    return g_mode == MODE_ENFORCE ? allowed_errno : 0;
}

/**
 * 判一次。返回 0 是放行，否则是该报的 errno：写是「没权限」（EACCES），读是「不存在」（ENOENT，见下面）。
 * [flags] 里的 [DIRS_OK]：目标本来就是个目录就放行；[AS_MISSING] 只影响记录里怎么称呼这一下。
 */
/** 这个进程是不是本 App 的 Node：/proc/self/exe 是安装库目录里的 node 启动器（内核记的，不是环境变量——那是模型能改的东西）。 */
static int is_app_node_process(void) {
    char exe[PATH_MAX];
    long length = syscall(SYS_readlinkat, AT_FDCWD, "/proc/self/exe", exe, sizeof exe - 1);
    if (length <= 0) return 0;
    exe[length] = 0;
    const char *base = strrchr(exe, '/');
    base = base ? base + 1 : exe;
    return strncmp(base, "libdshnode", 10) == 0 || strcmp(base, "node") == 0;
}

static int judge(int dirfd, const char *path, int need, int flags) {
    int open_flags = t_open_flags;
    t_open_flags = 0;
    if (g_mode == MODE_OFF || t_inside || !path || !path[0]) return 0;
    char absolute[PATH_MAX];
    int located = make_absolute(dirfd, path, absolute, sizeof absolute);
    if (located == -1) return 0;
    char real[PATH_MAX];
    t_inside = 1;
    int unclear = located != 0 || resolve_real(absolute, real, sizeof real) != 0;
    t_inside = 0;
    // 说不清它真正指向哪儿（路径太长放不下、realpath 报了意料之外的错）：拦。路径里带着没折叠的 `..`，
    // 按字面前缀判或者截掉尾部再判，都可能是另一条路径——宁可错拦一个本来就打不开的，不能放过一条爬进受保护目录的。
    if (unclear) {
        logf("%s %s %s（说不清它真正指向哪儿：路径太长，或者解析不出真实路径；宁可拦住）",
             g_mode == MODE_OBSERVE ? "WOULD-DENY" : "DENY", (flags & AS_MISSING) ? "probe" : need == WRITE ? "write" : "read", path);
        return verdict(need == READ ? ENOENT : EACCES);
    }
    int grade = grade_of(real);
    int denied = 0;
    if (need == WRITE) denied = grade != GRADE_RW || is_protected(real);
    else denied = grade == GRADE_NONE || is_secret(real);
    if (!denied) return 0;
    // Node 文件护栏自己的拦截记录（1.6.8）：它用普通的写调用往 files/logs/file-guard.log 追加，而 files/logs 在受保护
    // 名单里，于是模型用命令起的子进程（同时带两层护栏）那一份记录全丢了（1.6.5 起）。这里只给「本 App 的 Node 进程、
    // 只追加（O_APPEND，没有 O_TRUNC / O_RDWR）、只这一个文件」放行；截断、删除、改名、往别的文件写照旧拒绝，
    // shell / Python 这些进程一点没变。路径由规则文件给（guard-rules.cjs 的 fileGuardLog）。
    if (need == WRITE && g_guard_log[0] && strcmp(real, g_guard_log) == 0
        && (open_flags & O_APPEND) && !(open_flags & (O_TRUNC | O_RDWR)) && is_app_node_process()) return 0;
    // CLI 工具自己的家（1.6.6）：正在跑 files/cli/<名字>/ 下面某个工具的进程，对 files/cli-home/<名字> 可读写。
    // 别的进程（模板的 Read 工具、模型的命令、Python）照旧按秘密目录拒——模型读不到里面的凭据。
    if (g_cli_home[0] && under(real, g_cli_home)) {
        char tool[128];
        int own = cli_tool_name(tool, sizeof tool);
        if (own) {
            char home[PATH_MAX];
            if (snprintf(home, sizeof home, "%s/%s", g_cli_home, tool) < (int)sizeof home && under(real, home)) return 0;
        }
#ifdef ZC_GLIBC
        // 工具起的子进程（不是工具自己，比如外置 Python 用 subprocess 起的命令）：只给它的临时目录 <家>/<工具>/tmp。
        else if (g_cli_tmp[0] && under(real, g_cli_tmp)) return 0;
#endif
    }
    // 目标本来就是个目录：放行。不然会误伤——工具逐级往上找配置、解析路径里的链接、逐级建目录，都要碰范围外的目录
    // （比如 /data/user 那个指向 /data/data 的链接，还有「建目录」时从根往下一层层试）。只读的探测放行不泄露任何东西。
    //
    // **秘密目录不适用这条**（2026-12-13 真机实测补）：只读的 open 打开一个目录就能把里面的文件名全列出来（toybox 的 ls 就是
    // open(O_DIRECTORY) + fdopendir + readdir），秘密目录「连读都不许」就包括不许列。实测 `ls <App>/files/cli-home/libtv/` 是成功的。
    // 这条豁免原来对所有秘密目录都生效（偏好、数据库、签名密钥、证书清单），只是那时没测到「列目录」这一种读法。
    // 引擎护栏（file-guard.cjs）那边对秘密目录连 stat 都不放，两层应当一致。
    if ((flags & DIRS_OK) && !is_secret(real) && existing_directory(AT_FDCWD, real)
#ifdef ZC_GLIBC
        && (!g_cli_narrow || is_cli_ancestor(real))
#endif
    ) return 0;
    // 要读的东西本来就不存在：照实回答「不存在」，不记——没有保护到任何东西，记下来只会把真正的拦截淹掉
    // （bash 这类程序每次启动都会去找几个并不存在的配置文件）。
    if (need == READ && !existing_file(real)) return verdict(ENOENT);
    logf("%s %s %s (%s; allowed: workspace and the folders set in Settings > Permissions > File access scope)",
         g_mode == MODE_OBSERVE ? "WOULD-DENY" : "DENY", (flags & AS_MISSING) ? "probe" : need == WRITE ? "write" : "read", absolute, real);
    // 范围外的读取一律回答「不存在」：一是探不出范围外有没有某个文件（在不在都是同一个回答，和引擎护栏一个规矩）；
    // 二是 bash 这类程序启动时会去找一些其实不存在的配置文件（Termux 的 bash 会去找它自己前缀下的 bash.bashrc），
    //    回答「没权限」它会当成错误打印出来，模型的每条命令输出里都会多一行。
    return verdict(need == READ ? ENOENT : EACCES);
}

/* ── libc 门口的包装 ────────────────────────────────────────────────────── */

/* 「真正的函数」怎么找：glibc 版用 next-symbol.h 里的 next_symbol（自己查符号表，不经过 libdl、不分配内存，
 * 1.6.8 起；原因见那个文件头）；安卓版还是 dlsym。 */
#ifdef ZC_GLIBC
#define REAL(name) (r_##name ? r_##name : (r_##name = (typeof(r_##name))next_symbol(#name)))
#else
#define REAL(name) (r_##name ? r_##name : (r_##name = (typeof(r_##name))dlsym(RTLD_NEXT, #name)))
#endif
#define DEFINE_REAL(type, name, parameters) static type (*r_##name) parameters

static int flags_need_write(int flags) {
    return (flags & (O_WRONLY | O_RDWR | O_CREAT | O_TRUNC | O_APPEND)) != 0;
}

static int mode_need_write(const char *mode) {
    return mode && strpbrk(mode, "wa+") != NULL;
}

DEFINE_REAL(int, open, (const char *, int, ...));
DEFINE_REAL(int, openat, (int, const char *, int, ...));
DEFINE_REAL(int, open64, (const char *, int, ...));
DEFINE_REAL(int, openat64, (int, const char *, int, ...));
DEFINE_REAL(int, __open_2, (const char *, int));
DEFINE_REAL(int, __openat_2, (int, const char *, int));
DEFINE_REAL(int, creat, (const char *, mode_t));
DEFINE_REAL(int, creat64, (const char *, mode_t));
DEFINE_REAL(FILE *, fopen, (const char *, const char *));
DEFINE_REAL(FILE *, fopen64, (const char *, const char *));
DEFINE_REAL(FILE *, freopen, (const char *, const char *, FILE *));
DEFINE_REAL(FILE *, freopen64, (const char *, const char *, FILE *));
DEFINE_REAL(DIR *, opendir, (const char *));
DEFINE_REAL(int, scandir, (const char *, struct dirent ***, int (*)(const struct dirent *), int (*)(const struct dirent **, const struct dirent **)));
DEFINE_REAL(int, scandirat, (int, const char *, struct dirent ***, int (*)(const struct dirent *), int (*)(const struct dirent **, const struct dirent **)));
DEFINE_REAL(int, fstatat, (int, const char *, struct stat *, int));
#ifdef ZC_GLIBC
DEFINE_REAL(int, __fxstatat, (int, int, const char *, struct stat *, int));
#endif
DEFINE_REAL(int, access, (const char *, int));
DEFINE_REAL(int, faccessat, (int, const char *, int, int));
DEFINE_REAL(ssize_t, readlink, (const char *, char *, size_t));
DEFINE_REAL(ssize_t, readlinkat, (int, const char *, char *, size_t));
DEFINE_REAL(ssize_t, __readlink_chk, (const char *, char *, size_t, size_t));
DEFINE_REAL(ssize_t, __readlinkat_chk, (int, const char *, char *, size_t, size_t));
DEFINE_REAL(char *, realpath, (const char *, char *));
DEFINE_REAL(int, unlink, (const char *));
DEFINE_REAL(int, unlinkat, (int, const char *, int));
DEFINE_REAL(int, rmdir, (const char *));
DEFINE_REAL(int, remove, (const char *));
DEFINE_REAL(int, mkdir, (const char *, mode_t));
DEFINE_REAL(int, mkdirat, (int, const char *, mode_t));
DEFINE_REAL(int, rename, (const char *, const char *));
DEFINE_REAL(int, renameat, (int, const char *, int, const char *));
DEFINE_REAL(int, renameat2, (int, const char *, int, const char *, unsigned int));
DEFINE_REAL(int, link, (const char *, const char *));
DEFINE_REAL(int, linkat, (int, const char *, int, const char *, int));
DEFINE_REAL(int, symlink, (const char *, const char *));
DEFINE_REAL(int, symlinkat, (const char *, int, const char *));
DEFINE_REAL(int, chmod, (const char *, mode_t));
DEFINE_REAL(int, fchmodat, (int, const char *, mode_t, int));
DEFINE_REAL(int, lchmod, (const char *, mode_t));
DEFINE_REAL(int, chown, (const char *, uid_t, gid_t));
DEFINE_REAL(int, lchown, (const char *, uid_t, gid_t));
DEFINE_REAL(int, fchownat, (int, const char *, uid_t, gid_t, int));
DEFINE_REAL(int, utimensat, (int, const char *, const struct timespec[2], int));
DEFINE_REAL(int, utimes, (const char *, const struct timeval[2]));
DEFINE_REAL(int, lutimes, (const char *, const struct timeval[2]));
DEFINE_REAL(int, truncate, (const char *, off_t));
DEFINE_REAL(int, truncate64, (const char *, off64_t));
DEFINE_REAL(int, mknod, (const char *, mode_t, dev_t));
DEFINE_REAL(int, mknodat, (int, const char *, mode_t, dev_t));
DEFINE_REAL(int, mkfifo, (const char *, mode_t));
DEFINE_REAL(int, mkfifoat, (int, const char *, mode_t));
DEFINE_REAL(int, mkstemp, (char *));
DEFINE_REAL(int, mkostemp, (char *, int));
DEFINE_REAL(int, mkstemps, (char *, int));
DEFINE_REAL(int, mkostemps, (char *, int, int));
DEFINE_REAL(char *, mkdtemp, (char *));
DEFINE_REAL(int, execve, (const char *, char *const[], char *const[]));
DEFINE_REAL(int, fexecve, (int, char *const[], char *const[]));
DEFINE_REAL(int, posix_spawn, (pid_t *, const char *, const posix_spawn_file_actions_t *, const posix_spawnattr_t *, char *const[], char *const[]));
DEFINE_REAL(int, posix_spawnp, (pid_t *, const char *, const posix_spawn_file_actions_t *, const posix_spawnattr_t *, char *const[], char *const[]));
DEFINE_REAL(int, system, (const char *));
DEFINE_REAL(FILE *, popen, (const char *, const char *));
DEFINE_REAL(int, unsetenv, (const char *));
DEFINE_REAL(int, setenv, (const char *, const char *, int));
DEFINE_REAL(int, putenv, (char *));

/* 每个包装都一样：先判（judge 在「正在自己内部调用」时自己会放行），不让就报错；让就交给真的。 */
#define BEGIN(return_type, name, parameters) return_type name parameters {
#define DENY(code) do { errno = (code); return -1; } while (0)

/** fopen 的模式串对应的打开标志（只分「追加 / 截断 / 读写」这几样，够 judge 里那一条用）。 */
static int mode_open_flags(const char *mode) {
    int flags = O_WRONLY;
    if (mode && strchr(mode, 'a')) flags = (flags & ~O_WRONLY) | O_APPEND;
    if (mode && strchr(mode, 'w')) flags |= O_TRUNC;
    if (mode && strchr(mode, '+')) flags |= O_RDWR;
    return flags;
}

/* open 那一族：把这一下的原始标志也告诉 judge（只有「Node 文件护栏自己的记录、只追加」那一条用，见 judge）。 */
static int judge_open(int dirfd, const char *path, int flags) {
    int write = flags_need_write(flags);
    t_open_flags = write ? flags : 0;
    return judge(dirfd, path, write ? WRITE : READ, write ? 0 : DIRS_OK);
}

static int judge_mode(int dirfd, const char *path, const char *mode) {
    int write = mode_need_write(mode);
    t_open_flags = write ? mode_open_flags(mode) : 0;
    return judge(dirfd, path, write ? WRITE : READ, write ? 0 : DIRS_OK);
}

VIS BEGIN(int, open, (const char *path, int flags, ...))
    mode_t mode = 0;
    if (flags & O_CREAT) { va_list arguments; va_start(arguments, flags); mode = va_arg(arguments, mode_t); va_end(arguments); }
    int refused = judge_open(AT_FDCWD, path, flags);
    if (refused) DENY(refused);
    return REAL(open)(path, flags, mode);
}

VIS BEGIN(int, openat, (int dirfd, const char *path, int flags, ...))
    mode_t mode = 0;
    if (flags & O_CREAT) { va_list arguments; va_start(arguments, flags); mode = va_arg(arguments, mode_t); va_end(arguments); }
    int refused = judge_open(dirfd, path, flags);
    if (refused) DENY(refused);
    return REAL(openat)(dirfd, path, flags, mode);
}

VIS BEGIN(int, open64, (const char *path, int flags, ...))
    mode_t mode = 0;
    if (flags & O_CREAT) { va_list arguments; va_start(arguments, flags); mode = va_arg(arguments, mode_t); va_end(arguments); }
    int refused = judge_open(AT_FDCWD, path, flags);
    if (refused) DENY(refused);
    return REAL(open64)(path, flags, mode);
}

VIS BEGIN(int, openat64, (int dirfd, const char *path, int flags, ...))
    mode_t mode = 0;
    if (flags & O_CREAT) { va_list arguments; va_start(arguments, flags); mode = va_arg(arguments, mode_t); va_end(arguments); }
    int refused = judge_open(dirfd, path, flags);
    if (refused) DENY(refused);
    return REAL(openat64)(dirfd, path, flags, mode);
}

VIS BEGIN(int, creat, (const char *path, mode_t mode))
    int refused = judge(AT_FDCWD, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(creat)(path, mode);
}

VIS BEGIN(int, creat64, (const char *path, mode_t mode))
    int refused = judge(AT_FDCWD, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(creat64)(path, mode);
}

/*
 * 加固版本的打开（1.6.4）。编译器开着检查（_FORTIFY_SOURCE）时，只带两个参数的 open / openat 会被换成这两个函数，
 * 而 libc 里的这两个函数不走上面拦着的 open / openat：2026-12-10 在模拟器上实测，只拦 open / openat / fopen 时，
 * 经它们打开文件护栏毫无察觉。随包的 git 和 patch 都引用了它们。
 * 它们的参数里没有 mode，按约定 flags 不可能带 O_CREAT，所以一律按读取判。判定和 open 一模一样，规则还是同一份。
 */
VIS BEGIN(int, __open_2, (const char *path, int flags))
    int refused = judge_open(AT_FDCWD, path, flags);
    if (refused) DENY(refused);
    return REAL(__open_2)(path, flags);
}

VIS BEGIN(int, __openat_2, (int dirfd, const char *path, int flags))
    int refused = judge_open(dirfd, path, flags);
    if (refused) DENY(refused);
    return REAL(__openat_2)(dirfd, path, flags);
}

VIS BEGIN(FILE *, fopen, (const char *path, const char *mode))
    int refused = judge_mode(AT_FDCWD, path, mode);
    if (refused) { errno = refused; return NULL; }
    return REAL(fopen)(path, mode);
}

VIS BEGIN(FILE *, fopen64, (const char *path, const char *mode))
    int refused = judge_mode(AT_FDCWD, path, mode);
    if (refused) { errno = refused; return NULL; }
    return REAL(fopen64)(path, mode);
}

VIS BEGIN(FILE *, freopen, (const char *path, const char *mode, FILE *stream))
    int refused = judge_mode(AT_FDCWD, path, mode);
    if (refused) { errno = refused; return NULL; }
    return REAL(freopen)(path, mode, stream);
}

VIS BEGIN(FILE *, freopen64, (const char *path, const char *mode, FILE *stream))
    int refused = judge_mode(AT_FDCWD, path, mode);
    if (refused) { errno = refused; return NULL; }
    return REAL(freopen64)(path, mode, stream);
}

VIS BEGIN(DIR *, opendir, (const char *path))
    int refused = judge(AT_FDCWD, path, READ, 0);
    if (refused) { errno = refused; return NULL; }
    return REAL(opendir)(path);
}

VIS BEGIN(int, scandir, (const char *path, struct dirent ***list, int (*filter)(const struct dirent *), int (*compare)(const struct dirent **, const struct dirent **)))
    int refused = judge(AT_FDCWD, path, READ, 0);
    if (refused) DENY(refused);
    return REAL(scandir)(path, list, filter, compare);
}

VIS BEGIN(int, scandirat, (int dirfd, const char *path, struct dirent ***list, int (*filter)(const struct dirent *), int (*compare)(const struct dirent **, const struct dirent **)))
    int refused = judge(dirfd, path, READ, 0);
    if (refused) DENY(refused);
    return REAL(scandirat)(dirfd, path, list, filter, compare);
}

/** 「问在不在」的调用：先让真的去查；查到的是目录就放行（引擎护栏也放行，不然工具逐级往上找配置会崩）；
 *  查到的是范围外的文件，回答「不存在」；本来就不存在的照旧。 */
static int after_probe(int result, const struct stat *info, int dirfd, const char *path) {
    if (g_mode == MODE_OFF || t_inside) return result;
    if (result == 0 && info && !S_ISDIR(info->st_mode)) {
        int refused = judge(dirfd, path, READ, DIRS_OK | AS_MISSING);
        if (refused) DENY(refused);
    }
    return result;
}

/**
 * 真的 fstatat。glibc 2.31 的 libc.so.6 不导出 fstatat（2.33 起才导出），而是导出 __fxstatat；
 * 直接 dlsym(RTLD_NEXT, "fstatat") 会得到 NULL，导致 access/faccessat 成功路径立刻段错误。
 * 非 glibc（安卓）照旧走 REAL(fstatat)。
 */
static int real_fstatat(int dirfd, const char *path, struct stat *info, int flags) {
#ifdef ZC_GLIBC
    if (REAL(fstatat)) return REAL(fstatat)(dirfd, path, info, flags);
    if (REAL(__fxstatat)) return REAL(__fxstatat)(_STAT_VER, dirfd, path, info, flags);
    return (int)syscall(SYS_newfstatat, dirfd, path, info, flags);
#else
    return REAL(fstatat)(dirfd, path, info, flags);
#endif
}

VIS int fstatat(int dirfd, const char *path, struct stat *info, int flags) {
    if (t_inside) return real_fstatat(dirfd, path, info, flags);
    int result = real_fstatat(dirfd, path, info, flags);
    return after_probe(result, result == 0 ? info : NULL, dirfd, path);
}

VIS int access(const char *path, int mode) {
    if (t_inside) return REAL(access)(path, mode);
    // 问「能不能写」按写判、其余（读、执行）按读判；单问「在不在」的走下面探知的规矩。
    if (mode & W_OK) {
        int refused = judge(AT_FDCWD, path, WRITE, 0);
        if (refused) DENY(refused);
    }
    int result = REAL(access)(path, mode);
    if (result == 0) {
        struct stat info;
        if (real_fstatat(AT_FDCWD, path, &info, 0) == 0) return after_probe(result, &info, AT_FDCWD, path);
    }
    return result;
}

VIS int faccessat(int dirfd, const char *path, int mode, int flags) {
    if (t_inside) return REAL(faccessat)(dirfd, path, mode, flags);
    if (mode & W_OK) {
        int refused = judge(dirfd, path, WRITE, 0);
        if (refused) DENY(refused);
    }
    int result = REAL(faccessat)(dirfd, path, mode, flags);
    if (result == 0) {
        struct stat info;
        if (real_fstatat(dirfd, path, &info, 0) == 0) return after_probe(result, &info, dirfd, path);
    }
    return result;
}

VIS BEGIN(ssize_t, readlink, (const char *path, char *buffer, size_t capacity))
    int refused = judge(AT_FDCWD, path, READ, DIRS_OK | AS_MISSING);
    if (refused) DENY(refused);
    return REAL(readlink)(path, buffer, capacity);
}

VIS BEGIN(ssize_t, readlinkat, (int dirfd, const char *path, char *buffer, size_t capacity))
    int refused = judge(dirfd, path, READ, DIRS_OK | AS_MISSING);
    if (refused) DENY(refused);
    return REAL(readlinkat)(dirfd, path, buffer, capacity);
}

/* 读符号链接的加固版本（多一个参数：缓冲区的大小）。和上面两个同一回事：libc 里它们不走 readlink / readlinkat。 */
VIS BEGIN(ssize_t, __readlink_chk, (const char *path, char *buffer, size_t capacity, size_t buffer_size))
    int refused = judge(AT_FDCWD, path, READ, DIRS_OK | AS_MISSING);
    if (refused) DENY(refused);
    return REAL(__readlink_chk)(path, buffer, capacity, buffer_size);
}

VIS BEGIN(ssize_t, __readlinkat_chk, (int dirfd, const char *path, char *buffer, size_t capacity, size_t buffer_size))
    int refused = judge(dirfd, path, READ, DIRS_OK | AS_MISSING);
    if (refused) DENY(refused);
    return REAL(__readlinkat_chk)(dirfd, path, buffer, capacity, buffer_size);
}

VIS BEGIN(char *, realpath, (const char *path, char *resolved))
    int refused = judge(AT_FDCWD, path, READ, DIRS_OK);
    if (refused) { errno = refused; return NULL; }
    return REAL(realpath)(path, resolved);
}

VIS BEGIN(int, unlink, (const char *path))
    int refused = judge(AT_FDCWD, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(unlink)(path);
}

VIS BEGIN(int, unlinkat, (int dirfd, const char *path, int flags))
    int refused = judge(dirfd, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(unlinkat)(dirfd, path, flags);
}

VIS BEGIN(int, rmdir, (const char *path))
    int refused = judge(AT_FDCWD, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(rmdir)(path);
}

/*
 * remove(3)：glibc / bionic 的 remove 在 libc 内部直接发 unlinkat / rmdir 系统调用，不经过上面钩住的
 * unlink / unlinkat / rmdir 包装。Lua 的 os.remove 正是调 libc 的 remove（liblua5.4.so.0 的 dynsym 是
 * UND remove@GLIBC_2.17）——不包 remove，Lua os.remove 就能绕过 judge 删掉窄权限范围外的文件。
 * 与 unlink / rmdir 完全同口径：按 WRITE、flags 0 判，拒绝时返回 EACCES（读拒绝按 judge 规则为 ENOENT），放行后调真的 remove。
 */
VIS BEGIN(int, remove, (const char *path))
    int refused = judge(AT_FDCWD, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(remove)(path);
}

VIS BEGIN(int, mkdir, (const char *path, mode_t mode))
    // 已经是个目录：交给真的，它会报「已存在」。mkdir -p（和各种「递归建目录」）是从根往下一层层试的，
    // 靠这个继续往下走；这里要是拦了，装依赖包这类操作会全挂。
    if (existing_directory(AT_FDCWD, path)) return REAL(mkdir)(path, mode);
    int refused = judge(AT_FDCWD, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(mkdir)(path, mode);
}

VIS BEGIN(int, mkdirat, (int dirfd, const char *path, mode_t mode))
    if (existing_directory(dirfd, path)) return REAL(mkdirat)(dirfd, path, mode);
    int refused = judge(dirfd, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(mkdirat)(dirfd, path, mode);
}

VIS BEGIN(int, rename, (const char *from, const char *to))
    int refused = judge(AT_FDCWD, from, WRITE, 0) ?: judge(AT_FDCWD, to, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(rename)(from, to);
}

VIS BEGIN(int, renameat, (int fromfd, const char *from, int tofd, const char *to))
    int refused = judge(fromfd, from, WRITE, 0) ?: judge(tofd, to, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(renameat)(fromfd, from, tofd, to);
}

VIS BEGIN(int, renameat2, (int fromfd, const char *from, int tofd, const char *to, unsigned int flags))
    int refused = judge(fromfd, from, WRITE, 0) ?: judge(tofd, to, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(renameat2)(fromfd, from, tofd, to, flags);
}

/*
 * 硬链接：源那一下按**写**判（2026-12-13 改，以前按读判）。受保护目录是可读的，按读判就放行了：把 files/run/guard-rules.json、
 * 引擎代码、装好的工具硬链接到工作区，再往工作区里那个名字写——硬链接有自己的路径，之后每一下判的都是工作区那条，
 * 看不出是同一个文件，受保护的内容就这样被改掉。所以只有可写范围里的文件才许被硬链接；受保护的、秘密的、范围外的一律不许。
 * 普通用法不受影响：pnpm 从它的 store 往 node_modules 里链，store 在主目录下（可写范围），照常。
 * rename / renameat 的源本来就是按写判的：把一个东西从受保护目录挪走，就是改它。
 */
VIS BEGIN(int, link, (const char *from, const char *to))
    int refused = judge(AT_FDCWD, from, WRITE, 0) ?: judge(AT_FDCWD, to, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(link)(from, to);
}

VIS BEGIN(int, linkat, (int fromfd, const char *from, int tofd, const char *to, int flags))
    int refused = judge(fromfd, from, WRITE, 0) ?: judge(tofd, to, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(linkat)(fromfd, from, tofd, to, flags);
}

VIS BEGIN(int, symlink, (const char *target, const char *linkpath))
    // 指向哪儿只是一个字符串（真正的访问发生在跟着链接走的时候）；这里只管链接本身建在哪里。
    int refused = judge(AT_FDCWD, linkpath, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(symlink)(target, linkpath);
}

VIS BEGIN(int, symlinkat, (const char *target, int dirfd, const char *linkpath))
    int refused = judge(dirfd, linkpath, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(symlinkat)(target, dirfd, linkpath);
}

VIS BEGIN(int, chmod, (const char *path, mode_t mode))
    int refused = judge(AT_FDCWD, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(chmod)(path, mode);
}

VIS BEGIN(int, fchmodat, (int dirfd, const char *path, mode_t mode, int flags))
    int refused = judge(dirfd, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(fchmodat)(dirfd, path, mode, flags);
}

VIS BEGIN(int, lchmod, (const char *path, mode_t mode))
    int refused = judge(AT_FDCWD, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(lchmod)(path, mode);
}

VIS BEGIN(int, chown, (const char *path, uid_t owner, gid_t group))
    int refused = judge(AT_FDCWD, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(chown)(path, owner, group);
}

VIS BEGIN(int, lchown, (const char *path, uid_t owner, gid_t group))
    int refused = judge(AT_FDCWD, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(lchown)(path, owner, group);
}

VIS BEGIN(int, fchownat, (int dirfd, const char *path, uid_t owner, gid_t group, int flags))
    int refused = judge(dirfd, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(fchownat)(dirfd, path, owner, group, flags);
}

VIS BEGIN(int, utimensat, (int dirfd, const char *path, const struct timespec times[2], int flags))
    int refused = path ? judge(dirfd, path, WRITE, 0) : 0;
    if (refused) DENY(refused);
    return REAL(utimensat)(dirfd, path, times, flags);
}

VIS BEGIN(int, utimes, (const char *path, const struct timeval times[2]))
    int refused = judge(AT_FDCWD, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(utimes)(path, times);
}

VIS BEGIN(int, lutimes, (const char *path, const struct timeval times[2]))
    int refused = judge(AT_FDCWD, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(lutimes)(path, times);
}

VIS BEGIN(int, truncate, (const char *path, off_t length))
    int refused = judge(AT_FDCWD, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(truncate)(path, length);
}

VIS BEGIN(int, truncate64, (const char *path, off64_t length))
    int refused = judge(AT_FDCWD, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(truncate64)(path, length);
}

VIS BEGIN(int, mknod, (const char *path, mode_t mode, dev_t device))
    int refused = judge(AT_FDCWD, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(mknod)(path, mode, device);
}

VIS BEGIN(int, mknodat, (int dirfd, const char *path, mode_t mode, dev_t device))
    int refused = judge(dirfd, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(mknodat)(dirfd, path, mode, device);
}

VIS BEGIN(int, mkfifo, (const char *path, mode_t mode))
    int refused = judge(AT_FDCWD, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(mkfifo)(path, mode);
}

VIS BEGIN(int, mkfifoat, (int dirfd, const char *path, mode_t mode))
    int refused = judge(dirfd, path, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(mkfifoat)(dirfd, path, mode);
}

VIS BEGIN(int, mkstemp, (char *template))
    int refused = judge(AT_FDCWD, template, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(mkstemp)(template);
}

VIS BEGIN(int, mkostemp, (char *template, int flags))
    int refused = judge(AT_FDCWD, template, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(mkostemp)(template, flags);
}

VIS BEGIN(int, mkstemps, (char *template, int suffix_length))
    int refused = judge(AT_FDCWD, template, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(mkstemps)(template, suffix_length);
}

VIS BEGIN(int, mkostemps, (char *template, int suffix_length, int flags))
    int refused = judge(AT_FDCWD, template, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(mkostemps)(template, suffix_length, flags);
}

VIS BEGIN(char *, mkdtemp, (char *template))
    int refused = judge(AT_FDCWD, template, WRITE, 0);
    if (refused) { errno = refused; return NULL; }
    return REAL(mkdtemp)(template);
}

/** 启动器用：这个文件能不能当「程序」加载——必须在允许写的范围里，而且不在受保护的目录里。没有规则时不限。 */
VIS int zc_guard_allows_load(const char *path) {
    if (g_mode == MODE_OFF || !path || !path[0]) return 1;
    char absolute[PATH_MAX];
    if (make_absolute(AT_FDCWD, path, absolute, sizeof absolute) != 0) return 0;
    char real[PATH_MAX];
    t_inside = 1;
    int resolved = resolve_real(absolute, real, sizeof real);
    t_inside = 0;
    // 解析不出真实路径（见 resolve_real）：说不清就不给加载。
    return resolved == 0 && grade_of(real) == GRADE_RW && !is_protected(real);
}

/* ── 启动别的程序 ───────────────────────────────────────────────────────── */

static const char *base_name(const char *path) {
    const char *slash = strrchr(path, '/');
    return slash ? slash + 1 : path;
}

static int is_one_of(const char *name, const char *const *names, int count) {
    for (int i = 0; i < count; i++) if (strcmp(name, names[i]) == 0) return 1;
    return 0;
}

static int starts_with(const char *text, const char *prefix) { return strncmp(text, prefix, strlen(prefix)) == 0; }

/** 只有命令位置上（去掉 env、sudo、command 这些前缀之后）才是要跑的程序。 */
static const char *const POWER_COMMANDS[] = {"reboot", "shutdown", "poweroff", "halt"};
static const char *const DISK_TOOLS[] = {"blkdiscard", "wipefs", "sgdisk", "sfdisk", "fdisk", "gdisk", "parted", "flash_image", "erase_image", "flash_eraseall", "mtd"};

/** mkfs、mke2fs、make_ext4fs 这一类。 */
static int is_mkfs(const char *name) {
    static const char *const prefixes[] = {"mkfs", "newfs_msdos", "make_ext4fs", "make_f2fs", "mkdosfs", "mkexfatfs", "mkntfs", "mke2fs", "mkswap"};
    for (size_t i = 0; i < sizeof prefixes / sizeof prefixes[0]; i++) if (starts_with(name, prefixes[i])) return 1;
    return 0;
}

/** /dev/null、/dev/urandom 这些随便用；别的设备节点（块设备、分区）不许往里写。 */
static int is_plain_device(const char *text) {
    static const char *const benign[] = {"/dev/null", "/dev/zero", "/dev/random", "/dev/urandom", "/dev/stdout", "/dev/stderr", "/dev/stdin", "/dev/tty", "/dev/ptmx", "/dev/fd/"};
    for (size_t i = 0; i < sizeof benign / sizeof benign[0]; i++) if (starts_with(text, benign[i])) return 1;
    return 0;
}

/** 系统应用的包名（和命令底线里的 SYSTEM_PACKAGE 是同一串）。 */
static int is_system_package(const char *name) {
    static const char *const prefixes[] = {"android", "com.android.", "com.google.android.", "com.google.", "com.qualcomm.", "com.qti.", "com.mediatek.", "com.miui.", "com.xiaomi.", "com.huawei.", "com.hihonor.", "com.honor.", "com.samsung.", "com.sec.", "com.oplus.", "com.coloros.", "com.oppo.", "com.heytap.", "com.vivo.", "com.bbk.", "com.iqoo.", "com.oneplus.", "com.realme.", "com.meizu.", "com.lenovo.", "com.motorola.", "com.zte.", "com.nubia.", "com.transsion.", "com.asus.", "com.sony.", "com.lge.", "com.nothing.", "org.codeaurora.", "vendor."};
    for (size_t i = 0; i < sizeof prefixes / sizeof prefixes[0]; i++) if (starts_with(name, prefixes[i])) return 1;
    return 0;
}

/**
 * 命令底线里「按动作判」的那一部分（规则见 engine/hardline.cjs 的 checkSimple，这里只搬能在这一层判的）：
 * 要跑的程序是重启 / 关机，是格式化 / 分区工具，是恢复出厂，是卸载系统应用、删系统设置——不让它启动。
 * 返回拒绝的原因，或者 NULL。
 *
 * 这里不看命令文本（那是 hardline.cjs 的事），所以 `r=reboot` 再 `$r`、套几层 sh -c，到最后那一下都跑不掉。
 */
static const char *exec_refusal(const char *path, char *const argv[]) {
    const char *name = base_name(path);
    if (is_one_of(name, POWER_COMMANDS, (int)(sizeof POWER_COMMANDS / sizeof POWER_COMMANDS[0]))) return "重启或关机";
    if (is_one_of(name, DISK_TOOLS, (int)(sizeof DISK_TOOLS / sizeof DISK_TOOLS[0]))) return "改写磁盘分区或闪存";
    if (is_mkfs(name)) return "格式化";
    if (strcmp(name, "su") == 0) return "切换成 root";
    if (strcmp(name, "wipe") == 0) return "抹掉手机数据";
    size_t count = 0;
    while (argv && argv[count]) count++;
    const char *first = count > 1 ? argv[1] : "";
    const char *second = count > 2 ? argv[2] : "";
    if (strcmp(name, "recovery") == 0) {
        for (size_t i = 1; i < count; i++) if (strstr(argv[i], "wipe")) return "抹掉手机数据";
    }
    if (strcmp(name, "svc") == 0 && strcmp(first, "power") == 0 && (strcmp(second, "reboot") == 0 || strcmp(second, "shutdown") == 0)) return "重启或关机";
    if (strcmp(name, "setprop") == 0 && strcmp(first, "sys.powerctl") == 0) return "重启或关机";
    if (strcmp(name, "cmd") == 0) {
        if (strcmp(first, "power") == 0 && (strcmp(second, "reboot") == 0 || strcmp(second, "shutdown") == 0 || strcmp(second, "reboot-safe-mode") == 0)) return "重启或关机";
        if (strcmp(first, "settings") == 0 && strcmp(second, "delete") == 0) return "删除系统设置";
    }
    if (strcmp(name, "settings") == 0 && strcmp(first, "delete") == 0) return "删除系统设置";
    if (strcmp(name, "content") == 0 && strcmp(first, "delete") == 0) {
        for (size_t i = 0; i < count; i++) if (strstr(argv[i], "content://settings")) return "删除系统设置";
    }
    if (strcmp(name, "am") == 0) {
        for (size_t i = 0; i < count; i++) {
            if (strstr(argv[i], "MASTER_CLEAR") || strstr(argv[i], "FACTORY_RESET")) return "恢复出厂";
            if (strstr(argv[i], "action.REBOOT") || strstr(argv[i], "REQUEST_SHUTDOWN")) return "重启或关机";
        }
    }
    const char *const *package_args = NULL;
    size_t package_count = 0;
    if (strcmp(name, "pm") == 0) { package_args = (const char *const *)argv + 1; package_count = count - 1; }
    else if (strcmp(name, "cmd") == 0 && strcmp(first, "package") == 0) { package_args = (const char *const *)argv + 2; package_count = count > 2 ? count - 2 : 0; }
    if (package_args && package_count > 0) {
        if (strcmp(package_args[0], "uninstall-system-updates") == 0) return "卸载系统应用的更新";
        if (strcmp(package_args[0], "uninstall") == 0) {
            // 最后一个不是选项的词就是包名（--user 0、--versionCode N 后面那个不算）。
            const char *package = NULL;
            for (size_t i = 1; i < package_count; i++) {
                if (package_args[i][0] == '-' || (i > 1 && (strcmp(package_args[i - 1], "--user") == 0 || strcmp(package_args[i - 1], "--versionCode") == 0))) continue;
                package = package_args[i];
            }
            if (package && is_system_package(package)) return "卸载系统应用";
        }
    }
    if (strcmp(name, "dd") == 0) {
        for (size_t i = 1; i < count; i++) if (starts_with(argv[i], "of=") && !is_plain_device(argv[i] + 3) && starts_with(argv[i] + 3, "/dev/")) return "往设备节点里写";
    }
    return NULL;
}

/**
 * 「LD_PRELOAD=<guard>:<原来那串里剩下的库>」。原来那串按冒号或空格切开，去掉护栏自己的那两个库和垫片，其余按原顺序接在后面
 * （模型或工具自己要预加载的库照旧有效，只是永远排在护栏后面）。[guard] 为空（给 CLI 启动器的环境）就一条不留：它随后会给工具重新设。
 */
static char *preload_entry(const char *guard, char *const environment[]) {
    if (!guard || !guard[0]) return NULL;
    char rest[PATH_MAX * 2];
    size_t used = 0;
    rest[0] = 0;
    for (size_t i = 0; environment && environment[i]; i++) {
        if (!starts_with(environment[i], "LD_PRELOAD=")) continue;
        char copy[PATH_MAX * 2];
        snprintf(copy, sizeof copy, "%s", environment[i] + strlen("LD_PRELOAD="));
        for (char *item = copy, *next = NULL; item && *item; item = next) {
            next = strpbrk(item, ": \t");
            if (next) *next++ = 0;
            if (!item[0]) continue;
            // 自己这一份、同一目录下的安卓版护栏、垫片都去掉：护栏由这里重新给（永远在最前）；
            // 垫片是给 glibc 程序用的（SIGSYS、路径重定向、DNS），glibc 工具起安卓程序时不能把它带过去。
            if ((g_lib[0] && strcmp(item, g_lib) == 0) || (g_android_guard[0] && strcmp(item, g_android_guard) == 0) || (g_shim[0] && strcmp(item, g_shim) == 0)) continue;
            size_t length = strlen(item);
            if (used + length + 2 >= sizeof rest) continue;
            if (used) rest[used++] = ':';
            memcpy(rest + used, item, length);
            used += length;
            rest[used] = 0;
        }
    }
    char *entry = NULL;
    if (used > 0) {
        if (asprintf(&entry, "LD_PRELOAD=%s:%s", guard, rest) < 0) entry = NULL;
    } else if (asprintf(&entry, "LD_PRELOAD=%s", guard) < 0) entry = NULL;
    return entry;
}

/**
 * 给子进程的环境，按本进程加载时的可信值重新给出护栏的配置，其余照旧（文件头「子进程的环境里护栏的配置是多少」那一段）：
 *   LD_PRELOAD         [preload_entry]。
 *   ZCODE_GUARD_RULES  永远是本进程读的那一份；本进程没有规则文件，子进程也不许有。
 *   ZCODE_GUARD_MODE   只有本进程在「只记录」时才给（那一轮上下要一致）；否则不给，子进程一律真拦。
 * 环境里原来的这三项原样丢弃。env -i、exec -c 会把它们整个清掉——只补回本库、不补规则，子进程就成了
 * 「没有规则、什么都不判」的样子（真机探针抓到过）。
 * 返回的环境里那三项是新拼的，用完由 [free_environment] 放掉；内存不够时返回 NULL（调用方就按原环境起）。
 */
static char **fixed_environment(const char *guard, char *const environment[]) {
    size_t count = 0;
    while (environment && environment[count]) count++;
    char **copy = calloc(count + 5, sizeof(char *));
    if (!copy) return NULL;
    size_t used = 0;
    char *preload = preload_entry(guard, environment);
    if (preload) copy[used++] = preload;
#ifdef ZC_GLIBC
    /* 外置工具这一支：工作区也按本进程启动时的值重新给出。工具（以及工作区里编出来的程序）能改自己的环境，
     * 改完再起一个已装的工具，就能让那个工具按另一个工作区的窄权限跑——护栏只认环境里的 ZCODE_PROJECT_DIR。
     * 这里盖回启动器给本进程的那一个（原始写法，依赖目录的哈希按它算，和启动器、shell 函数一致）。 */
    int pin_project = g_cli_project_raw[0] != 0;
#endif
    for (size_t i = 0; i < count; i++) {
        if (starts_with(environment[i], "LD_PRELOAD=")) continue;
        if (starts_with(environment[i], "ZCODE_GUARD_RULES=") || starts_with(environment[i], "ZCODE_GUARD_MODE=")) continue;
#ifdef ZC_GLIBC
        if (pin_project && starts_with(environment[i], "ZCODE_PROJECT_DIR=")) continue;
#endif
        copy[used++] = environment[i];
    }
    if (g_rules[0]) {
        char *rules = NULL;
        if (asprintf(&rules, "ZCODE_GUARD_RULES=%s", g_rules) >= 0 && rules) copy[used++] = rules;
    }
    if (g_mode == MODE_OBSERVE) {
        char *mode = NULL;
        if (asprintf(&mode, "ZCODE_GUARD_MODE=observe") >= 0 && mode) copy[used++] = mode;
    }
#ifdef ZC_GLIBC
    if (pin_project) {
        char *project = NULL;
        if (asprintf(&project, "ZCODE_PROJECT_DIR=%s", g_cli_project_raw) >= 0 && project) copy[used++] = project;
    }
#endif
    copy[used] = NULL;
    return copy;
}

static void free_environment(char **fixed) {
    if (!fixed) return;
    for (size_t i = 0; fixed[i]; i++) {
        if (starts_with(fixed[i], "LD_PRELOAD=") || starts_with(fixed[i], "ZCODE_GUARD_RULES=") || starts_with(fixed[i], "ZCODE_GUARD_MODE=")) free(fixed[i]);
    }
    free(fixed);
}

/** 这个文件是不是「编成共享库的程序」：ELF、ET_DYN、没有解释器（有解释器的是普通的可执行文件），而且导出了 main。 */
static int is_so_program(const char *path) {
    int fd = (int)syscall(SYS_openat, AT_FDCWD, path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return 0;
    int answer = 0;
    Elf64_Ehdr header;
    if (pread(fd, &header, sizeof header, 0) == (ssize_t)sizeof header && memcmp(header.e_ident, ELFMAG, SELFMAG) == 0 && header.e_type == ET_DYN && header.e_phentsize == sizeof(Elf64_Phdr) && header.e_phnum < 128) {
        Elf64_Phdr *programs = calloc(header.e_phnum, sizeof(Elf64_Phdr));
        if (programs) {
            int has_interpreter = 0;
            Elf64_Phdr *dynamic = NULL;
            if (pread(fd, programs, header.e_phnum * sizeof(Elf64_Phdr), header.e_phoff) == (ssize_t)(header.e_phnum * sizeof(Elf64_Phdr))) {
                for (int i = 0; i < header.e_phnum; i++) {
                    if (programs[i].p_type == PT_INTERP) has_interpreter = 1;
                    if (programs[i].p_type == PT_DYNAMIC) dynamic = &programs[i];
                }
            }
            if (!has_interpreter && dynamic) {
                // 在动态符号表里找 main（程序头里的地址是相对载入地址的；文件里按偏移找对应的位置）。
                size_t dynamic_bytes[32 * 4];
                size_t wanted = dynamic->p_filesz;
                if (wanted > sizeof dynamic_bytes) wanted = sizeof dynamic_bytes;
                if (pread(fd, dynamic_bytes, wanted, dynamic->p_offset) == (ssize_t)wanted) {
                    uintptr_t symbol_table = 0, string_table = 0, string_size = 0, symbol_entry = 24;
                    for (size_t i = 0; i + 1 < wanted / sizeof(size_t); i += 2) {
                        size_t tag = dynamic_bytes[i], value = dynamic_bytes[i + 1];
                        if (tag == 0) break;
                        if (tag == DT_SYMTAB) symbol_table = value;
                        else if (tag == DT_STRTAB) string_table = value;
                        else if (tag == DT_STRSZ) string_size = value;
                        else if (tag == DT_SYMENT) symbol_entry = value;
                    }
                    if (symbol_table && string_table && symbol_entry) {
                        // 把虚地址换成文件偏移：找包住它的那个 LOAD。
                        off_t symbol_offset = -1, string_offset = -1;
                        for (int i = 0; i < header.e_phnum && programs; i++) {
                            if (programs[i].p_type != PT_LOAD) continue;
                            if (symbol_table >= programs[i].p_vaddr && symbol_table < programs[i].p_vaddr + programs[i].p_filesz) symbol_offset = (off_t)(symbol_table - programs[i].p_vaddr + programs[i].p_offset);
                            if (string_table >= programs[i].p_vaddr && string_table < programs[i].p_vaddr + programs[i].p_filesz) string_offset = (off_t)(string_table - programs[i].p_vaddr + programs[i].p_offset);
                        }
                        if (symbol_offset >= 0 && string_offset >= 0) {
                            char *strings = malloc(string_size + 1);
                            if (strings && pread(fd, strings, string_size, string_offset) == (ssize_t)string_size) {
                                strings[string_size] = 0;
                                for (size_t offset = 0; offset + sizeof(Elf64_Sym) <= 4096 * 64; offset += symbol_entry) {
                                    // 符号表紧接着字符串表（惯例是 .dynsym 在 .dynstr 前面）：到字符串表的开头为止。
                                    if (symbol_table + offset >= string_table) break;
                                    Elf64_Sym symbol;
                                    if (pread(fd, &symbol, sizeof symbol, symbol_offset + (off_t)offset) != (ssize_t)sizeof symbol) break;
                                    if (symbol.st_name < string_size && strcmp(strings + symbol.st_name, "main") == 0) { answer = 1; break; }
                                }
                            }
                            free(strings);
                        }
                    }
                }
            }
            free(programs);
        }
    }
    close(fd);
    return answer;
}

/**
 * 执行「编成共享库的程序」时转交给启动器：argv 变成 [启动器, 程序的绝对路径, 原来的参数…]，
 * 程序看到的 argv[0] 还是用户敲的那个名字（启动器负责）。别的程序照常启动。
 */
/** 这个文件的解释器是不是 glibc 的加载器（ld-linux-*）。glibc 程序既不能直接执行（数据目录），也不能经安卓的 linker64 跑。
 *  [path] 相对 [dirfd]（AT_FDCWD 就是当前目录），打开时让内核自己解析。 */
static int glibc_program_on_fd(int fd);

static int is_glibc_program(int dirfd, const char *path) {
    int fd = (int)syscall(SYS_openat, dirfd, path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return -1;
    int answer = glibc_program_on_fd(fd);
    syscall(SYS_close, fd);
    return answer;
}

/**
 * 这个已经打开的文件是不是 glibc 程序：和上面同一回事，只是看描述符不看路径（fexecve 用：那里只有描述符靠得住）。
 * 读不出文件头返回 -1（读不了的文件说不清它是什么，调用方该按「认不出」处理），不是 glibc 程序返回 0，是返回 1。
 */
static int glibc_program_on_fd(int fd) {
    int answer = 0;
    Elf64_Ehdr header;
    if (pread(fd, &header, sizeof header, 0) != (ssize_t)sizeof header) return -1;
    if (memcmp(header.e_ident, ELFMAG, SELFMAG) == 0 && header.e_phnum < 128) {
        Elf64_Phdr *programs = calloc(header.e_phnum, sizeof(Elf64_Phdr));
        if (programs) {
            if (pread(fd, programs, header.e_phnum * sizeof(Elf64_Phdr), header.e_phoff) == (ssize_t)(header.e_phnum * sizeof(Elf64_Phdr))) {
                for (int i = 0; i < header.e_phnum; i++) {
                    if (programs[i].p_type != PT_INTERP) continue;
                    char interpreter[256];
                    size_t size = programs[i].p_filesz < sizeof interpreter - 1 ? (size_t)programs[i].p_filesz : sizeof interpreter - 1;
                    if (pread(fd, interpreter, size, programs[i].p_offset) == (ssize_t)size) {
                        interpreter[size] = 0;
                        if (strstr(interpreter, "ld-linux") || strstr(interpreter, "ld-2.")) answer = 1;
                    }
                }
            }
            free(programs);
        }
    }
    return answer;
}

/** 这个进程自己就是 CLI 的启动器（内核记的 /proc/self/exe）：它把工具交给加载器的那一下要认得出来。 */
static int launched_by_cli_launcher(void) {
    char executable[PATH_MAX];
    return process_executable(executable, sizeof executable) && IS_CLI_LAUNCHER(AT_FDCWD, executable);
}

/**
 * `libld231.so / libld<编号>.so [--library-path 目录] [别的选项] 程序 参数…`：「程序」是第几个参数。看不出来返回 -1。
 * 加载器的选项里带参数的只有 --library-path、--audit、--preload、--argv0；`--` 之后的第一个就是程序。
 */
static int loader_program_index(char *const argv[]) {
    if (!argv || !argv[0]) return -1;
    for (int i = 1; argv[i]; i++) {
        const char *argument = argv[i];
        if (strcmp(argument, "--") == 0) return argv[i + 1] && argv[i + 1][0] ? i + 1 : -1;
        if (strcmp(argument, "--library-path") == 0 || strcmp(argument, "--audit") == 0 || strcmp(argument, "--preload") == 0 || strcmp(argument, "--argv0") == 0) { i++; continue; }
        if (argument[0] != '-') return i;
    }
    return -1;
}

/** 一次起进程的最终样子：可能只是环境被重新给出，也可能整个转交给了别的程序（CLI 启动器、zc-run）。 */
typedef struct {
    const char *path;
    char *const *argv;
    char *const *environment;
    char **arguments;  // 转交时新拼的 argv
    char **fixed;      // 重新给出的环境
} exec_plan;

static void free_plan(exec_plan *plan) {
    free(plan->arguments);
    free_environment(plan->fixed);
    plan->arguments = NULL;
    plan->fixed = NULL;
}

/**
 * 转交给 CLI 的启动器：argv 变成 [启动器, 程序, 从 [first] 起原来的参数…]。内存不够返回 -1。
 *
 * 每一次都记一行。它不受「只记录」的开关控制，这是对的：这是改道、不是拦截——转过去之后工具照样带着 glibc 版护栏跑，
 * 只记录那一轮里 CLI 也得能用。可是改道这件事得在护栏日志里看得见（不然排查「为什么直接敲加载器，出来的是启动器的提示」
 * 没有依据）。每跑一次 CLI 工具一条，量不大。
 */
static int hand_to_cli_launcher(exec_plan *plan, const char *program, char *const argv[], size_t first) {
    size_t count = 0;
    while (argv && argv[count]) count++;
    char **forwarded = calloc(count + 2, sizeof(char *));
    if (!forwarded) return -1;
    size_t used = 0;
    forwarded[used++] = g_cli_launcher;
    forwarded[used++] = (char *)program;
    for (size_t i = first; i < count; i++) forwarded[used++] = argv[i];
    forwarded[used] = NULL;
    plan->arguments = forwarded;
    plan->argv = forwarded;
    logf("交给 CLI 启动器（要执行的是 %s，glibc 程序是 %s）", plan->path, program);
    plan->path = g_cli_launcher;
    return 0;
}

/** 起安卓程序时子进程要带的护栏：安卓版就是自己这一份；glibc 版给自己这一份它加载不了，要带同一目录下的安卓版。 */
#ifdef ZC_GLIBC
#define GUARD_FOR_CHILDREN g_android_guard
#else
#define GUARD_FOR_CHILDREN g_lib
#endif

/**
 * 起进程之前统一要做的（execve、posix_spawn、execveat 都走这里）。返回 0 就按 [plan] 起；-1 是拒绝，errno 已设、记录已写。
 * [path] 是相对 [dirfd] 的那一个（AT_FDCWD 就是当前目录）：查它是不是加载器、是不是 glibc 程序，都让内核按同样的规矩解析。
 *
 * glibc 的程序和 glibc 的加载器只能经 CLI 启动器跑（它核对程序在已装的工具目录里，并带上 glibc 版护栏和垫片）。
 * 加载器自己谁都能直接执行，所以「直接执行加载器」也算在内，`linker64 加载器`、`linker64 glibc 程序` 同理：
 *   - 这个进程就是启动器：那是它把核对过的工具交给加载器，照常；
 *   - 别的进程：转交给启动器。
 * 执行启动器本身时，子进程的环境里不带护栏：启动器要给工具换上另一层，身上带着这一层的话，换的那一步会被
 * 「不许改写 LD_PRELOAD」拦掉（2026-12-13 查到：命令行里跑 libtv，护栏和垫片都没带上，工具等于没有护栏）。
 * 其余的照常起，环境按本进程的可信值重新给出（[fixed_environment]）。
 */
static int plan_exec(int dirfd, const char *path, char *const argv[], char *const environment[], exec_plan *plan) {
    plan->path = path;
    plan->argv = argv;
    plan->environment = environment;
    plan->arguments = NULL;
    plan->fixed = NULL;
    const char *guard = GUARD_FOR_CHILDREN;
    if (g_loader_known && g_cli_known) {
        int loader = IS_GLIBC_LOADER(dirfd, path);
        const char *guest = NULL;  // `linker64 glibc 程序`：要跑的那个程序
        if (!loader && argv && argv[1] && argv[1][0]) {
            const char *name = base_name(path);
            if (strcmp(name, "linker64") == 0 || strcmp(name, "linker") == 0) {
                // argv[1] 是 linker64 自己按它的当前目录去解析的，和 [dirfd] 无关。
                if (IS_GLIBC_LOADER(AT_FDCWD, argv[1])) loader = 1;
                else if (is_glibc_program(AT_FDCWD, argv[1]) == 1) guest = argv[1];
            }
        }
        if (loader) {
            // 加载器的参数里「程序」那一个（`linker64 加载器 …` 时它在 argv[1]）
            int at = argv && argv[1] && argv[1][0] && IS_GLIBC_LOADER(AT_FDCWD, argv[1]) ? 1 : loader_program_index(argv);
            if (launched_by_cli_launcher()) {
                guard = NULL;
            } else {
                const char *program = at >= 0 ? argv[at] : NULL;
                if (!program || !program[0]) {
                    logf("%s exec %s（glibc 的加载器：看不出要跑哪个程序）", g_mode == MODE_OBSERVE ? "WOULD-DENY" : "DENY", path);
                    errno = EACCES;
                    return -1;
                }
                if (hand_to_cli_launcher(plan, program, argv, (size_t)at + 1) != 0) { errno = ENOMEM; return -1; }
                guard = NULL;
            }
        } else if (guest || is_glibc_program(dirfd, path) == 1) {
            // 数据目录里的 glibc 程序直接执行本来就不行（退出码 126）：交给启动器带着护栏跑
            if (hand_to_cli_launcher(plan, guest ? guest : path, argv, guest ? 2 : 1) != 0) { errno = ENOMEM; return -1; }
            guard = NULL;
        } else if (IS_CLI_LAUNCHER(dirfd, path)) {
            guard = NULL;
        }
    }
    if (g_mode != MODE_OFF && g_lib[0]) plan->fixed = fixed_environment(guard, environment);
    plan->environment = plan->fixed ? plan->fixed : environment;
    return 0;
}

VIS int execve(const char *path, char *const argv[], char *const environment[]) {
    if (t_inside || !path || !path[0]) return REAL(execve)(path, argv, environment);
    const char *refused = exec_refusal(path, argv);
    if (refused) {
        logf("%s exec %s (命令底线：%s)", g_mode == MODE_OBSERVE ? "WOULD-DENY" : "DENY", path, refused);
        if (g_mode == MODE_OBSERVE) refused = NULL;
        else DENY(EACCES);
    }
    // glibc 的程序和加载器只能经 CLI 启动器跑、执行启动器时不带这一层、其余子进程的环境按可信值重新给出：都在 plan_exec 里。
    exec_plan plan;
    if (plan_exec(AT_FDCWD, path, argv, environment, &plan) != 0) DENY(EACCES);
    if (g_runner[0] && is_so_program(plan.path)) {
        size_t count = 0;
        while (plan.argv && plan.argv[count]) count++;
        char **forwarded = calloc(count + 4, sizeof(char *));
        if (forwarded) {
            char absolute[PATH_MAX];
            char real[PATH_MAX];
            // 只有在允许写的范围里（工作区、Download）的程序才转交：别处的共享库不是「程序」，不去加载它。
            int inside = make_absolute(AT_FDCWD, plan.path, absolute, sizeof absolute) == 0;
            if (inside) {
                t_inside = 1;
                // 解析不出真实路径（见 resolve_real）就不转交：说不清就不加载。
                inside = resolve_real(absolute, real, sizeof real) == 0 && grade_of(real) == GRADE_RW && !is_protected(real);
                t_inside = 0;
            }
            if (inside) {
                // 启动器的参数：启动器 -- 程序自己的名字（用户敲的那个） 程序的真实路径 参数…
                forwarded[0] = g_runner;
                forwarded[1] = (char *)"--";
                forwarded[2] = count > 0 && plan.argv[0] ? plan.argv[0] : (char *)plan.path;
                forwarded[3] = real;
                for (size_t i = 1; i < count; i++) forwarded[i + 3] = plan.argv[i];
                if (g_verbose) logf("exec %s → 启动器（它是编成共享库的程序）", plan.path);
                int result = REAL(execve)(g_runner, forwarded, plan.environment);
                int code = errno;
                free(forwarded);
                free_plan(&plan);
                errno = code;
                return result;
            }
            free(forwarded);
        }
    }
    int result = REAL(execve)(plan.path, plan.argv, plan.environment);
    int code = errno;
    free_plan(&plan);
    errno = code;
    return result;
}

VIS int execv(const char *path, char *const argv[]) { return execve(path, argv, environ); }
VIS int execvp(const char *file, char *const argv[]) { return execvpe(file, argv, environ); }

VIS int execvpe(const char *file, char *const argv[], char *const environment[]) {
    if (!file || !file[0]) { errno = ENOENT; return -1; }
    if (strchr(file, '/')) return execve(file, argv, environment);
    // 不带斜杠的名字在 PATH 里挨个目录试（照 execvp 的规矩）；每一试都走上面那个 execve。
    const char *search = getenv("PATH");
    char *copy = strdup(search && search[0] ? search : "/system/bin");
    if (!copy) { errno = ENOMEM; return -1; }
    char candidate[PATH_MAX];
    int tried = 0;
    for (char *item = copy, *next = NULL;; item = next) {
        next = strchr(item, ':');
        if (next) *next++ = 0;
        if (!item[0]) item = (char *)".";
        if (snprintf(candidate, sizeof candidate, "%s/%s", item, file) < (int)sizeof candidate) {
            tried = 1;
            execve(candidate, argv, environment);
            if (errno != ENOENT && errno != EACCES && errno != ENOTDIR) break;
        }
        if (!next) break;
    }
    if (!tried) errno = ENOENT;
    free(copy);
    return -1;
}

/*
 * execl / execle / execlp（1.7.0 补的）：和 execv / execvp 一样是「execve 一家」的入口，以前漏了没包到。
 * 漏了的后果（2026-12-17 在 Octave 上碰到）：glibc 的 execl 在 libc 里面直接发 __execve，不经过这里钩住的 execve——
 * 命令底线、glibc 程序和加载器的转交、子进程环境的重新给出（换成安卓版护栏）全绕过去了。外置 Octave 的 system() 走的就是
 * execl，子进程 /system/bin/sh 拿到的是留给 glibc 程序的 LD_PRELOAD（libzcguard31.so），bionic 的 sh 加载不了它，直接起不来
 * （CANNOT LINK EXECUTABLE "sh": cannot locate symbol "__errno_location"）。现在把变长参数收成 argv 数组，后面走和
 * execv / execvp 完全一样的路（execve → plan_exec），一个口子都不留。最多收 256 个参数（含 argv[0]），再多按 E2BIG 报错。
 */
#define EXECL_ARGS_MAX 256

/** 把 execl 一家的变长参数收成以 NULL 结尾的 argv；[with_env] 时再收一个 envp（execle）。收不下返回 -1、errno = E2BIG。 */
static int collect_execl_args(const char *arg0, va_list args, char **argv, int with_env, char *const **environment) {
    size_t count = 0;
    if (arg0) argv[count++] = (char *)arg0;
    for (;;) {
        char *next = va_arg(args, char *);
        if (!next) break;
        if (count + 1 >= EXECL_ARGS_MAX) { errno = E2BIG; return -1; }
        argv[count++] = next;
    }
    argv[count] = NULL;
    *environment = with_env ? va_arg(args, char *const *) : environ;
    return 0;
}

VIS int execl(const char *path, const char *arg, ...) {
    char *argv[EXECL_ARGS_MAX];
    char *const *environment = NULL;
    va_list args;
    va_start(args, arg);
    int built = collect_execl_args(arg, args, argv, 0, &environment);
    va_end(args);
    if (built != 0) return -1;
    return execve(path, argv, environment);
}

VIS int execle(const char *path, const char *arg, ...) {
    char *argv[EXECL_ARGS_MAX];
    char *const *environment = NULL;
    va_list args;
    va_start(args, arg);
    int built = collect_execl_args(arg, args, argv, 1, &environment);
    va_end(args);
    if (built != 0) return -1;
    return execve(path, argv, environment);
}

VIS int execlp(const char *file, const char *arg, ...) {
    char *argv[EXECL_ARGS_MAX];
    char *const *environment = NULL;
    va_list args;
    va_start(args, arg);
    int built = collect_execl_args(arg, args, argv, 0, &environment);
    va_end(args);
    if (built != 0) return -1;
    return execvpe(file, argv, environment);
}

/**
 * 按描述符起进程（fexecve）：描述符背后是哪个文件，只有内核说得清——是不是加载器，比设备号和 inode；
 * 是不是 glibc 程序，读它的内容。读不出内容（O_PATH 打开的描述符，连 /proc/self/fd 也打不开），就说不清它是什么：
 * 说不清就不给起（2026-12-13 之前，读不到 /proc/self/fd 的时候这里什么都不查就放过去了）。
 */
VIS int fexecve(int fd, char *const argv[], char *const environment[]) {
    char link[64], target[PATH_MAX];
    snprintf(link, sizeof link, "/proc/self/fd/%d", fd);
    struct stat info;
    if (syscall(SYS_fstat, fd, &info) != 0) {
        logf("DENY fexecve %s（认不出描述符背后是哪个文件）", link);
        DENY(EACCES);
    }
    // 名字：/proc/self/fd 指到哪儿（命令底线按名字判）。读不到名字就没有按名字判的依据，也不给起。
    ssize_t length = syscall(SYS_readlinkat, AT_FDCWD, link, target, sizeof target - 1);
    if (length <= 0) {
        logf("DENY fexecve %s（认不出描述符背后是哪个文件）", link);
        DENY(EACCES);
    }
    target[length] = 0;
    const char *refused = exec_refusal(target, argv);
    if (refused && g_mode == MODE_ENFORCE) { logf("DENY fexecve %s (命令底线：%s)", target, refused); DENY(EACCES); }
    // 按描述符起进程没法改参数转交：glibc 的程序和加载器只能走 execve 那条路（会被交给 CLI 启动器带着护栏跑）。
    // 这一条不看「只记录」的开关：放过去就是一个没有护栏的进程。
    int is_loader = is_glibc_loader_stat(&info);
    int probe = (int)syscall(SYS_openat, AT_FDCWD, link, O_RDONLY | O_CLOEXEC);
    int guest = probe >= 0 ? glibc_program_on_fd(probe) : -1;
    if (probe >= 0) syscall(SYS_close, probe);
    if (guest < 0) {
        logf("DENY fexecve %s（读不出它的内容，说不清是不是 glibc 程序）", target);
        DENY(EACCES);
    }
    if (is_loader || guest == 1) {
        logf("DENY fexecve %s（glibc 的程序和加载器不能这样起：它们只能经 CLI 启动器跑）", target);
        DENY(EACCES);
    }
    char **fixed = (g_mode != MODE_OFF && g_lib[0]) ? fixed_environment(GUARD_FOR_CHILDREN, environment) : NULL;
    int result = REAL(fexecve)(fd, argv, fixed ? fixed : environment);
    int code = errno;
    free_environment(fixed);
    errno = code;
    return result;
}

/**
 * 真的 execveat。不能只靠「问系统」：glibc 里没有这个函数（2.31 不导出它，glibc 的程序要用只能自己发系统调用——
 * 那就不经过 libc 的门口，这里本来也拦不着），安卓也是 11 起才有。找不到就自己发系统调用；不然一调就是跳到空指针上。
 * glibc 版从 1.6.8 起连 dlsym 都不用了（见 next-symbol.h）：这一处是 glibc 版里最后一个直接 dlsym 的地方。
 */
static int real_execveat(int dirfd, const char *path, char *const argv[], char *const environment[], int flags) {
#ifdef ZC_GLIBC
    int (*real)(int, const char *, char *const[], char *const[], int) = next_symbol("execveat");
#else
    int (*real)(int, const char *, char *const[], char *const[], int) = dlsym(RTLD_NEXT, "execveat");
#endif
    if (real) return real(dirfd, path, argv, environment, flags);
    return (int)syscall(SYS_execveat, dirfd, path, argv, environment, flags);
}

/**
 * execveat：execve 的另一个入口（按目录描述符起进程）。glibc 的程序调不到它（见上），这里是为安卓那一边包的。
 * 不包它的话，编个小程序用它起进程，三件事一起绕过去：命令底线、glibc 的转交、环境重新给出（从 1.5.8 起一直没包，2026-12-13 查到）。
 *
 * 要执行的是哪个文件，全让内核说了算：查加载器、查 glibc 程序，都用原来的参数（相对描述符的，就用「描述符接上原参数」）
 * 让内核去解析，和真正执行时看到的是同一个文件。不拿 make_absolute 收过 `..` 的那一条去查：那条是按字面把 `..` 消掉的，
 * 中间有符号链接时和内核的解析不是一回事（`链接/../../x`：字面上退回到上两层，内核是先跟到链接指向的地方、再一层层退）。
 * 日志里记的是调用方给的原样路径。连它是哪个文件都问不出内核（描述符关了、名字是空的又没带 AT_EMPTY_PATH）：拒绝——
 * 真正的 execveat 遇到这些也执行不了，这里只是把「说不清」和「不行」都当成不给起。
 */
VIS int execveat(int dirfd, const char *path, char *const argv[], char *const environment[], int flags) {
    if (t_inside) return real_execveat(dirfd, path, argv, environment, flags);
    char absolute[PATH_MAX], link[64];
    const char *shown = path ? path : "";   // 记日志用的：原样的路径（make_absolute 收过 `..` 的那一条不一定真被执行，不拿它记）
    const char *named = path;               // 命令底线按名字判，名字从这里来
    const char *file = path;                // 查的时候交给内核解析的
    int at = dirfd;
    if (!path || !path[0]) {
        // 名字是空的、带了 AT_EMPTY_PATH：要执行的就是 dirfd 这个文件本身。path 自己不动：最后真正执行时用的还是它。
        if (!(flags & AT_EMPTY_PATH)) {
            logf("DENY execveat（名字是空的，又没带 AT_EMPTY_PATH：看不出要执行哪个文件）");
            DENY(EACCES);
        }
        snprintf(link, sizeof link, "/proc/self/fd/%d", dirfd);
        ssize_t length = syscall(SYS_readlinkat, AT_FDCWD, link, absolute, sizeof absolute - 1);
        if (length <= 0) {
            logf("DENY execveat %s（认不出描述符背后是哪个文件）", link);
            DENY(EACCES);
        }
        absolute[length] = 0;
        shown = absolute;
        named = absolute;
        file = link;
        at = AT_FDCWD;
    }
    struct stat info;
    if (syscall(SYS_newfstatat, at, file, &info, 0) != 0) {
        logf("DENY execveat %s（认不出要执行的是哪个文件）", shown);
        DENY(EACCES);
    }
    const char *refused = exec_refusal(named, argv);
    if (refused) {
        logf("%s execveat %s (命令底线：%s)", g_mode == MODE_OBSERVE ? "WOULD-DENY" : "DENY", shown, refused);
        if (g_mode == MODE_OBSERVE) refused = NULL;
        else DENY(EACCES);
    }
    int guest = is_glibc_program(at, file);
    if (IS_GLIBC_LOADER(at, file) || guest == 1) {
        logf("DENY execveat %s（glibc 的程序和加载器不能这样起：它们只能经 CLI 启动器跑）", shown);
        DENY(EACCES);
    }
    if (guest < 0) {
        // 读不出它的内容，说不清是不是 glibc 程序：说不清就不给起。
        logf("DENY execveat %s（读不出它的内容，说不清是不是 glibc 程序）", shown);
        DENY(EACCES);
    }
    exec_plan plan;
    if (plan_exec(at, file, argv, environment, &plan) != 0) DENY(EACCES);
    // 这条路上不做「编成共享库的程序」那个转交（那要改参数，这里不碰调用方给的参数）。
    int result = real_execveat(dirfd, path, argv, plan.environment, flags);
    int code = errno;
    free_plan(&plan);
    errno = code;
    return result;
}

/**
 * 在 PATH 里找 [name]（照 execvpe 的规矩：空目录当 `.`），找到第一个「普通文件、并且可执行」的，把它的路径写进 [out]。
 * PATH 取 [environment] 里的（调用方要给子进程的那一份；没有就用 /system/bin）。
 * 只用系统调用，不经过门口的包装：这里只是看一眼，不是真的去访问它。
 */
static int find_on_path(const char *name, char *const environment[], char *out, size_t capacity) {
    const char *search = NULL;
    for (size_t i = 0; !search && environment && environment[i]; i++) {
        if (starts_with(environment[i], "PATH=")) search = environment[i] + 5;
    }
    char *copy = strdup(search && search[0] ? search : "/system/bin");
    if (!copy) return 0;
    int found = 0;
    for (char *item = copy, *next = NULL; !found; item = next) {
        next = strchr(item, ':');
        if (next) *next++ = 0;
        if (!item[0]) item = (char *)".";
        char candidate[PATH_MAX];
        struct stat info;
        if (snprintf(candidate, sizeof candidate, "%s/%s", item, name) < (int)sizeof candidate
            && syscall(SYS_newfstatat, AT_FDCWD, candidate, &info, 0) == 0 && S_ISREG(info.st_mode)
            && syscall(SYS_faccessat, AT_FDCWD, candidate, X_OK, 0) == 0) {
            found = snprintf(out, capacity, "%s", candidate) < (int)capacity;
        }
        if (!next) break;
    }
    free(copy);
    return found;
}

/** posix_spawn 不经过 execve（它在 libc 里面自己起进程），所以这里的检查一个都不能少：命令底线、glibc 的转交、环境。 */
static int spawn_checked(int (*real_spawn)(pid_t *, const char *, const posix_spawn_file_actions_t *, const posix_spawnattr_t *, char *const[], char *const[]), pid_t *pid, const char *path, const posix_spawn_file_actions_t *actions, const posix_spawnattr_t *attributes, char *const argv[], char *const environment[]) {
    const char *refused = t_inside ? NULL : exec_refusal(path, argv);
    if (refused) {
        logf("%s spawn %s (命令底线：%s)", g_mode == MODE_OBSERVE ? "WOULD-DENY" : "DENY", path, refused);
        if (g_mode == MODE_ENFORCE) return EACCES;
    }
    exec_plan plan = { path, argv, environment, NULL, NULL };
    if (!t_inside && plan_exec(AT_FDCWD, path, argv, environment, &plan) != 0) return EACCES;
    int result = real_spawn(pid, plan.path, actions, attributes, plan.argv, plan.environment);
    free_plan(&plan);
    return result;
}

VIS int posix_spawn(pid_t *pid, const char *path, const posix_spawn_file_actions_t *actions, const posix_spawnattr_t *attributes, char *const argv[], char *const environment[]) {
    return spawn_checked(REAL(posix_spawn), pid, path, actions, attributes, argv, environment);
}

VIS int posix_spawnp(pid_t *pid, const char *file, const posix_spawn_file_actions_t *actions, const posix_spawnattr_t *attributes, char *const argv[], char *const environment[]) {
    // 不带斜杠的名字：真的 posix_spawnp 会到 PATH 里去找那个文件，可到了 plan_exec 那里只剩一个名字，认不出它其实是 glibc 的
    // 加载器——把安装库目录放进 PATH，再 posix_spawnp("libld231.so", …)，加载器就直接被执行了（2026-12-13 查到；表里每一套同理）。
    // 所以先照它的规矩在 PATH 里找到那个文件（find_on_path），再按带路径的 posix_spawn 走同一套检查：命令底线、glibc 的转交、环境。
    // 名字里带斜杠的、名字是空的、或者自己内部在用的，照旧交给真的 posix_spawnp；PATH 里一个都找不到也交给它，让它照常报错。
    if (t_inside || !file || !file[0] || strchr(file, '/')) return spawn_checked(REAL(posix_spawnp), pid, file, actions, attributes, argv, environment);
    char found[PATH_MAX];
    if (!find_on_path(file, environment, found, sizeof found)) return spawn_checked(REAL(posix_spawnp), pid, file, actions, attributes, argv, environment);
    return spawn_checked(REAL(posix_spawn), pid, found, actions, attributes, argv, environment);
}

/**
 * 把全局的 environ 换成「按本进程的可信值重新给出的那一份」，给 system() / popen() 用：它们在 libc 里面自己起 /system/bin/sh，
 * 多半不经过这里拦着的 execve / posix_spawn，子进程拿到的是本进程当前的 environ——里面要是被塞进一个 ZCODE_GUARD_MODE=observe，
 * 下一层就成了只记录不拦。换的这一份和原来的一样，只是护栏那三项按可信值重新给（见 fixed_environment）。
 * 返回原来那一份，调用方收尾时换回去（unswap_environ）；不该换（没有规则、正在自己内部用）或者内存不够时返回 NULL，环境没动。
 * 换的那一小会儿里别的线程读 environ，读到的内容是一样的；只有某个线程恰好同时在改环境时，它那一下改动会丢——可以接受。
 */
static char **swap_environ(void) {
    if (g_mode == MODE_OFF || !g_lib[0] || t_inside) return NULL;
    char **fixed = fixed_environment(GUARD_FOR_CHILDREN, environ);
    if (!fixed) return NULL;
    char **saved = environ;
    environ = fixed;
    return saved;
}

static void unswap_environ(char **saved) {
    if (!saved) return;
    char **fixed = environ;
    environ = saved;
    free_environment(fixed);
}

VIS int system(const char *command) {
    char **saved = swap_environ();
    int result = REAL(system)(command);
    unswap_environ(saved);
    return result;
}

VIS FILE *popen(const char *command, const char *mode) {
    char **saved = swap_environ();
    FILE *result = REAL(popen)(command, mode);
    unswap_environ(saved);
    return result;
}

/** 护栏自己的配置：规则文件在哪、「只记录不拦」的开关。它们不该是进程里能改的东西（理由见下面三个包装）。 */
static int is_guard_setting(const char *name) {
    return name && (strcmp(name, "ZCODE_GUARD_RULES") == 0 || strcmp(name, "ZCODE_GUARD_MODE") == 0);
}

/*
 * 这一层不许从环境里拿掉（子进程会丢）；拿掉的动作本身当没发生。真正的保证在 execve 那里：就算环境被整个换掉，起子进程时也会补回来。
 * 护栏自己的配置（ZCODE_GUARD_RULES、ZCODE_GUARD_MODE）也一样不许改、不许拿掉，改和拿掉都当没发生：
 * 起子进程那一步本来就会按可信值重新给出这三项，这里先一步挡掉，是因为 system() / popen() 那条路交接的就是本进程当前的环境，
 * 而且日志里看得到是谁想改。（直接改 environ 数组挡不住，那一条靠 system() / popen() 起进程前的 swap_environ 和 execve 那里兜。）
 */
VIS BEGIN(int, unsetenv, (const char *name))
    if (name && strcmp(name, "LD_PRELOAD") == 0 && g_lib[0]) {
        logf("忽略 unset LD_PRELOAD");
        return 0;
    }
    if (is_guard_setting(name) && g_lib[0]) {
        logf("忽略 unset %s（护栏的配置不许改）", name);
        return 0;
    }
    return REAL(unsetenv)(name);
}

VIS BEGIN(int, setenv, (const char *name, const char *value, int overwrite))
    if (name && strcmp(name, "LD_PRELOAD") == 0 && g_lib[0] && (!value || !strstr(value, g_lib))) {
        logf("忽略改写 LD_PRELOAD");
        return 0;
    }
    if (is_guard_setting(name) && g_lib[0]) {
        logf("忽略改写 %s=%s（护栏的配置不许改）", name, value ? value : "");
        return 0;
    }
    return REAL(setenv)(name, value, overwrite);
}

VIS BEGIN(int, putenv, (char *entry))
    if (entry && starts_with(entry, "LD_PRELOAD=") && g_lib[0] && !strstr(entry, g_lib)) {
        logf("忽略改写 LD_PRELOAD");
        return 0;
    }
    if (entry && g_lib[0]) {
        char name[64];
        size_t length = strcspn(entry, "=");
        if (length < sizeof name) {
            memcpy(name, entry, length);
            name[length] = 0;
            if (is_guard_setting(name)) {
                logf("忽略改写 %s（护栏的配置不许改）", entry);
                return 0;
            }
        }
    }
    return REAL(putenv)(entry);
}

/* ── 系统调用底线 ───────────────────────────────────────────────────────── */

/** 再叠一层 seccomp：下面这些调用直接 EPERM。所有后代进程都带着，去不掉（除非有 root）。 */
static int install_seccomp(void) {
    struct sock_filter program[] = {
        BPF_STMT(BPF_LD + BPF_W + BPF_ABS, offsetof(struct seccomp_data, arch)),
        BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, AUDIT_ARCH_AARCH64, 1, 0),
        BPF_STMT(BPF_RET + BPF_K, SECCOMP_RET_KILL_PROCESS),
        BPF_STMT(BPF_LD + BPF_W + BPF_ABS, offsetof(struct seccomp_data, nr)),
#define DENY_SYSCALL(number) BPF_JUMP(BPF_JMP + BPF_JEQ + BPF_K, (number), 0, 1), BPF_STMT(BPF_RET + BPF_K, SECCOMP_RET_ERRNO | (EPERM & SECCOMP_RET_DATA)),
        DENY_SYSCALL(__NR_reboot) DENY_SYSCALL(__NR_swapon) DENY_SYSCALL(__NR_swapoff) DENY_SYSCALL(__NR_mount) DENY_SYSCALL(__NR_umount2)
        DENY_SYSCALL(__NR_init_module) DENY_SYSCALL(__NR_finit_module) DENY_SYSCALL(__NR_delete_module)
        DENY_SYSCALL(__NR_kexec_load) DENY_SYSCALL(__NR_kexec_file_load)
        DENY_SYSCALL(__NR_ptrace) DENY_SYSCALL(__NR_process_vm_readv) DENY_SYSCALL(__NR_process_vm_writev)
        DENY_SYSCALL(__NR_unshare) DENY_SYSCALL(__NR_setns) DENY_SYSCALL(__NR_chroot)
        DENY_SYSCALL(__NR_bpf) DENY_SYSCALL(__NR_perf_event_open) DENY_SYSCALL(__NR_userfaultfd) DENY_SYSCALL(__NR_open_by_handle_at)
#undef DENY_SYSCALL
        BPF_STMT(BPF_RET + BPF_K, SECCOMP_RET_ALLOW),
    };
    struct sock_fprog filter = { (unsigned short)(sizeof program / sizeof program[0]), program };
    if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) {
        logf("prctl(PR_SET_NO_NEW_PRIVS) 失败：%s", strerror(errno));
        return -1;
    }
    if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &filter) != 0) {
        logf("叠加系统调用底线失败：%s", strerror(errno));
        return -1;
    }
    return 0;
}

/* ── 规则文件 ───────────────────────────────────────────────────────────── */

/** 从 JSON 里取一个字符串数组（[ "…", "…" ]）。只要这一种形状；认不出就当空的。 */
static char **read_array(const char *json, const char *key, int *count) {
    *count = 0;
    char pattern[64];
    snprintf(pattern, sizeof pattern, "\"%s\"", key);
    const char *position = strstr(json, pattern);
    if (!position) return NULL;
    position = strchr(position + strlen(pattern), '[');
    if (!position) return NULL;
    position++;
    char **items = NULL;
    int capacity = 0;
    for (;;) {
        while (*position == ' ' || *position == '\t' || *position == '\n' || *position == '\r' || *position == ',') position++;
        if (*position == ']') break;
        if (*position != '"') break;
        position++;
        char value[PATH_MAX];
        size_t used = 0;
        int done = 0;
        for (; *position && used + 4 < sizeof value; position++) {
            char piece = *position;
            if (piece == '"') { done = 1; break; }
            if (piece == '\\') {
                position++;
                piece = *position;
                if (piece == 'n') piece = '\n';
                else if (piece == 't') piece = '\t';
                else if (piece == 'u') {
                    // \uXXXX：只处理 ASCII 范围的（路径里不会有多余的转义）。
                    unsigned int code = 0;
                    for (int i = 1; i <= 4 && position[1]; i++) { char digit = *++position; code = code * 16 + (digit <= '9' ? digit - '0' : (digit | 32) - 'a' + 10); }
                    piece = code < 128 ? (char)code : '?';
                }
            }
            value[used++] = piece;
        }
        value[used] = 0;
        if (*count == capacity) {
            capacity = capacity ? capacity * 2 : 8;
            items = realloc(items, (size_t)capacity * sizeof(char *));
        }
        items[(*count)++] = strdup(value);
        if (!done) break;
        position++;
    }
    return items;
}

/** 从 JSON 里取一个字符串值（"key": "value"）。格式不对就不动 [out]。 */
static void read_string(const char *json, const char *key, char *out, size_t capacity) {
    char pattern[64];
    snprintf(pattern, sizeof pattern, "\"%s\"", key);
    const char *position = strstr(json, pattern);
    if (!position) return;
    const char *colon = strchr(position + strlen(pattern), ':');
    if (!colon) return;
    const char *quote = strchr(colon, '"');
    if (!quote) return;
    quote++;
    size_t used = 0;
    while (*quote && *quote != '"' && used + 1 < capacity) out[used++] = *quote++;
    out[used] = 0;
}

static char *read_file(const char *path) {
    int fd = (int)syscall(SYS_openat, AT_FDCWD, path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return NULL;
    struct stat info;
    if (syscall(SYS_fstat, fd, &info) != 0 || info.st_size > 4 * 1024 * 1024) { syscall(SYS_close, fd); return NULL; }
    char *text = malloc((size_t)info.st_size + 1);
    if (!text) { syscall(SYS_close, fd); return NULL; }
    ssize_t length = syscall(SYS_read, fd, text, (size_t)info.st_size);
    syscall(SYS_close, fd);
    if (length <= 0) { free(text); return NULL; }
    text[length] = 0;
    return text;
}

#ifdef ZC_GLIBC
/* ── 外置 CLI 工具的窄权限（1.6.7，只 glibc 版） ─────────────────────────────
 * 外置工具（官方 Linux 版的命令行工具）比模型自己的命令窄得多：读写只给「当前工作区 + 工具自己的家 +
 * 本项目依赖目录里属于它的那一块 + /dev」，只读只给「自己的程序目录 + glibc 运行库 + CA 证书 + 系统只读目录」；
 * 下载文件夹、别的项目、别的工具的家、App 的配置和凭据、引擎、日志一律不许碰。规则还是那一份
 * files/run/guard-rules.json（引擎在 cliPolicy 里给出这几样东西的位置），这一层加载之后按本进程的信息
 * 原地收窄——只会比原来窄，不会比原来松。模型自己的命令走安卓版护栏（不收窄），不受影响。
 * 怎么算是 cli-policy.h 里的 zc_cli_narrow_plan（纯计算，电脑上能测）；这里只负责把结果装进本进程的名单。 */
static int policy_resolve(const char *path, char *out, size_t capacity) {
    int ok = resolve_real(path, out, capacity) == 0;
    t_inside = 1;  // 调用方已经置上了；resolve_real 结束时会清掉，这里补回来（后面还要 stat）
    return ok;
}

static void drop_paths(char **list, int count) {
    for (int i = 0; i < count; i++) free(list[i]);
    free(list);
}

/** 收窄失败：什么都碰不了（可写、可读范围都清空）。外置工具没有规则就绝不放开。 */
static void narrow_fail(const char *why) {
    drop_paths(g_rw, g_nrw);
    drop_paths(g_ro, g_nro);
    g_rw = g_ro = NULL;
    g_nrw = g_nro = 0;
    g_cli_narrow = 1;
    g_ncli_ancestors = 0;
    g_cli_tmp[0] = 0;
    g_cli_tool[0] = 0;
    logf("外置工具的权限收窄失败：%s。这个进程什么文件都不许碰。", why);
}

static void narrow_for_cli_tool(const char *json) {
    static zc_cli_plan plan;  // 一次收窄几十条路径；放静态区，不占栈
    const char *why = "";
    const char *project_raw = getenv("ZCODE_PROJECT_DIR");
    if (project_raw && project_raw[0]) snprintf(g_cli_project_raw, sizeof g_cli_project_raw, "%s", project_raw);
    t_inside = 1;
    int ok = zc_cli_narrow_plan(json, getenv("ZCODE_CLI_TOOL"), getenv("ZCODE_PROJECT_DIR"), g_cli_root, g_cli_home,
                                g_ro, g_nro, policy_resolve, &plan, &why);
    t_inside = 0;
    if (!ok) {
        narrow_fail(why);
        return;
    }
    char **rw = NULL, **ro = NULL;
    int nrw = 0, nro = 0;
    for (int i = 0; i < plan.nrw; i++) {
        char **grown = realloc(rw, (size_t)(nrw + 1) * sizeof(char *));
        if (!grown) { narrow_fail("内存不够"); drop_paths(rw, nrw); drop_paths(ro, nro); return; }
        rw = grown;
        rw[nrw++] = strdup(plan.rw[i]);
    }
    for (int i = 0; i < plan.nro; i++) {
        char **grown = realloc(ro, (size_t)(nro + 1) * sizeof(char *));
        if (!grown) { narrow_fail("内存不够"); drop_paths(rw, nrw); drop_paths(ro, nro); return; }
        ro = grown;
        ro[nro++] = strdup(plan.ro[i]);
    }
    drop_paths(g_rw, g_nrw);
    drop_paths(g_ro, g_nro);
    g_rw = rw;
    g_nrw = nrw;
    g_ro = ro;
    g_nro = nro;
    g_cli_narrow = 1;
    snprintf(g_cli_tool, sizeof g_cli_tool, "%s", plan.tool);
    snprintf(g_cli_tmp, sizeof g_cli_tmp, "%s", plan.tmp);
    zc_cli_plan_ancestors(&plan, g_cli_ancestors, (int)(sizeof g_cli_ancestors / sizeof g_cli_ancestors[0]), &g_ncli_ancestors);
    logf("外置工具 %s：权限已收窄（工作区 %s%s%s）", plan.tool, plan.workspace, plan.deps[0] ? "，项目依赖目录 " : "", plan.deps);
}
#endif

static void load_rules(void) {
    const char *rules = getenv("ZCODE_GUARD_RULES");
    if (!rules || !rules[0]) return;
    snprintf(g_rules, sizeof g_rules, "%s", rules);
    char *text = read_file(rules);
    if (!text) {
        logf("读不到规则文件 %s：这一层不判文件访问（命令底线和系统调用底线照常）", rules);
        return;
    }
    g_rw = read_array(text, "rw", &g_nrw);
    g_ro = read_array(text, "ro", &g_nro);
    g_protected = read_array(text, "protected", &g_nprotected);
    g_secret = read_array(text, "secret", &g_nsecret);
    // CLI 的工具目录和它们的家（1.6.6）
    read_string(text, "cliRoot", g_cli_root, sizeof g_cli_root);
    read_string(text, "cliHome", g_cli_home, sizeof g_cli_home);
    const char *log = strstr(text, "\"log\"");
    if (log) {
        const char *start = strchr(log + 5, '"');
        const char *end = start ? strchr(start + 1, '"') : NULL;
        if (start && end && (size_t)(end - start - 1) < sizeof g_log) {
            memcpy(g_log, start + 1, (size_t)(end - start - 1));
            g_log[end - start - 1] = 0;
        }
    }
    // Node 文件护栏自己的记录（1.6.8）：和判定用的路径一样按解析后的真实路径比（规则里可能是 /data/user/0/… 的写法）。
    read_string(text, "fileGuardLog", g_guard_log, sizeof g_guard_log);
    if (g_guard_log[0]) {
        char resolved[PATH_MAX];
        t_inside = 1;
        if (resolve_real(g_guard_log, resolved, sizeof resolved) == 0) snprintf(g_guard_log, sizeof g_guard_log, "%s", resolved);
        t_inside = 0;
    }
#ifdef ZC_GLIBC
    // glibc 版只跑在启动器拉起来的外置工具里：按 cliPolicy 把范围收窄（收窄失败就是全拒）。
    narrow_for_cli_tool(text);
#endif
    free(text);
    if (!g_nrw) {
        g_rw = g_ro = g_protected = g_secret = NULL;
        g_nrw = g_nro = g_nprotected = g_nsecret = 0;
#ifdef ZC_GLIBC
        if (g_cli_narrow) {
            g_mode = MODE_ENFORCE;  // 外置工具：没有可写范围就是什么文件都不许碰，不是「不判」
            return;
        }
#endif
        logf("规则文件里没有可写的范围：这一层不判文件访问");
        return;
    }
    g_mode = MODE_ENFORCE;
}

/* ── 启动 ───────────────────────────────────────────────────────────────── */

/** 自己这一份在哪：按「本模块里一个函数的地址落在哪个已加载对象里」找（内核记的加载信息，不是环境变量——那是模型能改的东西）。 */
#ifdef ZC_GLIBC
static int in_this_module(struct dl_phdr_info *info, size_t size, void *data) {
    (void)size;
    const uintptr_t address = (uintptr_t)data;
    for (int i = 0; i < info->dlpi_phnum; i++) {
        const ElfW(Phdr) *segment = &info->dlpi_phdr[i];
        if (segment->p_type != PT_LOAD) continue;
        uintptr_t start = info->dlpi_addr + segment->p_vaddr;
        if (address >= start && address < start + segment->p_memsz) {
            // glibc 2.31 的头文件里没有 Dl_info 的定义，dladdr 用不了，所以走这条路。
            if (info->dlpi_name && info->dlpi_name[0]) snprintf(g_lib, sizeof g_lib, "%s", info->dlpi_name);
            return 1;
        }
    }
    return 0;
}
#endif

static void locate_self(void) {
#ifdef ZC_GLIBC
    dl_iterate_phdr(in_this_module, (void *)(uintptr_t)&in_this_module);
#else
    Dl_info info;
    if (dladdr((void *)locate_self, &info) && info.dli_fname) snprintf(g_lib, sizeof g_lib, "%s", info.dli_fname);
#endif
    if (!g_lib[0]) return;
    // 几个启动器都在同一个目录里（安装包的库目录）。没有的不硬凑：对应的转交就不做。
    const char *slash = strrchr(g_lib, '/');
    if (!slash) return;
    int used = (int)(slash - g_lib);
    snprintf(g_runner, sizeof g_runner, "%.*s/libzcrun.so", used, g_lib);
    snprintf(g_cli_launcher, sizeof g_cli_launcher, "%.*s/libzccli.so", used, g_lib);
    snprintf(g_android_guard, sizeof g_android_guard, "%.*s/libzcguard.so", used, g_lib);
    snprintf(g_shim, sizeof g_shim, "%.*s/libzcshim.so", used, g_lib);
    // 文件不在（这一版安装包没带）就当没有：对应的转交不做，别留着一个指向不存在文件的路径。
    g_cli_known = remember_file(g_cli_launcher, &g_cli_device, &g_cli_inode);
    if (!g_cli_known) g_cli_launcher[0] = 0;
    // 加载器按表全部记住：原来那套的 libld231.so，加上表里每一套的 libld<编号>.so。
    g_glibc_loader_count = 0;
    {
        char loader[PATH_MAX];
        if (snprintf(loader, sizeof loader, "%.*s/libld231.so", used, g_lib) < (int)sizeof loader) remember_loader(loader);
        for (int i = 0; i < ZC_CLI_GLIBC_SET_COUNT; i++) {
            char loader_name[32];
            if (!zc_cli_glibc_set_loader_name(zc_cli_glibc_set_ids[i], loader_name, sizeof loader_name)) continue;
            if (snprintf(loader, sizeof loader, "%.*s/%s", used, g_lib, loader_name) < (int)sizeof loader) remember_loader(loader);
        }
    }
    g_loader_known = g_glibc_loader_count > 0;
}

__attribute__((constructor)) static void guard_start(void) {
    locate_self();
    load_rules();
    if (g_log[0] == 0) {
        // 规则里没给记录的位置：规则文件在 files/run/ 里，记录就放 files/logs/。
        char copy[PATH_MAX];
        char *rules = getenv("ZCODE_GUARD_RULES");
        if (rules && snprintf(copy, sizeof copy, "%s", rules) < (int)sizeof copy) {
            char *slash = strrchr(copy, '/');
            if (slash && slash > copy + 1) {
                *slash = 0;
                slash = strrchr(copy, '/');
                if (slash && slash > copy) snprintf(g_log, sizeof g_log, "%.*s/logs/zcguard.log", (int)(slash - copy), copy);
            }
        }
    }
    const char *mode = getenv("ZCODE_GUARD_MODE");
    if (g_mode == MODE_ENFORCE && mode && strcmp(mode, "observe") == 0) g_mode = MODE_OBSERVE;
    g_verbose = getenv("ZCODE_GUARD_VERBOSE") && strcmp(getenv("ZCODE_GUARD_VERBOSE"), "1") == 0;
    if (g_verbose) logf("已加载（%s）：可写 %d 处，只读 %d 处，受保护 %d 处", g_mode == MODE_OBSERVE ? "只记录" : g_mode == MODE_ENFORCE ? "拦" : "不判文件", g_nrw, g_nro, g_nprotected);
    install_seccomp();
}
