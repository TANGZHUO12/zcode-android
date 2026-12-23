/*
 * ZCode controlled default entry for Poppler (pdftotext / pdftoppm / pdfinfo).
 *
 * Built by tools/build-native.sh as nativeLibraryDir/libzcpopplerwrap.so (bionic PIE,
 * API 29, 16KB pages). files/bin/{pdftotext,pdftoppm,pdfinfo} are atomic symlinks to
 * THIS ELF (PopplerRuntime.kt via ToolchainLinks.replace). The real Poppler programs
 * stay in protected nativeLibraryDir: libzcpdftotext.so, libzcpdftoppm.so,
 * libzcpdfinfo.so, with libpoppler.so beside them.
 *
 * Honesty & safety contract:
 * - Misuse-prevention and resource budgets for the general shell, NOT an adversarial
 *   sandbox. File/scope isolation stays in App file-guard / native guard (LD_PRELOAD kept).
 * - Resource env (ZCODE_POPPLER_DATA, FONTCONFIG_FILE, FONTCONFIG_PATH, XDG_CACHE_HOME)
 *   is set ONLY in the forked child before exec, never in caller shell / EngineEnv /
 *   PythonHost. XDG_CACHE_HOME points at App cache <app>/cache/poppler-fontconfig
 *   (derived device-font metadata, not a project dependency).
 * - Password flags (-upw/-opw, incl. =) are refused before ANY fork and never printed.
 * - Exit codes: policy refusal 2; timeout or total deadline 124; RSS / output byte /
 *   RLIMIT_FSIZE (SIGXFSZ) / supervision or RSS-read failure 125; protected resource
 *   or invocation-link mismatch 126; exec failure 127; external signal 128+sig.
 *   Normal non-zero Poppler exit codes are propagated; nothing is published unless the
 *   run was clean and signal-free, limits passed, and publication succeeded.
 */
#define _GNU_SOURCE
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <math.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#ifdef __linux__
#include <sys/prctl.h>
#endif
#ifdef __APPLE__
#include <libproc.h>
#include <mach-o/dyld.h>
#endif

#ifdef ZC_SOURCE_FP
__attribute__((used)) static const char zc_source_fp[] = "zc-native-fp: " ZC_SOURCE_FP;
#endif

#ifndef PATH_MAX
#define PATH_MAX 4096
#endif
#ifndef O_CLOEXEC
#define O_CLOEXEC 0
#endif

/* Production budgets (fixed defaults; never changed via caller env). */
#define POLICY_TIMEOUT_TEXT_MS 60000L
#define POLICY_TIMEOUT_PPM_MS 120000L
#define POLICY_TIMEOUT_PREFLIGHT_MS 30000L
#define POLICY_STDIN_TIMEOUT_MS 15000L
#define POLICY_TOTAL_DEADLINE_TEXT_MS 90000L
#define POLICY_TOTAL_DEADLINE_PPM_MS 150000L
#define SIGNAL_GRACE_MS 500LL

#define POLICY_RSS_TEXT_BYTES (512ULL * 1024ULL * 1024ULL)
#define POLICY_RSS_PPM_BYTES (768ULL * 1024ULL * 1024ULL)
#define POLICY_RSS_PREFLIGHT_BYTES (512ULL * 1024ULL * 1024ULL)
#define POLICY_SINGLE_OUT_BYTES (64ULL * 1024ULL * 1024ULL)
#define POLICY_TOTAL_OUT_BYTES (256ULL * 1024ULL * 1024ULL)
#define POLICY_STDERR_BYTES (8ULL * 1024ULL * 1024ULL)

#define MAX_INPUT_BYTES (128ULL * 1024ULL * 1024ULL)
#define MAX_PREFLIGHT_OUT_BYTES (16ULL * 1024ULL * 1024ULL)
#define MAX_STDERR_REPLAY_BYTES (64ULL * 1024ULL)
#define MAX_PAGES_PER_RUN 50
#define MAX_DPI 600.0
#define MAX_IMAGE_DIM 32768L
#define MAX_PIXELS_PER_PAGE 40000000ULL
#define MAX_TOTAL_PIXELS 160000000ULL
#define MAX_ARGS 512
#define MAX_OUT_ITEMS 52
#define REL_NAME_MAX 240

typedef struct {
    long timeout_ms;            /* per-run child timeout */
    uint64_t rss_limit_bytes;   /* process-group RSS limit */
    uint64_t single_out_cap;    /* per output file / captured stdout cap */
    uint64_t stderr_cap;        /* captured stderr cap */
    uint64_t total_staged_cap;  /* sum cap for monitored output dir */
} LimitHint;

typedef struct {
    long long total_deadline_ms;
    long long grace_deadline_ms; /* set once on first observed signal, never extended */
    int handled_seq;
} SignalState;

typedef struct {
    char native_dir[PATH_MAX];
    char files_dir[PATH_MAX];
    char app_dir[PATH_MAX];
    char version_dir[PATH_MAX];
    char data_dir[PATH_MAX];
    char fontconfig_file[PATH_MAX];
    char fontconfig_path[PATH_MAX];
    char cache_home[PATH_MAX];
} ResourcePaths;

typedef enum { TOOL_TEXT = 1, TOOL_PPM = 2, TOOL_INFO = 3 } ToolKind;
typedef enum { K_FLAG = 0, K_INT = 1, K_FP = 2, K_STR = 3 } ArgKind;
typedef struct { const char *name; ArgKind kind; } OptSpec;

typedef struct {
    const char *name;    /* option token */
    const char *value;   /* value token (NULL for flags) */
    int has_value;
} OptSlot;

typedef enum { FMT_PNG = 1, FMT_JPEG = 2, FMT_PBM = 3, FMT_PGM = 4, FMT_PPM = 5 } ImgFormat;

typedef struct {
    long first_page;
    long last_page;
    int last_page_set;
    double r, rx, ry;
    int r_set, rx_set, ry_set;
    long scale_to, scale_x, scale_y;
    long x, y, w, h, sz;
    int single_file, force_num, odd, even, mono, gray, png, jpeg, jpeg_cmyk, cropbox;
    int htmlmeta, bbox, bbox_layout, tsv, scale_before_rot, quiet;
    int help, version, listenc;
} Parsed;

typedef struct {
    int page;
    double media_w, media_h, crop_w, crop_h;
    int rot;
    int have_media, have_crop;
} PageGeom;

typedef struct {
    char rel[REL_NAME_MAX];
    char target[PATH_MAX];
    char staged[PATH_MAX];
    char backup[PATH_MAX];
    int has_backup;
    int placed;
} OutItem;

typedef struct {
    OutItem items[MAX_OUT_ITEMS];
    int count;
    char staging[PATH_MAX];
    char out_dir[PATH_MAX];
    char logs_dir[PATH_MAX];
    int keep_staging;
} OutPlan;

static volatile sig_atomic_t g_sig_seq = 0;
static volatile sig_atomic_t g_first_sig = 0;

static void on_stop_signal(int sig) {
    if (g_first_sig == 0) g_first_sig = sig;
    g_sig_seq++;
}

static LimitHint make_preflight_hint(void);
static LimitHint make_main_hint(ToolKind tool);

static long long now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (long long)ts.tv_sec * 1000LL + (long long)ts.tv_nsec / 1000000LL;
}

static void poll_signal_state(SignalState *st) {
    if (g_sig_seq != st->handled_seq) {
        if (st->grace_deadline_ms == 0) st->grace_deadline_ms = now_ms() + SIGNAL_GRACE_MS;
        st->handled_seq = g_sig_seq;
    }
}

static int signal_exit_code(void) {
    return g_first_sig > 0 ? 128 + (int)g_first_sig : 128 + SIGTERM;
}

static void install_main_signals(void) {
    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = on_stop_signal;
    sigemptyset(&sa.sa_mask);
    sa.sa_flags = 0; /* no SA_RESTART: poll/read/waitpid wake on signal */
    sigaction(SIGINT, &sa, NULL);
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGHUP, &sa, NULL);
    signal(SIGPIPE, SIG_IGN);
    /* Explicitly clear SIG_IGN / SA_NOCLDWAIT so children are never auto-reaped behind our back. */
    struct sigaction chld;
    memset(&chld, 0, sizeof(chld));
    chld.sa_handler = SIG_DFL;
    sigemptyset(&chld.sa_mask);
    chld.sa_flags = 0;
    sigaction(SIGCHLD, &chld, NULL);
}

static void reset_child_signals(void) {
    sigset_t empty;
    sigemptyset(&empty);
    sigprocmask(SIG_SETMASK, &empty, NULL);
    int sigs[] = {SIGINT, SIGTERM, SIGHUP, SIGPIPE, SIGXFSZ, SIGCHLD, SIGUSR1, SIGUSR2};
    for (size_t i = 0; i < sizeof(sigs) / sizeof(sigs[0]); i++) signal(sigs[i], SIG_DFL);
}

static void block_stop_signals(sigset_t *old_mask) {
    sigset_t set;
    sigemptyset(&set);
    sigaddset(&set, SIGINT);
    sigaddset(&set, SIGTERM);
    sigaddset(&set, SIGHUP);
    sigprocmask(SIG_BLOCK, &set, old_mask);
}

static void restore_signal_mask(const sigset_t *old_mask) {
    sigprocmask(SIG_SETMASK, old_mask, NULL);
}

static int pending_stop_signal(void) {
    sigset_t pending;
    if (sigpending(&pending) != 0) return 0;
    if (sigismember(&pending, SIGINT) || sigismember(&pending, SIGTERM) || sigismember(&pending, SIGHUP)) return 1;
    return 0;
}

static const char *base_name(const char *path) {
    const char *slash = path ? strrchr(path, '/') : NULL;
    return slash ? slash + 1 : (path ? path : "");
}

static int path_exists_nofollow(const char *path) {
    struct stat st;
    return lstat(path, &st) == 0;
}

static int is_plain_dir(const char *path) {
    struct stat st;
    return lstat(path, &st) == 0 && S_ISDIR(st.st_mode);
}

static int is_plain_executable(const char *path) {
    struct stat st;
    return lstat(path, &st) == 0 && S_ISREG(st.st_mode) && access(path, X_OK) == 0;
}

static int join_path(char *out, size_t size, const char *a, const char *b) {
    int n = snprintf(out, size, "%s/%s", a, b);
    return n > 0 && (size_t)n < size ? 0 : -1;
}

static int parent_dir_of(const char *path, char *out, size_t size) {
    char tmp[PATH_MAX];
    size_t len = strlen(path);
    if (len >= sizeof(tmp)) return -1;
    memcpy(tmp, path, len + 1);
    char *slash = strrchr(tmp, '/');
    if (!slash) return -1;
    if (slash == tmp) tmp[1] = '\0';
    else *slash = '\0';
    if (strlen(tmp) >= size) return -1;
    strcpy(out, tmp);
    return 0;
}

/* Resolve ONLY the parent directory (realpath on dirname), NEVER following the leaf symlink. */
static int real_dirname_of(const char *path, char *out, size_t size) {
    char dir_part[PATH_MAX];
    const char *slash = strrchr(path, '/');
    if (!slash) {
        strcpy(dir_part, ".");
    } else if (slash == path) {
        strcpy(dir_part, "/");
    } else {
        size_t dlen = (size_t)(slash - path);
        if (dlen >= sizeof(dir_part)) return -1;
        memcpy(dir_part, path, dlen);
        dir_part[dlen] = '\0';
    }
    char resolved[PATH_MAX];
    if (!realpath(dir_part, resolved) || strlen(resolved) >= size) return -1;
    strcpy(out, resolved);
    return 0;
}

static int is_hex64(const char *s) {
    if (strlen(s) != 64) return 0;
    for (int i = 0; i < 64; i++) {
        if (!((s[i] >= '0' && s[i] <= '9') || (s[i] >= 'a' && s[i] <= 'f'))) return 0;
    }
    return 1;
}

static int ensure_plain_dir(const char *path, mode_t mode) {
    struct stat st;
    if (lstat(path, &st) == 0) return S_ISDIR(st.st_mode) ? 0 : -1;
    if (errno != ENOENT) return -1;
    if (mkdir(path, mode) != 0 && errno != EEXIST) return -1;
    if (lstat(path, &st) != 0 || !S_ISDIR(st.st_mode)) return -1;
    return 0;
}

