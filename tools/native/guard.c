// 原生护栏（libzcguard.so / 启动器 libzcrun.so 里带的也是这一份）。1.5.8。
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
//   3. 子进程的环境里必须有这一层：env -i、exec -c 把它去掉的，exec 的时候补回去；unset LD_PRELOAD 无效。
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

#define VIS __attribute__((visibility("default")))

#define MODE_OFF 0
#define MODE_ENFORCE 1
#define MODE_OBSERVE 2

static int g_mode = MODE_OFF;
static int g_verbose;
static char g_log[PATH_MAX];
/** 这一层自己的路径（补进子进程的环境时用）。 */
static char g_lib[PATH_MAX];
/** 启动器的路径（执行「编成共享库的程序」时转交给它）。 */
static char g_runner[PATH_MAX];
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

/** 把一条绝对路径理干净：归一共享存储的写法，收掉多余的斜杠、`.` 和 `..`。 */
static void normalize(const char *path, char *out, size_t capacity) {
    char buffer[PATH_MAX];
    size_t length = strlen(path);
    if (length >= sizeof buffer) length = sizeof buffer - 1;
    memcpy(buffer, path, length);
    buffer[length] = 0;
    for (size_t i = 0; i < sizeof STORAGE_ALIASES / sizeof STORAGE_ALIASES[0]; i++) {
        const char *alias = STORAGE_ALIASES[i];
        size_t alias_length = strlen(alias);
        if (strncmp(buffer, alias, alias_length) == 0 && (buffer[alias_length] == 0 || buffer[alias_length] == '/')) {
            char rest[PATH_MAX];
            snprintf(rest, sizeof rest, "%s", buffer + alias_length);
            snprintf(buffer, sizeof buffer, "/storage/emulated/0%s", rest);
            break;
        }
    }
    // 逐段拼：跳过空段和 `.`，遇到 `..` 就退一级（已经退到根就不动）。
    out[0] = 0;
    size_t used = 0;
    const char *cursor = buffer;
    while (*cursor) {
        while (*cursor == '/') cursor++;
        if (!*cursor) break;
        const char *end = cursor;
        while (*end && *end != '/') end++;
        size_t part = (size_t)(end - cursor);
        if (part == 1 && cursor[0] == '.') {
            // 不变
        } else if (part == 2 && cursor[0] == '.' && cursor[1] == '.') {
            while (used > 0 && out[used - 1] != '/') used--;
            if (used > 0) used--;
            out[used] = 0;
        } else {
            if (used + 1 + part + 1 >= capacity) break;
            out[used++] = '/';
            memcpy(out + used, cursor, part);
            used += part;
            out[used] = 0;
        }
        cursor = end;
    }
    if (out[0] == 0) strcpy(out, "/");
}

/**
 * 把一条路径参数变成绝对路径。相对路径的起点：给了目录描述符就是那个目录（/proc/self/fd/N 指到哪儿），
 * 没给就是当前目录。认不出来（描述符关了之类）返回 -1，调用方就不拦这一下。
 */
