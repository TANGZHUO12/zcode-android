// GDB 专用独立文件沙箱（1.7.x）。
//
// 只由引擎托管的 GDB 子进程通过 LD_PRELOAD 加载；不编进 libzcguard.so / libzcguard31.so /
// libzcrun.so，也不改 tools/native/guard.c。作用：
//
//   1. 文件：只允许读规则里明确列出的 realpath（工作区、目标 .so、files/gdb 数据、nativeDir、
//      系统只读目录），以及自己的 /proc/self 和自己直接子进程的 /proc/<pid>。禁止写普通文件
//      （只有 /dev/null 例外），禁止读 App 秘密目录、工具家、其它项目、下载目录。
//   2. 执行：只允许 exec 规则里明确列出的那一个目标（libzcrun.so），不做 PATH 搜索；GDB 不能
//      借 shell / system / popen 起别的程序。
//   3. ptrace：PTRACE_TRACEME 放行（GDB fork 出的子进程 exec 目标前调用）；其余请求只允许
//      目标是当前 GDB 进程的直接子进程（或其线程）。这样即使 GDB 被引导，也 attach 不到
//      引擎、界面、外置工具或其它同 UID 进程。
//
// 规则文件路径来自环境变量 ZCODE_GDB_SANDBOX_RULES（引擎每次会话写到 files/run 下的受保护
// 文件）。文件缺失、格式错误、路径解析失败、覆盖了 app-dir/秘密目录：整个沙箱拒绝一切访问
// （fail-closed）。本库不安装 seccomp——不把 ptrace 作为内核例外放给任何现有通道；GDB 自己
// 是独立 helper，ptrace 目标判定在上面的包装里。
//
// 目标 exec 前会把本库从 LD_PRELOAD 去掉：目标只保留 libzcrun.so 自带的 guard.c，避免两个
// 沙箱叠加，也避免目标继承 GDB 的预载库。
#define _GNU_SOURCE
#include <dirent.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdarg.h>
#include <stddef.h>
#include <stdint.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ptrace.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <unistd.h>

#include "gdb-sandbox-policy.h"

#ifdef ZC_SOURCE_FP
__attribute__((used)) static const char zc_source_fp[] = "zc-native-fp: " ZC_SOURCE_FP;
#endif