static int write_all(int fd, const char *buf, size_t len) {
    size_t off = 0;
    while (off < len) {
        ssize_t n = write(fd, buf + off, len - off);
        if (n < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        if (n == 0) return -1;
        off += (size_t)n;
    }
    return 0;
}

/*
 * C0 / DEL / C1 (both raw 0x80..0x9F and UTF-8 U+0080..U+009F) filter that preserves
 * valid multi-byte UTF-8 (Chinese etc.) intact and guarantees UTF-8-decodable output.
 */
static void write_sanitized_stderr(const char *buf, size_t len) {
    size_t i = 0;
    while (i < len) {
        unsigned char c = (unsigned char)buf[i];
        if (c == '\n' || c == '\t') {
            (void)write_all(STDERR_FILENO, buf + i, 1);
            i++;
            continue;
        }
        if (c < 0x80) {
            char out = (c >= 0x20 && c != 0x7f) ? (char)c : '?';
            (void)write_all(STDERR_FILENO, &out, 1);
            i++;
            continue;
        }
        int seq = 0;
        if (c >= 0xC2 && c <= 0xDF) seq = 2;
        else if (c >= 0xE0 && c <= 0xEF) seq = 3;
        else if (c >= 0xF0 && c <= 0xF4) seq = 4;
        int valid = 0;
        if (seq > 0 && i + (size_t)seq <= len) {
            valid = 1;
            for (int k = 1; k < seq; k++) {
                unsigned char cc = (unsigned char)buf[i + (size_t)k];
                if (cc < 0x80 || cc > 0xBF) { valid = 0; break; }
            }
            if (valid && c == 0xE0 && (unsigned char)buf[i + 1] < 0xA0) valid = 0;
            if (valid && c == 0xED && (unsigned char)buf[i + 1] >= 0xA0) valid = 0;
            if (valid && c == 0xF0 && (unsigned char)buf[i + 1] < 0x90) valid = 0;
            if (valid && c == 0xF4 && (unsigned char)buf[i + 1] > 0x8F) valid = 0;
        }
        if (valid) {
            if (c == 0xC2 && (unsigned char)buf[i + 1] >= 0x80 && (unsigned char)buf[i + 1] <= 0x9F) {
                const char q = '?';
                (void)write_all(STDERR_FILENO, &q, 1); /* Unicode C1 */
            } else {
                (void)write_all(STDERR_FILENO, buf + i, (size_t)seq);
            }
            i += (size_t)seq;
        } else {
            const char q = '?'; /* raw C1 byte 0x80..0x9F or invalid byte never passes */
            (void)write_all(STDERR_FILENO, &q, 1);
            i++;
        }
    }
}

static void policy_error(ToolKind tool, const char *msg) {
    const char *name = tool == TOOL_TEXT ? "pdftotext" : (tool == TOOL_PPM ? "pdftoppm" : "pdfinfo");
    char buf[768];
    int n = snprintf(buf, sizeof(buf), "%s: 受控入口拒绝: %s\n", name, msg);
    if (n < 0) return;
    size_t len = (size_t)n < sizeof(buf) ? (size_t)n : sizeof(buf) - 1;
    write_sanitized_stderr(buf, len);
}

static void replay_stderr_tail(const char *path) {
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return;
    struct stat st;
    if (fstat(fd, &st) != 0 || st.st_size <= 0) {
        close(fd);
        return;
    }
    off_t start = st.st_size > (off_t)MAX_STDERR_REPLAY_BYTES ? st.st_size - (off_t)MAX_STDERR_REPLAY_BYTES : 0;
    if (lseek(fd, start, SEEK_SET) < 0) {
        close(fd);
        return;
    }
    size_t cap = (size_t)(st.st_size - start) + 1;
    char *raw = (char *)malloc(cap);
    if (!raw) {
        close(fd);
        return;
    }
    ssize_t got = read(fd, raw, cap - 1);
    close(fd);
    if (got > 0) write_sanitized_stderr(raw, (size_t)got);
    free(raw);
}

static int stream_file_to_fd(const char *path, int out_fd) {
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return -1;
    char buf[65536];
    for (;;) {
        if (g_first_sig != 0) { close(fd); return -2; }
        ssize_t n = read(fd, buf, sizeof(buf));
        if (n < 0) {
            if (errno == EINTR) continue;
            close(fd);
            return -1;
        }
        if (n == 0) break;
        if (write_all(out_fd, buf, (size_t)n) != 0) {
            close(fd);
            return -1;
        }
    }
    close(fd);
    return 0;
}

static int remove_tree_no_follow_inner(const char *path) {
    struct stat st;
    if (lstat(path, &st) != 0) return errno == ENOENT ? 0 : -1;
    if (S_ISLNK(st.st_mode) || !S_ISDIR(st.st_mode)) {
        int r;
        do { r = unlink(path); } while (r != 0 && errno == EINTR);
        return r;
    }
    DIR *dir = opendir(path);
    if (!dir) return -1;
    int rc = 0;
    struct dirent *ent;
    while ((ent = readdir(dir)) != NULL) {
        if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) continue;
        char child[PATH_MAX];
        if (join_path(child, sizeof(child), path, ent->d_name) != 0) { rc = -1; continue; }
        if (remove_tree_no_follow_inner(child) != 0) rc = -1;
    }
    closedir(dir);
    int r;
    do { r = rmdir(path); } while (r != 0 && errno == EINTR);
    if (r != 0) rc = -1;
    return rc;
}

/* Cleanup never aborts on signals: handlers only set flags and are masked across tree removal. */
static int cleanup_private_tree(const char *path) {
    sigset_t old_mask;
    block_stop_signals(&old_mask);
    int rc = remove_tree_no_follow_inner(path);
    restore_signal_mask(&old_mask);
    return rc;
}

static int sum_regular_bytes(const char *dir, int depth, uint64_t *bytes, int *entries, const LimitHint *hint) {
    if (depth > 4) return -1;
    DIR *d = opendir(dir);
    if (!d) return -1;
    struct dirent *ent;
    int rc = 0;
    while ((ent = readdir(d)) != NULL) {
        if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) continue;
        char p[PATH_MAX];
        if (join_path(p, sizeof(p), dir, ent->d_name) != 0) { rc = -1; break; }
        struct stat st;
        if (lstat(p, &st) != 0) { if (errno == ENOENT) continue; rc = -1; break; }
        (*entries)++;
        if (*entries > 2048) { rc = -1; break; }
        if (S_ISLNK(st.st_mode)) { rc = -1; break; }
        if (S_ISDIR(st.st_mode)) {
            if (sum_regular_bytes(p, depth + 1, bytes, entries, hint) != 0) { rc = -1; break; }
        } else if (S_ISREG(st.st_mode)) {
            *bytes += (uint64_t)st.st_size;
            if (*bytes > hint->total_staged_cap) { rc = -1; break; }
        } else {
            rc = -1;
            break;
        }
    }
    closedir(d);
    return rc;
}

static int file_size_under(const char *path, uint64_t limit) {
    struct stat st;
    if (stat(path, &st) != 0) return 1;
    if (st.st_size < 0) return 0;
    return (uint64_t)st.st_size <= limit;
}

#ifndef __APPLE__
/* Returns 0 with kb filled; 1 if process is zombie; -1 on real read failure. */
static int read_status_rss_kb(pid_t pid, unsigned long *kb_out) {
    char status_path[64];
    snprintf(status_path, sizeof(status_path), "/proc/%d/status", (int)pid);
    FILE *f = fopen(status_path, "r");
    if (!f) return -1;
    char line[256];
    int found = 0;
    while (fgets(line, sizeof(line), f)) {
        if (strncmp(line, "VmRSS:", 6) == 0) {
            if (sscanf(line + 6, "%lu", kb_out) != 1) { fclose(f); return -1; }
            found = 1;
            break;
        }
    }
    fclose(f);
    if (found) return 0;
    /* Zombie processes have no VmRSS line (0 RSS); other states are read errors. */
    char stat_path[64];
    snprintf(stat_path, sizeof(stat_path), "/proc/%d/stat", (int)pid);
    FILE *sf = fopen(stat_path, "r");
    if (!sf) return -1;
    char sbuf[512];
    size_t n = fread(sbuf, 1, sizeof(sbuf) - 1, sf);
    fclose(sf);
    sbuf[n] = '\0';
    char *rp = strrchr(sbuf, ')');
    if (rp && rp[1] == ' ' && rp[2] == 'Z') { *kb_out = 0; return 1; }
    return -1;
}
#endif

/*
 * RSS reader: returns 0 success (*out_bytes set), 1 if leader exited meanwhile,
 * -1 on read failure (NEVER returns 0 bytes on failure).
 */
static int group_rss_bytes(pid_t leader_pid, pid_t pgid, const LimitHint *hint, uint64_t *out_bytes) {
    *out_bytes = 0;
#ifdef __APPLE__
    (void)pgid; (void)hint;
    struct rusage_info_v4 ri;
    memset(&ri, 0, sizeof(ri));
    if (proc_pid_rusage(leader_pid, RUSAGE_INFO_V4, (rusage_info_t)&ri) != 0) {
        if (kill(leader_pid, 0) != 0 && errno == ESRCH) return 1;
        return -1;
    }
    uint64_t foot = (uint64_t)ri.ri_phys_footprint;
    uint64_t res = (uint64_t)ri.ri_resident_size;
    *out_bytes = foot > res ? foot : res;
    return 0;
#else
    unsigned long leader_kb = 0;
    int lrc = read_status_rss_kb(leader_pid, &leader_kb);
    if (lrc != 0) {
        if (kill(leader_pid, 0) != 0 && errno == ESRCH) return 1;
        if (lrc == 1) { *out_bytes = 0; return 0; } /* leader zombie: waitpid will reap */
        return -1;
    }
    DIR *proc = opendir("/proc");
    if (!proc) return -1;
    uint64_t total_kb = 0;
    int leader_counted = 0;
    struct dirent *ent;
    while ((ent = readdir(proc)) != NULL) {
        if (!isdigit((unsigned char)ent->d_name[0])) continue;
        char *end = NULL;
        long tid = strtol(ent->d_name, &end, 10);
        if (!end || *end != '\0' || tid <= 0) continue;
        char stat_path[64];
        snprintf(stat_path, sizeof(stat_path), "/proc/%ld/stat", tid);
        FILE *sf = fopen(stat_path, "r");
        if (!sf) { if (errno == ENOENT || errno == EACCES) continue; closedir(proc); return -1; }
        char sbuf[1024];
        size_t n = fread(sbuf, 1, sizeof(sbuf) - 1, sf);
        fclose(sf);
        if (n == 0) continue;
        sbuf[n] = '\0';
        char *rp = strrchr(sbuf, ')');
        if (!rp || rp[1] != ' ') continue;
        char state = 0;
        long ppid = 0, pgrp = 0;
        if (sscanf(rp + 2, "%c %ld %ld", &state, &ppid, &pgrp) != 3) continue;
        (void)ppid;
        if (pgrp != (long)pgid) continue;
        unsigned long kb = 0;
        int rrc = read_status_rss_kb((pid_t)tid, &kb);
        if (rrc == -1) {
            if (kill((pid_t)tid, 0) != 0 && errno == ESRCH) continue;
            closedir(proc);
            return -1; /* fail closed: never silently drop a live process's RSS */
        }
        if (tid == (long)leader_pid) leader_counted = 1;
        total_kb += kb;
        if (total_kb * 1024ULL > hint->rss_limit_bytes) break; /* already over limit */
    }
    closedir(proc);
    if (!leader_counted) {
        if (kill(leader_pid, 0) != 0 && errno == ESRCH) return 1;
        /* Leader is zombie or left group? Fall back to leader reading if present. */
        if (leader_kb == 0 && read_status_rss_kb(leader_pid, &leader_kb) != 0 && kill(leader_pid, 0) != 0) return 1;
        return -1;
    }
    *out_bytes = total_kb * 1024ULL;
    return 0;
#endif
}

typedef enum {
    SUP_NORMAL = 0,
    SUP_TIMEOUT,          /* per-run timeout -> 124 */
    SUP_TOTAL_DEADLINE,   /* whole-invocation total deadline -> 124 */
    SUP_RSS,              /* RSS limit exceeded -> 125 */
    SUP_OUTPUT,           /* output/stderr/total byte budget exceeded -> 125 */
    SUP_MONITOR_FAIL,     /* waitpid non-EINTR error or RSS read failure -> fail closed 125 */
    SUP_SIGNAL_ABORT,     /* external SIGINT/SIGTERM/SIGHUP -> 128+sig */
    SUP_SPAWN_FAIL        /* fork/open failure -> fail closed 125 */
} SupReason;

typedef struct {
    char **argv;
    const ResourcePaths *res;
    const char *stdout_path;
    const char *stderr_path;
    const char *monitor_dir;     /* out_dir for main runs, NULL for preflight */
    LimitHint limit_hint;        /* per-run budget parameter (replaces global macros) */
} RunSpec;

typedef struct {
    SupReason reason;
    int raw_status;
    int reaped;
} RunResult;

static int set_child_rlimits(const LimitHint *hint) {
    struct rlimit rl;
    /* Address-space rlimit is deliberately NOT set: Android Scudo reserves large virtual ranges. */
    rlim_t cpu_sec = (rlim_t)(hint->timeout_ms / 1000L) + 20;
    if (cpu_sec < 25) cpu_sec = 25;
    rl.rlim_cur = cpu_sec;
    rl.rlim_max = cpu_sec + 15;
    if (setrlimit(RLIMIT_CPU, &rl) != 0) return -1;
    rlim_t fsize = (rlim_t)(hint->single_out_cap + 1ULL);
    rl.rlim_cur = fsize;
    rl.rlim_max = fsize;
    if (setrlimit(RLIMIT_FSIZE, &rl) != 0) return -1;
    return 0;
}

static void force_kill_and_reap(pid_t pid, int *raw_status, int *reaped) {
    kill(-pid, SIGKILL);
    kill(pid, SIGKILL);
    int st = 0;
    pid_t w;
    do { w = waitpid(pid, &st, 0); } while (w < 0 && errno == EINTR);
    if (w == pid) {
        *raw_status = st;
        *reaped = 1;
    } else {
        *reaped = 0; /* keep failure reason; never pretend exit 0 */
    }
}

static void child_write_err(const char *msg) {
    (void)write(STDERR_FILENO, msg, strlen(msg));
}