static int make_absolute(int dirfd, const char *path, char *out, size_t capacity) {
    if (path[0] == '/') {
        normalize(path, out, capacity);
        return 0;
    }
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
    if (snprintf(joined, sizeof joined, "%s/%s", base, path) >= (int)sizeof joined) return -1;
    normalize(joined, out, capacity);
    return 0;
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

static void resolve_real(const char *absolute, char *out, size_t capacity) {
    char current[PATH_MAX];
    char mapped[PATH_MAX];
    if (canonical_alias(absolute, mapped, sizeof mapped)) snprintf(current, sizeof current, "%s", mapped);
    else snprintf(current, sizeof current, "%s", absolute);
    const char *tail[96];
    int count = 0;
    t_inside = 1;
    for (;;) {
        if (realpath(current, out)) break;
        int code = errno;
        if (code != ENOENT && code != ENOTDIR && code != EACCES && code != EPERM && code != ELOOP && code != ENAMETOOLONG) {
            snprintf(out, capacity, "%s", absolute);
            t_inside = 0;
            return;
        }
        char *slash = strrchr(current, '/');
        if (!slash) break;
        if (count < (int)(sizeof tail / sizeof tail[0])) tail[count++] = slash + 1;
        if (slash == current) current[1] = 0;
        else *slash = 0;
        if (current[0] == 0) strcpy(current, "/");
        // 已经退到根还解析不了：没法再往上，按原样算。
        if (strcmp(current, "/") == 0 && (!realpath(current, out))) {
            snprintf(out, capacity, "%s", absolute);
            t_inside = 0;
            return;
        }
    }
    size_t used = strlen(out);
    while (count > 0 && used + 1 < capacity) {
        count--;
        size_t part = strlen(tail[count]);
        if (used + 1 + part + 1 >= capacity) break;
        out[used++] = '/';
        memcpy(out + used, tail[count], part);
        used += part;
        out[used] = 0;
    }
    t_inside = 0;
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
static int judge(int dirfd, const char *path, int need, int flags) {
    if (g_mode == MODE_OFF || t_inside || !path || !path[0]) return 0;
    char absolute[PATH_MAX];
    if (make_absolute(dirfd, path, absolute, sizeof absolute) != 0) return 0;
    t_inside = 1;
    char real[PATH_MAX];
    resolve_real(absolute, real, sizeof real);
    t_inside = 0;
    int grade = grade_of(real);
    int denied = 0;
    if (need == WRITE) denied = grade != GRADE_RW || is_protected(real);
    else denied = grade == GRADE_NONE || is_secret(real);
    // 目标本来就是个目录：放行。不然会误伤——工具逐级往上找配置、解析路径里的链接、逐级建目录，都要碰范围外的目录
    // （比如 /data/user 那个指向 /data/data 的链接，还有「建目录」时从根往下一层层试）。只读的探测放行不泄露任何东西。
    if (!denied) return 0;
    if ((flags & DIRS_OK) && existing_directory(AT_FDCWD, real)) return 0;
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

#define REAL(name) (r_##name ? r_##name : (r_##name = (typeof(r_##name))dlsym(RTLD_NEXT, #name)))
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
DEFINE_REAL(int, unsetenv, (const char *));
DEFINE_REAL(int, setenv, (const char *, const char *, int));
DEFINE_REAL(int, putenv, (char *));

/* 每个包装都一样：先判（judge 在「正在自己内部调用」时自己会放行），不让就报错；让就交给真的。 */
#define BEGIN(return_type, name, parameters) return_type name parameters {
#define DENY(code) do { errno = (code); return -1; } while (0)

VIS BEGIN(int, open, (const char *path, int flags, ...))
    mode_t mode = 0;
    if (flags & O_CREAT) { va_list arguments; va_start(arguments, flags); mode = va_arg(arguments, mode_t); va_end(arguments); }
    int refused = judge(AT_FDCWD, path, flags_need_write(flags) ? WRITE : READ, flags_need_write(flags) ? 0 : DIRS_OK);
    if (refused) DENY(refused);
    return REAL(open)(path, flags, mode);
}

VIS BEGIN(int, openat, (int dirfd, const char *path, int flags, ...))
    mode_t mode = 0;
    if (flags & O_CREAT) { va_list arguments; va_start(arguments, flags); mode = va_arg(arguments, mode_t); va_end(arguments); }
    int refused = judge(dirfd, path, flags_need_write(flags) ? WRITE : READ, flags_need_write(flags) ? 0 : DIRS_OK);
    if (refused) DENY(refused);
    return REAL(openat)(dirfd, path, flags, mode);
}

VIS BEGIN(int, open64, (const char *path, int flags, ...))
    mode_t mode = 0;
    if (flags & O_CREAT) { va_list arguments; va_start(arguments, flags); mode = va_arg(arguments, mode_t); va_end(arguments); }
    int refused = judge(AT_FDCWD, path, flags_need_write(flags) ? WRITE : READ, flags_need_write(flags) ? 0 : DIRS_OK);
    if (refused) DENY(refused);
    return REAL(open64)(path, flags, mode);
}

VIS BEGIN(int, openat64, (int dirfd, const char *path, int flags, ...))
    mode_t mode = 0;
    if (flags & O_CREAT) { va_list arguments; va_start(arguments, flags); mode = va_arg(arguments, mode_t); va_end(arguments); }
    int refused = judge(dirfd, path, flags_need_write(flags) ? WRITE : READ, flags_need_write(flags) ? 0 : DIRS_OK);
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
    int refused = judge(AT_FDCWD, path, flags_need_write(flags) ? WRITE : READ, flags_need_write(flags) ? 0 : DIRS_OK);
    if (refused) DENY(refused);
    return REAL(__open_2)(path, flags);
}