#define VIS __attribute__((visibility("default")))
#define REAL_DECL(ret, name, args) static ret (*r_##name) args
#define LOAD_REAL(name) do { \
    if (!r_##name) { \
        void *sym = dlsym(RTLD_NEXT, #name); \
        memcpy(&r_##name, &sym, sizeof r_##name); \
    } \
} while (0)
#define REAL_OR_FAIL(name) do { \
    LOAD_REAL(name); \
    if (!r_##name) { errno = ENOSYS; return -1; } \
} while (0)

REAL_DECL(int, open, (const char *, int, ...));
REAL_DECL(int, openat, (int, const char *, int, ...));
REAL_DECL(int, open64, (const char *, int, ...));
REAL_DECL(int, openat64, (int, const char *, int, ...));
REAL_DECL(int, __open_2, (const char *, int));
REAL_DECL(int, __openat_2, (int, const char *, int));
REAL_DECL(FILE *, fopen, (const char *, const char *));
REAL_DECL(FILE *, fopen64, (const char *, const char *));
REAL_DECL(FILE *, freopen, (const char *, const char *, FILE *));
REAL_DECL(FILE *, freopen64, (const char *, const char *, FILE *));
REAL_DECL(DIR *, opendir, (const char *));
REAL_DECL(ssize_t, readlink, (const char *, char *, size_t));
REAL_DECL(ssize_t, readlinkat, (int, const char *, char *, size_t));
REAL_DECL(char *, realpath, (const char *, char *));
REAL_DECL(int, stat, (const char *, struct stat *));
REAL_DECL(int, lstat, (const char *, struct stat *));
REAL_DECL(int, access, (const char *, int));
REAL_DECL(int, unlink, (const char *));
REAL_DECL(int, rename, (const char *, const char *));
REAL_DECL(int, mkdir, (const char *, mode_t));
REAL_DECL(int, rmdir, (const char *));
REAL_DECL(int, system, (const char *));
REAL_DECL(FILE *, popen, (const char *, const char *));
REAL_DECL(int, execve, (const char *, char *const[], char *const[]));
REAL_DECL(int, execv, (const char *, char *const[]));
REAL_DECL(int, execvp, (const char *, char *const[]));
REAL_DECL(int, execvpe, (const char *, char *const[], char *const[]));
REAL_DECL(int, posix_spawn, (pid_t *, const char *, const posix_spawn_file_actions_t *,
                             const posix_spawnattr_t *, char *const[], char *const[]));
REAL_DECL(int, posix_spawnp, (pid_t *, const char *, const posix_spawn_file_actions_t *,
                              const posix_spawnattr_t *, char *const[], char *const[]));
REAL_DECL(long, ptrace, (int, ...));

#ifndef AT_EMPTY_PATH
#define AT_EMPTY_PATH 0x1000
#endif

extern char **environ;

static zc_gdb_policy_t g_policy;
static int g_ready;
static pid_t g_main_pid;
static __thread int t_internal;
/* vfork 子进程里只做指针搬运/精确比较：这些静态区不分配内存，也不调用 realpath。 */
#define ZC_GDB_MAX_CHILD_ENV 4096
static char *g_child_env[ZC_GDB_MAX_CHILD_ENV];
static char *g_exec_argv[256];
static dev_t g_exec_dev[ZC_GDB_SANDBOX_MAX_EXEC];
static ino_t g_exec_ino[ZC_GDB_SANDBOX_MAX_EXEC];

static void stderr_line(const char *text) {
    size_t n = strlen(text);
    (void)syscall(SYS_write, 2, text, n);
}

static int raw_open(const char *path, int flags) {
    return (int)syscall(SYS_openat, AT_FDCWD, path, flags, 0);
}

static ssize_t raw_read(int fd, void *buffer, size_t size) {
    return (ssize_t)syscall(SYS_read, fd, buffer, size);
}

static void raw_close(int fd) {
    (void)syscall(SYS_close, fd);
}

static void load_reals(void) {
    LOAD_REAL(open);
    LOAD_REAL(openat);
    LOAD_REAL(open64);
    LOAD_REAL(openat64);
    LOAD_REAL(__open_2);
    LOAD_REAL(__openat_2);
    LOAD_REAL(fopen);
    LOAD_REAL(fopen64);
    LOAD_REAL(freopen);
    LOAD_REAL(freopen64);
    LOAD_REAL(opendir);
    LOAD_REAL(readlink);
    LOAD_REAL(readlinkat);
    LOAD_REAL(realpath);
    LOAD_REAL(stat);
    LOAD_REAL(lstat);
    LOAD_REAL(access);
    LOAD_REAL(unlink);
    LOAD_REAL(rename);
    LOAD_REAL(mkdir);
    LOAD_REAL(rmdir);
    LOAD_REAL(system);
    LOAD_REAL(popen);
    LOAD_REAL(execve);
    LOAD_REAL(execv);
    LOAD_REAL(execvp);
    LOAD_REAL(execvpe);
    LOAD_REAL(posix_spawn);
    LOAD_REAL(posix_spawnp);
    LOAD_REAL(ptrace);
}

static int read_small_file(const char *path, char *buffer, size_t capacity, size_t *length) {
    int fd = raw_open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return 0;
    size_t used = 0;
    while (used < capacity) {
        ssize_t n = raw_read(fd, buffer + used, capacity - used);
        if (n < 0) {
            if (errno == EINTR) continue;
            raw_close(fd);
            return 0;
        }
        if (n == 0) break;
        used += (size_t)n;
    }
    raw_close(fd);
    *length = used;
    return 1;
}

/** 把 dirfd + path 变成绝对路径并解析真实路径。失败返回 0（调用方按拒绝处理）。 */
static int resolve_at(int dirfd, const char *path, char out[PATH_MAX]) {
    char absolute[PATH_MAX];
    char base[PATH_MAX];
    char resolved[PATH_MAX];

    if (!path || !path[0] || path[0] != '/') {
        if (!path || !path[0]) return 0;
        if (dirfd == AT_FDCWD) {
            if (!getcwd(base, sizeof base)) return 0;
        } else {
            char link[64];
            ssize_t n;
            snprintf(link, sizeof link, "/proc/self/fd/%d", dirfd);
            n = syscall(SYS_readlinkat, AT_FDCWD, link, base, sizeof base - 1);
            if (n <= 0 || (size_t)n >= sizeof base) return 0;
            base[n] = 0;
        }
        if (snprintf(absolute, sizeof absolute, "%s/%s", base, path) >= (int)sizeof absolute) return 0;
    } else {
        if (snprintf(absolute, sizeof absolute, "%s", path) >= (int)sizeof absolute) return 0;
    }

    t_internal++;
    char *result = realpath(absolute, resolved);
    t_internal--;
    if (!result) return 0;
    if (snprintf(out, PATH_MAX, "%s", resolved) >= PATH_MAX) return 0;
    return 1;
}

static pid_t proc_tgid(pid_t pid) {
    char path[64];
    char buffer[4096];
    size_t length = 0;
    pid_t tgid = -1;

    snprintf(path, sizeof path, "/proc/%d/status", (int)pid);
    if (pid <= 0 || !read_small_file(path, buffer, sizeof buffer - 1, &length)) return -1;
    buffer[length] = 0;
    // 精确按行解析；不能让 Name（comm）里的 "Tgid: 999" 被当成真正的 Tgid。
    if (!zc_gdb_parse_status_tgid(buffer, &tgid)) return -1;
    return tgid;
}

static int proc_parent_of(pid_t pid) {
    char path[64];
    char buffer[4096];
    size_t length = 0;
    char *end;
    char *cursor;

    snprintf(path, sizeof path, "/proc/%d/stat", (int)pid);
    if (!read_small_file(path, buffer, sizeof buffer - 1, &length)) return -1;
    buffer[length] = 0;
    end = strrchr(buffer, ')');
    if (!end) return -1;
    cursor = end + 1;
    while (*cursor == ' ') cursor++;
    /* state (field 3) */
    while (*cursor && *cursor != ' ') cursor++;
    while (*cursor == ' ') cursor++;
    if (!*cursor) return -1;
    {
        long ppid = strtol(cursor, &end, 10);
        if (end == cursor || ppid < 0 || ppid > INT_MAX) return -1;
        return (int)ppid;
    }
}

/** pid（可能是线程 tid）是不是 parent 的后代；最多向上走 32 层。 */
static int proc_is_descendant(pid_t pid, pid_t parent, int allow_self) {
    return zc_gdb_is_descendant(pid, parent, allow_self, proc_tgid, proc_parent_of);
}

/** /proc/self、/proc/<自己> 和 /proc/<自己后代> 的路径；其余 /proc 一律拒绝。 */
static int proc_path_allowed(const char *real, pid_t self) {
    const char *rest;
    char *end;
    long pid;

    if (!g_policy.valid) return 0;
    if (!real || strncmp(real, "/proc/", 6) != 0) return 0;
    if (strncmp(real, "/proc/self", 10) == 0 && (real[10] == 0 || real[10] == '/')) return 1;
    if (strncmp(real, "/proc/thread-self", 17) == 0 && (real[17] == 0 || real[17] == '/')) return 1;
    rest = real + 6;
    if (*rest < '0' || *rest > '9') return 0;
    pid = strtol(rest, &end, 10);
    if (end == rest || pid <= 0 || pid > INT_MAX) return 0;
    if (*end != 0 && *end != '/') return 0;
    return proc_is_descendant((pid_t)pid, self, 1);
}

static int path_allowed_read(const char *real, pid_t self) {
    if (!g_policy.valid) return 0;
    if (strncmp(real, "/proc/", 6) == 0) return proc_path_allowed(real, self);
    return zc_gdb_policy_allows_read(&g_policy, real);
}

static int proc_mem_path(const char *real) {
    const char *p;
    char *end;
    long pid;
    if (!real || strncmp(real, "/proc/", 6) != 0) return 0;
    p = real + 6;
    pid = strtol(p, &end, 10);
    if (end == p || pid <= 0 || pid > INT_MAX) return 0;
    if (strcmp(end, "/mem") == 0) return 1;
    if (strncmp(end, "/task/", 6) == 0) {
        p = end + 6;
        pid = strtol(p, &end, 10);
        if (end == p || pid <= 0 || pid > INT_MAX) return 0;
        return strcmp(end, "/mem") == 0;
    }
    return 0;
}

static int path_allowed_write(const char *real) {
    if (zc_gdb_policy_allows_write(&g_policy, real)) return 1;
    // /proc/<目标>/mem 是目标内存本身（GDB 在 Linux 上优先用它读写内存）；它不是宿主普通文件，
    // 但只允许本进程自己、或本进程直接子进程的 mem，并且必须是 /mem 这个确切路径。
    if (proc_mem_path(real) && proc_path_allowed(real, getpid())) return 1;
    return 0;
}

static int flags_write(int flags) {
    int mask = O_WRONLY | O_RDWR | O_CREAT | O_TRUNC | O_APPEND;
#ifdef O_TMPFILE
    mask |= O_TMPFILE;
#endif
    return (flags & mask) != 0;
}

static int mode_write(const char *mode) {
    return mode && strpbrk(mode, "wa+") != NULL;
}

static int sandbox_deny(void) {
    errno = EACCES;
    return -1;
}

static int open_checked(int dirfd, const char *path, int flags, mode_t mode, int is_openat, int is64) {
    char real[PATH_MAX];
    int writing = flags_write(flags);
    if (t_internal) {
        if (is_openat) {
            if (is64) { LOAD_REAL(openat64); return r_openat64 ? r_openat64(dirfd, path, flags, mode) : -1; }
            LOAD_REAL(openat);
            return r_openat ? r_openat(dirfd, path, flags, mode) : -1;
        }
        if (is64) { LOAD_REAL(open64); return r_open64 ? r_open64(path, flags, mode) : -1; }
        LOAD_REAL(open);
        return r_open ? r_open(path, flags, mode) : -1;
    }
    if (!g_ready) {
        if (is_openat) {
            if (is64) { LOAD_REAL(openat64); return r_openat64 ? r_openat64(dirfd, path, flags, mode) : -1; }
            LOAD_REAL(openat);
            return r_openat ? r_openat(dirfd, path, flags, mode) : -1;
        }
        if (is64) { LOAD_REAL(open64); return r_open64 ? r_open64(path, flags, mode) : -1; }
        LOAD_REAL(open);
        return r_open ? r_open(path, flags, mode) : -1;
    }
    if (!resolve_at(dirfd, path, real)) return sandbox_deny();
    if (writing) {
        if (!path_allowed_write(real)) return sandbox_deny();
    } else {
        if (!path_allowed_read(real, getpid())) return sandbox_deny();
    }
    if (is_openat) {
        if (is64) { LOAD_REAL(openat64); return r_openat64 ? r_openat64(dirfd, path, flags, mode) : -1; }
        LOAD_REAL(openat);
        return r_openat ? r_openat(dirfd, path, flags, mode) : -1;
    }
    if (is64) { LOAD_REAL(open64); return r_open64 ? r_open64(path, flags, mode) : -1; }
    LOAD_REAL(open);
    return r_open ? r_open(path, flags, mode) : -1;
}

VIS int open(const char *path, int flags, ...) {
    mode_t mode = 0;
    if (flags_write(flags)) {
        va_list ap;
        va_start(ap, flags);
        mode = (mode_t)va_arg(ap, int);
        va_end(ap);
    }
    return open_checked(AT_FDCWD, path, flags, mode, 0, 0);
}

VIS int openat(int dirfd, const char *path, int flags, ...) {
    mode_t mode = 0;
    if (flags_write(flags)) {
        va_list ap;
        va_start(ap, flags);
        mode = (mode_t)va_arg(ap, int);
        va_end(ap);
    }
    return open_checked(dirfd, path, flags, mode, 1, 0);
}

VIS int open64(const char *path, int flags, ...) {
    mode_t mode = 0;
    if (flags_write(flags)) {
        va_list ap;
        va_start(ap, flags);
        mode = (mode_t)va_arg(ap, int);
        va_end(ap);
    }
    return open_checked(AT_FDCWD, path, flags, mode, 0, 1);
}

VIS int openat64(int dirfd, const char *path, int flags, ...) {
    mode_t mode = 0;
    if (flags_write(flags)) {
        va_list ap;
        va_start(ap, flags);
        mode = (mode_t)va_arg(ap, int);
        va_end(ap);
    }
    return open_checked(dirfd, path, flags, mode, 1, 1);
}

VIS int __open_2(const char *path, int flags) {
    return open_checked(AT_FDCWD, path, flags, 0, 0, 0);
}

VIS int __openat_2(int dirfd, const char *path, int flags) {
    return open_checked(dirfd, path, flags, 0, 1, 0);
}

static int fopen_checked(const char *path, const char *mode, const char *kind, FILE **result) {
    char real[PATH_MAX];
    if (t_internal || !g_ready) {
        LOAD_REAL(fopen);
        if (!r_fopen) { errno = ENOSYS; return 0; }
        *result = r_fopen(path, mode);
        return 1;
    }
    if (!resolve_at(AT_FDCWD, path, real)) { errno = EACCES; return 0; }
    if (mode_write(mode)) {
        if (!path_allowed_write(real)) { errno = EACCES; return 0; }
    } else {
        if (!path_allowed_read(real, getpid())) { errno = EACCES; return 0; }
    }
    if (strcmp(kind, "64") == 0) {
        LOAD_REAL(fopen64);
        if (!r_fopen64) { errno = ENOSYS; return 0; }
        *result = r_fopen64(path, mode);
    } else {
        LOAD_REAL(fopen);
        if (!r_fopen) { errno = ENOSYS; return 0; }
        *result = r_fopen(path, mode);
    }
    return 1;
}

VIS FILE *fopen(const char *path, const char *mode) {
    FILE *result = NULL;
    if (!fopen_checked(path, mode, "plain", &result)) return NULL;
    return result;
}

VIS FILE *fopen64(const char *path, const char *mode) {
    FILE *result = NULL;
    if (!fopen_checked(path, mode, "64", &result)) return NULL;
    return result;
}

static int freopen_checked(const char *path, const char *mode, FILE *stream, const char *kind, FILE **result) {
    char real[PATH_MAX];
    if (t_internal || !g_ready) {
        LOAD_REAL(freopen);
        if (!r_freopen) { errno = ENOSYS; return 0; }
        *result = r_freopen(path, mode, stream);
        return 1;
    }
    if (!path) {
        // 改已有流：只有读模式可以；写模式会绕过文件规则。
        if (mode_write(mode)) { errno = EACCES; return 0; }
    } else {
        if (!resolve_at(AT_FDCWD, path, real)) { errno = EACCES; return 0; }
        if (mode_write(mode)) {
            if (!path_allowed_write(real)) { errno = EACCES; return 0; }
        } else if (!path_allowed_read(real, getpid())) {
            errno = EACCES;
            return 0;
        }
    }
    if (strcmp(kind, "64") == 0) {
        LOAD_REAL(freopen64);
        if (!r_freopen64) { errno = ENOSYS; return 0; }
        *result = r_freopen64(path, mode, stream);
    } else {
        LOAD_REAL(freopen);
        if (!r_freopen) { errno = ENOSYS; return 0; }
        *result = r_freopen(path, mode, stream);
    }
    return 1;
}

VIS FILE *freopen(const char *path, const char *mode, FILE *stream) {
    FILE *result = NULL;
    if (!freopen_checked(path, mode, stream, "plain", &result)) return NULL;
    return result;
}

VIS FILE *freopen64(const char *path, const char *mode, FILE *stream) {
    FILE *result = NULL;
    if (!freopen_checked(path, mode, stream, "64", &result)) return NULL;
    return result;
}

VIS DIR *opendir(const char *path) {
    char real[PATH_MAX];
    if (t_internal || !g_ready) {
        LOAD_REAL(opendir);
        return r_opendir ? r_opendir(path) : NULL;
    }
    if (!resolve_at(AT_FDCWD, path, real) || !path_allowed_read(real, getpid())) {
        errno = EACCES;
        return NULL;
    }
    LOAD_REAL(opendir);
    if (!r_opendir) { errno = ENOSYS; return NULL; }
    return r_opendir(path);
}

static int check_read_path(const char *path) {
    char real[PATH_MAX];
    if (!resolve_at(AT_FDCWD, path, real)) { errno = EACCES; return 0; }
    if (!path_allowed_read(real, getpid())) { errno = EACCES; return 0; }
    return 1;
}

VIS ssize_t readlink(const char *path, char *buffer, size_t size) {
    if (!t_internal && g_ready && !check_read_path(path)) return -1;
    LOAD_REAL(readlink);
    if (!r_readlink) { errno = ENOSYS; return -1; }
    return r_readlink(path, buffer, size);
}

VIS ssize_t readlinkat(int dirfd, const char *path, char *buffer, size_t size) {
    char real[PATH_MAX];
    if (!t_internal && g_ready) {
        if (!resolve_at(dirfd, path, real) || !path_allowed_read(real, getpid())) {
            errno = EACCES;
            return -1;
        }
    }
    LOAD_REAL(readlinkat);
    if (!r_readlinkat) { errno = ENOSYS; return -1; }
    return r_readlinkat(dirfd, path, buffer, size);
}

VIS char *realpath(const char *path, char *resolved) {
    char real[PATH_MAX];
    char *result;
    if (t_internal || !g_ready) {
        LOAD_REAL(realpath);
        return r_realpath ? r_realpath(path, resolved) : NULL;
    }
    LOAD_REAL(realpath);
    if (!r_realpath) { errno = ENOSYS; return NULL; }
    result = r_realpath(path, real);
    if (!result) return NULL;
    if (!path_allowed_read(real, getpid())) {
        errno = EACCES;
        return NULL;
    }
    if (resolved) {
        if (strlen(real) >= PATH_MAX) { errno = ENAMETOOLONG; return NULL; }
        strcpy(resolved, real);
        return resolved;
    }
    result = strdup(real);
    if (!result) errno = ENOMEM;
    return result;
}

VIS int stat(const char *path, struct stat *buffer) {
    if (!t_internal && g_ready && !check_read_path(path)) return -1;
    LOAD_REAL(stat);
    if (!r_stat) { errno = ENOSYS; return -1; }
    return r_stat(path, buffer);
}

VIS int lstat(const char *path, struct stat *buffer) {
    if (!t_internal && g_ready && !check_read_path(path)) return -1;
    LOAD_REAL(lstat);
    if (!r_lstat) { errno = ENOSYS; return -1; }
    return r_lstat(path, buffer);
}

VIS int access(const char *path, int mode) {
    char real[PATH_MAX];
    if (!t_internal && g_ready) {
        if (!resolve_at(AT_FDCWD, path, real) ||
            (!path_allowed_read(real, getpid()) && !zc_gdb_policy_allows_exec(&g_policy, real))) {
            errno = EACCES;
            return -1;
        }
    }
    LOAD_REAL(access);
    if (!r_access) { errno = ENOSYS; return -1; }
    return r_access(path, mode);
}

VIS int unlink(const char *path) {
    if (!t_internal && g_ready) { (void)path; errno = EACCES; return -1; }
    LOAD_REAL(unlink);
    return r_unlink ? r_unlink(path) : (errno = ENOSYS, -1);
}

VIS int rename(const char *oldpath, const char *newpath) {
    if (!t_internal && g_ready) { (void)oldpath; (void)newpath; errno = EACCES; return -1; }
    LOAD_REAL(rename);
    return r_rename ? r_rename(oldpath, newpath) : (errno = ENOSYS, -1);
}

VIS int mkdir(const char *path, mode_t mode) {
    if (!t_internal && g_ready) { (void)path; (void)mode; errno = EACCES; return -1; }
    LOAD_REAL(mkdir);
    return r_mkdir ? r_mkdir(path, mode) : (errno = ENOSYS, -1);
}

VIS int rmdir(const char *path) {
    if (!t_internal && g_ready) { (void)path; errno = EACCES; return -1; }
    LOAD_REAL(rmdir);
    return r_rmdir ? r_rmdir(path) : (errno = ENOSYS, -1);
}

VIS int system(const char *command) {
    if (!t_internal && g_ready) { (void)command; errno = EPERM; return -1; }
    LOAD_REAL(system);
    return r_system ? r_system(command) : (errno = ENOSYS, -1);
}

VIS FILE *popen(const char *command, const char *mode) {
    if (!t_internal && g_ready) { (void)command; (void)mode; errno = EPERM; return NULL; }
    LOAD_REAL(popen);
    return r_popen ? r_popen(command, mode) : (errno = ENOSYS, NULL);
}

/** 目标 exec 前过滤环境。只搬指针，不 malloc；vfork 子进程里也能安全调用。 */
static int env_forbidden(const char *entry) {
    if (strncmp(entry, "LD_LIBRARY_PATH=", 16) == 0) return 0;
    if (strncmp(entry, "LD_", 3) == 0) return 1;       /* LD_PRELOAD / LD_AUDIT / LD_DEBUG / ... */
    if (strncmp(entry, "ZCODE_GDB_SANDBOX_RULES=", 24) == 0) return 1;
    if (strncmp(entry, "ZCODE_GUARD_MODE=", 17) == 0) return 1;
    if (strncmp(entry, "GCONV_PATH=", 11) == 0) return 1;
    if (strncmp(entry, "LOCPATH=", 8) == 0) return 1;
    if (strncmp(entry, "NLSPATH=", 8) == 0) return 1;
    if (strncmp(entry, "HOSTALIASES=", 12) == 0) return 1;
    if (strncmp(entry, "GLIBC_TUNABLES=", 15) == 0) return 1;
    if (strncmp(entry, "BASH_ENV=", 9) == 0) return 1;
    if (strncmp(entry, "ENV=", 4) == 0) return 1;
    if (strncmp(entry, "PYTHON", 6) == 0) return 1;
    if (strncmp(entry, "NODE_OPTIONS=", 13) == 0) return 1;
    return 0;
}

/* 刻意保留 ZCODE_GUARD_RULES：目标 libzcrun.so 自带的 guard 靠它加载文件规则。 */
static char **child_environment(char *const envp[]) {
    char *const *source = envp;
    size_t used = 0;
    if (!source) {
        g_child_env[0] = NULL;
        return g_child_env;
    }
    for (size_t i = 0; source[i]; i++) {
        if (used + 1 >= ZC_GDB_MAX_CHILD_ENV) {
            errno = E2BIG;
            return NULL;
        }
        if (env_forbidden(source[i])) continue;
        g_child_env[used++] = source[i];
    }
    g_child_env[used] = NULL;
    return g_child_env;
}

/** 只做精确字符串比较：不 realpath、不 getcwd、不 malloc，vfork 子进程可用。 */
static int exec_allowed_path(const char *path) {
    if (!g_policy.valid || !path || path[0] != '/') return 0;
    if (getpid() == g_main_pid) return 0;
    for (int i = 0; i < g_policy.nexec; i++) {
        if (strcmp(path, g_policy.exec[i]) == 0) return 1;
    }
    return 0;
}

static int exec_with_filtered_env(const char *path, char *const argv[], char *const envp[]) {
    char **environment = child_environment(envp);
    if (!environment) return -1;
    if (!r_execve) { errno = ENOSYS; return -1; }
    return r_execve(path, argv, environment);
}

VIS int execve(const char *path, char *const argv[], char *const envp[]) {
    if (t_internal || !g_ready) {
        LOAD_REAL(execve);
        return r_execve ? r_execve(path, argv, envp) : (errno = ENOSYS, -1);
    }
    if (!exec_allowed_path(path)) { errno = EACCES; return -1; }
    return exec_with_filtered_env(path, argv, envp);
}

VIS int execv(const char *path, char *const argv[]) {
    return execve(path, argv, environ);
}

VIS int execvp(const char *file, char *const argv[]) {
    if (t_internal || !g_ready) {
        LOAD_REAL(execvp);
        return r_execvp ? r_execvp(file, argv) : (errno = ENOSYS, -1);
    }
    if (!exec_allowed_path(file)) { errno = EACCES; return -1; }
    return exec_with_filtered_env(file, argv, environ);
}

VIS int execvpe(const char *file, char *const argv[], char *const envp[]) {
    return execve(file, argv, envp);
}

/** execl/execle/execlp：把变参收进静态 argv，再走同一个 execve 路径；不分配内存。 */
static int build_execl_argv(const char *arg, va_list ap, int want_envp, char *const **envp_out) {
    size_t n = 0;
    if (!arg) { errno = EINVAL; return 0; }
    g_exec_argv[n++] = (char *)arg;
    for (;;) {
        char *next = va_arg(ap, char *);
        if (!next) break;
        if (n + 1 >= sizeof g_exec_argv / sizeof g_exec_argv[0]) {
            errno = E2BIG;
            return 0;
        }
        g_exec_argv[n++] = next;
    }
    g_exec_argv[n] = NULL;
    if (want_envp) {
        char *const *envp = va_arg(ap, char *const *);
        if (!envp) envp = environ;
        *envp_out = envp;
    }
    return 1;
}

VIS int execl(const char *path, const char *arg, ...) {
    va_list ap;
    int ok;
    va_start(ap, arg);
    ok = build_execl_argv(arg, ap, 0, NULL);
    va_end(ap);
    if (!ok) return -1;
    return execve(path, g_exec_argv, environ);
}

VIS int execlp(const char *file, const char *arg, ...) {
    va_list ap;
    int ok;
    va_start(ap, arg);
    ok = build_execl_argv(arg, ap, 0, NULL);
    va_end(ap);
    if (!ok) return -1;
    return execve(file, g_exec_argv, environ);
}

VIS int execle(const char *path, const char *arg, ...) {
    va_list ap;
    int ok;
    char *const *envp = environ;
    va_start(ap, arg);
    ok = build_execl_argv(arg, ap, 1, &envp);
    va_end(ap);
    if (!ok) return -1;
    return execve(path, g_exec_argv, envp);
}

static int spawn_checked(int use_p, pid_t *pid, const char *path,
                         const posix_spawn_file_actions_t *file_actions,
                         const posix_spawnattr_t *attrp,
                         char *const argv[], char *const envp[]) {
    char **environment;
    if (t_internal || !g_ready) {
        if (use_p) {
            LOAD_REAL(posix_spawnp);
            return r_posix_spawnp ? r_posix_spawnp(pid, path, file_actions, attrp, argv, envp) : ENOSYS;
        }
        LOAD_REAL(posix_spawn);
        return r_posix_spawn ? r_posix_spawn(pid, path, file_actions, attrp, argv, envp) : ENOSYS;
    }
    if (!exec_allowed_path(path)) return EACCES;
    environment = child_environment(envp);
    if (!environment) return E2BIG;
    if (use_p) {
        if (!r_posix_spawnp) return ENOSYS;
        return r_posix_spawnp(pid, path, file_actions, attrp, argv, environment);
    }
    if (!r_posix_spawn) return ENOSYS;
    return r_posix_spawn(pid, path, file_actions, attrp, argv, environment);
}

VIS int posix_spawn(pid_t *pid, const char *path,
                    const posix_spawn_file_actions_t *file_actions,
                    const posix_spawnattr_t *attrp,
                    char *const argv[], char *const envp[]) {
    return spawn_checked(0, pid, path, file_actions, attrp, argv, envp);
}

VIS int posix_spawnp(pid_t *pid, const char *file,
                     const posix_spawn_file_actions_t *file_actions,
                     const posix_spawnattr_t *attrp,
                     char *const argv[], char *const envp[]) {
    return spawn_checked(1, pid, file, file_actions, attrp, argv, envp);
}

static int fd_matches_allowed_exec(int fd) {
    struct stat st;
    if (syscall(SYS_fstat, fd, &st) != 0) return 0;
    for (int i = 0; i < g_policy.nexec; i++) {
        if (st.st_dev == g_exec_dev[i] && st.st_ino == g_exec_ino[i]) return 1;
    }
    return 0;
}

static int raw_execveat(int dirfd, const char *path, char *const argv[], char *const envp[], int flags) {
#ifdef SYS_execveat
    return (int)syscall(SYS_execveat, dirfd, path, argv, envp, flags);
#else
    (void)dirfd; (void)path; (void)argv; (void)envp; (void)flags;
    errno = ENOSYS;
    return -1;
#endif
}

VIS int fexecve(int fd, char *const argv[], char *const envp[]) {
    char **environment;
    if (t_internal || !g_ready) return raw_execveat(fd, "", argv, envp, AT_EMPTY_PATH);
    if (!fd_matches_allowed_exec(fd)) { errno = EACCES; return -1; }
    environment = child_environment(envp);
    if (!environment) return -1;
    return raw_execveat(fd, "", argv, environment, AT_EMPTY_PATH);
}

VIS int execveat(int dirfd, const char *path, char *const argv[], char *const envp[], int flags) {
    char **environment;
    if (t_internal || !g_ready) return raw_execveat(dirfd, path, argv, envp, flags);
    if (flags == 0 && path && path[0] == '/') {
        if (!exec_allowed_path(path)) { errno = EACCES; return -1; }
    } else if ((flags & AT_EMPTY_PATH) && (!path || !path[0])) {
        if (!fd_matches_allowed_exec(dirfd)) { errno = EACCES; return -1; }
    } else {
        errno = EACCES;
        return -1;
    }
    environment = child_environment(envp);
    if (!environment) return -1;
    return raw_execveat(dirfd, path, argv, environment, flags);
}

/**
 * ptrace 包装：PTRACE_TRACEME 放行；其余只允许目标是调用者自己的直接子进程（包括线程
 * tid，经 Tgid 找到进程后判父进程）。任何失败都返回 EPERM，不把请求传给内核。
 */
VIS long ptrace(int request, ...) {
    va_list ap;
    long a2, a3, a4;
    va_start(ap, request);
    a2 = va_arg(ap, long);
    a3 = va_arg(ap, long);
    a4 = va_arg(ap, long);
    va_end(ap);

    if (t_internal || !g_ready) {
        LOAD_REAL(ptrace);
        return r_ptrace ? r_ptrace(request, a2, a3, a4) : (errno = ENOSYS, -1);
    }
    if (request != PTRACE_TRACEME) {
        if (!proc_is_descendant((pid_t)a2, getpid(), 0)) {
            errno = EPERM;
            return -1;
        }
    }
    LOAD_REAL(ptrace);
    if (!r_ptrace) { errno = ENOSYS; return -1; }
    return r_ptrace(request, a2, a3, a4);
}

__attribute__((constructor)) static void sandbox_start(void) {
    char buffer[ZC_GDB_SANDBOX_MAX_TEXT + 1];
    char error[256];
    const char *path;
    size_t length = 0;

    g_main_pid = getpid();
    t_internal = 1;
    load_reals();
    memset(&g_policy, 0, sizeof g_policy);
    error[0] = 0;

    path = getenv("ZCODE_GDB_SANDBOX_RULES");
    if (!path || path[0] != '/') {
        snprintf(error, sizeof error, "没有 ZCODE_GDB_SANDBOX_RULES");
    } else {
        int fd = raw_open(path, O_RDONLY | O_CLOEXEC);
        if (fd < 0) {
            snprintf(error, sizeof error, "打不开规则文件");
        } else {
            while (length < ZC_GDB_SANDBOX_MAX_TEXT) {
                ssize_t n = raw_read(fd, buffer + length, ZC_GDB_SANDBOX_MAX_TEXT - length);
                if (n < 0) {
                    if (errno == EINTR) continue;
                    length = 0;
                    break;
                }
                if (n == 0) break;
                length += (size_t)n;
            }
            raw_close(fd);
            if (length == 0) {
                snprintf(error, sizeof error, "规则文件为空或读不了");
            } else if (!zc_gdb_policy_parse(buffer, length, &g_policy, error, sizeof error)) {
                /* g_policy 已被 parser 清成 invalid */
            }
        }
    }
    if (g_policy.valid) {
        for (int i = 0; i < g_policy.nexec; i++) {
            struct stat st;
            if (stat(g_policy.exec[i], &st) != 0) {
                g_policy.valid = 0;
                snprintf(error, sizeof error, "allow-exec 目标 stat 失败");
                break;
            }
            g_exec_dev[i] = st.st_dev;
            g_exec_ino[i] = st.st_ino;
        }
    }
    if (!g_policy.valid) {
        g_ready = 1;
        t_internal = 0;
        {
            char line[512];
            snprintf(line, sizeof line, "zcgdbfs: fail-closed (%s)\n", error[0] ? error : "invalid rules");
            stderr_line(line);
        }
        return;
    }
    g_ready = 1;
    t_internal = 0;
}