static RunResult run_supervised(const RunSpec *spec, SignalState *st) {
    RunResult result;
    result.reason = SUP_NORMAL;
    result.raw_status = -1;
    result.reaped = 0;

    poll_signal_state(st);
    if (g_first_sig != 0) { result.reason = SUP_SIGNAL_ABORT; return result; }
    long long now0 = now_ms();
    long long remaining_total = st->total_deadline_ms - now0;
    if (remaining_total <= 0) { result.reason = SUP_TOTAL_DEADLINE; return result; }

    LimitHint hint = spec->limit_hint;
    if (hint.timeout_ms <= 0 || (long long)hint.timeout_ms > remaining_total) hint.timeout_ms = (long)remaining_total;
    if (hint.timeout_ms <= 0) { result.reason = SUP_TOTAL_DEADLINE; return result; }

    int out_fd = open(spec->stdout_path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
    int err_fd = open(spec->stderr_path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
    if (out_fd < 0 || err_fd < 0) {
        if (out_fd >= 0) close(out_fd);
        if (err_fd >= 0) close(err_fd);
        result.reason = SUP_SPAWN_FAIL;
        return result;
    }

    pid_t expected_ppid = getpid();
    pid_t pid = fork();
    if (pid < 0) {
        close(out_fd);
        close(err_fd);
        result.reason = SUP_SPAWN_FAIL;
        return result;
    }
    if (pid == 0) {
        reset_child_signals();
        if (setpgid(0, 0) != 0 && getpgrp() != getpid()) {
            child_write_err("poppler wrapper: setpgid failed\n");
            _exit(127);
        }
        if (dup2(out_fd, STDOUT_FILENO) < 0 || dup2(err_fd, STDERR_FILENO) < 0) {
            child_write_err("poppler wrapper: dup2 failed\n");
            _exit(127);
        }
        if (out_fd > STDERR_FILENO) close(out_fd);
        if (err_fd > STDERR_FILENO) close(err_fd);

        if (set_child_rlimits(&hint) != 0) {
            child_write_err("poppler wrapper: setrlimit failed (fail closed)\n");
            _exit(125);
        }

        if (setenv("ZCODE_POPPLER_DATA", spec->res->data_dir, 1) != 0 ||
            setenv("FONTCONFIG_FILE", spec->res->fontconfig_file, 1) != 0 ||
            setenv("FONTCONFIG_PATH", spec->res->fontconfig_path, 1) != 0 ||
            setenv("XDG_CACHE_HOME", spec->res->cache_home, 1) != 0 ||
            setenv("LD_LIBRARY_PATH", spec->res->native_dir, 1) != 0) {
            child_write_err("poppler wrapper: setenv failed\n");
            _exit(126);
        }
        unsetenv("FONTCONFIG_SYSROOT");
        unsetenv("XDG_DATA_HOME");
        unsetenv("XDG_DATA_DIRS");
        unsetenv("FC_DEBUG");
        unsetenv("FC_DBG_MATCH_FILTER");
        /* LD_PRELOAD / guard rules / file scope env inherited on purpose. */

#ifdef PR_SET_PDEATHSIG
        if (prctl(PR_SET_PDEATHSIG, SIGKILL) != 0) {
            child_write_err("poppler wrapper: PR_SET_PDEATHSIG failed\n");
            _exit(127);
        }
#endif
        /* Close the fork -> PDEATHSIG race: if parent already died, never exec an orphan. */
        if (getppid() != expected_ppid) _exit(127);

        execv(spec->argv[0], spec->argv);
        child_write_err("poppler wrapper: execv real Poppler failed\n");
        _exit(127);
    }

    close(out_fd);
    close(err_fd);
    setpgid(pid, pid);

    long long start = now_ms();
    int reaped = 0;
    int raw_status = -1;
    int forwarded_once = 0;
    SupReason reason = SUP_NORMAL;

    for (;;) {
        int status = 0;
        pid_t w = waitpid(pid, &status, WNOHANG);
        if (w == pid) {
            raw_status = status;
            reaped = 1;
            break;
        }
        if (w < 0 && errno != EINTR) {
            /* Never fabricate exit 0: fail closed, kill group, nonzero return. */
            reason = SUP_MONITOR_FAIL;
            force_kill_and_reap(pid, &raw_status, &reaped);
            break;
        }

        poll_signal_state(st);
        if (g_first_sig != 0) {
            if (!forwarded_once) {
                kill(-pid, (int)g_first_sig);
                kill(pid, (int)g_first_sig);
                forwarded_once = 1;
            }
            if (st->grace_deadline_ms != 0 && now_ms() >= st->grace_deadline_ms) {
                reason = SUP_SIGNAL_ABORT;
                force_kill_and_reap(pid, &raw_status, &reaped);
                break;
            }
            /* During the bounded grace period only wait/signal-state matters. */
            poll(NULL, 0, 20);
            continue;
        }

        long long now = now_ms();
        if (now >= st->total_deadline_ms) {
            reason = SUP_TOTAL_DEADLINE;
            force_kill_and_reap(pid, &raw_status, &reaped);
            break;
        }
        if (now - start >= (long long)hint.timeout_ms) {
            reason = SUP_TIMEOUT;
            force_kill_and_reap(pid, &raw_status, &reaped);
            break;
        }

        uint64_t rss = 0;
        int rrc = group_rss_bytes(pid, pid, &hint, &rss);
        if (rrc < 0) {
            reason = SUP_MONITOR_FAIL; /* RSS read failed while alive -> fail closed */
            force_kill_and_reap(pid, &raw_status, &reaped);
            break;
        }
        if (rrc == 1) continue; /* leader exited; loop immediately reaps via waitpid */
        if (rss > hint.rss_limit_bytes) {
            reason = SUP_RSS;
            force_kill_and_reap(pid, &raw_status, &reaped);
            break;
        }

        if (!file_size_under(spec->stdout_path, hint.single_out_cap) ||
            !file_size_under(spec->stderr_path, hint.stderr_cap)) {
            reason = SUP_OUTPUT;
            force_kill_and_reap(pid, &raw_status, &reaped);
            break;
        }
        if (spec->monitor_dir) {
            uint64_t total = 0;
            int entries = 0;
            if (sum_regular_bytes(spec->monitor_dir, 0, &total, &entries, &hint) != 0 || total > hint.total_staged_cap) {
                reason = SUP_OUTPUT;
                force_kill_and_reap(pid, &raw_status, &reaped);
                break;
            }
        }

        poll(NULL, 0, 50); /* interrupted immediately by signals (handlers have no SA_RESTART) */
    }

    if (reason == SUP_NORMAL && g_first_sig != 0) reason = SUP_SIGNAL_ABORT;
    result.reason = reason;
    result.raw_status = raw_status;
    result.reaped = reaped;
    return result;
}

/* ---- Options (upstream tables; password/ICC/j/tiff excluded and rejected). ---- */
static const OptSpec TEXT_OPTS[] = {
    {"-f", K_INT}, {"-l", K_INT}, {"-r", K_FP}, {"-x", K_INT}, {"-y", K_INT}, {"-W", K_INT}, {"-H", K_INT},
    {"-layout", K_FLAG}, {"-fixed", K_FP}, {"-raw", K_FLAG}, {"-remove-hyphens", K_STR}, {"-nodiag", K_FLAG},
    {"-htmlmeta", K_FLAG}, {"-tsv", K_FLAG}, {"-enc", K_STR}, {"-listenc", K_FLAG}, {"-eol", K_STR},
    {"-nopgbrk", K_FLAG}, {"-urls", K_FLAG}, {"-bbox", K_FLAG}, {"-bbox-layout", K_FLAG}, {"-cropbox", K_FLAG},
    {"-colspacing", K_FP}, {"-q", K_FLAG}, {"-v", K_FLAG}, {"-h", K_FLAG}, {"-help", K_FLAG}, {"--help", K_FLAG}, {"-?", K_FLAG},
    {NULL, K_FLAG},
};
static const OptSpec PPM_OPTS[] = {
    {"-f", K_INT}, {"-l", K_INT}, {"-o", K_FLAG}, {"-e", K_FLAG}, {"-singlefile", K_FLAG},
    {"-scale-dimension-before-rotation", K_FLAG}, {"-r", K_FP}, {"-rx", K_FP}, {"-ry", K_FP},
    {"-scale-to", K_INT}, {"-scale-to-x", K_INT}, {"-scale-to-y", K_INT},
    {"-x", K_INT}, {"-y", K_INT}, {"-W", K_INT}, {"-H", K_INT}, {"-sz", K_INT}, {"-cropbox", K_FLAG},
    {"-hide-annotations", K_FLAG}, {"-mono", K_FLAG}, {"-gray", K_FLAG},
    {"-sep", K_STR}, {"-forcenum", K_FLAG}, {"-png", K_FLAG}, {"-pngcompression", K_STR},
    {"-jpeg", K_FLAG}, {"-jpegcmyk", K_FLAG}, {"-jpegopt", K_STR}, {"-overprint", K_FLAG},
    {"-freetype", K_STR}, {"-thinlinemode", K_STR}, {"-aa", K_STR}, {"-aaVector", K_STR},
    {"-q", K_FLAG}, {"-progress", K_FLAG}, {"-v", K_FLAG}, {"-h", K_FLAG}, {"-help", K_FLAG}, {"--help", K_FLAG}, {"-?", K_FLAG},
    {NULL, K_FLAG},
};
static const OptSpec INFO_OPTS[] = {
    {"-f", K_INT}, {"-l", K_INT}, {"-box", K_FLAG}, {"-meta", K_FLAG}, {"-custom", K_FLAG}, {"-js", K_FLAG},
    {"-struct", K_FLAG}, {"-struct-text", K_FLAG}, {"-isodates", K_FLAG}, {"-rawdates", K_FLAG},
    {"-dests", K_FLAG}, {"-url", K_FLAG}, {"-enc", K_STR}, {"-listenc", K_FLAG},
    {"-v", K_FLAG}, {"-h", K_FLAG}, {"-help", K_FLAG}, {"--help", K_FLAG}, {"-?", K_FLAG},
    {NULL, K_FLAG},
};

static const OptSpec *find_spec(const OptSpec *table, const char *arg) {
    for (const OptSpec *p = table; p->name; p++) if (strcmp(p->name, arg) == 0) return p;
    return NULL;
}

static int strict_int(const char *s, long *out) {
    if (!s || !*s) return -1;
    const char *p = s;
    if (*p == '-' || *p == '+') p++;
    if (!*p) return -1;
    for (const char *q = p; *q; q++) if (!isdigit((unsigned char)*q)) return -1;
    errno = 0;
    char *end = NULL;
    long v = strtol(s, &end, 10);
    if (errno == ERANGE || !end || *end != '\0' || v < INT_MIN || v > INT_MAX) return -1;
    *out = v;
    return 0;
}

static int strict_fp(const char *s, double *out) {
    if (!s || !*s) return -1;
    const char *p = s;
    if (*p == '-' || *p == '+') p++;
    int digits = 0;
    while (isdigit((unsigned char)*p)) { p++; digits++; }
    if (*p == '.') {
        p++;
        while (isdigit((unsigned char)*p)) { p++; digits++; }
    }
    if (digits == 0) return -1;
    if (*p == 'e' || *p == 'E') {
        p++;
        if (*p == '-' || *p == '+') p++;
        if (!isdigit((unsigned char)*p)) return -1;
        while (isdigit((unsigned char)*p)) p++;
    }
    if (*p != '\0') return -1;
    errno = 0;
    char *end = NULL;
    double v = strtod(s, &end);
    if (errno == ERANGE || !end || *end != '\0' || !isfinite(v)) return -1;
    *out = v;
    return 0;
}

static int is_password_token(const char *arg) {
    if (!arg) return 0;
    if (strcmp(arg, "-upw") == 0 || strcmp(arg, "-opw") == 0) return 1;
    return strncmp(arg, "-upw=", 5) == 0 || strncmp(arg, "-opw=", 5) == 0;
}

typedef struct {
    Parsed p;
    OptSlot slots[MAX_ARGS];
    int slot_count;
    const char *pos[4];
    int pos_count;
    char sep[2];
} ParseResult;

static void parse_defaults(ParseResult *r) {
    memset(r, 0, sizeof(*r));
    r->p.first_page = 1;
    strcpy(r->sep, "-");
}

static void record_flag(ParseResult *r, const char *name) {
    Parsed *p = &r->p;
    if (!strcmp(name, "-singlefile")) p->single_file = 1;
    else if (!strcmp(name, "-forcenum")) p->force_num = 1;
    else if (!strcmp(name, "-o")) p->odd = 1;
    else if (!strcmp(name, "-e")) p->even = 1;
    else if (!strcmp(name, "-mono")) p->mono = 1;
    else if (!strcmp(name, "-gray")) p->gray = 1;
    else if (!strcmp(name, "-png")) p->png = 1;
    else if (!strcmp(name, "-jpeg")) p->jpeg = 1;
    else if (!strcmp(name, "-jpegcmyk")) p->jpeg_cmyk = 1;
    else if (!strcmp(name, "-cropbox")) p->cropbox = 1;
    else if (!strcmp(name, "-htmlmeta")) p->htmlmeta = 1;
    else if (!strcmp(name, "-bbox")) p->bbox = 1;
    else if (!strcmp(name, "-bbox-layout")) p->bbox_layout = 1;
    else if (!strcmp(name, "-tsv")) p->tsv = 1;
    else if (!strcmp(name, "-scale-dimension-before-rotation")) p->scale_before_rot = 1;
    else if (!strcmp(name, "-q")) p->quiet = 1;
    else if (!strcmp(name, "-v")) p->version = 1;
    else if (!strcmp(name, "-h") || !strcmp(name, "-help") || !strcmp(name, "--help") || !strcmp(name, "-?")) p->help = 1;
    else if (!strcmp(name, "-listenc")) p->listenc = 1;
}

static int parse_arguments(ToolKind tool, int argc, char **argv, ParseResult *r) {
    parse_defaults(r);
    const OptSpec *table = tool == TOOL_TEXT ? TEXT_OPTS : (tool == TOOL_PPM ? PPM_OPTS : INFO_OPTS);

    for (int i = 1; i < argc; i++) {
        if (is_password_token(argv[i])) {
            policy_error(tool, "不支持 -upw/-opw 密码参数；默认入口不处理密码 PDF，密码也不会进入命令行或日志");
            return 2;
        }
    }

    int options_ended = 0;
    for (int i = 1; i < argc; i++) {
        const char *arg = argv[i];
        if (!options_ended && strcmp(arg, "--") == 0) {
            options_ended = 1;
            continue;
        }
        if (!options_ended && arg[0] == '-' && arg[1] != '\0') {
            const OptSpec *spec = find_spec(table, arg);
            if (!spec) {
                policy_error(tool, "不支持或已禁用的参数选项（如密码、ICC 覆盖、TIFF、-j 或未知选项；文件名以 - 开头请放在 -- 后）");
                return 2;
            }
            if (spec->kind == K_FLAG) {
                record_flag(r, arg);
                if (r->slot_count >= MAX_ARGS) return 2;
                r->slots[r->slot_count++] = (OptSlot){arg, NULL, 0};
                continue;
            }
            if (i + 1 >= argc) {
                policy_error(tool, "选项缺少参数值");
                return 2;
            }
            const char *val = argv[++i];
            if (spec->kind == K_STR && val[0] == '-') {
                policy_error(tool, "字符串选项的值不允许以 '-' 开头（防止值与 -f/-l 等选项错绑）");
                return 2;
            }
            if (spec->kind == K_INT) {
                long v = 0;
                if (strict_int(val, &v) != 0) {
                    policy_error(tool, "整数参数格式或范围不合法");
                    return 2;
                }
                if (!strcmp(arg, "-f")) { r->p.first_page = v; continue; }
                if (!strcmp(arg, "-l")) { r->p.last_page = v; r->p.last_page_set = 1; continue; }
                if (!strcmp(arg, "-x")) r->p.x = v;
                else if (!strcmp(arg, "-y")) r->p.y = v;
                else if (!strcmp(arg, "-W")) r->p.w = v;
                else if (!strcmp(arg, "-H")) r->p.h = v;
                else if (!strcmp(arg, "-sz")) r->p.sz = v;
                else if (!strcmp(arg, "-scale-to")) r->p.scale_to = v;
                else if (!strcmp(arg, "-scale-to-x")) r->p.scale_x = v;
                else if (!strcmp(arg, "-scale-to-y")) r->p.scale_y = v;
            } else if (spec->kind == K_FP) {
                double v = 0;
                if (strict_fp(val, &v) != 0) {
                    policy_error(tool, "浮点参数格式不合法（不允许 NaN/inf/十六进制或越界值）");
                    return 2;
                }
                if (!strcmp(arg, "-r")) { r->p.r = v; r->p.r_set = 1; }
                else if (!strcmp(arg, "-rx")) { r->p.rx = v; r->p.rx_set = 1; }
                else if (!strcmp(arg, "-ry")) { r->p.ry = v; r->p.ry_set = 1; }
            } else if (!strcmp(arg, "-sep")) {
                if (strlen(val) != 1 || !strchr("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.", val[0])) {
                    policy_error(tool, "-sep 只允许 1 个字母、数字或 _ . 字符（省略时默认 -）");
                    return 2;
                }
                r->sep[0] = val[0];
                r->sep[1] = '\0';
            }
            if (r->slot_count >= MAX_ARGS) return 2;
            r->slots[r->slot_count++] = (OptSlot){arg, val, 1};
            continue;
        }
        if (r->pos_count >= 3) {
            policy_error(tool, "位置参数过多");
            return 2;
        }
        r->pos[r->pos_count++] = arg;
    }

    if (r->p.first_page < 1 || (r->p.last_page_set && r->p.last_page < 1)) {
        policy_error(tool, "-f / -l 页码必须是 >= 1 的正整数");
        return 2;
    }
    if (r->p.r_set && !(r->p.r > 0.0 && r->p.r <= MAX_DPI)) {
        policy_error(tool, "-r DPI 必须在 (0, 600] 范围内");
        return 2;
    }
    if (r->p.rx_set && !(r->p.rx > 0.0 && r->p.rx <= MAX_DPI)) {
        policy_error(tool, "-rx DPI 必须在 (0, 600] 范围内");
        return 2;
    }
    if (r->p.ry_set && !(r->p.ry > 0.0 && r->p.ry <= MAX_DPI)) {
        policy_error(tool, "-ry DPI 必须在 (0, 600] 范围内");
        return 2;
    }
    if (tool == TOOL_PPM) {
        if (r->p.scale_to < 0 || r->p.scale_x < 0 || r->p.scale_y < 0 ||
            r->p.scale_to > MAX_IMAGE_DIM || r->p.scale_x > MAX_IMAGE_DIM || r->p.scale_y > MAX_IMAGE_DIM) {
            policy_error(tool, "-scale-to / -scale-to-x / -scale-to-y 必须省略或在 1..32768 之间");
            return 2;
        }
        if (r->p.x < 0 || r->p.y < 0 || r->p.w < 0 || r->p.h < 0 || r->p.sz < 0 ||
            r->p.x > MAX_IMAGE_DIM || r->p.y > MAX_IMAGE_DIM || r->p.w > MAX_IMAGE_DIM ||
            r->p.h > MAX_IMAGE_DIM || r->p.sz > MAX_IMAGE_DIM) {
            policy_error(tool, "裁剪坐标/尺寸必须在 0..32768 像素之间");
            return 2;
        }
        if (r->p.mono && r->p.gray) {
            policy_error(tool, "-mono 和 -gray 不能同时使用");
            return 2;
        }
        if (r->p.odd && r->p.even) {
            policy_error(tool, "-o 和 -e 不能同时使用");
            return 2;
        }
    }
    if (tool == TOOL_TEXT) {
        if (r->p.x < 0 || r->p.y < 0 || r->p.w < 0 || r->p.h < 0 ||
            r->p.x > MAX_IMAGE_DIM || r->p.y > MAX_IMAGE_DIM || r->p.w > MAX_IMAGE_DIM || r->p.h > MAX_IMAGE_DIM) {
            policy_error(tool, "裁剪坐标/尺寸必须在 0..32768 之间");
            return 2;
        }
    }
    return 0;
}

/* ---- Production path resolution (identical code on Android and host tests). ---- */
static int self_executable_realpath(char *out, size_t size) {
    char tmp[PATH_MAX];
    char resolved[PATH_MAX];
#ifdef __APPLE__
    uint32_t sz = (uint32_t)sizeof(tmp);
    if (_NSGetExecutablePath(tmp, &sz) != 0) return -1;
    if (!realpath(tmp, resolved)) return -1;
#else
    ssize_t n = readlink("/proc/self/exe", tmp, sizeof(tmp) - 1);
    if (n <= 0 || n >= (ssize_t)sizeof(tmp)) return -1;
    tmp[n] = '\0';
    if (!realpath(tmp, resolved)) return -1;
#endif
    if (strlen(resolved) >= size) return -1;
    strcpy(out, resolved);
    return 0;
}

static char *find_in_path(const char *name) {
    const char *penv = getenv("PATH");
    if (!penv) return NULL;
    const char *p = penv;
    for (;;) {
        const char *colon = strchr(p, ':');
        size_t n = colon ? (size_t)(colon - p) : strlen(p);
        char candidate[PATH_MAX];
        if (n == 0) {
            if (snprintf(candidate, sizeof(candidate), "./%s", name) < (int)sizeof(candidate) && access(candidate, X_OK) == 0) {
                return strdup(candidate);
            }
        } else if (n + strlen(name) + 2 < sizeof(candidate)) {
            memcpy(candidate, p, n);
            candidate[n] = '/';
            strcpy(candidate + n + 1, name);
            if (access(candidate, X_OK) == 0) return strdup(candidate);
        }
        if (!colon) break;
        p = colon + 1;
    }
    return NULL;
}

static int resolve_layout(const char *argv0, const char *tool_name, ResourcePaths *res) {
    (void)tool_name;
    memset(res, 0, sizeof(*res));

    char self_exe[PATH_MAX];
    if (self_executable_realpath(self_exe, sizeof(self_exe)) != 0) return -1;
    if (parent_dir_of(self_exe, res->native_dir, sizeof(res->native_dir)) != 0) return -1;

    char invoked_candidate[PATH_MAX];
    char *found_heap = NULL;
    if (strchr(argv0, '/') != NULL) {
        if (strlen(argv0) >= sizeof(invoked_candidate)) return -1;
        strcpy(invoked_candidate, argv0);
    } else {
        found_heap = find_in_path(argv0);
        if (!found_heap || strlen(found_heap) >= sizeof(invoked_candidate)) {
            free(found_heap);
            return -1;
        }
        strcpy(invoked_candidate, found_heap);
    }

    /* Resolve ONLY parent dir for bin_dir; realpath(leaf) used solely to prove identity with self_exe. */
    char bin_dir[PATH_MAX];
    int bin_ok = real_dirname_of(invoked_candidate, bin_dir, sizeof(bin_dir)) == 0;
    free(found_heap);
    if (!bin_ok || strcmp(base_name(bin_dir), "bin") != 0) return -1;

    char resolved_leaf[PATH_MAX];
    if (!realpath(invoked_candidate, resolved_leaf)) return -1;
    /* Do not let an argv[0] pointing elsewhere (or a foreign pdftotext on PATH) rebind filesDir. */
    if (strcmp(resolved_leaf, self_exe) != 0) return -1;

    if (parent_dir_of(bin_dir, res->files_dir, sizeof(res->files_dir)) != 0) return -1;
    if (strcmp(base_name(res->files_dir), "files") != 0 || !is_plain_dir(res->files_dir)) return -1;
    if (parent_dir_of(res->files_dir, res->app_dir, sizeof(res->app_dir)) != 0) return -1;

    char pop_root[PATH_MAX], versions_root[PATH_MAX], current_path[PATH_MAX];
    char versions_real[PATH_MAX], current_real[PATH_MAX];
    if (join_path(pop_root, sizeof(pop_root), res->files_dir, "poppler") != 0 ||
        join_path(versions_root, sizeof(versions_root), pop_root, "versions") != 0 ||
        join_path(current_path, sizeof(current_path), pop_root, "current") != 0) return -1;
    if (!realpath(versions_root, versions_real) || !realpath(current_path, current_real)) return -1;
    size_t vlen = strlen(versions_real);
    if (strncmp(current_real, versions_real, vlen) != 0 || current_real[vlen] != '/') return -1;
    const char *ver_name = current_real + vlen + 1;
    if (strchr(ver_name, '/') != NULL || !is_hex64(ver_name)) return -1;
    if (strlen(current_real) >= sizeof(res->version_dir)) return -1;
    strcpy(res->version_dir, current_real);

    if (join_path(res->fontconfig_path, sizeof(res->fontconfig_path), res->version_dir, "etc") != 0 ||
        join_path(res->fontconfig_file, sizeof(res->fontconfig_file), res->fontconfig_path, "fonts.conf") != 0 ||
        join_path(res->data_dir, sizeof(res->data_dir), res->version_dir, "share/poppler") != 0) return -1;

    struct stat st;
    if (stat(res->fontconfig_file, &st) != 0 || !S_ISREG(st.st_mode)) return -1;
    if (stat(res->data_dir, &st) != 0 || !S_ISDIR(st.st_mode)) return -1;
    char check_sub[PATH_MAX];
    for (int i = 0; i < 2; i++) {
        if (join_path(check_sub, sizeof(check_sub), res->data_dir, i == 0 ? "cMap" : "unicodeMap") != 0 ||
            stat(check_sub, &st) != 0 || !S_ISDIR(st.st_mode)) return -1;
    }

    char cache_root[PATH_MAX], fc_cache_sub[PATH_MAX];
    if (join_path(cache_root, sizeof(cache_root), res->app_dir, "cache") != 0 ||
        join_path(res->cache_home, sizeof(res->cache_home), cache_root, "poppler-fontconfig") != 0) return -1;
    if (ensure_plain_dir(cache_root, 0700) != 0 || ensure_plain_dir(res->cache_home, 0700) != 0) return -1;
    if (join_path(fc_cache_sub, sizeof(fc_cache_sub), res->cache_home, "fontconfig") != 0 ||
        ensure_plain_dir(fc_cache_sub, 0700) != 0) return -1;
    return 0;
}

/* ---- Bounded preflight and input parsing helpers ---- */
static int run_preflight_pdfinfo(const ResourcePaths *res, const char *pdfinfo_bin, long first, long last,
                                 const char *input_path, const char *logs_dir, const char *tag,
                                 char *out_path, size_t out_size, SignalState *st) {
    char out_name[64], err_name[64], err_path[PATH_MAX];
    snprintf(out_name, sizeof(out_name), "%s.info", tag);
    snprintf(err_name, sizeof(err_name), "%s.err", tag);
    if (join_path(out_path, out_size, logs_dir, out_name) != 0 ||
        join_path(err_path, sizeof(err_path), logs_dir, err_name) != 0) return 125;

    char f_s[32], l_s[32];
    snprintf(f_s, sizeof(f_s), "%ld", first);
    snprintf(l_s, sizeof(l_s), "%ld", last);
    char *argv[16] = {
        (char *)pdfinfo_bin, (char *)"-f", f_s, (char *)"-l", l_s, (char *)"-box",
        (char *)"--", (char *)input_path, NULL,
    };
    LimitHint hint = make_preflight_hint();

    RunSpec spec;
    memset(&spec, 0, sizeof(spec));
    spec.argv = argv;
    spec.res = res;
    spec.stdout_path = out_path;
    spec.stderr_path = err_path;
    spec.monitor_dir = NULL;
    spec.limit_hint = hint;

    RunResult rr = run_supervised(&spec, st);
    if (rr.reason == SUP_SIGNAL_ABORT || (rr.reason == SUP_NORMAL && g_first_sig != 0)) {
        return signal_exit_code(); /* fail: replay below? signal cancellation also failure, replay useful */
    }
    if (rr.reason == SUP_TIMEOUT || rr.reason == SUP_TOTAL_DEADLINE) {
        replay_stderr_tail(err_path); /* failure only */
        return 124;
    }
    if (rr.reason == SUP_RSS || rr.reason == SUP_OUTPUT || rr.reason == SUP_MONITOR_FAIL || rr.reason == SUP_SPAWN_FAIL) {
        replay_stderr_tail(err_path); /* failure only */
        return 125;
    }
    if (!rr.reaped) { replay_stderr_tail(err_path); return 125; }
    if (WIFEXITED(rr.raw_status)) {
        int code = WEXITSTATUS(rr.raw_status);
        if (code != 0) replay_stderr_tail(err_path); /* replay ONLY on failure */
        return code;
    }
    replay_stderr_tail(err_path);
    if (WIFSIGNALED(rr.raw_status)) {
#ifdef SIGXFSZ
        if (WTERMSIG(rr.raw_status) == SIGXFSZ) return 125;
#endif
        if (g_first_sig != 0) return signal_exit_code();
    }
    return 1;
}

static char *read_bounded_file(const char *path, size_t max_bytes) {
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return NULL;
    struct stat st;
    if (fstat(fd, &st) != 0 || st.st_size < 0 || (uint64_t)st.st_size > max_bytes) {
        close(fd);
        return NULL;
    }
    size_t size = (size_t)st.st_size;
    char *buf = (char *)malloc(size + 1);
    if (!buf) { close(fd); return NULL; }
    size_t off = 0;
    while (off < size) {
        ssize_t n = read(fd, buf + off, size - off);
        if (n < 0) { if (errno == EINTR) continue; free(buf); close(fd); return NULL; }
        if (n == 0) break;
        off += (size_t)n;
    }
    close(fd);
    buf[off] = '\0';
    return buf;
}

static long parse_pages_line(const char *buf) {
    const char *p = buf;
    while (p && *p) {
        if (strncmp(p, "Pages:", 6) == 0) return strtol(p + 6, NULL, 10);
        const char *nl = strchr(p, '\n');
        p = nl ? nl + 1 : NULL;
    }
    return -1;
}

static void parse_page_geometries(const char *buf, long first, long last, PageGeom *geoms, int slots) {
    long span = last - first + 1;
    if (span < 1 || span > slots || span > MAX_PAGES_PER_RUN) return;
    const char *p = buf;
    while (p && *p) {
        const char *nl = strchr(p, '\n');
        size_t len = nl ? (size_t)(nl - p) : strlen(p);
        char line[1024];
        size_t copy = len < sizeof(line) - 1 ? len : sizeof(line) - 1;
        memcpy(line, p, copy);
        line[copy] = '\0';
        if (strncmp(line, "Page ", 5) == 0) {
            char *end = NULL;
            long pg = strtol(line + 5, &end, 10);
            if (end && end != line + 5 && pg >= first && pg <= last) {
                PageGeom *g = &geoms[pg - first];
                const char *colon = strchr(end, ':');
                if (colon) {
                    if (strstr(line, "MediaBox:")) {
                        double a, b, c, d;
                        if (sscanf(colon + 1, "%lf %lf %lf %lf", &a, &b, &c, &d) == 4) {
                            g->media_w = fabs(c - a);
                            g->media_h = fabs(d - b);
                            g->have_media = 1;
                        }
                    } else if (strstr(line, "CropBox:")) {
                        double a, b, c, d;
                        if (sscanf(colon + 1, "%lf %lf %lf %lf", &a, &b, &c, &d) == 4) {
                            g->crop_w = fabs(c - a);
                            g->crop_h = fabs(d - b);
                            g->have_crop = 1;
                        }
                    } else if (strstr(line, " size:")) {
                        double w, h;
                        if (sscanf(colon + 1, "%lf x %lf", &w, &h) == 2) {
                            if (!g->have_crop) { g->crop_w = w; g->crop_h = h; g->have_crop = 1; }
                        }
                    } else if (strstr(line, " rot:")) {
                        g->rot = (int)strtol(colon + 1, NULL, 10);
                    }
                    g->page = (int)pg;
                }
            }
        }
        p = nl ? nl + 1 : NULL;
    }
}

/* Returns 0 ok or an exit code to be returned AFTER staging cleanup (never exits directly). */
static int check_input_file(ToolKind tool, const char *input_arg, char *input_real, size_t real_size,
                            struct stat *input_st, const char *logs_dir, SignalState *st) {
    if (strcmp(input_arg, "-") != 0) {
        if (!realpath(input_arg, input_real) || strlen(input_real) >= real_size) {
            policy_error(tool, "输入 PDF 路径无法解析");
            return 2;
        }
        if (stat(input_real, input_st) != 0 || !S_ISREG(input_st->st_mode)) {
            policy_error(tool, "输入必须是普通 PDF 文件（不能是目录或特殊文件）");
            return 2;
        }
        if (input_st->st_size <= 0 || (uint64_t)input_st->st_size > MAX_INPUT_BYTES) {
            policy_error(tool, "输入 PDF 大小超出限制（最大 128 MiB）");
            return 2;
        }
        if (access(input_real, R_OK) != 0) {
            policy_error(tool, "输入 PDF 不可读");
            return 2;
        }
        if (g_first_sig != 0) return signal_exit_code();
        return 0;
    }

    char spool_path[PATH_MAX];
    if (join_path(spool_path, sizeof(spool_path), logs_dir, "stdin.pdf") != 0) return 126;
    int out = open(spool_path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
    if (out < 0) {
        policy_error(tool, "无法创建 stdin 临时文件");
        return 1;
    }

    long long stdin_deadline = now_ms() + POLICY_STDIN_TIMEOUT_MS;
    if (stdin_deadline > st->total_deadline_ms) stdin_deadline = st->total_deadline_ms;
    struct pollfd pfd = {STDIN_FILENO, POLLIN, 0};
    char buf[65536];
    uint64_t total = 0;
    int rc = 0;

    for (;;) {
        if (g_first_sig != 0) { rc = signal_exit_code(); break; }
        long long now = now_ms();
        if (now >= stdin_deadline) { rc = 124; break; }
        long long rem = stdin_deadline - now;
        int slice = rem > 500 ? 500 : (int)rem;
        pfd.revents = 0;
        int pr = poll(&pfd, 1, slice);
        if (pr < 0) {
            if (errno == EINTR) continue;
            rc = 1;
            break;
        }
        if (pr == 0) continue;
        if (pfd.revents & POLLNVAL) { rc = 1; break; }
        if (pfd.revents & (POLLIN | POLLHUP)) {
            ssize_t n = read(STDIN_FILENO, buf, sizeof(buf));
            if (n < 0) {
                if (errno == EINTR || errno == EAGAIN) continue;
                rc = 1;
                break;
            }
            if (n == 0) break; /* EOF */
            total += (uint64_t)n;
            if (total > MAX_INPUT_BYTES) { rc = 125; break; }
            if (write_all(out, buf, (size_t)n) != 0) { rc = 1; break; }
        }
        if (pfd.revents & POLLERR) { rc = 1; break; }
    }
    close(out);
    if (rc != 0) {
        if (rc == 124) policy_error(tool, "stdin 输入超时（限时内未收到 EOF；未启动任何子进程）");
        else if (rc == 125) policy_error(tool, "stdin 输入超过 128 MiB 上限");
        return rc;
    }
    if (total == 0) {
        policy_error(tool, "stdin 为空");
        return 1;
    }
    if (!realpath(spool_path, input_real) || strlen(input_real) >= real_size ||
        stat(input_real, input_st) != 0 || !S_ISREG(input_st->st_mode)) {
        policy_error(tool, "stdin 临时文件校验失败");
        return 1;
    }
    return 0;
}

static double ceil_pos_d(double v) {
    long long t = (long long)v;
    return (double)t < v ? (double)(t + 1) : (double)t;
}

static int estimate_ppm_pixels(const Parsed *p, const PageGeom *geoms, long first, const long *pages, int count,
                               long *first_bad_page) {
    double xres = p->rx_set ? p->rx : 150.0;
    double yres = p->ry_set ? p->ry : 150.0;
    double resolution = p->r_set ? p->r : 0.0;
    if (resolution != 0.0 && (xres == 150.0 || yres == 150.0)) xres = yres = resolution;
    uint64_t total_pixels = 0;
    int cw = p->sz != 0 ? (int)p->sz : (int)p->w;
    int ch = p->sz != 0 ? (int)p->sz : (int)p->h;
    for (int i = 0; i < count; i++) {
        long pg = pages[i];
        const PageGeom *g = &geoms[pg - first];
        double pg_w = p->cropbox ? g->crop_w : g->media_w;
        double pg_h = p->cropbox ? g->crop_h : g->media_h;
        if (!(pg_w > 0.0 && pg_h > 0.0 && pg_w < 1e9 && pg_h < 1e9)) { *first_bad_page = pg; return -1; }
        int need_rot = (g->rot == 90 || g->rot == 270);
        double pw = pg_w, ph = pg_h;
        if (p->scale_before_rot && need_rot) { double t = pw; pw = ph; ph = t; }

        if (p->scale_to != 0) {
            double res;
            if (pw > ph) {
                res = (72.0 * (double)p->scale_to) / pw;
                pw = (double)p->scale_to;
                ph = ph * (res / 72.0);
            } else {
                res = (72.0 * (double)p->scale_to) / ph;
                ph = (double)p->scale_to;
                pw = pw * (res / 72.0);
            }
            xres = yres = res;
        } else {
            double xr = xres, yr = yres;
            if (p->scale_x > 0) { xr = (72.0 * (double)p->scale_x) / pw; pw = (double)p->scale_x; }
            if (p->scale_y > 0) { yr = (72.0 * (double)p->scale_y) / ph; ph = (double)p->scale_y; }
            if (p->scale_x <= 0) pw = pg_w * xr / 72.0;
            if (p->scale_y <= 0) ph = pg_h * yr / 72.0;
        }
        if (!p->scale_before_rot && need_rot) { double t = pw; pw = ph; ph = t; }
        if (!(pw > 0.0 && ph > 0.0 && pw < 1e9 && ph < 1e9)) { *first_bad_page = pg; return -1; }
        double w = (double)cw, h = (double)ch;
        if (w == 0.0) w = ceil_pos_d(pw);
        if (h == 0.0) h = ceil_pos_d(ph);
        if ((double)p->x + w > pw) w = ceil_pos_d(pw - (double)p->x);
        if ((double)p->y + h > ph) h = ceil_pos_d(ph - (double)p->y);
        if (w <= 0.0 || h <= 0.0 || w > (double)MAX_IMAGE_DIM || h > (double)MAX_IMAGE_DIM) { *first_bad_page = pg; return -2; }
        uint64_t upw = (uint64_t)w, uph = (uint64_t)h;
        if (uph != 0 && upw > MAX_PIXELS_PER_PAGE / uph) { *first_bad_page = pg; return -2; }
        total_pixels += upw * uph;
        if (total_pixels > MAX_TOTAL_PIXELS) { *first_bad_page = pg; return -3; }
    }
    return 0;
}

static int read_image_dimensions(const char *path, ImgFormat expected_fmt, long *out_w, long *out_h) {
    size_t cap = 4 * 1024 * 1024;
    unsigned char *buf = (unsigned char *)malloc(cap);
    if (!buf) return -1;
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) { free(buf); return -1; }
    size_t used = 0;
    while (used < cap) {
        ssize_t n = read(fd, buf + used, cap - used);
        if (n < 0) { if (errno == EINTR) continue; close(fd); free(buf); return -1; }
        if (n == 0) break;
        used += (size_t)n;
    }
    close(fd);

    long w = -1, h = -1;
    if (expected_fmt == FMT_PNG) {
        static const unsigned char sig[8] = {0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a};
        if (used < 24 || memcmp(buf, sig, 8) != 0 || memcmp(buf + 12, "IHDR", 4) != 0) { free(buf); return -1; }
        w = (long)(((unsigned long)buf[16] << 24) | ((unsigned long)buf[17] << 16) | ((unsigned long)buf[18] << 8) | buf[19]);
        h = (long)(((unsigned long)buf[20] << 24) | ((unsigned long)buf[21] << 16) | ((unsigned long)buf[22] << 8) | buf[23]);
    } else if (expected_fmt == FMT_JPEG) {
        if (used < 4 || buf[0] != 0xff || buf[1] != 0xd8) { free(buf); return -1; }
        size_t pos = 2;
        while (pos + 4 <= used) {
            if (buf[pos] != 0xff) { pos++; continue; }
            while (pos < used && buf[pos] == 0xff) pos++;
            if (pos >= used) break;
            unsigned char marker = buf[pos++];
            if (marker == 0xd8 || marker == 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
            if (marker == 0xd9 || marker == 0xda) break;
            if (pos + 2 > used) break;
            size_t seg_len = ((size_t)buf[pos] << 8) | buf[pos + 1];
            if (seg_len < 2 || pos + seg_len > used) break;
            if ((marker >= 0xc0 && marker <= 0xcf) && marker != 0xc4 && marker != 0xc8 && marker != 0xcc) {
                if (seg_len < 7 || pos + 7 > used) break;
                h = ((long)buf[pos + 3] << 8) | buf[pos + 4];
                w = ((long)buf[pos + 5] << 8) | buf[pos + 6];
                break;
            }
            pos += seg_len;
        }
    } else {
        unsigned char want_magic = expected_fmt == FMT_PBM ? '4' : (expected_fmt == FMT_PGM ? '5' : '6');
        size_t pos = 0;
        while (pos < used && isspace(buf[pos])) pos++;
        if (pos + 2 > used || buf[pos] != 'P' || buf[pos + 1] != want_magic) { free(buf); return -1; }
        pos += 2;
        long vals[2] = {0, 0};
        for (int idx = 0; idx < 2; idx++) {
            for (;;) {
                while (pos < used && isspace(buf[pos])) pos++;
                if (pos < used && buf[pos] == '#') { while (pos < used && buf[pos] != '\n') pos++; continue; }
                break;
            }
            if (pos >= used || !isdigit(buf[pos])) { free(buf); return -1; }
            long v = 0;
            int nd = 0;
            while (pos < used && isdigit(buf[pos]) && nd < 12) { v = v * 10 + (buf[pos] - '0'); pos++; nd++; }
            vals[idx] = v;
        }
        w = vals[0];
        h = vals[1];
    }
    free(buf);
    if (w <= 0 || h <= 0 || w > MAX_IMAGE_DIM || h > MAX_IMAGE_DIM) return -2;
    if ((uint64_t)w * (uint64_t)h > MAX_PIXELS_PER_PAGE) return -3;
    *out_w = w;
    *out_h = h;
    return 0;
}

static int split_target_arg(const char *arg, char *parent_real, size_t pr_size, const char **base_out) {
    const char *slash = strrchr(arg, '/');
    char dir_part[PATH_MAX];
    const char *base;
    if (!slash) { strcpy(dir_part, "."); base = arg; }
    else {
        size_t dlen = (size_t)(slash - arg);
        if (dlen == 0) strcpy(dir_part, "/");
        else if (dlen < sizeof(dir_part)) { memcpy(dir_part, arg, dlen); dir_part[dlen] = '\0'; }
        else return -1;
        base = slash + 1;
    }
    if (!base[0] || strcmp(base, ".") == 0 || strcmp(base, "..") == 0) return -1;
    if (!realpath(dir_part, parent_real) || strlen(parent_real) >= pr_size) return -1;
    if (!is_plain_dir(parent_real) || access(parent_real, W_OK | X_OK) != 0) return -1;
    *base_out = base;
    return 0;
}

static int same_inode_as_input(const char *path, const struct stat *input_st) {
    struct stat st;
    if (stat(path, &st) != 0) return 0;
    return st.st_dev == input_st->st_dev && st.st_ino == input_st->st_ino;
}

static int precheck_output_targets(OutPlan *plan, const struct stat *input_st, ToolKind tool) {
    for (int i = 0; i < plan->count; i++) {
        struct stat st;
        if (lstat(plan->items[i].target, &st) == 0) {
            if (S_ISLNK(st.st_mode) || !S_ISREG(st.st_mode)) {
                char msg[256];
                snprintf(msg, sizeof(msg), "输出目标已存在但不是普通文件或是符号链接（第 %d 项，拒绝跟随/覆盖）", i + 1);
                policy_error(tool, msg);
                return -1;
            }
        } else if (errno != ENOENT) {
            policy_error(tool, "检查输出目标状态失败");
            return -1;
        }
        if (same_inode_as_input(plan->items[i].target, input_st)) {
            policy_error(tool, "输出文件与输入 PDF 是同一个文件（禁止原地覆盖输入）");
            return -1;
        }
    }
    return 0;
}

/* Restore every item to its exact pre-publish state. Runs with signals masked by caller. */
static int rollback_all_items(OutPlan *plan, ToolKind tool) {
    int rollback_failed = 0;
    for (int i = plan->count - 1; i >= 0; i--) {
        OutItem *it = &plan->items[i];
        if (it->placed) {
            if (rename(it->target, it->staged) != 0) unlink(it->target);
            it->placed = 0;
        }
        if (it->has_backup) {
            if (rename(it->backup, it->target) == 0) {
                it->has_backup = 0;
            } else {
                rollback_failed = 1;
                fprintf(stderr, "%s: 警告: 回滚恢复备份失败，备份保留在 %s（未删除）\n",
                        tool == TOOL_TEXT ? "pdftotext" : "pdftoppm", it->backup);
            }
        }
    }
    if (rollback_failed) plan->keep_staging = 1;
    return rollback_failed;
}

/*
 * Publish critical section with SIGINT/SIGTERM/SIGHUP masked. A pending signal or total
 * deadline before or during the critical section rolls back all renames; failure never
 * leaves half-published state. Returns exit code to use (0 only on clean commit).
 */
static int publish_outputs(OutPlan *plan, ToolKind tool, SignalState *st) {
    if (g_first_sig != 0) return signal_exit_code();
    if (now_ms() >= st->total_deadline_ms) return 124;

    sigset_t old_mask;
    block_stop_signals(&old_mask);

    /* Re-check inside mask (catches signals that arrived between check and sigprocmask). */
    if (g_first_sig != 0 || pending_stop_signal()) {
        restore_signal_mask(&old_mask);
        poll_signal_state(st);
        return signal_exit_code();
    }

    for (int i = 0; i < plan->count; i++) {
        OutItem *it = &plan->items[i];
        struct stat stt;
        if (lstat(it->staged, &stt) != 0 || !S_ISREG(stt.st_mode)) {
            rollback_all_items(plan, tool);
            restore_signal_mask(&old_mask);
            policy_error(tool, "暂存输出缺失或不是普通文件，已回滚且不发布");
            return 1;
        }
        if (path_exists_nofollow(it->target)) {
            if (rename(it->target, it->backup) != 0) {
                rollback_all_items(plan, tool);
                restore_signal_mask(&old_mask);
                policy_error(tool, "无法备份已有输出文件，已停止发布并回滚");
                return 1;
            }
            it->has_backup = 1;
        }
        if (rename(it->staged, it->target) != 0) {
            rollback_all_items(plan, tool);
            restore_signal_mask(&old_mask);
            policy_error(tool, "原子改名发布输出失败，已回滚");
            return 1;
        }
        it->placed = 1;
    }

    /* All renames done, still inside signal mask: if a stop/deadline fired, roll back whole batch. */
    if (g_first_sig != 0 || pending_stop_signal() || now_ms() >= st->total_deadline_ms) {
        int rollback_failed = rollback_all_items(plan, tool);
        restore_signal_mask(&old_mask);
        poll_signal_state(st);
        if (g_first_sig != 0) {
            if (rollback_failed) {
                fprintf(stderr, "%s: 回滚未完成，未删除任何备份目录（详见上方路径）\n",
                        tool == TOOL_TEXT ? "pdftotext" : "pdftoppm");
            }
            return signal_exit_code();
        }
        if (now_ms() >= st->total_deadline_ms) {
            policy_error(tool, "发布前触发总 deadline，已回滚全部目标文件");
            return 124;
        }
        return 1;
    }

    restore_signal_mask(&old_mask);
    return 0;
}

static const char *ppm_ext_and_fmt(const Parsed *p, ImgFormat *fmt) {
    if (p->png) { *fmt = FMT_PNG; return "png"; }
    if (p->jpeg || p->jpeg_cmyk) { *fmt = FMT_JPEG; return "jpg"; }
    if (p->mono) { *fmt = FMT_PBM; return "pbm"; }
    if (p->gray) { *fmt = FMT_PGM; return "pgm"; }
    *fmt = FMT_PPM;
    return "ppm";
}

static LimitHint make_preflight_hint(void) {
    LimitHint h;
    h.timeout_ms = POLICY_TIMEOUT_PREFLIGHT_MS;
    h.rss_limit_bytes = POLICY_RSS_PREFLIGHT_BYTES;
    h.single_out_cap = MAX_PREFLIGHT_OUT_BYTES;
    h.stderr_cap = POLICY_STDERR_BYTES;
    h.total_staged_cap = MAX_PREFLIGHT_OUT_BYTES;
    return h;
}

static LimitHint make_main_hint(ToolKind tool) {
    LimitHint h;
    h.timeout_ms = tool == TOOL_PPM ? POLICY_TIMEOUT_PPM_MS : POLICY_TIMEOUT_TEXT_MS;
    h.rss_limit_bytes = tool == TOOL_PPM ? POLICY_RSS_PPM_BYTES : POLICY_RSS_TEXT_BYTES;
    h.single_out_cap = POLICY_SINGLE_OUT_BYTES;
    h.stderr_cap = POLICY_STDERR_BYTES;
    h.total_staged_cap = POLICY_TOTAL_OUT_BYTES;
    return h;
}

int main(int argc, char **argv) {
    long long started_ms = now_ms();
    install_main_signals();
    if (argc < 1 || !argv || !argv[0]) return 127;
    if (argc > MAX_ARGS) {
        policy_error(TOOL_TEXT, "参数数量超过上限");
        return 2;
    }

    const char *invoked = base_name(argv[0]);
    ToolKind tool = 0;
    if (strcmp(invoked, "pdftotext") == 0) tool = TOOL_TEXT;
    else if (strcmp(invoked, "pdftoppm") == 0) tool = TOOL_PPM;
    else if (strcmp(invoked, "pdfinfo") == 0) tool = TOOL_INFO;
    else {
        fprintf(stderr, "poppler wrapper: 请通过 files/bin/pdftotext、files/bin/pdftoppm 或 files/bin/pdfinfo 调用（受控默认入口）\n");
        return 2;
    }

    ParseResult parsed;
    int parse_rc = parse_arguments(tool, argc, argv, &parsed);
    if (parse_rc != 0) return parse_rc;

    SignalState sig_state;
    memset(&sig_state, 0, sizeof(sig_state));
    sig_state.total_deadline_ms = started_ms + (tool == TOOL_PPM ? POLICY_TOTAL_DEADLINE_PPM_MS : POLICY_TOTAL_DEADLINE_TEXT_MS);

    ResourcePaths res;
    if (resolve_layout(argv[0], invoked, &res) != 0) {
        fprintf(stderr, "%s: 找不到受保护的 Poppler 运行时资源、App 缓存或真实入口链接不匹配\n", invoked);
        return 126;
    }

    const char *real_lib_name = tool == TOOL_TEXT ? "libzcpdftotext.so" : (tool == TOOL_PPM ? "libzcpdftoppm.so" : "libzcpdfinfo.so");
    char real_tool[PATH_MAX], pdfinfo_bin[PATH_MAX];
    if (join_path(real_tool, sizeof(real_tool), res.native_dir, real_lib_name) != 0 ||
        join_path(pdfinfo_bin, sizeof(pdfinfo_bin), res.native_dir, "libzcpdfinfo.so") != 0 ||
        !is_plain_executable(real_tool) || !is_plain_executable(pdfinfo_bin)) {
        fprintf(stderr, "%s: nativeLibraryDir 中缺少受保护的 Poppler 程序\n", invoked);
        return 126;
    }
    char core_lib[PATH_MAX];
    if (join_path(core_lib, sizeof(core_lib), res.native_dir, "libpoppler.so") != 0) return 126;
    struct stat core_st;
    if (stat(core_lib, &core_st) != 0 || !S_ISREG(core_st.st_mode)) {
        fprintf(stderr, "%s: nativeLibraryDir 缺少 libpoppler.so\n", invoked);
        return 126;
    }

    OutPlan *plan = (OutPlan *)calloc(1, sizeof(OutPlan));
    if (!plan) return 71;
    char ppm_base[181] = {0};
    char staging_parent[PATH_MAX];
    int output_is_stdout = 0;
    int info_mode = (parsed.p.help || parsed.p.version || parsed.p.listenc); /* listenc unconditional info */

    if (info_mode || tool == TOOL_INFO) {
        output_is_stdout = 1;
        if (!info_mode && parsed.pos_count != 1) {
            policy_error(tool, "用法: pdfinfo [选项] <PDF文件>（默认摘要输出到 stdout，可用 > 重定向到工作区文件）");
            free(plan);
            return 2;
        }
        char cache_root[PATH_MAX];
        if (join_path(cache_root, sizeof(cache_root), res.app_dir, "cache/poppler-tmp") != 0 ||
            ensure_plain_dir(cache_root, 0700) != 0) { free(plan); return 126; }
        if (strlen(cache_root) >= sizeof(staging_parent)) { free(plan); return 126; }
        strcpy(staging_parent, cache_root);
    } else if (tool == TOOL_TEXT) {
        if (parsed.pos_count < 1 || parsed.pos_count > 2 || (parsed.pos_count == 1 && strcmp(parsed.pos[0], "-") == 0)) {
            policy_error(tool, "用法: pdftotext [选项] <PDF文件|-> [<输出文本路径|->]；stdin 输入必须显式指定输出");
            free(plan);
            return 2;
        }
        if (parsed.pos_count == 2 && strcmp(parsed.pos[1], "-") == 0) {
            output_is_stdout = 1;
            char cache_root[PATH_MAX];
            if (join_path(cache_root, sizeof(cache_root), res.app_dir, "cache/poppler-tmp") != 0 ||
                ensure_plain_dir(cache_root, 0700) != 0) { free(plan); return 126; }
            if (strlen(cache_root) >= sizeof(staging_parent)) { free(plan); return 126; }
            strcpy(staging_parent, cache_root);
        } else if (parsed.pos_count == 1) {
            char parent_real[PATH_MAX], input_dir_part[PATH_MAX], input_copy[PATH_MAX];
            char stem[512];
            if (strlen(parsed.pos[0]) >= sizeof(input_copy)) { policy_error(tool, "输入路径过长"); free(plan); return 2; }
            strcpy(input_copy, parsed.pos[0]);
            char *slash = strrchr(input_copy, '/');
            const char *in_base;
            if (slash) {
                size_t dl = (size_t)(slash - input_copy);
                if (dl == 0) strcpy(input_dir_part, "/");
                else { memcpy(input_dir_part, input_copy, dl); input_dir_part[dl] = '\0'; }
                in_base = slash + 1;
            } else {
                strcpy(input_dir_part, ".");
                in_base = input_copy;
            }
            if (!realpath(input_dir_part, parent_real) || access(parent_real, W_OK | X_OK) != 0) {
                policy_error(tool, "默认输出目录不存在或不可写，请显式指定工作区输出路径");
                free(plan);
                return 2;
            }
            size_t blen = strlen(in_base);
            int is_html = (parsed.p.htmlmeta || parsed.p.bbox || parsed.p.bbox_layout);
            size_t stem_len = (blen > 4 && (!strcmp(in_base + blen - 4, ".pdf") || !strcmp(in_base + blen - 4, ".PDF"))) ? blen - 4 : blen;
            if (stem_len >= sizeof(stem)) stem_len = sizeof(stem) - 1;
            memcpy(stem, in_base, stem_len);
            stem[stem_len] = '\0';
            const char *suffix = is_html ? ".html" : ".txt";
            if (strlen(stem) + strlen(suffix) >= REL_NAME_MAX || strlen(parent_real) + strlen(stem) + strlen(suffix) + 2 >= PATH_MAX) {
                policy_error(tool, "默认输出文件名过长，请显式指定输出路径");
                free(plan);
                return 2;
            }
            strcat(stem, suffix);
            plan->count = 1;
            strcpy(plan->items[0].rel, "output");
            snprintf(plan->items[0].target, PATH_MAX, "%s/%s", parent_real, stem);
            strcpy(staging_parent, parent_real);
        } else {
            char parent_real[PATH_MAX];
            const char *base = NULL;
            if (split_target_arg(parsed.pos[1], parent_real, sizeof(parent_real), &base) != 0 || strlen(base) > 200) {
                policy_error(tool, "输出路径的父目录不存在/不可写或文件名不合法");
                free(plan);
                return 2;
            }
            plan->count = 1;
            strcpy(plan->items[0].rel, "output");
            if (snprintf(plan->items[0].target, PATH_MAX, "%s/%s", parent_real, base) >= PATH_MAX) { free(plan); return 2; }
            strcpy(staging_parent, parent_real);
        }
    } else {
        if (parsed.pos_count < 1 || parsed.pos_count > 2) {
            policy_error(tool, "用法: pdftoppm [选项] <PDF文件> [<输出前缀|->]");
            free(plan);
            return 2;
        }
        if (parsed.pos_count == 1 || strcmp(parsed.pos[1], "-") == 0) {
            output_is_stdout = 1;
            char cache_root[PATH_MAX];
            if (join_path(cache_root, sizeof(cache_root), res.app_dir, "cache/poppler-tmp") != 0 ||
                ensure_plain_dir(cache_root, 0700) != 0) { free(plan); return 126; }
            if (strlen(cache_root) >= sizeof(staging_parent)) { free(plan); return 126; }
            strcpy(staging_parent, cache_root);
        } else {
            char parent_real[PATH_MAX];
            const char *base = NULL;
            if (split_target_arg(parsed.pos[1], parent_real, sizeof(parent_real), &base) != 0 || strlen(base) > 180) {
                policy_error(tool, "输出前缀的父目录不存在/不可写或文件名不合法（文件名部分 <=180 字符）");
                free(plan);
                return 2;
            }
            strcpy(ppm_base, base);
            strcpy(staging_parent, parent_real);
        }
    }

    char template_path[PATH_MAX];
    if (strlen(staging_parent) + 32 >= sizeof(template_path)) { free(plan); return 126; }
    snprintf(template_path, sizeof(template_path), "%s/.zcode-poppler-XXXXXX", staging_parent);
    char *made = mkdtemp(template_path);
    if (!made) {
        policy_error(tool, "无法创建私有暂存目录（检查输出目录或 App 缓存权限/空间）");
        free(plan);
        return 1;
    }
    chmod(made, 0700);
    strcpy(plan->staging, made);
    if (join_path(plan->out_dir, sizeof(plan->out_dir), plan->staging, "out") != 0 ||
        join_path(plan->logs_dir, sizeof(plan->logs_dir), plan->staging, "logs") != 0 ||
        mkdir(plan->out_dir, 0700) != 0 || mkdir(plan->logs_dir, 0700) != 0) {
        cleanup_private_tree(plan->staging);
        free(plan);
        return 1;
    }

    int exit_code = 1;
    char input_real[PATH_MAX];
    struct stat input_st;
    memset(&input_st, 0, sizeof(input_st));

    if (!info_mode) {
        int in_rc = check_input_file(tool, parsed.pos[0], input_real, sizeof(input_real), &input_st, plan->logs_dir, &sig_state);
        if (in_rc != 0) { exit_code = in_rc; goto cleanup; }
    }
    poll_signal_state(&sig_state);
    if (g_first_sig != 0) { exit_code = signal_exit_code(); goto cleanup; }

    if (info_mode) {
        char *cargv[MAX_ARGS + 8];
        int ci = 0;
        cargv[ci++] = real_tool;
        for (int i = 0; i < parsed.slot_count; i++) {
            cargv[ci++] = (char *)parsed.slots[i].name;
            if (parsed.slots[i].has_value) cargv[ci++] = (char *)parsed.slots[i].value;
        }
        cargv[ci] = NULL;
        char out_p[PATH_MAX], err_p[PATH_MAX];
        if (join_path(out_p, sizeof(out_p), plan->logs_dir, "child.out") != 0 ||
            join_path(err_p, sizeof(err_p), plan->logs_dir, "child.err") != 0) { exit_code = 125; goto cleanup; }
        LimitHint hint = make_main_hint(TOOL_TEXT);
        hint.single_out_cap = MAX_PREFLIGHT_OUT_BYTES;
        RunSpec spec;
        memset(&spec, 0, sizeof(spec));
        spec.argv = cargv;
        spec.res = &res;
        spec.stdout_path = out_p;
        spec.stderr_path = err_p;
        spec.monitor_dir = NULL;
        spec.limit_hint = hint;
        RunResult rr = run_supervised(&spec, &sig_state);
        if (rr.reason == SUP_SIGNAL_ABORT || g_first_sig != 0) {
            exit_code = signal_exit_code();
            goto cleanup;
        }
        if (rr.reason != SUP_NORMAL || !rr.reaped || !WIFEXITED(rr.raw_status) || WEXITSTATUS(rr.raw_status) != 0) {
            replay_stderr_tail(err_p);
            exit_code = (rr.reason == SUP_TIMEOUT || rr.reason == SUP_TOTAL_DEADLINE) ? 124 :
                        (rr.reason == SUP_NORMAL && rr.reaped && WIFEXITED(rr.raw_status)) ? WEXITSTATUS(rr.raw_status) : 125;
            goto cleanup;
        }
        if (stream_file_to_fd(out_p, STDOUT_FILENO) != 0) { exit_code = g_first_sig ? signal_exit_code() : 141; goto cleanup; }
        replay_stderr_tail(err_p);
        exit_code = 0;
        goto cleanup;
    }

    char pre1_out[PATH_MAX];
    int pre_rc = run_preflight_pdfinfo(&res, pdfinfo_bin, parsed.p.first_page, parsed.p.first_page,
                                       input_real, plan->logs_dir, "pre1", pre1_out, sizeof(pre1_out), &sig_state);
    if (pre_rc != 0) {
        if (pre_rc == 124) policy_error(tool, "PDF 预检超时或超过总 deadline");
        else if (pre_rc == 125) policy_error(tool, "PDF 预检超出内存/输出预算或监控失败");
        else if (pre_rc == signal_exit_code() && g_first_sig != 0) { /* signal */ }
        else policy_error(tool, "PDF 无法打开（损坏或需要密码；不支持密码 PDF）或预检失败");
        if (g_first_sig != 0) exit_code = signal_exit_code();
        else exit_code = (pre_rc == 124 || pre_rc == 125) ? pre_rc : (pre_rc > 0 && pre_rc < 128 ? pre_rc : 1);
        goto cleanup;
    }
    if (g_first_sig != 0) { exit_code = signal_exit_code(); goto cleanup; }

    char *pre1_text = read_bounded_file(pre1_out, MAX_PREFLIGHT_OUT_BYTES);
    if (!pre1_text) {
        policy_error(tool, "PDF 预检输出异常");
        exit_code = 125;
        goto cleanup;
    }
    long doc_pages = parse_pages_line(pre1_text);
    free(pre1_text);
    if (doc_pages < 1 || doc_pages > INT_MAX) {
        policy_error(tool, "无法从预检中确认 PDF 页数");
        exit_code = 1;
        goto cleanup;
    }

    long effective_first = parsed.p.first_page;
    long effective_last = effective_first;
    long page_nums[MAX_OUT_ITEMS];
    int render_count = 0;

    if (tool == TOOL_INFO) {
        if (effective_first > doc_pages) {
            policy_error(tool, "起始页码超出文档总页数");
            exit_code = 2;
            goto cleanup;
        }
        if (parsed.p.last_page_set) {
            long req_last = parsed.p.last_page < doc_pages ? parsed.p.last_page : doc_pages;
            if (req_last < effective_first || req_last - effective_first + 1 > MAX_PAGES_PER_RUN) {
                policy_error(tool, "pdfinfo 显式 -l 展开页数跨度超过 50 页（请用 -f/-l 分段，如 -f 1 -l 50；不带 -l 的默认摘要不受此限）");
                exit_code = 2;
                goto cleanup;
            }
            effective_last = req_last;
        } else {
            /* Default summary (no -l): never capped by per-run expanded page limit. */
            effective_last = effective_first;
        }
    } else {
        long req_last = parsed.p.last_page_set ? parsed.p.last_page : doc_pages;
        long clamped_last = req_last < doc_pages ? req_last : doc_pages;
        if (effective_first > doc_pages || clamped_last < effective_first) {
            policy_error(tool, "页码范围不合法（起始页超出文档或 -l 小于 -f）");
            exit_code = 2;
            goto cleanup;
        }
        /* P2: singlefile compresses last to first BEFORE odd/even filtering. */
        effective_last = parsed.p.single_file ? effective_first : clamped_last;
        if (effective_last - effective_first + 1 > MAX_PAGES_PER_RUN) {
            char msg[256];
            snprintf(msg, sizeof(msg), "页数范围超过单次上限 %d 页（请用 -f/-l 分段，例如 -f 1 -l 50）", MAX_PAGES_PER_RUN);
            policy_error(tool, msg);
            exit_code = 2;
            goto cleanup;
        }

        if (tool == TOOL_TEXT) {
            render_count = (int)(effective_last - effective_first + 1);
            if (!output_is_stdout && precheck_output_targets(plan, &input_st, tool) != 0) { exit_code = 2; goto cleanup; }
            if (!output_is_stdout && strcmp(plan->items[0].target, input_real) == 0) {
                policy_error(tool, "输入与输出路径解析后相同（禁止覆盖输入 PDF）");
                exit_code = 2;
                goto cleanup;
            }
        } else {
            if (parsed.p.single_file) {
                long pg = effective_first;
                if ((parsed.p.odd && (pg % 2 == 0)) || (parsed.p.even && (pg % 2 == 1))) {
                    policy_error(tool, "singlefile 压缩页码范围后奇偶过滤无匹配页面");
                    exit_code = 2;
                    goto cleanup;
                }
                page_nums[0] = pg;
                render_count = 1;
            } else {
                for (long pg = effective_first; pg <= effective_last && render_count < MAX_OUT_ITEMS; pg++) {
                    if (parsed.p.odd && (pg % 2 == 0)) continue;
                    if (parsed.p.even && (pg % 2 == 1)) continue;
                    page_nums[render_count++] = pg;
                }
            }
            if (render_count == 0) {
                policy_error(tool, "所选页码范围经过奇偶过滤后没有可输出页面");
                exit_code = 2;
                goto cleanup;
            }
            if (output_is_stdout && render_count != 1) {
                policy_error(tool, "pdftoppm 输出到 stdout 时一次只输出一页（请加 -singlefile 或 -l 指定单页，或给工作区输出前缀）");
                exit_code = 2;
                goto cleanup;
            }

            PageGeom geoms[MAX_PAGES_PER_RUN];
            memset(geoms, 0, sizeof(geoms));
            long geom_last = effective_last;
            char pre2_out[PATH_MAX];
            int geom_rc = 0;
            if (geom_last == effective_first) {
                strcpy(pre2_out, pre1_out);
            } else {
                geom_rc = run_preflight_pdfinfo(&res, pdfinfo_bin, effective_first, geom_last,
                                                input_real, plan->logs_dir, "pre2", pre2_out, sizeof(pre2_out), &sig_state);
            }
            if (geom_rc != 0 || g_first_sig != 0) {
                if (g_first_sig != 0) exit_code = signal_exit_code();
                else {
                    policy_error(tool, "PDF 页面尺寸预检失败");
                    exit_code = (geom_rc == 124 || geom_rc == 125) ? geom_rc : 1;
                }
                goto cleanup;
            }
            char *pre2_text = read_bounded_file(pre2_out, MAX_PREFLIGHT_OUT_BYTES);
            if (!pre2_text) { policy_error(tool, "读取页面尺寸预检失败"); exit_code = 1; goto cleanup; }
            parse_page_geometries(pre2_text, effective_first, geom_last, geoms, MAX_PAGES_PER_RUN);
            free(pre2_text);

            long bad_pg = -1;
            int est_rc = estimate_ppm_pixels(&parsed.p, geoms, effective_first, page_nums, render_count, &bad_pg);
            if (est_rc != 0) {
                char msg[320];
                snprintf(msg, sizeof(msg), "第 %ld 页超出像素预算（单页 <= %llu 万像素且边长 <= %ld，或单次总像素 <= %llu 万；请降低 -r 或用 -scale-to/-W/-H）",
                         bad_pg, (unsigned long long)(MAX_PIXELS_PER_PAGE / 10000), (long)MAX_IMAGE_DIM,
                         (unsigned long long)(MAX_TOTAL_PIXELS / 10000));
                policy_error(tool, msg);
                exit_code = 2;
                goto cleanup;
            }

            if (!output_is_stdout) {
                char parent_real[PATH_MAX];
                if (parent_dir_of(plan->staging, parent_real, sizeof(parent_real)) != 0) { exit_code = 2; goto cleanup; }
                ImgFormat img_fmt;
                const char *ext = ppm_ext_and_fmt(&parsed.p, &img_fmt);
                plan->count = render_count;
                int digits = 1;
                for (long d = doc_pages; d >= 10; d /= 10) digits++; /* zero-pad width from total doc pages */
                for (int i = 0; i < plan->count; i++) {
                    OutItem *it = &plan->items[i];
                    int n;
                    if (parsed.p.single_file && !parsed.p.force_num) {
                        n = snprintf(it->rel, sizeof(it->rel), "%s.%s", ppm_base, ext);
                    } else {
                        n = snprintf(it->rel, sizeof(it->rel), "%s%s%0*ld.%s", ppm_base, parsed.sep, digits, page_nums[i], ext);
                    }
                    if (n <= 0 || n >= (int)sizeof(it->rel) ||
                        snprintf(it->target, PATH_MAX, "%s/%s", parent_real, it->rel) >= PATH_MAX ||
                        snprintf(it->staged, PATH_MAX, "%s/%s", plan->out_dir, it->rel) >= PATH_MAX ||
                        snprintf(it->backup, PATH_MAX, "%s/backup-%d", plan->staging, i) >= PATH_MAX) {
                        policy_error(tool, "生成的输出文件名过长");
                        exit_code = 2;
                        goto cleanup;
                    }
                }
                if (precheck_output_targets(plan, &input_st, tool) != 0) { exit_code = 2; goto cleanup; }
            }
        }
    }

    /* Build child argv from structured slots (never re-filter flat tokens). */
    char *cargv[MAX_ARGS + 16];
    int ci = 0;
    cargv[ci++] = real_tool;
    char f_s[32], l_s[32];
    snprintf(f_s, sizeof(f_s), "%ld", effective_first);
    snprintf(l_s, sizeof(l_s), "%ld", effective_last);
    if (tool == TOOL_TEXT || tool == TOOL_PPM) {
        cargv[ci++] = (char *)"-f"; cargv[ci++] = f_s;
        cargv[ci++] = (char *)"-l"; cargv[ci++] = l_s;
    } else if (tool == TOOL_INFO && (effective_first != 1 || parsed.p.last_page_set)) {
        cargv[ci++] = (char *)"-f"; cargv[ci++] = f_s;
        if (parsed.p.last_page_set) { cargv[ci++] = (char *)"-l"; cargv[ci++] = l_s; }
    }
    for (int i = 0; i < parsed.slot_count; i++) {
        cargv[ci++] = (char *)parsed.slots[i].name;
        if (parsed.slots[i].has_value) cargv[ci++] = (char *)parsed.slots[i].value;
    }
    cargv[ci++] = (char *)"--";
    cargv[ci++] = input_real;

    char child_out_path[PATH_MAX], child_err_path[PATH_MAX];
    if (join_path(child_out_path, sizeof(child_out_path), plan->logs_dir, "child.out") != 0 ||
        join_path(child_err_path, sizeof(child_err_path), plan->logs_dir, "child.err") != 0) { exit_code = 125; goto cleanup; }

    if (tool == TOOL_TEXT) {
        if (output_is_stdout) {
            cargv[ci++] = (char *)"-";
        } else {
            if (join_path(plan->items[0].staged, sizeof(plan->items[0].staged), plan->out_dir, plan->items[0].rel) != 0 ||
                snprintf(plan->items[0].backup, PATH_MAX, "%s/backup-0", plan->staging) >= PATH_MAX) { exit_code = 2; goto cleanup; }
            cargv[ci++] = plan->items[0].staged;
        }
    } else if (tool == TOOL_PPM && !output_is_stdout) {
        char staged_prefix[PATH_MAX];
        if (snprintf(staged_prefix, sizeof(staged_prefix), "%s/%s", plan->out_dir, ppm_base) >= PATH_MAX) { exit_code = 2; goto cleanup; }
        cargv[ci++] = staged_prefix;
    }
    cargv[ci] = NULL;

    poll_signal_state(&sig_state);
    if (g_first_sig != 0) { exit_code = signal_exit_code(); goto cleanup; }

    LimitHint run_hint = make_main_hint(tool);
    RunSpec spec;
    memset(&spec, 0, sizeof(spec));
    spec.argv = cargv;
    spec.res = &res;
    spec.stdout_path = child_out_path;
    spec.stderr_path = child_err_path;
    spec.monitor_dir = plan->out_dir;
    spec.limit_hint = run_hint;
    RunResult rr = run_supervised(&spec, &sig_state);
    replay_stderr_tail(child_err_path);

    if (rr.reason == SUP_SIGNAL_ABORT || (rr.reason == SUP_NORMAL && g_first_sig != 0)) {
        fprintf(stderr, "%s: 收到中止信号（进程组已清理），未发布任何输出\n", invoked);
        exit_code = signal_exit_code();
        goto cleanup;
    }
    if (rr.reason == SUP_TIMEOUT || rr.reason == SUP_TOTAL_DEADLINE) {
        fprintf(stderr, "%s: %s（进程组已终止），未发布任何输出\n", invoked,
                rr.reason == SUP_TOTAL_DEADLINE ? "超过总 deadline" : "执行超时");
        exit_code = 124;
        goto cleanup;
    }
    if (rr.reason == SUP_RSS) {
        fprintf(stderr, "%s: 内存占用超过 RSS 上限（进程组已终止），未发布任何输出\n", invoked);
        exit_code = 125;
        goto cleanup;
    }
    if (rr.reason == SUP_OUTPUT) {
        fprintf(stderr, "%s: 输出字节数超过上限（进程组已终止），未发布任何输出\n", invoked);
        exit_code = 125;
        goto cleanup;
    }
    if (rr.reason == SUP_MONITOR_FAIL || rr.reason == SUP_SPAWN_FAIL || !rr.reaped) {
        fprintf(stderr, "%s: 进程监控/启动或 RSS 读取失败（安全失败关闭，进程组已终止），未发布任何输出\n", invoked);
        exit_code = 125;
        goto cleanup;
    }
    if (!WIFEXITED(rr.raw_status)) {
        if (WIFSIGNALED(rr.raw_status)) {
#ifdef SIGXFSZ
            if (WTERMSIG(rr.raw_status) == SIGXFSZ) {
                fprintf(stderr, "%s: 输出文件超过大小上限（SIGXFSZ），未发布任何输出\n", invoked);
                exit_code = 125;
                goto cleanup;
            }
#endif
            fprintf(stderr, "%s: 工具异常终止（信号 %d），未发布任何输出\n", invoked, WTERMSIG(rr.raw_status));
            exit_code = 128 + WTERMSIG(rr.raw_status);
            goto cleanup;
        }
        exit_code = 1;
        goto cleanup;
    }
    if (WEXITSTATUS(rr.raw_status) != 0) {
        exit_code = WEXITSTATUS(rr.raw_status);
        goto cleanup;
    }

    /* Child exited 0 cleanly; never publish if a signal arrived. */
    if (g_first_sig != 0 || now_ms() >= sig_state.total_deadline_ms) {
        exit_code = g_first_sig != 0 ? signal_exit_code() : 124;
        goto cleanup;
    }

    if (tool == TOOL_INFO || (tool == TOOL_TEXT && output_is_stdout)) {
        if (!file_size_under(child_out_path, POLICY_SINGLE_OUT_BYTES)) {
            policy_error(tool, "stdout 输出超过 64 MiB 上限");
            exit_code = 125;
            goto cleanup;
        }
        int src = stream_file_to_fd(child_out_path, STDOUT_FILENO);
        exit_code = src == 0 ? 0 : (src == -2 || g_first_sig ? signal_exit_code() : 141);
        goto cleanup;
    }

    if (tool == TOOL_PPM && output_is_stdout) {
        struct stat st;
        if (stat(child_out_path, &st) != 0 || st.st_size <= 0 || (uint64_t)st.st_size > POLICY_SINGLE_OUT_BYTES) {
            policy_error(tool, "stdout 图片输出为空或超出大小上限");
            exit_code = 1;
            goto cleanup;
        }
        ImgFormat fmt;
        ppm_ext_and_fmt(&parsed.p, &fmt);
        long w = 0, h = 0;
        if (read_image_dimensions(child_out_path, fmt, &w, &h) != 0 || (uint64_t)w * (uint64_t)h > MAX_PIXELS_PER_PAGE) {
            policy_error(tool, "stdout 图片尺寸/像素校验未通过");
            exit_code = 1;
            goto cleanup;
        }
        int src = stream_file_to_fd(child_out_path, STDOUT_FILENO);
        exit_code = src == 0 ? 0 : (src == -2 || g_first_sig ? signal_exit_code() : 141);
        goto cleanup;
    }

    /* File outputs: verify exact set, regular files, size and real image pixels. */
    DIR *od = opendir(plan->out_dir);
    if (!od) { exit_code = 1; goto cleanup; }
    int found_count = 0, names_ok = 1;
    struct dirent *ent;
    while ((ent = readdir(od)) != NULL) {
        if (!strcmp(ent->d_name, ".") || !strcmp(ent->d_name, "..")) continue;
        found_count++;
        int match = 0;
        for (int i = 0; i < plan->count; i++) if (!strcmp(ent->d_name, plan->items[i].rel)) match = 1;
        if (!match) names_ok = 0;
    }
    closedir(od);
    if (!names_ok || found_count != plan->count) {
        policy_error(tool, "暂存目录中出现预期之外的输出文件（拒绝部分/异常产物）");
        exit_code = 1;
        goto cleanup;
    }
    uint64_t total_bytes = 0, total_pixels = 0;
    for (int i = 0; i < plan->count; i++) {
        struct stat st;
        if (lstat(plan->items[i].staged, &st) != 0 || !S_ISREG(st.st_mode) ||
            st.st_size < 0 || (uint64_t)st.st_size > POLICY_SINGLE_OUT_BYTES) {
            policy_error(tool, "暂存输出文件大小超限或类型异常");
            exit_code = 1;
            goto cleanup;
        }
        total_bytes += (uint64_t)st.st_size;
        if (tool == TOOL_PPM) {
            ImgFormat fmt;
            ppm_ext_and_fmt(&parsed.p, &fmt);
            long w = 0, h = 0;
            int drc = read_image_dimensions(plan->items[i].staged, fmt, &w, &h);
            if (drc != 0) {
                policy_error(tool, "输出图片格式/像素尺寸超过上限或不是预期格式");
                exit_code = (drc == -3 || drc == -2) ? 125 : 1;
                goto cleanup;
            }
            total_pixels += (uint64_t)w * (uint64_t)h;
        }
    }
    if (total_bytes > POLICY_TOTAL_OUT_BYTES || total_pixels > MAX_TOTAL_PIXELS) {
        policy_error(tool, "单次总输出字节或总像素超过预算");
        exit_code = 125;
        goto cleanup;
    }
    if (precheck_output_targets(plan, &input_st, tool) != 0) { exit_code = 2; goto cleanup; }

    exit_code = publish_outputs(plan, tool, &sig_state);
    if (exit_code != 0) goto cleanup;

    /* Published cleanly. Any incidental stdout from the real tool is forwarded; cleanup still runs. */
    if (stream_file_to_fd(child_out_path, STDOUT_FILENO) != 0) { exit_code = g_first_sig ? signal_exit_code() : 141; goto cleanup; }
    exit_code = 0;

cleanup:
    if (plan) {
        if (!plan->keep_staging && plan->staging[0] != '\0') cleanup_private_tree(plan->staging);
        free(plan);
    }
    return exit_code;
}