VIS BEGIN(int, __openat_2, (int dirfd, const char *path, int flags))
    int refused = judge(dirfd, path, flags_need_write(flags) ? WRITE : READ, flags_need_write(flags) ? 0 : DIRS_OK);
    if (refused) DENY(refused);
    return REAL(__openat_2)(dirfd, path, flags);
}

VIS BEGIN(FILE *, fopen, (const char *path, const char *mode))
    int refused = judge(AT_FDCWD, path, mode_need_write(mode) ? WRITE : READ, mode_need_write(mode) ? 0 : DIRS_OK);
    if (refused) { errno = refused; return NULL; }
    return REAL(fopen)(path, mode);
}

VIS BEGIN(FILE *, fopen64, (const char *path, const char *mode))
    int refused = judge(AT_FDCWD, path, mode_need_write(mode) ? WRITE : READ, mode_need_write(mode) ? 0 : DIRS_OK);
    if (refused) { errno = refused; return NULL; }
    return REAL(fopen64)(path, mode);
}

VIS BEGIN(FILE *, freopen, (const char *path, const char *mode, FILE *stream))
    int refused = judge(AT_FDCWD, path, mode_need_write(mode) ? WRITE : READ, mode_need_write(mode) ? 0 : DIRS_OK);
    if (refused) { errno = refused; return NULL; }
    return REAL(freopen)(path, mode, stream);
}

VIS BEGIN(FILE *, freopen64, (const char *path, const char *mode, FILE *stream))
    int refused = judge(AT_FDCWD, path, mode_need_write(mode) ? WRITE : READ, mode_need_write(mode) ? 0 : DIRS_OK);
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

VIS int fstatat(int dirfd, const char *path, struct stat *info, int flags) {
    if (t_inside) return REAL(fstatat)(dirfd, path, info, flags);
    int result = REAL(fstatat)(dirfd, path, info, flags);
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
        if (REAL(fstatat)(AT_FDCWD, path, &info, 0) == 0) return after_probe(result, &info, AT_FDCWD, path);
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
        if (REAL(fstatat)(dirfd, path, &info, 0) == 0) return after_probe(result, &info, dirfd, path);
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

VIS BEGIN(int, link, (const char *from, const char *to))
    int refused = judge(AT_FDCWD, from, READ, 0) ?: judge(AT_FDCWD, to, WRITE, 0);
    if (refused) DENY(refused);
    return REAL(link)(from, to);
}

VIS BEGIN(int, linkat, (int fromfd, const char *from, int tofd, const char *to, int flags))
    int refused = judge(fromfd, from, READ, 0) ?: judge(tofd, to, WRITE, 0);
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
    t_inside = 1;
    char real[PATH_MAX];
    resolve_real(absolute, real, sizeof real);
    t_inside = 0;
    return grade_of(real) == GRADE_RW && !is_protected(real);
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

/** 这个环境里有没有这一层（看 LD_PRELOAD 里有没有本库的路径）。 */
static int environment_has_guard(char *const environment[]) {
    if (!environment) return 0;
    for (size_t i = 0; environment[i]; i++) {
        if (!starts_with(environment[i], "LD_PRELOAD=")) continue;
        if (g_lib[0] && strstr(environment[i], g_lib)) return 1;
    }
    return 0;
}

/**
 * 复制一份环境，把 LD_PRELOAD 换成「本库 + 用户自己原来设的那些」，并且保证规则文件的位置和模式在里面：
 * env -i、exec -c 会把它们一起清掉——只补回本库、不补规则，子进程就成了「没有规则、什么都不判」的样子（真机探针抓到过）。
 */
static char **environment_with_guard(char *const environment[]) {
    size_t count = 0;
    while (environment && environment[count]) count++;
    char **copy = calloc(count + 4, sizeof(char *));
    if (!copy) return NULL;
    char *entry = NULL;
    if (asprintf(&entry, "LD_PRELOAD=%s", g_lib) < 0 || !entry) { free(copy); return NULL; }
    copy[0] = entry;
    size_t used = 1;
    int has_rules = 0, has_mode = 0;
    const char *mode = g_mode == MODE_OBSERVE ? "observe" : NULL;
    for (size_t i = 0; i < count; i++) {
        if (starts_with(environment[i], "ZCODE_GUARD_RULES=")) has_rules = 1;
        if (starts_with(environment[i], "ZCODE_GUARD_MODE=")) has_mode = 1;
    }
    if (g_rules[0] && !has_rules) {
        char *rules = NULL;
        if (asprintf(&rules, "ZCODE_GUARD_RULES=%s", g_rules) >= 0 && rules) copy[used++] = rules;
    }
    if (mode && !has_mode) {
        char *value = NULL;
        if (asprintf(&value, "ZCODE_GUARD_MODE=%s", mode) >= 0 && value) copy[used++] = value;
    }
    for (size_t i = 0; i < count; i++) {
        // 原来那串 LD_PRELOAD 不要了：本库会加在最前面，用户自己设的别的库接在它后面。
        if (starts_with(environment[i], "LD_PRELOAD=")) {
            const char *rest = strchr(environment[i], ':');
            if (rest && rest[1] && asprintf(&entry, "%s:%s", g_lib, rest + 1) >= 0 && entry) copy[0] = entry;
            continue;
        }
        copy[used++] = environment[i];
    }
    copy[used] = NULL;
    return copy;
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
VIS int execve(const char *path, char *const argv[], char *const environment[]) {
    if (t_inside || !path || !path[0]) return REAL(execve)(path, argv, environment);
    const char *refused = exec_refusal(path, argv);
    if (refused) {
        logf("%s exec %s (命令底线：%s)", g_mode == MODE_OBSERVE ? "WOULD-DENY" : "DENY", path, refused);
        if (g_mode == MODE_OBSERVE) refused = NULL;
        else DENY(EACCES);
    }
    if (g_runner[0] && is_so_program(path)) {
        size_t count = 0;
        while (argv && argv[count]) count++;
        char **forwarded = calloc(count + 4, sizeof(char *));
        if (forwarded) {
            char absolute[PATH_MAX];
            char real[PATH_MAX];
            // 只有在允许写的范围里（工作区、Download）的程序才转交：别处的共享库不是「程序」，不去加载它。
            int inside = make_absolute(AT_FDCWD, path, absolute, sizeof absolute) == 0;
            if (inside) {
                t_inside = 1;
                resolve_real(absolute, real, sizeof real);
                t_inside = 0;
                inside = grade_of(real) == GRADE_RW && !is_protected(real);
            }
            if (inside) {
                // 启动器的参数：启动器 -- 程序自己的名字（用户敲的那个） 程序的真实路径 参数…
                forwarded[0] = g_runner;
                forwarded[1] = (char *)"--";
                forwarded[2] = count > 0 && argv[0] ? argv[0] : (char *)path;
                forwarded[3] = real;
                for (size_t i = 1; i < count; i++) forwarded[i + 3] = argv[i];
                if (g_verbose) logf("exec %s → 启动器（它是编成共享库的程序）", path);
                int result = REAL(execve)(g_runner, forwarded, environment);
                int code = errno;
                free(forwarded);
                errno = code;
                return result;
            }
            free(forwarded);
        }
    }
    // 子进程的环境里必须有这一层：env -i、exec -c 把它去掉的，这里补回去。
    if (g_mode != MODE_OFF && g_lib[0] && !environment_has_guard(environment)) {
        char **fixed = environment_with_guard(environment);
        if (fixed) return REAL(execve)(path, argv, fixed);
    }
    return REAL(execve)(path, argv, environment);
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

VIS int fexecve(int fd, char *const argv[], char *const environment[]) {
    char link[64], target[PATH_MAX];
    snprintf(link, sizeof link, "/proc/self/fd/%d", fd);
    ssize_t length = syscall(SYS_readlinkat, AT_FDCWD, link, target, sizeof target - 1);
    if (length > 0) {
        target[length] = 0;
        const char *refused = exec_refusal(target, argv);
        if (refused && g_mode == MODE_ENFORCE) { logf("DENY fexecve %s (命令底线：%s)", target, refused); DENY(EACCES); }
    }
    char **fixed = (g_mode != MODE_OFF && g_lib[0] && !environment_has_guard(environment)) ? environment_with_guard(environment) : NULL;
    int result = REAL(fexecve)(fd, argv, fixed ? fixed : environment);
    int code = errno;
    free(fixed);
    errno = code;
    return result;
}

/** posix_spawn 不经过 execve（它在 libc 里面自己起进程），所以这里也要把环境补上、也要过命令底线。 */
static int spawn_checked(int (*real_spawn)(pid_t *, const char *, const posix_spawn_file_actions_t *, const posix_spawnattr_t *, char *const[], char *const[]), pid_t *pid, const char *path, const posix_spawn_file_actions_t *actions, const posix_spawnattr_t *attributes, char *const argv[], char *const environment[]) {
    const char *refused = t_inside ? NULL : exec_refusal(path, argv);
    if (refused) {
        logf("%s spawn %s (命令底线：%s)", g_mode == MODE_OBSERVE ? "WOULD-DENY" : "DENY", path, refused);
        if (g_mode == MODE_ENFORCE) return EACCES;
    }
    char **fixed = (g_mode != MODE_OFF && g_lib[0] && !environment_has_guard(environment)) ? environment_with_guard(environment) : NULL;
    int result = real_spawn(pid, path, actions, attributes, argv, fixed ? fixed : environment);
    free(fixed);
    return result;
}

VIS int posix_spawn(pid_t *pid, const char *path, const posix_spawn_file_actions_t *actions, const posix_spawnattr_t *attributes, char *const argv[], char *const environment[]) {
    return spawn_checked(REAL(posix_spawn), pid, path, actions, attributes, argv, environment);
}

VIS int posix_spawnp(pid_t *pid, const char *file, const posix_spawn_file_actions_t *actions, const posix_spawnattr_t *attributes, char *const argv[], char *const environment[]) {
    return spawn_checked(REAL(posix_spawnp), pid, file, actions, attributes, argv, environment);
}

/* 这一层不许从环境里拿掉（子进程会丢）；拿掉的动作本身当没发生。真正的保证在 execve 那里：就算环境被整个换掉，起子进程时也会补回来。 */
VIS BEGIN(int, unsetenv, (const char *name))
    if (name && strcmp(name, "LD_PRELOAD") == 0 && g_lib[0]) {
        logf("忽略 unset LD_PRELOAD");
        return 0;
    }
    return REAL(unsetenv)(name);
}

VIS BEGIN(int, setenv, (const char *name, const char *value, int overwrite))
    if (name && strcmp(name, "LD_PRELOAD") == 0 && g_lib[0] && (!value || !strstr(value, g_lib))) {
        logf("忽略改写 LD_PRELOAD");
        return 0;
    }
    return REAL(setenv)(name, value, overwrite);
}

VIS BEGIN(int, putenv, (char *entry))
    if (entry && starts_with(entry, "LD_PRELOAD=") && g_lib[0] && !strstr(entry, g_lib)) {
        logf("忽略改写 LD_PRELOAD");
        return 0;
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
    const char *log = strstr(text, "\"log\"");
    if (log) {
        const char *start = strchr(log + 5, '"');
        const char *end = start ? strchr(start + 1, '"') : NULL;
        if (start && end && (size_t)(end - start - 1) < sizeof g_log) {
            memcpy(g_log, start + 1, (size_t)(end - start - 1));
            g_log[end - start - 1] = 0;
        }
    }
    free(text);
    if (!g_nrw) {
        g_rw = g_ro = g_protected = g_secret = NULL;
        g_nrw = g_nro = g_nprotected = g_nsecret = 0;
        logf("规则文件里没有可写的范围：这一层不判文件访问");
        return;
    }
    g_mode = MODE_ENFORCE;
}

/* ── 启动 ───────────────────────────────────────────────────────────────── */

__attribute__((constructor)) static void guard_start(void) {
    Dl_info info;
    if (dladdr((void *)guard_start, &info) && info.dli_fname) {
        snprintf(g_lib, sizeof g_lib, "%s", info.dli_fname);
        // 启动器就在同一个目录里（安装包的库目录）。
        char *slash = strrchr(g_lib, '/');
        if (slash) snprintf(g_runner, sizeof g_runner, "%.*s/libzcrun.so", (int)(slash - g_lib), g_lib);
    }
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
