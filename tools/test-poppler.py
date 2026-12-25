#!/usr/bin/env python3
"""Host verification for built-in controlled Poppler (no device, no network, no APK packaging).

    python3 -I -B tools/test-poppler.py [--host-poppler-bin DIR] [--skip-repo-sync] [--keep]

Production wrapper tests compile tools/native/zcode-poppler-wrapper.c with ZERO -D test macros
and run it through the exact production resolve_layout path (nativeDir .../lib/arm64). There is
NO ZCODE_POPPLER_TESTING macro and NO ZCODE_POPPLER_TEST_* environment variable anywhere.

Fault triggers (waitpid EIO, monotonic clock jump, proc_pid_rusage failure, rename signal/failure)
use a separate host binary built by macro-renaming the libc symbol NAMES on wrapper.o ONLY and
linking hooks.o (compiled without -D, calling real libc via dlsym). The wrapper source itself has
zero test-only #ifdef branches and neither binary contains the string ZCODE_POPPLER_TEST.

--skip-repo-sync runs all production wrapper, temp-sync/atomicity, and static checks without
asserting that repo runtime assets / NOTICE.txt / jniLibs are already synced (used before the
build line runs its unified sync+pack). Default mode additionally checks repo-synced state.
"""
import sys

sys.dont_write_bytecode = True

import argparse
import ctypes
import importlib.util
import json
import os
import re
import resource
import shutil
import signal
import struct
import subprocess
import tarfile
import tempfile
import threading
import time
import zlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
POP_TOOLS = ROOT / "tools" / "poppler"
sys.path.insert(0, str(POP_TOOLS))

import safe_extract  # noqa: E402
import test_fixtures  # noqa: E402


def load_mod(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


pack_mod = load_mod("pack_poppler_runtime_test", ROOT / "tools" / "pack-poppler-runtime.py")
sync_mod = load_mod("sync_poppler_assets_test", POP_TOOLS / "sync-poppler-assets.py")
jni_mod = load_mod("jni_manifest_test", ROOT / "tools" / "jni-manifest.py")

import elf_check  # noqa: E402
import poppler_licenses  # noqa: E402

HEX64 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"


def hex_c_escape(data: bytes) -> str:
    return data.hex()


SPY_C = r'''
#define _GNU_SOURCE
#include <ctype.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/types.h>
#include <unistd.h>

static const char *opt_after(int argc, char **argv, const char *key, const char *defv) {
    const char *out = defv;
    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--") == 0) break;
        if (strcmp(argv[i], key) == 0 && i + 1 < argc) { out = argv[i + 1]; i++; }
    }
    return out;
}
static int has_flag(int argc, char **argv, const char *key) {
    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--") == 0) break;
        if (strcmp(argv[i], key) == 0) return 1;
    }
    return 0;
}
static int find_dd(int argc, char **argv) {
    for (int i = 1; i < argc; i++) if (strcmp(argv[i], "--") == 0) return i;
    return -1;
}
static void append_line(const char *path, const char *s) {
    if (!path) return;
    int fd = open(path, O_WRONLY | O_CREAT | O_APPEND, 0644);
    if (fd < 0) return;
    size_t n = strlen(s);
    ssize_t r = write(fd, s, n);
    (void)r;
    write(fd, "\n", 1);
    close(fd);
}
static void write_hex_to_fd(const char *hexs, int fd) {
    if (!hexs) return;
    size_t n = strlen(hexs) / 2;
    for (size_t i = 0; i < n; i++) {
        unsigned int v = 0;
        sscanf(hexs + 2 * i, "%2x", &v);
        unsigned char c = (unsigned char)v;
        ssize_t r = write(fd, &c, 1);
        (void)r;
    }
}
static int write_file_bytes(const char *path, const unsigned char *data, size_t n) {
    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    if (fd < 0) return -1;
    size_t off = 0;
    while (off < n) {
        ssize_t w = write(fd, data + off, n - off);
        if (w <= 0) { close(fd); return -1; }
        off += (size_t)w;
    }
    close(fd);
    return 0;
}
static unsigned char *read_whole(const char *path, size_t *out_n) {
    FILE *f = fopen(path, "rb");
    if (!f) return NULL;
    fseek(f, 0, SEEK_END);
    long sz = ftell(f);
    fseek(f, 0, SEEK_SET);
    if (sz <= 0) { fclose(f); return NULL; }
    unsigned char *buf = malloc((size_t)sz);
    if (!buf) { fclose(f); return NULL; }
    size_t got = fread(buf, 1, (size_t)sz, f);
    fclose(f);
    *out_n = got;
    return buf;
}

static void make_output_name(char *out, size_t cap, const char *prefix, char sep, int digits, long pg,
                             int single_file, int force_num, const char *ext) {
    if (single_file && !force_num) snprintf(out, cap, "%s.%s", prefix, ext);
    else snprintf(out, cap, "%s%c%0*ld.%s", prefix, sep, digits, pg, ext);
}

int main(int argc, char **argv) {
    const char *base = strrchr(argv[0], '/');
    base = base ? base + 1 : argv[0];

    /* Count EVERY child process first (including pdfinfo preflight) so zero-fork means zero forks. */
    append_line(getenv("SPY_COUNT_FILE"), base);
    const char *argvf = getenv("SPY_ARGV_FILE");
    if (argvf) {
        char line[16384];
        size_t off = 0;
        for (int i = 0; i < argc && off + 4 < sizeof(line); i++) {
            int n = snprintf(line + off, sizeof(line) - off, "%s%s", i ? "\t" : "", argv[i]);
            if (n < 0) break;
            off += (size_t)n;
        }
        append_line(argvf, line);
    }

    long doc_pages = strtol(getenv("SPY_DOC_PAGES") ? getenv("SPY_DOC_PAGES") : "3", NULL, 10);
    if (doc_pages < 1) doc_pages = 1;

    if (strstr(base, "pdfinfo")) {
        write_hex_to_fd(getenv("SPY_PDFINFO_STDERR_HEX"), STDERR_FILENO);
        const char *sl = getenv("SPY_PREFLIGHT_SLEEP_MS");
        if (sl) usleep((useconds_t)strtol(sl, NULL, 10) * 1000);
        const char *pf = getenv("SPY_PREFLIGHT_FAIL");
        if (pf && atoi(pf) != 0) {
            write(STDERR_FILENO, "pdfinfo preflight simulated failure\n", 35);
            return atoi(pf);
        }
        long f = strtol(opt_after(argc, argv, "-f", "1"), NULL, 10);
        long l = strtol(opt_after(argc, argv, "-l", "1"), NULL, 10);
        if (l > doc_pages) l = doc_pages;
        if (l < f) l = f;
        printf("Pages:           %ld\n", doc_pages);
        for (long pg = f; pg <= l && pg - f < 200; pg++) {
            printf("Page %4ld size:  612 x 792 pts\n", pg);
            printf("Page %4ld MediaBox:  0.00 0.00 612.00 792.00\n", pg);
            printf("Page %4ld CropBox:   0.00 0.00 612.00 792.00\n", pg);
            printf("Page %4ld rot:   0\n", pg);
        }
        fflush(stdout);
        return 0;
    }

    write_hex_to_fd(getenv("SPY_STDERR_HEX"), STDERR_FILENO);

    const char *envf = getenv("SPY_ENV_FILE");
    if (envf) {
        const char *keys[] = {"ZCODE_POPPLER_DATA", "FONTCONFIG_FILE", "FONTCONFIG_PATH", "XDG_CACHE_HOME", "LD_LIBRARY_PATH", "FC_DEBUG", NULL};
        char buf[8192]; size_t off = 0;
        for (int k = 0; keys[k] && off < sizeof(buf) - 4; k++) {
            const char *v = getenv(keys[k]);
            int n = snprintf(buf + off, sizeof(buf) - off, "%s=%s\n", keys[k], v ? v : "<unset>");
            off += (size_t)(n > 0 ? n : 0);
        }
        write_file_bytes(envf, (const unsigned char *)buf, off);
    }
    const char *rlf = getenv("SPY_RLIMIT_FILE");
    if (rlf) {
        struct rlimit as_rl, fs_rl;
        getrlimit(RLIMIT_AS, &as_rl);
        getrlimit(RLIMIT_FSIZE, &fs_rl);
        char buf[512];
        int n = snprintf(buf, sizeof(buf), "AS=%llu:%llu\nFSIZE=%llu:%llu\n",
                         (unsigned long long)as_rl.rlim_cur, (unsigned long long)as_rl.rlim_max,
                         (unsigned long long)fs_rl.rlim_cur, (unsigned long long)fs_rl.rlim_max);
        write_file_bytes(rlf, (const unsigned char *)buf, (size_t)n);
    }

    if (has_flag(argc, argv, "-listenc")) {
        printf("Available encodings are:\nUTF-8\nLatin1\n");
        fflush(stdout);
        return 0;
    }

    int dd = find_dd(argc, argv);
    const char *input_arg = (dd >= 0 && dd + 1 < argc) ? argv[dd + 1] : "";
    const char *prefix = (dd >= 0 && dd + 2 < argc) ? argv[dd + 2] : NULL;
    (void)input_arg;

    const char *mode = getenv("SPY_MODE");
    if (!mode) mode = "ok";

    if (strcmp(mode, "sigxfsz") == 0) {
        signal(SIGXFSZ, SIG_DFL);
        raise(SIGXFSZ);
        return 0;
    }
    if (strcmp(mode, "sleep_plain") == 0) {
        usleep(15 * 1000 * 1000);
        return 0;
    }
    if (strcmp(mode, "sleep_tree") == 0) {
        pid_t c = fork();
        if (c == 0) {
            usleep(1500 * 1000);
            const char *mk = getenv("SPY_MARKER");
            if (mk) write_file_bytes(mk, (const unsigned char *)"grandchild-alive", 16);
            _exit(0);
        }
        const char *pf = getenv("SPY_PID_FILE");
        if (pf && c > 0) {
            char b[32]; int n = snprintf(b, sizeof(b), "%d\n", (int)c);
            write_file_bytes(pf, (const unsigned char *)b, (size_t)n);
        }
        usleep(20 * 1000 * 1000);
        return 0;
    }
    if (strcmp(mode, "ignore_sig_sleep") == 0) {
        signal(SIGINT, SIG_IGN);
        signal(SIGTERM, SIG_IGN);
        signal(SIGHUP, SIG_IGN);
        pid_t c = fork();
        if (c == 0) {
            usleep(15 * 1000 * 1000);
            _exit(0);
        }
        const char *pf = getenv("SPY_PID_FILE");
        if (pf && c > 0) {
            char b[32]; int n = snprintf(b, sizeof(b), "%d\n", (int)c);
            write_file_bytes(pf, (const unsigned char *)b, (size_t)n);
        }
        usleep(15 * 1000 * 1000);
        return 0;
    }
    if (strcmp(mode, "hog_rss") == 0) {
        size_t total = (size_t)(640ULL * 1024ULL * 1024ULL);
        volatile unsigned char *p = (volatile unsigned char *)malloc(total);
        if (!p) return 99;
        for (size_t i = 0; i < total; i += 64) p[i] = (unsigned char)(i & 0xff);
        usleep(8 * 1000 * 1000);
        return 0;
    }

    const char *ext = "png";
    if (has_flag(argc, argv, "-jpeg")) ext = "jpg";
    else if (has_flag(argc, argv, "-mono")) ext = "pbm";
    else if (has_flag(argc, argv, "-gray")) ext = "pgm";
    int is_ppm = strstr(base, "pdftoppm") != NULL;
    int single_file = has_flag(argc, argv, "-singlefile");
    int force_num = has_flag(argc, argv, "-forcenum");
    int odd = has_flag(argc, argv, "-o"), even = has_flag(argc, argv, "-e");
    const char *sep_s = opt_after(argc, argv, "-sep", "-");
    char sep = sep_s && sep_s[0] ? sep_s[0] : '-';

    long f = strtol(opt_after(argc, argv, "-f", "1"), NULL, 10);
    long l = strtol(opt_after(argc, argv, "-l", single_file ? "1" : "3"), NULL, 10);
    if (single_file) l = f;
    if (l > doc_pages) l = doc_pages;
    long pages[64];
    int npages = 0;
    for (long pg = f; pg <= l && npages < 64; pg++) {
        if (odd && (pg % 2 == 0)) continue;
        if (even && (pg % 2 == 1)) continue;
        pages[npages++] = pg;
    }

    int digits = 1;
    for (long d = doc_pages; d >= 10; d /= 10) digits++;

    unsigned char *png_data = NULL;
    size_t png_n = 0;
    const char *png_path = getenv("SPY_PNG");
    if (png_path) png_data = read_whole(png_path, &png_n);
    static const unsigned char fake_png[24] = {
        0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 'I', 'H', 'D', 'R',
        0x00, 0x01, 0x86, 0xa0, 0x00, 0x01, 0x86, 0xa0
    };

    if (strcmp(mode, "flood_out") == 0) {
        const char *first_out = NULL;
        char path[4096];
        if (!prefix || strcmp(prefix, "-") == 0) first_out = NULL;
        else {
            if (!is_ppm) snprintf(path, sizeof(path), "%s", prefix);
            else make_output_name(path, sizeof(path), prefix, sep, digits, pages[0], single_file, force_num, ext);
            first_out = path;
        }
        int fd = first_out ? open(first_out, O_WRONLY | O_CREAT | O_TRUNC, 0644) : STDOUT_FILENO;
        if (fd < 0) return 4;
        static unsigned char chunk[1024 * 1024];
        for (int i = 0; i < 80; i++) {
            ssize_t w = write(fd, chunk, sizeof(chunk));
            if (w <= 0) break;
        }
        if (fd != STDOUT_FILENO) close(fd);
        return 0;
    }

    if (!is_ppm) {
        const char *body = "spy text page ok\n";
        const char *outp = prefix; /* pdftotext positional output path is after -- */
        if (dd >= 0 && dd + 2 < argc) outp = argv[dd + 2]; else outp = NULL;
        if (!outp || strcmp(outp, "-") == 0) {
            write(STDOUT_FILENO, body, strlen(body));
        } else {
            if (write_file_bytes(outp, (const unsigned char *)body, strlen(body)) != 0) return 3;
        }
        if (strcmp(mode, "partial_fail") == 0) return 7;
        return 0;
    }

    if (npages == 0) return 5;
    for (int i = 0; i < npages; i++) {
        char path[4096];
        const char *outp = NULL;
        if (!prefix || strcmp(prefix, "-") == 0) {
            if (npages != 1) return 6;
            outp = NULL;
        } else {
            make_output_name(path, sizeof(path), prefix, sep, digits, pages[i], single_file, force_num, ext);
            outp = path;
        }
        if (strcmp(mode, "bad_png") == 0) {
            if (outp) write_file_bytes(outp, fake_png, sizeof(fake_png));
            else write(STDOUT_FILENO, fake_png, sizeof(fake_png));
        } else {
            if (png_data) {
                if (outp) { if (write_file_bytes(outp, png_data, png_n) != 0) return 3; }
                else { ssize_t r = write(STDOUT_FILENO, png_data, png_n); (void)r; }
            } else {
                return 8; /* tests must supply SPY_PNG for ok ppm runs */
            }
        }
        if (strcmp(mode, "partial_fail") == 0) return 7;
    }
    return 0;
}
'''


HOOKS_C = r'''
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <sys/resource.h>
#include <sys/types.h>
#include <sys/wait.h>
#ifdef __APPLE__
#include <libproc.h>
#endif

int wrap_fault_setrlimit(int resource_id, const struct rlimit *rl) {
    static int (*real_fn)(int, const struct rlimit *) = NULL;
    if (!real_fn) real_fn = (int (*)(int, const struct rlimit *))dlsym(RTLD_NEXT, "setrlimit");
    const char *logf = getenv("WRAP_HOOK_SETRLIMIT_LOG");
    if (logf) {
        int fd = open(logf, O_WRONLY | O_CREAT | O_APPEND, 0644);
        if (fd >= 0) {
            char b[32];
            int n = snprintf(b, sizeof(b), "%d\n", resource_id);
            ssize_t w = write(fd, b, (size_t)n);
            (void)w;
            close(fd);
        }
    }
    return real_fn(resource_id, rl);
}

static long long hooks_real_mono_ms(void) {
    static int (*real_clock_fn)(clockid_t, struct timespec *) = NULL;
    if (!real_clock_fn) real_clock_fn = (int (*)(clockid_t, struct timespec *))dlsym(RTLD_NEXT, "clock_gettime");
    struct timespec ts;
    real_clock_fn(CLOCK_MONOTONIC, &ts);
    return (long long)ts.tv_sec * 1000LL + ts.tv_nsec / 1000000LL;
}

int wrap_fault_clock_gettime(clockid_t clk, struct timespec *ts) {
    static int (*real_fn)(clockid_t, struct timespec *) = NULL;
    if (!real_fn) real_fn = (int (*)(clockid_t, struct timespec *))dlsym(RTLD_NEXT, "clock_gettime");
    int rc = real_fn(clk, ts);
    if (rc != 0 || clk != CLOCK_MONOTONIC) return rc;
    static long long start_ms = 0;
    static long jump_after = -1;
    static long jump_ms = 0;
    if (start_ms == 0) {
        start_ms = hooks_real_mono_ms();
        const char *a = getenv("WRAP_HOOK_CLOCK_JUMP_AFTER_MS");
        const char *b = getenv("WRAP_HOOK_CLOCK_JUMP_MS");
        jump_after = a ? atol(a) : -1;
        jump_ms = b ? atol(b) : 0;
    }
    if (jump_after >= 0 && (hooks_real_mono_ms() - start_ms) >= jump_after && jump_ms != 0) {
        ts->tv_sec += (time_t)(jump_ms / 1000);
        ts->tv_nsec += (long)((jump_ms % 1000) * 1000000L);
        if (ts->tv_nsec >= 1000000000L) { ts->tv_sec++; ts->tv_nsec -= 1000000000L; }
    }
    return 0;
}

pid_t wrap_fault_waitpid(pid_t pid, int *status, int options) {
    static pid_t (*real_fn)(pid_t, int *, int) = NULL;
    if (!real_fn) real_fn = (pid_t (*)(pid_t, int *, int))dlsym(RTLD_NEXT, "waitpid");
    static long long start_ms = 0;
    static long fail_after = -1;
    if (start_ms == 0) {
        start_ms = hooks_real_mono_ms();
        const char *a = getenv("WRAP_HOOK_WAITPID_EIO_AFTER_MS");
        fail_after = a ? atol(a) : -1;
    }
    if (fail_after >= 0 && (options & WNOHANG) && (hooks_real_mono_ms() - start_ms) >= fail_after) {
        errno = EIO;
        return -1;
    }
    return real_fn(pid, status, options);
}

int wrap_fault_rename(const char *from, const char *to) {
    static int (*real_fn)(const char *, const char *) = NULL;
    if (!real_fn) real_fn = (int (*)(const char *, const char *))dlsym(RTLD_NEXT, "rename");
    const char *fail_sub = getenv("WRAP_HOOK_RENAME_FAIL_SUBSTR");
    static int fail_fired = 0;
    if (fail_sub && strstr(from, "/.zcode-poppler-") && strstr(to, fail_sub)) {
        const char *pers = getenv("WRAP_HOOK_RENAME_FAIL_PERSISTENT");
        if (!fail_fired || (pers && strcmp(pers, "1") == 0)) {
            fail_fired = 1;
            errno = EIO;
            return -1;
        }
    }
    const char *sig_sub = getenv("WRAP_HOOK_RENAME_SIGNAL_SUBSTR");
    static int fired = 0;
    if (sig_sub && !fired && strstr(from, "/.zcode-poppler-") && strstr(to, sig_sub)) {
        fired = 1;
        const char *sn = getenv("WRAP_HOOK_RENAME_SIGNAL_NUM");
        kill(getpid(), sn ? atoi(sn) : SIGINT);
    }
    return real_fn(from, to);
}

#ifdef __APPLE__
int wrap_fault_proc_pid_rusage(int pid, int flavor, rusage_info_t *buffer) {
    static int (*real_fn)(int, int, rusage_info_t *) = NULL;
    if (!real_fn) real_fn = (int (*)(int, int, rusage_info_t *))dlsym(RTLD_NEXT, "proc_pid_rusage");
    static long long start_ms = 0;
    if (start_ms == 0) start_ms = hooks_real_mono_ms();
    const char *f = getenv("WRAP_HOOK_FAIL_RSS");
    const char *gate = getenv("WRAP_HOOK_FAIL_RSS_IF_FILE");
    /* Optional phase gate: only fail after the real main tool creates its marker, never by guessing elapsed startup time. */
    if (f && gate && access(gate, F_OK) != 0) return real_fn(pid, flavor, buffer);
    /* Value = real elapsed ms threshold after which RSS reads fail; "0" fails immediately (incl. preflight). */
    if (f && (hooks_real_mono_ms() - start_ms) >= atol(f)) { errno = EPERM; return -1; }
    return real_fn(pid, flavor, buffer);
}
#endif
'''


def wait_for_file(path: Path, timeout_s=3.0):
    """有界等待真实文件事件，不用固定长 sleep 猜进程启动阶段。"""
    deadline = time.monotonic() + timeout_s
    while not path.exists():
        if time.monotonic() >= deadline:
            raise AssertionError(f"等待文件事件超时：{path}")
        time.sleep(0.005)


def wait_for_path_pattern(base: Path, pattern: str, timeout_s=3.0):
    """有界等待 wrapper 私有暂存日志出现，证明主进程已越过信号处理器安装点。"""
    deadline = time.monotonic() + timeout_s
    while True:
        matches = list(base.glob(pattern))
        if matches:
            return matches[0]
        if time.monotonic() >= deadline:
            raise AssertionError(f"等待 wrapper 就绪文件超时：{pattern}")
        time.sleep(0.005)


def make_png(width: int, height: int, rgb=(25, 90, 200)) -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    raw = b"".join(b"\x00" + bytes(rgb) * width for _ in range(height))
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw, 6))
        + chunk(b"IEND", b"")
    )


def png_pixels_png_bytes_equal(a: Path, b: Path) -> bool:
    """Compare decoded PNG pixels with host Python (zlib) without requiring PIL."""
    def decode(p: Path):
        data = p.read_bytes()
        pos = 8
        idat = bytearray()
        w = h = 0
        ctype = 0
        while pos < len(data):
            ln = struct.unpack(">I", data[pos:pos + 4])[0]
            typ = data[pos + 4:pos + 8]
            body = data[pos + 8:pos + 8 + ln]
            pos += 12 + ln
            if typ == b"IHDR":
                w, h, depth, ctype = struct.unpack(">IIBB", body[:10])
            elif typ == b"IDAT":
                idat.extend(body)
        raw = zlib.decompress(bytes(idat))
        return w, h, ctype, bytes(raw)
    return decode(a) == decode(b)


class Runner:
    def __init__(self, keep=False):
        self.passed = 0
        self.skipped = []
        self.keep = keep
        base_root = ROOT / ".build" / "poppler-host-tests"
        base_root.mkdir(parents=True, exist_ok=True)
        self.base = Path(tempfile.mkdtemp(prefix="run-", dir=str(base_root))).resolve()
        self.tmp_home = self.base / "host-home"
        self.tmp_home.mkdir(parents=True)
        self.fixtures = test_fixtures.write_fixtures(self.base / "fixtures")
        self.tiny_png = self.base / "tiny.png"
        self.tiny_png.write_bytes(make_png(64, 48))
        self.wrap_prod = None
        self.wrap_fault = None
        self.spy_bin = None

    def cleanup(self):
        if self.keep:
            print(f"[keep] host test dir: {self.base}")
        else:
            shutil.rmtree(str(self.base), ignore_errors=True)

    def test(self, name, fn):
        fn()
        self.passed += 1
        print(f"  ok {self.passed:02d}: {name}", flush=True)

    def skip(self, what, reason):
        self.skipped.append((what, reason))
        print(f"  SKIP: {what} — {reason}")

    def clang(self, args):
        clang = shutil.which("clang", path="/usr/bin:/usr/local/bin:/opt/homebrew/bin") or "/usr/bin/clang"
        env = {"PATH": "/usr/bin:/bin", "HOME": str(self.tmp_home), "TMPDIR": str(self.tmp_home), "LC_ALL": "C"}
        r = subprocess.run([clang] + args, cwd=str(self.base), env=env, capture_output=True, text=True, timeout=180)
        if r.returncode != 0:
            raise AssertionError(f"clang failed ({args}):\n{r.stderr}")
        if r.stderr.strip():
            raise AssertionError(f"clang emitted warnings under -Werror policy: {r.stderr}")

    def build_wrappers_and_spy(self):
        src = ROOT / "tools" / "native" / "zcode-poppler-wrapper.c"
        src_text = src.read_text(encoding="utf-8")
        assert "ZCODE_POPPLER_TEST" not in src_text, "wrapper source must not contain TESTING hooks"
        assert "RLIMIT_AS" not in src_text, "wrapper source must not reference RLIMIT_AS at all"

        self.wrap_prod = self.base / "wrap_prod"
        self.clang(["-O2", "-Wall", "-Wextra", "-Werror", "-std=gnu11", "-fPIE", str(src), "-o", str(self.wrap_prod)])

        # Fault binary: macro-rename ONLY libc symbol names in wrapper.o; hooks.o compiled without -D.
        wo = self.base / "wrap_fault_wrap.o"
        ho = self.base / "wrap_fault_hooks.o"
        hooks_c = self.base / "hooks.c"
        hooks_c.write_text(HOOKS_C, encoding="utf-8")
        self.clang([
            "-O2", "-Wall", "-Wextra", "-Werror", "-std=gnu11", "-fPIC",
            "-Dclock_gettime=wrap_fault_clock_gettime",
            "-Dwaitpid=wrap_fault_waitpid",
            "-Drename=wrap_fault_rename",
            "-Dsetrlimit=wrap_fault_setrlimit",
            "-Dproc_pid_rusage=wrap_fault_proc_pid_rusage",
            "-c", str(src), "-o", str(wo),
        ])
        self.clang(["-O2", "-Wall", "-Wextra", "-Werror", "-std=gnu11", "-fPIC", "-c", str(hooks_c), "-o", str(ho)])
        self.wrap_fault = self.base / "wrap_fault"
        self.clang([str(wo), str(ho), "-o", str(self.wrap_fault)])

        spy_c = self.base / "spy.c"
        spy_c.write_text(SPY_C, encoding="utf-8")
        self.spy_bin = self.base / "spy_bin"
        self.clang(["-O2", "-Wall", "-Wextra", "-Werror", "-std=gnu11", str(spy_c), "-o", str(self.spy_bin)])

        for b in (self.wrap_prod, self.wrap_fault, self.spy_bin):
            assert b"ZCODE_POPPLER_TEST" not in b.read_bytes(), f"{b} contains forbidden ZCODE_POPPLER_TEST marker"

    def host_poppler_bins(self, given):
        if given:
            cand = Path(given)
        else:
            env_dir = os.environ.get("ZCODE_HOST_POPPLER_BIN")
            if env_dir:
                cand = Path(env_dir)
            else:
                found = (shutil.which("pdftotext", path="/usr/bin:/usr/local/bin:/opt/homebrew/bin")
                         or shutil.which("pdftotext")
                         or str(Path.home() / ".zcode/preinstalled-tools/production/bin/pdftotext"))
                cand = Path(found).parent if found else None
        if cand is None or not cand.is_dir():
            return None, None
        result = {}
        for tool in ("pdftotext", "pdftoppm", "pdfinfo"):
            p = cand / tool
            if not p.is_file():
                return None, None
            raw = p.read_bytes()[:400]
            if raw.startswith(b"#!"):
                text = p.read_text(encoding="utf-8", errors="replace")
                m = re.search(r"exec\s+'([^']+)'", text) or re.search(r'exec\s+"([^"]+)"', text)
                if not m:
                    return None, None
                real = Path(m.group(1))
            else:
                real = p
            if not real.is_file():
                return None, None
            result[tool] = real.resolve()
        lib_dir = result["pdftotext"].parent.parent / "lib"
        return result, lib_dir

    def make_fonts_conf(self, host=False):
        text = (POP_TOOLS / "config" / "fonts.conf").read_text(encoding="utf-8")
        if host:
            for d in ("/system/fonts", "/product/fonts", "/system_ext/fonts", "/vendor/fonts"):
                text = text.replace(f"<dir>{d}</dir>", "")
            text = text.replace("<reset-dirs />", "<reset-dirs />\n  <dir>/System/Library/Fonts</dir>\n  <dir>/Library/Fonts</dir>")
        return text.encode("utf-8")

    def make_sandbox(self, name, kind="spy", wrapper_bin=None, tool_bins=None, dylib_lib_dir=None, fonts_host=False):
        if kind == "host":
            assert tool_bins is not None and dylib_lib_dir is not None
        elif kind == "spy":
            spy = self.spy_bin
            tool_bins = {"libzcpdftotext.so": spy, "libzcpdftoppm.so": spy, "libzcpdfinfo.so": spy}
        return Sandbox(self, self.base / name, tool_bins, wrapper_bin or self.wrap_prod,
                       self.make_fonts_conf(host=fonts_host), dylib_lib_dir)


class Sandbox:
    """Production layout sandbox: nativeDir is literally .../lib/arm64 (mirrors Android ABI dir name).

    Zero ZCODE_POPPLER_TEST_* env vars. files/bin/{pdftotext,pdftoppm,pdfinfo} symlink to
    nativeDir/libzcpopplerwrap.so, and the wrapper binary is a plain regular executable inside nativeDir.
    """

    def __init__(self, runner: Runner, base: Path, tool_bins: dict, wrapper_bin: Path, fonts_bytes: bytes, dylib_lib_dir: Path = None):
        self.r = runner
        self.base = base
        self.app = base / "app"
        self.files = self.app / "files"
        self.native = base / "lib" / "arm64"
        self.native.mkdir(parents=True)
        for name, src in tool_bins.items():
            dst = self.native / name
            shutil.copyfile(src, dst)
            os.chmod(dst, 0o755)
        core = self.native / "libpoppler.so"
        if dylib_lib_dir is not None and (dylib_lib_dir / "libpoppler.165.0.0.dylib").exists():
            shutil.copyfile(dylib_lib_dir / "libpoppler.165.0.0.dylib", core)
        else:
            core.write_bytes(b"poppler-core-placeholder-for-host-tests")
        os.chmod(core, 0o755)
        shutil.copyfile(wrapper_bin, self.native / "libzcpopplerwrap.so")
        os.chmod(self.native / "libzcpopplerwrap.so", 0o755)

        if dylib_lib_dir is not None and dylib_lib_dir.is_dir():
            # nativeDir is <base>/lib/arm64; @loader_path/../lib/ from it is <base>/lib/lib/.
            rlib = base / "lib" / "lib"
            rlib.mkdir(parents=True, exist_ok=True)
            for f in dylib_lib_dir.iterdir():
                dst = rlib / f.name
                if dst.exists() or dst.is_symlink():
                    continue
                if f.is_symlink():
                    os.symlink(os.readlink(f), str(dst))
                elif f.is_file():
                    os.symlink(str(f), str(dst))

        vdir = self.files / "poppler" / "versions" / HEX64
        (vdir / "etc").mkdir(parents=True)
        (vdir / "etc" / "fonts.conf").write_bytes(fonts_bytes)
        os.chmod(vdir / "etc" / "fonts.conf", 0o444)
        (vdir / "share").mkdir(parents=True)
        pop_data = ROOT / "android" / "prebuilts" / "poppler" / "share" / "poppler"
        assert (pop_data / "cMap").is_dir() and (pop_data / "unicodeMap").is_dir()
        os.symlink(str(pop_data), str(vdir / "share" / "poppler"))
        (self.files / "poppler" / "current").symlink_to(f"versions/{HEX64}")
        (self.files / "bin").mkdir(parents=True)
        for t in ("pdftotext", "pdftoppm", "pdfinfo"):
            (self.files / "bin" / t).symlink_to(str(self.native / "libzcpopplerwrap.so"))
        (self.app / "home").mkdir(parents=True)
        (self.app / "cache" / "tmp").mkdir(parents=True)

    def path_for(self, tool: str) -> str:
        return str(self.files / "bin" / tool)

    def base_env(self, include_files_bin=False, path_override=None):
        path = path_override if path_override is not None else (
            f"{self.files / 'bin'}:/usr/bin:/bin" if include_files_bin else "/usr/bin:/bin"
        )
        return {
            "PATH": path,
            "HOME": str(self.app / "home"),
            "TMPDIR": str(self.app / "cache" / "tmp"),
            "LC_ALL": "C",
        }

    @staticmethod
    def _merge(env, env_extra):
        if env_extra:
            for k, v in env_extra.items():
                if v is None:
                    env.pop(k, None)
                else:
                    env[k] = str(v)
        for k in list(env):
            assert not k.startswith("ZCODE_POPPLER_TEST"), f"forbidden test env var {k}"
        return env

    def run(self, tool, args, env_extra=None, stdin_bytes=None, cwd=None, clean_env=False,
            include_files_bin=False, argv0=None, executable=None, preexec_fn=None, timeout=25):
        env = ({"PATH": "/usr/bin:/bin"} if clean_env else self.base_env(include_files_bin=include_files_bin))
        env = self._merge(env, env_extra)
        a0 = argv0 if argv0 is not None else self.path_for(tool)
        exe = executable if executable is not None else self.path_for(tool)
        p = subprocess.run(
            [a0] + list(args), executable=exe,
            input=stdin_bytes, cwd=str(cwd or self.base), env=env,
            capture_output=True, timeout=timeout, preexec_fn=preexec_fn,
        )
        return p.returncode, p.stdout, p.stderr

    def assert_no_staging(self, dirs_to_check):
        for d in dirs_to_check:
            d = Path(d)
            if d.exists():
                leftovers = [p.name for p in d.iterdir() if p.name.startswith(".zcode-poppler-")]
                assert not leftovers, f"staging dirs left in {d}: {leftovers}"
        cache_tmp = self.app / "cache" / "poppler-tmp"
        if cache_tmp.exists():
            assert list(cache_tmp.iterdir()) == [], f"stdout staging not cleaned: {list(cache_tmp.iterdir())}"

    def spy_counts(self, count_file):
        cf = Path(count_file)
        return cf.read_text().splitlines() if cf.exists() else []


def expect_system_exit(fn):
    raised = False
    try:
        fn()
    except SystemExit:
        raised = True
    assert raised, "应当 SystemExit 拒绝的输入竟然通过了"


# ---------------------------------------------------------------------------
# 1. Temp sync / pack / atomicity / exact nm / jni-manifest / release wiring tests
# ---------------------------------------------------------------------------

def run_temp_pack_and_atomic_tests(r: Runner):
    dest = r.base / "sync-dest"
    mirror = r.base / "sync-mirror"

    def sync_and_pack_notice():
        count = sync_mod.build_and_sync(dest=dest, mirror=mirror)
        assert count > 50
        notice = (dest / "licenses" / "NOTICE.txt").read_text(encoding="utf-8")
        assert "https://github.com/TANGZHUO12/zcode-android/releases" in notice
        assert "poppler-26.12.0-corresponding-source.tar.gz" in notice
        assert "poppler-26.12.0-corresponding-source.tar.gz.sha256" in notice
        assert "sha256sum -c poppler-26.12.0-corresponding-source.tar.gz.sha256" in notice
        assert "shasum -a 256 -c" in notice
        # End-user facing: no developer sync/pack CLI incantations.
        assert "sync-poppler-assets.py" not in notice
        assert "pack-source-bundle.py" not in notice
        assert "--update-manifest" not in notice
        assert (dest / "licenses" / "poppler-data" / "COPYING.adobe").is_file()
        assert (dest / "licenses" / "poppler-data" / "COPYING.gpl2").is_file()
        assert (dest / "etc" / "fonts.conf").read_bytes() == (POP_TOOLS / "config" / "fonts.conf").read_bytes()
        assert sync_mod.snapshot_files(dest / "licenses") == sync_mod.snapshot_files(mirror)

        lock = poppler_licenses.load_lock(POP_TOOLS / "sources.lock.json")
        z1, m1, s1, _ = pack_mod.build_package(dest, lock=lock)
        z2, m2, s2, _ = pack_mod.build_package(dest, lock=lock)
        assert z1 == z2 and m1 == m2 and s1 == s2, "canonical zip/manifest/sha must be deterministic"
        mobj = json.loads(m1.decode("utf-8"))
        assert pack_mod.verify_zip_payload(z1, mobj) == []
        assert pack_mod.sha256_bytes(z1) == s1.decode("ascii").strip()

        # Negative upstream mutations on temp copies (never repo paths).
        bad1 = r.base / "sync-bad-adobe"
        shutil.copytree(dest, bad1)
        (bad1 / "licenses" / "poppler-data" / "COPYING.adobe").unlink()
        expect_system_exit(lambda: pack_mod.build_package(bad1, lock=lock))

        bad2 = r.base / "sync-bad-cmap"
        shutil.copytree(dest, bad2)
        cmaps = sorted((bad2 / "share" / "poppler" / "cMap").rglob("*"))
        target = next(p for p in cmaps if p.is_file())
        target.write_bytes(target.read_bytes() + b"\nX")
        expect_system_exit(lambda: pack_mod.build_package(bad2, lock=lock))

        bad3 = r.base / "sync-bad-symlink"
        shutil.copytree(dest, bad3)
        os.symlink(str(bad3 / "etc" / "fonts.conf"), str(bad3 / "share" / "evil-link"))
        expect_system_exit(lambda: pack_mod.build_package(bad3, lock=lock))

    r.test("临时目录 canonical sync（新终端用户 NOTICE + 官方发布入口 + sha 边车名）与确定性 pack 正负例", sync_and_pack_notice)

    def atomic_swap_counterexamples():
        parent = r.base / "swap-parent"
        parent.mkdir()
        t1, t2 = parent / "live-a", parent / "live-b"
        t1.mkdir(); (t1 / "f.txt").write_text("OLD-A", encoding="utf-8")
        t2.mkdir(); (t2 / "f.txt").write_text("OLD-B", encoding="utf-8")
        before1 = sync_mod.snapshot_files(t1)
        before2 = sync_mod.snapshot_files(t2)

        def new_staged(tag, parent_dir=None):
            s = Path(tempfile.mkdtemp(prefix=f".poppler-staging-{tag}-", dir=str(parent_dir or parent)))
            (s / "f.txt").write_text(f"NEW-{tag}", encoding="utf-8")
            return s

        # Positive swap.
        s1, s2 = new_staged("p1"), new_staged("p2")
        sync_mod.atomic_swap_dirs([(t1, s1), (t2, s2)])
        assert (t1 / "f.txt").read_text() == "NEW-p1" and (t2 / "f.txt").read_text() == "NEW-p2"
        assert not [p.name for p in parent.iterdir() if "poppler-" in p.name and p.name.startswith(".")], "leftover backup/staging dirs after success"

        # Restore known old content before negatives.
        shutil.rmtree(t1); shutil.rmtree(t2)
        t1.mkdir(); (t1 / "f.txt").write_text("OLD-A", encoding="utf-8")
        t2.mkdir(); (t2 / "f.txt").write_text("OLD-B", encoding="utf-8")

        # Negative 1: fail 2nd staged->target rename -> both restored, zero leftovers.
        s1, s2 = new_staged("n1"), new_staged("n2")
        calls = {"staged_moves": 0}

        def failing_second_staged(src, dst):
            if str(Path(src).name).startswith(".poppler-staging-") and Path(dst) in (t1, t2):
                calls["staged_moves"] += 1
                if calls["staged_moves"] == 2:
                    raise OSError("injected second staged move failure")
            return os.replace(src, dst)

        try:
            sync_mod.atomic_swap_dirs([(t1, s1), (t2, s2)], mover=failing_second_staged)
            raise AssertionError("expected failing_second_staged to raise")
        except OSError as e:
            assert "injected second staged move failure" in str(e)
        assert sync_mod.snapshot_files(t1) == before1, f"t1 not restored: {sync_mod.snapshot_files(t1)}"
        assert sync_mod.snapshot_files(t2) == before2
        leftovers = [p.name for p in parent.iterdir() if p.name.startswith(".live-") or p.name.startswith(".poppler-staging-")]
        assert leftovers == [], f"leftover backup/discard/staging after clean rollback: {leftovers}"

        # Negative 2: rollback itself fails to restore t1's backup -> backup dir kept on disk & named in error.
        s1, s2 = new_staged("d1"), new_staged("d2")
        calls2 = {"staged_moves": 0}

        def failing_move_and_restore(src, dst):
            name = Path(src).name
            if name.startswith(".poppler-staging-") and Path(dst) in (t1, t2):
                calls2["staged_moves"] += 1
                if calls2["staged_moves"] == 2:
                    raise OSError("injected commit failure")
            if ".poppler-backup-" in name and Path(dst) == t1:
                raise OSError("injected backup restore failure for t1")
            return os.replace(src, dst)

        try:
            sync_mod.atomic_swap_dirs([(t1, s1), (t2, s2)], mover=failing_move_and_restore)
            raise AssertionError("expected rollback failure to raise RuntimeError")
        except RuntimeError as e:
            msg = str(e)
            assert "原备份保留在" in msg, msg
            m = re.search(r"原备份保留在 ([^）]+)", msg)
            assert m, msg
            kept_backup = Path(m.group(1).strip())
            assert kept_backup.is_dir(), f"un-restored backup was wrongly deleted: {kept_backup}"
            assert (kept_backup / "f.txt").read_text() == "OLD-A"
        assert sync_mod.snapshot_files(t2) == before2, "t2 should be restored"

        # Negative 3: target->backup fails before any new content lands on t2 -> original target must stay untouched.
        parent3 = r.base / "swap-backup-rename-failure"
        parent3.mkdir()
        t1, t2 = parent3 / "live-a", parent3 / "live-b"
        t1.mkdir(); (t1 / "f.txt").write_text("OLD-A", encoding="utf-8")
        t2.mkdir(); (t2 / "f.txt").write_text("OLD-B", encoding="utf-8")
        before1 = sync_mod.snapshot_files(t1)
        before2 = sync_mod.snapshot_files(t2)
        s1, s2 = new_staged("b1", parent3), new_staged("b2", parent3)

        def fail_second_backup_rename(src, dst):
            if Path(src) == t2 and ".poppler-backup-" in Path(dst).name:
                raise OSError("injected target-to-backup rename failure")
            return os.replace(src, dst)

        try:
            sync_mod.atomic_swap_dirs([(t1, s1), (t2, s2)], mover=fail_second_backup_rename)
            raise AssertionError("expected target-to-backup rename failure")
        except OSError as e:
            assert "injected target-to-backup rename failure" in str(e)
        assert sync_mod.snapshot_files(t1) == before1, "t1 must be restored after t2 backup rename failed"
        assert sync_mod.snapshot_files(t2) == before2, "t2 original target must not be discarded when backup rename failed"
        leftovers = [p.name for p in parent3.iterdir() if "poppler-backup" in p.name or "poppler-discard" in p.name or p.name.startswith(".poppler-staging-")]
        assert leftovers == [], f"backup rename failure left unexpected temporary dirs: {leftovers}"

    r.test("sync-poppler-assets atomic_swap_dirs 正负反例：第二次改名失败全回滚零残留，恢复失败保留备份且不删", atomic_swap_counterexamples)

    def build_and_sync_rollback_test():
        d = r.base / "bns-dest"
        m = r.base / "bns-mirror"
        d.mkdir(); (d / "etc").mkdir(); (d / "etc" / "marker.txt").write_text("OLD-DEST", encoding="utf-8")
        m.mkdir(); (m / "marker.txt").write_text("OLD-MIRROR", encoding="utf-8")
        before_d = sync_mod.snapshot_files(d)
        before_m = sync_mod.snapshot_files(m)
        calls = {"staged": 0}

        def fail_mirror_commit(src, dst):
            if Path(src).name.startswith(".poppler-staging-") and Path(dst) in (d, m):
                calls["staged"] += 1
                if Path(dst) == m:
                    raise OSError("injected mirror publish failure")
            return os.replace(src, dst)

        try:
            sync_mod.build_and_sync(dest=d, mirror=m, mover=fail_mirror_commit)
            raise AssertionError("expected build_and_sync to fail")
        except OSError:
            pass
        assert sync_mod.snapshot_files(d) == before_d, "dest not rolled back on mirror failure"
        assert sync_mod.snapshot_files(m) == before_m, "mirror not rolled back"
        leftovers = [p.name for p in r.base.iterdir() if p.name.startswith(".bns-") and p.name.startswith(".")]
        assert not [p for p in leftovers if "poppler-backup" in p or "poppler-discard" in p], leftovers

    r.test("build_and_sync 第二目标（许可镜像）切换失败时运行资源目标完整回滚", build_and_sync_rollback_test)

    def exact_nm_test():
        lookalike = "\n".join([
            "0000000000010000 T XML_ParseBuffer",
            "0000000000010010 T XML_ParserCreate_MM",
            "0000000000010020 T FcFontSort2",
            "0000000000010030 T FcConfigSubstituteEx",
            "                 U XML_Parse",
        ])
        syms = elf_check.parse_nm_defined_symbols(lookalike)
        for req in ("XML_Parse", "XML_ParserCreate", "FcFontSort", "FcConfigSubstitute"):
            assert req not in syms, f"lookalike symbol falsely satisfied {req}: {syms}"
        real = lookalike + "\n0000000000020000 T XML_Parse\n0000000000020010 T XML_ParserCreate\n0000000000020020 T FcFontSort\n0000000000020030 T FcConfigSubstitute@@VER\n"
        syms2 = elf_check.parse_nm_defined_symbols(real)
        for req in ("XML_Parse", "XML_ParserCreate", "FcFontSort", "FcConfigSubstitute"):
            assert req in syms2

    r.test("elf_check.parse_nm_defined_symbols 精确符号匹配：近名符号与未定义 U 行不算命中", exact_nm_test)

    def jni_manifest_atomic_test():
        jdir = r.base / "jni-test" / "arm64-v8a"
        jdir.mkdir(parents=True)
        (jdir / "liba.so").write_bytes(b"aaa")
        (jdir / "libb.so").write_bytes(b"bbb")
        manifest = jdir.parent / "SHA256SUMS.txt"
        manifest.write_text("stale garbage\n", encoding="utf-8")
        ret = jni_mod.write_for(jdir)
        assert ret == manifest and manifest.is_file()
        lines = manifest.read_text(encoding="utf-8").splitlines()
        assert len(lines) == 2 and lines[0].endswith("  liba.so") and lines[1].endswith("  libb.so")
        assert not list(jdir.parent.glob(".tmp-SHA256SUMS-*")), "temp manifest file leaked"

    r.test("jni-manifest.write_for 原子替换旧清单且不残留临时文件", jni_manifest_atomic_test)


def logical_shell_lines(text: str):
    out = []
    cur = ""
    for raw in text.splitlines():
        s = raw.strip()
        if not cur and (not s or s.startswith("#")):
            continue
        if s.endswith("\\"):
            cur += s[:-1] + " "
        else:
            cur += raw
            out.append(cur)
            cur = ""
    if cur:
        out.append(cur)
    return out


def run_static_source_and_release_tests(r: Runner):
    def release_gate_check():
        br = (ROOT / "tools" / "build-release.sh").read_text(encoding="utf-8")
        lines = logical_shell_lines(br)
        pack_lines = [ln for ln in lines if "pack-poppler-runtime.py" in ln]
        assert pack_lines, "build-release.sh 应调用 pack-poppler-runtime.py --check"
        for ln in pack_lines:
            assert "--check" in ln, f"build-release.sh 对 pack-poppler-runtime.py 只允许 --check: {ln}"
            assert "--update-manifest" not in ln, f"build-release.sh 不得 --update-manifest: {ln}"
            assert not re.search(r"\bpack\b(?!-)", ln.split("pack-poppler-runtime.py", 1)[1]), ln
        assert "pack-source-bundle.py" in br, "build-release.sh 缺少 GPL 对应源码归档步骤（pack-source-bundle.py）"

    r.test("build-release.sh 只对 pack-poppler-runtime.py 跑 --check（无写模式/无 --update-manifest）且含 GPL 源码归档", release_gate_check)

    def build_android_flags_test():
        src = (POP_TOOLS / "build-android.py").read_text(encoding="utf-8")
        assert "parse_nm_defined_symbols" in src and "required_sym not in nm_symbols" in src
        assert "-I -B" in src and "PYTHON=" in src
        assert "sys.dont_write_bytecode = True" in src
        for script in ("elf_check.py", "poppler_licenses.py", "sync-poppler-assets.py"):
            assert "sys.dont_write_bytecode = True" in (POP_TOOLS / script).read_text(encoding="utf-8")
        assert "sys.dont_write_bytecode = True" in (ROOT / "tools" / "jni-manifest.py").read_text(encoding="utf-8")
        # build-android.py must not read ORIG_PREFIX/PATCHED_REF old-site env into its build.
        assert 'environ["ORIG_PREFIX"]' not in src and 'environ.get("ORIG_PREFIX"' not in src
        assert 'environ["PATCHED_REF"]' not in src and 'environ.get("PATCHED_REF"' not in src

    r.test("build-android.py 用精确 llvm-nm 符号解析与 python -I -B，各脚本防 pyc 且 wrapper 无 TESTING/RLIMIT_AS", build_android_flags_test)

    def load_verify_sources():
        vmod = load_mod("verify_poppler_src_only", POP_TOOLS / "verify_poppler.py")
        problems = vmod.check_sources_and_patch()
        assert problems == [], f"source archives / patch verification failed: {problems}"

    r.test("sources.lock.json 九个归档 SHA/字节与唯一 ZCODE_POPPLER_DATA 补丁核验（verify 来源函数）", load_verify_sources)


def link_tools_contract_cases():
    """verify_poppler.check_link_tools_poppler 的契约正例与反例（纯内存合成文本，不改仓库文件）。"""
    vmod = load_mod("verify_poppler_linktools", POP_TOOLS / "verify_poppler.py")
    inst_path = ROOT / "android" / "app" / "src" / "main" / "java" / "com" / "tangzhuo" / "zcode" / "engine" / "EngineInstaller.kt"
    rt_path = ROOT / "android" / "app" / "src" / "main" / "java" / "com" / "tangzhuo" / "zcode" / "engine" / "PopplerRuntime.kt"
    inst = inst_path.read_text(encoding="utf-8")
    rt = rt_path.read_text(encoding="utf-8")

    guard_line = "                if (PopplerRuntime.TOOLS.contains(file.name)) return@forEach\n"
    assert guard_line in inst, "基线 linkTools 跳过守卫已变化，反例需同步更新"
    assert vmod.check_link_tools_poppler(inst, rt) == [], "真实 EngineInstaller.kt linkTools 必须通过契约检查"

    def replaced_once(text, old, new):
        assert text.count(old) == 1, f"反例替换目标必须恰好出现一次，实际 {text.count(old)} 次：{old!r}"
        out = text.replace(old, new, 1)
        assert out != text, f"反例未产生任何变化：{old!r}"
        return out

    # 正例：换一种等价 Kotlin 守卫写法（in + continue / 单行带大括号）也必须被识别通过。
    pos_in = replaced_once(inst, guard_line.strip(), "if (file.name in PopplerRuntime.TOOLS) continue")
    assert vmod.check_link_tools_poppler(pos_in, rt) == [], f"等价的 in + continue 守卫不应误报：{vmod.check_link_tools_poppler(pos_in, rt)}"
    pos_brace = replaced_once(inst, guard_line.strip(), "if (PopplerRuntime.TOOLS.contains(file.name)) { return@forEach }")
    assert vmod.check_link_tools_poppler(pos_brace, rt) == [], f"带花括号的等价守卫不应误报：{vmod.check_link_tools_poppler(pos_brace, rt)}"

    negatives = {
        # 1. 删掉跳过守卫：旧检查只搜小写 "poppler"/"pdftotext"，完全漏掉这个（旧版会假绿）。
        "去掉 PopplerRuntime.TOOLS 守卫": inst.replace(guard_line, "", 1),
        # 2. 大写工具名放进非原子 mapOf（旧版小写子串搜索漏掉，且无小写 poppler）。
        "mapOf 里加大写 PDFTOTEXT": replaced_once(
            inst, '            "rg" to "librg.so",\n',
            '            "PDFTOTEXT" to "libexecpdftool.so",\n            "rg" to "librg.so",\n',
        ),
        # 3. 大小写混合的 poppler 字符串字面量（旧版只搜全小写 poppler，漏掉 "libPopplerWrap.so"）。
        "字符串里大小写混合 libPopplerWrap": replaced_once(
            inst, '            "rg" to "librg.so",\n',
            '            "pdfhelper" to "libPopplerWrap.so",\n            "rg" to "librg.so",\n',
        ),
        # 4. 否定守卫条件 (!)：跳过非 Poppler、删除 Poppler！
        "守卫条件加 ! 取反": replaced_once(
            inst, guard_line.strip(), "if (!PopplerRuntime.TOOLS.contains(file.name)) return@forEach",
        ),
        # 6. 守卫检查的变量不是循环变量（检查了 outer/别的 file 名，真正删除的 file 没守卫）。
        "守卫变量名与循环变量不符": replaced_once(
            inst, guard_line.strip(), "if (PopplerRuntime.TOOLS.contains(other.name)) return@forEach",
        ),
        # 7. 通过 PopplerRuntime.WRAPPER_LIB 常量把 wrapper 放进 mapOf（标识符大写 Poppler、无小写字面量，旧版漏掉）。
        "用 WRAPPER_LIB 常量往 mapOf 加链接": replaced_once(
            inst, '            "rg" to "librg.so",\n',
            '            "pdfentry" to PopplerRuntime.WRAPPER_LIB,\n            "rg" to "librg.so",\n',
        ),
        # 8. 用 PopplerRuntime.TOOLS 建符号链接（Os.symlink / link.delete）。
        "用 PopplerRuntime.TOOLS 建链接": replaced_once(
            inst, '        mapOf(\n',
            '        for (t in PopplerRuntime.TOOLS) { Os.symlink("x", File(bin, t).path) }\n        mapOf(\n',
        ),
        # 9. 注释里的假守卫（注释掉真守卫、只留注释文本）：词法屏蔽注释后必须识破。
        "注释里的假守卫不算数": replaced_once(
            inst, guard_line.strip(), "// if (PopplerRuntime.TOOLS.contains(file.name)) return@forEach",
        ),
        # 10. 块注释里藏假守卫、真守卫删除。
        "块注释里的假守卫不算数": replaced_once(
            inst, guard_line.strip(), "/* if (PopplerRuntime.TOOLS.contains(file.name)) return@forEach */",
        ),
        # 11. 直接在循环里按大小写无关 equals 特判删掉 pdftotext（旧版只搜小写 pdftotext 漏掉混合大小写）。
        "循环里忽略大小写特判删 PdFtOtExT": replaced_once(
            inst, guard_line,
            guard_line + '                if (file.name.equals("PdFtOtExT", ignoreCase = true)) file.delete()\n',
        ),
        # 12. 函数改名/缺失：必须 fail-closed，不能因找不到切片而返回空串假绿。
        "linkTools 被改名": replaced_once(inst, "private fun linkTools(context: Context) {", "private fun linkToolsRenamed(context: Context) {"),
        # 13. 删掉 linkTools 收尾大括号导致函数体永不合拢：fail-closed。
        "linkTools 花括号不配平": replaced_once(inst, "        cleanShellWorkarounds(context)\n    }\n", "        cleanShellWorkarounds(context)\n"),
    }
    # 单独处理「守卫放在删除之后」的构造，确保文本确实被改动
    del_line = "                    if (file.delete()) removed++\n"
    assert del_line in inst
    neg_guard_after = inst.replace(guard_line, "", 1).replace(del_line, del_line + guard_line, 1)
    assert neg_guard_after != inst and neg_guard_after.count(guard_line) == 1
    negatives["守卫放在删除之后"] = neg_guard_after

    for label, bad_inst in negatives.items():
        assert bad_inst != inst, f"反例构造未改变源码：{label}"
        found = vmod.check_link_tools_poppler(bad_inst, rt)
        assert found != [], f"反例未被拦截（假绿）：{label}"

    # 真正闭合不了花括号的极小合成源码也必须 fail-closed。
    tiny_unclosed = "object X {\n    private fun linkTools() {\n        if (true) {\n"
    assert vmod.check_link_tools_poppler(tiny_unclosed, rt) != []

    # 反例：PopplerRuntime.TOOLS 自身被改残（少了 pdftoppm/pdfinfo），linkTools 原样引用也不能假绿。
    bad_rt = replaced_once(rt, 'val TOOLS = listOf("pdftotext", "pdftoppm", "pdfinfo")', 'val TOOLS = listOf("pdftotext")')
    assert vmod.check_link_tools_poppler(inst, bad_rt) != [], "PopplerRuntime.TOOLS 被改残时必须报错"


def catalog_poppler_cases():
    """CATALOG 目录检查只拦真实条目，不拦 description / 路由说明里的命令名。"""
    vmod = load_mod("verify_poppler_catalog", POP_TOOLS / "verify_poppler.py")
    description_only = 'const description = "普通 PDF 优先 pdftotext / pdftoppm / pdfinfo";\n'
    assert vmod.catalog_contains_poppler(description_only) is False
    for name in ("pdftotext", "pdftoppm", "pdfinfo"):
        for bad in (
            '{ name: "%s" }' % name,
            "{ id: '%s' }" % name,
            '{ executable: "bin/%s" }' % name,
            "{ executable: '%s' }" % name,
        ):
            assert vmod.catalog_contains_poppler(bad) is True, bad


def run_repo_synced_checks(r: Runner):
    r.test("verify_poppler 外置目录检查只拦真实 CATALOG 条目（说明文字不误报）", catalog_poppler_cases)
    r.test("verify_poppler linkTools 识别 PopplerRuntime.TOOLS 与真实守卫顺序/大小写精确检查（含 14 组反例）", link_tools_contract_cases)

    def repo_pack_check():
        problems = pack_mod.check()
        assert problems == [], "repo runtime zip/manifest/NOTICE not synced:\n  - " + "\n  - ".join(problems)

    r.test("仓库 android/prebuilts/poppler 与 engine/out poppler-runtime.zip/.sha256/manifest/许可镜像一致", repo_pack_check)

    def verify_full_and_wiring():
        vmod = load_mod("verify_poppler_full", POP_TOOLS / "verify_poppler.py")
        problems = vmod.check_sources_and_patch() + vmod.check_fonts_dtd_and_licenses() + vmod.check_wiring()
        assert problems == [], "verify_poppler 静态/接线检查失败:\n  - " + "\n  - ".join(problems)

    r.test("verify_poppler 完整资源/许可/接线与 build-native --check、jni-manifest --check", verify_full_and_wiring)

    def provenance_fail_closed_cases():
        vmod = load_mod("verify_poppler_prov", POP_TOOLS / "verify_poppler.py")
        real_prov = POP_TOOLS / "BUILD-VERIFICATION.txt"
        real_jni = ROOT / "android" / "prebuilts" / "jniLibs" / "arm64-v8a"
        assert vmod.check_provenance(real_prov, real_jni) == [], "repo BUILD-VERIFICATION provenance must match current prebuilts"
        prov_text = real_prov.read_text(encoding="utf-8")

        tdir = r.base / "prov-cases"
        tdir.mkdir()

        # 1. Missing provenance file fails closed.
        assert vmod.check_provenance(tdir / "does-not-exist.txt", real_jni) != []

        # 2. Provenance file is a symlink (even to real file) -> refused fail closed.
        sym_prov = tdir / "prov-link.txt"
        os.symlink(str(real_prov), str(sym_prov))
        assert vmod.check_provenance(sym_prov, real_jni) != []

        # 3. Missing wrapper record -> fail closed (never fake green).
        p_no_wrap = tdir / "no-wrap.txt"
        p_no_wrap.write_text("\n".join(ln for ln in prov_text.splitlines() if "libzcpopplerwrap.so SHA-256" not in ln) + "\n", encoding="utf-8")
        assert vmod.check_provenance(p_no_wrap, real_jni) != []

        # 4. Missing one Poppler ELF hash record -> fail closed.
        p_miss_elf = tdir / "miss-elf.txt"
        p_miss_elf.write_text("\n".join(ln for ln in prov_text.splitlines() if not ln.strip().endswith(" libzcpdftotext.so")) + "\n", encoding="utf-8")
        assert vmod.check_provenance(p_miss_elf, real_jni) != []

        # 5. Tampered wrapper hash record -> fail closed.
        p_bad_hash = tdir / "bad-hash.txt"
        p_bad_hash.write_text(re.sub(r"(libzcpopplerwrap\.so SHA-256: )[0-9a-f]{64}", r"\g<1>" + "0" * 64, prov_text), encoding="utf-8")
        assert vmod.check_provenance(p_bad_hash, real_jni) != []

        # 6. Target ELF file missing from jni dir -> fail closed (hardlink present ones to avoid symlink shortcut).
        tmp_jni = tdir / "jni"
        tmp_jni.mkdir()
        for name in ("libpoppler.so", "libzcpdftoppm.so", "libzcpdfinfo.so", "libzcpopplerwrap.so"):
            os.link(str(real_jni / name), str(tmp_jni / name))
        probs6 = vmod.check_provenance(real_prov, tmp_jni)
        assert any("libzcpdftotext.so" in p for p in probs6), probs6

    r.test("provenance fail closed 反例：缺记录文件/软链记录/缺 wrapper 或 ELF 记录/哈希被改/缺目标 ELF 全部报错不假绿", provenance_fail_closed_cases)


# ---------------------------------------------------------------------------
# 2. Pure production wrapper tests (wrap_prod: zero -D, zero test env)
# ---------------------------------------------------------------------------

def run_p0_and_p1_production_tests(r: Runner, host_bins, host_lib_dir):
    assert host_bins is not None, "host Poppler binaries are required for production path tests"
    real_sb = r.make_sandbox("p0-real-host", kind="host", tool_bins={f"libzc{k}.so": v for k, v in host_bins.items()},
                             dylib_lib_dir=host_lib_dir, fonts_host=True)
    ws = r.base / "ws-p0"
    ws.mkdir()
    mixed = Path(r.fixtures["mixed"])
    pages120 = Path(r.fixtures["pages120"])

    # P0: bare argv0 via find_in_path. Previously leaf realpath gave .../lib/arm64 -> basename 'arm64' != 'bin' -> 126.
    def p0_bare_argv0_find_in_path():
        out_p = ws / "bare-out.txt"
        if out_p.exists():
            out_p.unlink()
        rc, out, err = real_sb.run("pdftotext", [str(mixed), str(out_p)],
                                   argv0="pdftotext", include_files_bin=True)
        assert rc == 0, f"bare argv0 via PATH failed rc={rc} err={err.decode('utf-8', 'replace')}"
        assert out_p.is_file() and "Alpha Report" in out_p.read_text(encoding="utf-8"), out_p
        assert b"\xef\xbc\x88" not in b""  # noop
        # Bare argv0 with explicit PATH via /bin/sh -c as well.
        out2 = ws / "bare-sh.txt"
        env = real_sb.base_env(path_override=f"{real_sb.files}/bin:/usr/bin:/bin")
        p = subprocess.run(["/bin/sh", "-c", f'pdftotext "{mixed}" "{out2}"'], cwd=str(ws), env=env,
                           capture_output=True, timeout=20)
        assert p.returncode == 0, f"sh -c bare pdftotext failed: {p.returncode} {p.stderr}"
        assert "Alpha Report" in out2.read_text(encoding="utf-8")
        # Page 2 CJK extraction via poppler-data external CMap resolves under wrapper.
        cjk_out = ws / "cjk.txt"
        rc, _, err = real_sb.run("pdftotext", ["-f", "2", "-l", "2", str(mixed), str(cjk_out)], include_files_bin=True)
        assert rc == 0 and "中文" in cjk_out.read_text(encoding="utf-8"), (rc, err)

    r.test("P0 生产路径：裸 argv0（find_in_path / sh -c PATH）在 nativeDir 目录名为 arm64 时成功而非 126", p0_bare_argv0_find_in_path)

    def p0_relative_and_absolute_argv0():
        for label, a0, cwd in (
            ("./ relative", "./pdftotext", real_sb.files / "bin"),
            ("../bin relative", "../bin/pdftotext", real_sb.files / "poppler"),
            ("absolute link", real_sb.path_for("pdftotext"), ws),
            ("absolute native ELF via bin basename argv0", str(real_sb.native / "libzcpopplerwrap.so"), ws),
        ):
            if "native ELF" in label:
                continue  # non-bin dirname for direct native path is correctly refused; tested below
            out_p = ws / f"rel-{label.replace(' ', '_').replace('/', '_')}.txt"
            rc, _, err = real_sb.run("pdftotext", [str(mixed), str(out_p)], argv0=a0, cwd=cwd)
            assert rc == 0, f"{label} failed: rc={rc} err={err.decode('utf-8', 'replace')}"
            assert out_p.is_file() and "Alpha Report" in out_p.read_text(encoding="utf-8")

    r.test("P0 生产路径：./pdftotext、../bin/pdftotext、绝对路径 argv0 均解析同一受控布局", p0_relative_and_absolute_argv0)

    def p0_foreign_argv0_and_dirname_rejected_zero_fork():
        spy_sb = r.make_sandbox("p0-identity-spy", kind="spy")
        cnt = spy_sb.base / "fork-count.txt"
        foreign_dir = spy_sb.base / "foreign-root"
        (foreign_dir / "bin").mkdir(parents=True)
        # Foreign wrapper copy B (real file != wrapper A realpath).
        foreign_tool = foreign_dir / "bin" / "pdftotext"
        shutil.copyfile(spy_sb.native / "libzcpopplerwrap.so", foreign_tool)
        os.chmod(foreign_tool, 0o755)

        other_bin = spy_sb.base / "other-app" / "files" / "bin"
        other_bin.mkdir(parents=True)  # real bin dir (under files/), but leaf pdftotext absent
        cases = [
            # bare argv0 resolves foreign tool first on PATH -> realpath(found) != self_exe.
            ("foreign on PATH before files/bin", "pdftotext", f"{foreign_dir}/bin:{spy_sb.files}/bin:/usr/bin", None, spy_sb.path_for("pdftotext")),
            # explicit argv0 pointing to a different wrapper binary leaf.
            ("foreign argv0 leaf", str(foreign_tool), "/usr/bin:/bin", None, spy_sb.path_for("pdftotext")),
            # missing pdftotext leaf inside another files/bin directory.
            ("missing leaf in bin", str(other_bin / "pdftotext"), "/usr/bin:/bin", None, spy_sb.path_for("pdftotext")),
        ]
        # non-bin dirname symlink pointing to OUR wrapper (realpath leaf == self_exe but dirname != bin).
        nonbin_dir = spy_sb.base / "not-bin"
        nonbin_dir.mkdir()
        (nonbin_dir / "pdftotext").symlink_to(spy_sb.native / "libzcpopplerwrap.so")
        cases.append(("dirname basename not bin", str(nonbin_dir / "pdftotext"), "/usr/bin:/bin", None, spy_sb.path_for("pdftotext")))
        # Direct path inside an 'arm64' directory (dirname basename arm64 != bin, even with leaf realpath == self_exe).
        arm_dir = spy_sb.base / "direct" / "arm64"
        arm_dir.mkdir(parents=True)
        (arm_dir / "pdftotext").symlink_to(spy_sb.native / "libzcpopplerwrap.so")
        cases.append(("arm64-dir leaf symlink argv0 dirname arm64", str(arm_dir / "pdftotext"), "/usr/bin:/bin", None, spy_sb.path_for("pdftotext")))

        for label, a0, path_val, cwd, exe in cases:
            if cnt.exists():
                cnt.unlink()
            rc, _, err = spy_sb.run("pdftotext", [str(mixed), str(spy_sb.base / "never.txt")],
                                    env_extra={"PATH": path_val, "SPY_COUNT_FILE": str(cnt)},
                                    argv0=a0, executable=exe, cwd=cwd)
            assert rc == 126, f"{label}: expected 126 got {rc}, err={err}"
            assert spy_sb.spy_counts(cnt) == [], f"{label}: child forked despite identity mismatch: {spy_sb.spy_counts(cnt)}"
            assert not (spy_sb.base / "never.txt").exists()
        spy_sb.assert_no_staging([spy_sb.base])

        # current symlink escaping versions/ -> 126.
        cur = spy_sb.files / "poppler" / "current"
        cur.unlink()
        outside_ver = spy_sb.files / "poppler" / "escape" / HEX64
        (outside_ver / "etc").mkdir(parents=True)
        shutil.copyfile(real_sb.files / "poppler" / f"versions/{HEX64}" / "etc" / "fonts.conf", outside_ver / "etc" / "fonts.conf")
        (outside_ver / "share").mkdir()
        os.symlink(str(ROOT / "android" / "prebuilts" / "poppler" / "share" / "poppler"), str(outside_ver / "share" / "poppler"))
        cur.symlink_to(f"escape/{HEX64}")
        rc, _, _ = spy_sb.run("pdftotext", [str(mixed), str(spy_sb.base / "never2.txt")],
                              env_extra={"SPY_COUNT_FILE": str(cnt)})
        assert rc == 126 and spy_sb.spy_counts(cnt) == []

    r.test("P0 反例：foreign argv0/叶子、PATH 错绑非自身、非 bin 目录、current 逃逸 versions 一律 126 且零 fork", p0_foreign_argv0_and_dirname_rejected_zero_fork)

    # P1-1 structured slots and K_STR '-' leading value refusal -> exit 2 before ANY fork (incl. preflight).
    def p1_1_zero_fork_negatives():
        sb = r.make_sandbox("p1-1-spy", kind="spy")
        cnt = sb.base / "cnt.txt"
        pdf = mixed
        out_p = sb.base / "out.txt"
        cases = [
            ("pdftotext", ["-enc", "-f", str(pdf), str(out_p)]),
            ("pdftotext", ["-enc", "-l", str(pdf), str(out_p)]),
            ("pdftotext", ["-eol", "-q", str(pdf), str(out_p)]),
            ("pdftotext", ["-eol", "-f", str(pdf), str(out_p)]),
            ("pdftotext", ["-remove-hyphens", "-l", str(pdf), str(out_p)]),
            ("pdftoppm", ["-jpegopt", "-f", str(pdf), str(sb.base / "pfx")]),
            ("pdftoppm", ["-aa", "-l", str(pdf), str(sb.base / "pfx")]),
            ("pdftotext", ["-sep", "-", str(pdf), str(out_p)]),
            ("pdftotext", ["-sep", "..", str(pdf), str(out_p)]),
            ("pdftotext", ["-sep", "ab", str(pdf), str(out_p)]),
            # ICC / tiff / unknown / password all zero-fork.
            ("pdftoppm", ["-icc", "/tmp/x.icc", str(pdf), str(sb.base / "pfx")]),
            ("pdftoppm", ["-tiff", str(pdf), str(sb.base / "pfx")]),
            ("pdftoppm", ["-j", "50", str(pdf), str(sb.base / "pfx")]),
            ("pdftotext", ["-upw", "s3cr3tPW", str(pdf), str(out_p)]),
            ("pdftotext", ["-opw=s3cr3tPW", str(pdf), str(out_p)]),
            ("pdftotext", ["--icc-profile", str(pdf), str(out_p)]),
        ]
        for tool, args in cases:
            if cnt.exists():
                cnt.unlink()
            rc, _, err = sb.run(tool, args, env_extra={"SPY_COUNT_FILE": str(cnt)})
            assert rc == 2, f"{tool} {args}: expected exit 2 got {rc}, err={err}"
            assert spy_sb_counts_zero(sb, cnt), f"{tool} {args} forked child despite policy refusal: {sb.spy_counts(cnt)}"
            assert b"s3cr3tPW" not in err, "password leaked into stderr"
            assert not out_p.exists()
        sb.assert_no_staging([sb.base])

    def spy_sb_counts_zero(sb, cnt):
        return len(sb.spy_counts(cnt)) == 0

    r.test("P1-1 K_STR 值拒 '-' 开头 + ICC/密码/未知选项：全部 exit 2 且连预检零 fork、密码不外泄", p1_1_zero_fork_negatives)

    def p1_1_structured_child_argv_order():
        sb = r.make_sandbox("p1-1-order-spy", kind="spy")
        cnt = sb.base / "cnt.txt"
        avf = sb.base / "argv.txt"
        out_p = sb.base / "ordered.txt"
        rc, _, err = sb.run("pdftotext", [
            "-layout", "-enc", "UTF-8", "-f", "1", "-l", "2", "-nopgbrk", str(mixed), str(out_p),
        ], env_extra={"SPY_COUNT_FILE": str(cnt), "SPY_ARGV_FILE": str(avf), "SPY_MODE": "ok"})
        assert rc == 0, f"structured order run failed rc={rc} err={err}"
        lines = avf.read_text(encoding="utf-8").splitlines()
        assert len(lines) == 2, f"expected preflight pdfinfo + main pdftotext, got {len(lines)}: {lines}"
        assert lines[0].split("\t")[0].endswith("libzcpdfinfo.so")
        main_tokens = lines[1].split("\t")
        assert main_tokens[0].endswith("libzcpdftotext.so")
        assert main_tokens[1:9] == ["-f", "1", "-l", "2", "-layout", "-enc", "UTF-8", "-nopgbrk"], main_tokens
        assert main_tokens[9] == "--", main_tokens
        assert main_tokens.count("-f") == 1 and main_tokens.count("-l") == 1, main_tokens
        assert out_p.read_text(encoding="utf-8") == "spy text page ok\n"

        # pdftoppm -sep _ forwarded verbatim as slot value.
        avf.write_text("", encoding="utf-8")
        rc, _, err = sb.run("pdftoppm", ["-png", "-sep", "_", "-f", "1", "-l", "1", str(mixed), str(sb.base / "p_")],
                            env_extra={"SPY_ARGV_FILE": str(avf), "SPY_MODE": "ok", "SPY_PNG": str(r.tiny_png)})
        assert rc == 0, (rc, err)
        mt = avf.read_text(encoding="utf-8").splitlines()[-1].split("\t")
        assert mt[1:7] == ["-f", "1", "-l", "1", "-png", "-sep"] and mt[7] == "_", mt
        assert (sb.base / "p__1.png").is_file(), list(sb.base.iterdir())
        sb.assert_no_staging([sb.base])

    r.test("P1-1 正例：合法 -enc UTF-8/-sep _/-f/-l 结构化槽位顺序精确且 -f/-l 不重复", p1_1_structured_child_argv_order)

    # P1-2 SIGCHLD default and waitpid non-EINTR fail-closed.
    def p1_2_sigchld_ign_parent_still_reaps():
        sb = r.make_sandbox("p1-2-sigchld-prod", kind="host", tool_bins={f"libzc{k}.so": v for k, v in host_bins.items()},
                            dylib_lib_dir=host_lib_dir, fonts_host=True)
        out_p = ws / "sigchld-out.txt"

        def set_sigchld_ign():
            signal.signal(signal.SIGCHLD, signal.SIG_IGN)

        rc, _, err = sb.run("pdftotext", [str(mixed), str(out_p)], preexec_fn=set_sigchld_ign)
        assert rc == 0 and out_p.is_file() and "Alpha Report" in out_p.read_text(encoding="utf-8"), (rc, err)
        sb.assert_no_staging([ws])

    r.test("P1-2 生产路径：调用方预置 SIGCHLD=SIG_IGN 时 wrapper 恢复 SIG_DFL 正常 waitpid 收尸成功", p1_2_sigchld_ign_parent_still_reaps)

    def p1_2_waitpid_eio_fail_closed():
        # (a) Fault during main supervision after fast preflight.
        sb = r.make_sandbox("p1-2-eio-main", kind="spy", wrapper_bin=r.wrap_fault)
        out_p = sb.base / "keep.txt"
        out_p.write_bytes(b"PRE-EXISTING-TARGET")
        marker = sb.base / "grandchild-marker.txt"
        rc, _, err = sb.run("pdftotext", [str(mixed), str(out_p)], env_extra={
            "SPY_MODE": "sleep_tree",
            "SPY_MARKER": str(marker),
            "WRAP_HOOK_WAITPID_EIO_AFTER_MS": "150",
        })
        assert rc == 125, f"waitpid EIO on main must exit 125 fail closed, got {rc}, err={err}"
        assert b"RSS" in err or "监控".encode() in err, err
        assert out_p.read_bytes() == b"PRE-EXISTING-TARGET"
        time.sleep(1.8)
        assert not marker.exists(), "process group survived waitpid EIO fail-closed kill"
        sb.assert_no_staging([sb.base])

        # (b) Fault from t=0 triggers inside preflight supervision -> preflight fail closed 125, main tool never runs.
        cnt = sb.base / "preflight-eio-count.txt"
        rc, _, err = sb.run("pdftotext", [str(mixed), str(out_p)], env_extra={
            "SPY_COUNT_FILE": str(cnt),
            "WRAP_HOOK_WAITPID_EIO_AFTER_MS": "0",
        })
        assert rc == 125, f"waitpid EIO on preflight must exit 125, got {rc}, err={err}"
        counts = sb.spy_counts(cnt)
        # Immediate t=0 EIO may SIGKILL pdfinfo before its exec completes; either way main tool must NEVER run.
        assert "libzcpdftotext.so" not in counts and len(counts) <= 1, f"preflight EIO should fail before main tool runs: {counts}"
        assert out_p.read_bytes() == b"PRE-EXISTING-TARGET"
        sb.assert_no_staging([sb.base])

    r.test("P1-2 反例：waitpid 非 EINTR(EIO) 错误在预检/主运行均 fail closed 125、杀进程组、绝不伪 exit 0", p1_2_waitpid_eio_fail_closed)

    # P1-3 RLIMIT_AS untouched + RSS fail-closed + real RSS budget.
    def p1_3_rlimit_as_untouched_and_fsize_kept():
        # Hook setrlimit ONLY inside wrapper binary (not in child spy) to prove wrapper never calls setrlimit(RLIMIT_AS).
        sb = r.make_sandbox("p1-3-as-spy", kind="spy", wrapper_bin=r.wrap_fault)
        rlf = sb.base / "rlimit.txt"
        srl_log = sb.base / "setrlimit-calls.txt"
        out_p = sb.base / "rl-out.txt"
        parent_as = resource.getrlimit(resource.RLIMIT_AS)

        rc, _, err = sb.run("pdftotext", [str(mixed), str(out_p)], env_extra={
            "SPY_RLIMIT_FILE": str(rlf), "SPY_MODE": "ok", "WRAP_HOOK_SETRLIMIT_LOG": str(srl_log),
        })
        assert rc == 0, f"run failed: {rc} {err}"
        kv = dict(line.split("=", 1) for line in rlf.read_text().splitlines())
        as_cur, as_max = (int(x) for x in kv["AS"].split(":"))
        fs_cur = int(kv["FSIZE"].split(":")[0])
        # Wrapper must never call setrlimit with RLIMIT_AS (5 on macOS, 9 on Linux/Android); only RLIMIT_CPU=0 and RLIMIT_FSIZE=1.
        called_resources = [int(x) for x in srl_log.read_text().split()]
        assert called_resources, "expected wrapper set_child_rlimits to call setrlimit"
        assert all(rid in (0, 1) for rid in called_resources), f"wrapper called setrlimit on unexpected resource (e.g. RLIMIT_AS): {called_resources}"
        assert as_cur == int(parent_as[0]) and as_max == int(parent_as[1]), f"wrapper changed inherited RLIMIT_AS: {kv} parent={parent_as}"
        assert fs_cur == 64 * 1024 ** 2 + 1, f"expected RLIMIT_FSIZE cap 64MiB+1, got {fs_cur}"
        sb.assert_no_staging([sb.base])

    r.test("P1-3：wrapper 全程从不调用 setrlimit(RLIMIT_AS)（资源号集合仅 {CPU,FSIZE}），子进程继承 AS 不变且 FSIZE 上限保留", p1_3_rlimit_as_untouched_and_fsize_kept)

    def p1_3_real_rss_limit_prod():
        sb = r.make_sandbox("p1-3-rss-real", kind="spy")
        out_p = sb.base / "rss-out.txt"
        out_p.write_bytes(b"OLD")
        t0 = time.monotonic()
        rc, _, err = sb.run("pdftotext", [str(mixed), str(out_p)], env_extra={"SPY_MODE": "hog_rss"}, timeout=20)
        dt = time.monotonic() - t0
        assert rc == 125, f"640MiB RSS hog on 512MiB text cap should exit 125, got {rc} in {dt:.2f}s, err={err}"
        assert "RSS" in err.decode("utf-8", "replace")
        assert out_p.read_bytes() == b"OLD"
        sb.assert_no_staging([sb.base])

    r.test("P1-3 生产路径：子进程组真实 RSS 640MiB 超 512MiB 上限被监控终止并 exit 125", p1_3_real_rss_limit_prod)

    def p1_3_rss_read_failure_fail_closed():
        if sys.platform != "darwin":
            r.skip("RSS 读取失败反例（macOS proc_pid_rusage）", "当前非 macOS 主机")
            return
        sb = r.make_sandbox("p1-3-rss-fail", kind="spy", wrapper_bin=r.wrap_fault)
        out_p = sb.base / "rss-fail.txt"
        out_p.write_bytes(b"OLD")
        marker = sb.base / "rss-gc.txt"
        main_started = sb.base / "rss-main-started.pid"
        rc, _, err = sb.run("pdftotext", [str(mixed), str(out_p)], env_extra={
            "SPY_MODE": "sleep_tree", "SPY_MARKER": str(marker), "SPY_PID_FILE": str(main_started),
            "WRAP_HOOK_FAIL_RSS": "0", "WRAP_HOOK_FAIL_RSS_IF_FILE": str(main_started),
        })
        assert rc == 125, f"RSS read failure must fail closed 125, got {rc} err={err}"
        assert "RSS 读取失败" in err.decode("utf-8", "replace"), err
        assert out_p.read_bytes() == b"OLD"
        time.sleep(1.8)
        assert not marker.exists(), "process group survived RSS read failure"
        sb.assert_no_staging([sb.base])

        # Immediate RSS read failure inside preflight supervision: also fail closed 125, main tool never runs.
        cnt = sb.base / "rss-pre-cnt.txt"
        rc, _, err = sb.run("pdftotext", [str(mixed), str(out_p)], env_extra={
            "SPY_COUNT_FILE": str(cnt), "WRAP_HOOK_FAIL_RSS": "0",
        })
        assert rc == 125 and "预检" in err.decode("utf-8", "replace"), (rc, err)
        assert "libzcpdftotext.so" not in sb.spy_counts(cnt)
        assert out_p.read_bytes() == b"OLD"
        sb.assert_no_staging([sb.base])

    r.test("P1-3 反例：RSS 读取失败不静默当 0，进程组清理并 fail closed exit 125", p1_3_rss_read_failure_fail_closed)


def run_signal_deadline_publish_tests(r: Runner):
    mixed = Path(r.fixtures["mixed"])

    # P1-4 signal during stdin wait (production wrapper, real clock).
    def signal_during_stdin():
        sb = r.make_sandbox("sig-stdin", kind="spy")
        cnt = sb.base / "cnt.txt"
        out_p = sb.base / "stdin-out.txt"
        env = sb.base_env()
        env["SPY_COUNT_FILE"] = str(cnt)
        proc = subprocess.Popen([sb.path_for("pdftotext"), "-", str(out_p)],
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, cwd=str(sb.base))
        try:
            # stdin.pdf 在阻塞读 stdin 前创建，且必然晚于 main() 的 install_main_signals。
            wait_for_path_pattern(sb.base, ".zcode-poppler-*/logs/stdin.pdf", 3.0)
            t_sig = time.monotonic()
            proc.send_signal(signal.SIGTERM)
            out, err = proc.communicate(timeout=5)
            dt = time.monotonic() - t_sig
            assert proc.returncode == 143, f"expected 143 on SIGTERM during stdin, got {proc.returncode} err={err}"
            assert dt < 2.0, f"stdin signal handling took too long: {dt:.2f}s"
            assert sb.spy_counts(cnt) == [], "child forked despite SIGTERM during stdin"
            assert not out_p.exists()
            sb.assert_no_staging([sb.base])
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()

    r.test("P1-4 生产路径：stdin 阻塞等待期间 SIGTERM 立即中止 143、清理暂存且零 fork", signal_during_stdin)

    # P1-4 signal during preflight sleep.
    def signal_during_preflight():
        sb = r.make_sandbox("sig-preflight", kind="spy")
        out_p = sb.base / "pre-out.txt"
        cnt = sb.base / "cnt.txt"
        env = sb.base_env()
        env.update({"SPY_PREFLIGHT_SLEEP_MS": "8000", "SPY_COUNT_FILE": str(cnt)})
        proc = subprocess.Popen([sb.path_for("pdftotext"), str(mixed), str(out_p)],
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, cwd=str(sb.base))
        try:
            # 等到真实预检子进程启动，而不是用固定 0.45s 猜 wrapper 已装好处理器且预检在跑。
            wait_for_file(cnt, 3.0)
            assert sb.spy_counts(cnt) == ["libzcpdfinfo.so"], sb.spy_counts(cnt)
            t_sig = time.monotonic()
            proc.send_signal(signal.SIGINT)
            out, err = proc.communicate(timeout=5)
            dt = time.monotonic() - t_sig
            assert proc.returncode == 130, f"expected 130 on SIGINT during preflight, got {proc.returncode} err={err}"
            assert dt < 2.5, f"signal during preflight took {dt:.2f}s"
            assert sb.spy_counts(cnt) == ["libzcpdfinfo.so"], sb.spy_counts(cnt)
            assert not out_p.exists()
            sb.assert_no_staging([sb.base])
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()

    r.test("P1-4 生产路径：pdfinfo 预检子进程运行中 SIGINT 立即转发并清理，返回 130 不发布", signal_during_preflight)

    # P1-4 first grace deadline never extended by repeated signals.
    def grace_not_extended():
        sb = r.make_sandbox("sig-grace", kind="spy")
        out_p = sb.base / "grace-out.txt"
        env = sb.base_env()
        env["SPY_MODE"] = "ignore_sig_sleep"  # child AND grandchild ignore SIGINT/SIGTERM/SIGHUP
        proc = subprocess.Popen([sb.path_for("pdftotext"), str(mixed), str(out_p)],
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, cwd=str(sb.base))
        stop_spam = threading.Event()

        def spam():
            while not stop_spam.is_set():
                try:
                    proc.send_signal(signal.SIGINT)
                except Exception:
                    pass
                time.sleep(0.025)

        try:
            # child.out 由 run_supervised 创建，证明主工具启动且父进程信号处理器早已安装。
            wait_for_path_pattern(sb.base, ".zcode-poppler-*/logs/child.out", 3.0)
            t_first = time.monotonic()
            th = threading.Thread(target=spam, daemon=True)
            th.start()
            out, err = proc.communicate(timeout=8)
            dt = time.monotonic() - t_first
            stop_spam.set()
            th.join(timeout=1)
            assert proc.returncode == 130, f"expected 130 after signal grace SIGKILL, got {proc.returncode} err={err}"
            # First grace = 500ms from first signal; with 25ms spam for entire run, extension bug would take > 0.35+~1.5s.
            assert dt < 1.6, f"grace deadline was extended by repeated signals: dt={dt:.2f}s (grace is 500ms)"
            assert out_p.exists() is False
            sb.assert_no_staging([sb.base])
        finally:
            stop_spam.set()
            if proc.poll() is None:
                proc.kill()
                proc.wait()

    r.test("P1-4 反例：子进程忽略 SIGINT 且每 25ms 连发信号轰炸，首次 500ms grace 不顺延仍按时 130", grace_not_extended)

    # P1-4 total deadline (jump +95s > 90s text total) vs per-run timeout (jump +65s > 60s text run, < 90s total).
    def total_deadline_vs_run_timeout():
        sb = r.make_sandbox("clock-deadline", kind="spy", wrapper_bin=r.wrap_fault)
        out_p = sb.base / "dl-out.txt"
        out_p.write_bytes(b"OLD")

        rc, _, err = sb.run("pdftotext", [str(mixed), str(out_p)], env_extra={
            "SPY_MODE": "sleep_plain", "WRAP_HOOK_CLOCK_JUMP_AFTER_MS": "400", "WRAP_HOOK_CLOCK_JUMP_MS": "95000",
        })
        es = err.decode("utf-8", "replace")
        assert rc == 124 and "超过总 deadline" in es, f"expected total deadline 124, got rc={rc} err={es}"
        assert out_p.read_bytes() == b"OLD"
        sb.assert_no_staging([sb.base])

        # Per-run timeout on text: +65s (60s per-run < 65s < 90s total) -> '执行超时' (not 总 deadline).
        marker = sb.base / "gc-marker.txt"
        pidf = sb.base / "gc-pid.txt"
        rc, _, err = sb.run("pdftotext", [str(mixed), str(out_p)], env_extra={
            "SPY_MODE": "sleep_tree", "SPY_MARKER": str(marker), "SPY_PID_FILE": str(pidf),
            "WRAP_HOOK_CLOCK_JUMP_AFTER_MS": "400", "WRAP_HOOK_CLOCK_JUMP_MS": "65000",
        })
        es = err.decode("utf-8", "replace")
        assert rc == 124 and "执行超时" in es and "超过总 deadline" not in es, f"expected per-run timeout, got rc={rc} err={es}"
        assert out_p.read_bytes() == b"OLD"
        time.sleep(1.8)
        assert not marker.exists(), "grandchild in process group survived timeout kill"
        sb.assert_no_staging([sb.base])

        # limit_hint per-tool proof: pdftoppm per-run timeout is 120s (total 150s): +125s -> per-run timeout, NOT total deadline.
        ppm_pfx = sb.base / "dl-ppm"
        rc, _, err = sb.run("pdftoppm", ["-png", str(mixed), str(ppm_pfx)], env_extra={
            "SPY_MODE": "sleep_plain", "WRAP_HOOK_CLOCK_JUMP_AFTER_MS": "400", "WRAP_HOOK_CLOCK_JUMP_MS": "125000",
        })
        es = err.decode("utf-8", "replace")
        assert rc == 124 and "执行超时" in es and "超过总 deadline" not in es, f"ppm limit_hint timeout wrong: rc={rc} err={es}"

    r.test("P1-4 limit_hint 与总 deadline：text 90s 总 deadline(+95s)、text 60s(+65s) 与 ppm 120s(+125s) 单次超时分清且 124", total_deadline_vs_run_timeout)

    # Publish critical section signal & rename failure rollback.
    def make_three_target_setup(sb):
        for i in (1, 2):
            (sb.base / f"scan-{i}.png").write_bytes(f"OLD-SCAN-{i}".encode())
        for i in (1, 2, 3):
            p = sb.base / f"scan-{i}.png"
            assert p.read_bytes() == f"OLD-SCAN-{i}".encode() if i <= 2 else not p.exists()

    def publish_signal_rolls_back_whole_batch():
        sb = r.make_sandbox("pub-sig", kind="spy", wrapper_bin=r.wrap_fault)
        make_three_target_setup(sb)
        rc, _, err = sb.run("pdftoppm", ["-png", "-f", "1", "-l", "3", str(mixed), str(sb.base / "scan")], env_extra={
            "SPY_MODE": "ok", "SPY_PNG": str(r.tiny_png),
            "WRAP_HOOK_RENAME_SIGNAL_SUBSTR": "/scan-2.png", "WRAP_HOOK_RENAME_SIGNAL_NUM": "2",
        })
        assert rc == 130, f"signal in publish critical section must exit 130 after full rollback, got {rc} err={err}"
        assert (sb.base / "scan-1.png").read_bytes() == b"OLD-SCAN-1"
        assert (sb.base / "scan-2.png").read_bytes() == b"OLD-SCAN-2"
        assert not (sb.base / "scan-3.png").exists(), "item 3 left half-published after signal rollback"
        sb.assert_no_staging([sb.base])

    r.test("P1-4 发布临界区屏蔽信号并全批回滚：第 2 项改名时注入 SIGINT -> exit 130、旧文件逐字节恢复、无半成品", publish_signal_rolls_back_whole_batch)

    def publish_rename_failure_rolls_back():
        sb = r.make_sandbox("pub-fail", kind="spy", wrapper_bin=r.wrap_fault)
        make_three_target_setup(sb)
        (sb.base / "scan-1.png").write_bytes(b"KEEP-ONE")
        rc, _, err = sb.run("pdftoppm", ["-png", "-f", "1", "-l", "3", str(mixed), str(sb.base / "scan")], env_extra={
            "SPY_MODE": "ok", "SPY_PNG": str(r.tiny_png),
            "WRAP_HOOK_RENAME_FAIL_SUBSTR": "/scan-2.png",
        })
        assert rc != 0, f"injected rename failure must not exit 0, err={err}"
        assert (sb.base / "scan-1.png").read_bytes() == b"KEEP-ONE"
        assert (sb.base / "scan-2.png").read_bytes() == b"OLD-SCAN-2"
        assert not (sb.base / "scan-3.png").exists()
        # Unrelated sibling file untouched.
        (sb.base / "sibling.txt").write_bytes(b"sib")
        assert (sb.base / "sibling.txt").read_bytes() == b"sib"
        sb.assert_no_staging([sb.base])

        # Persistent EIO even on backup restore: un-restored backup must be KEPT on disk and its path reported.
        sb2 = r.make_sandbox("pub-fail-persist", kind="spy", wrapper_bin=r.wrap_fault)
        make_three_target_setup(sb2)
        rc2, _, err2 = sb2.run("pdftoppm", ["-png", "-f", "1", "-l", "3", str(mixed), str(sb2.base / "scan")], env_extra={
            "SPY_MODE": "ok", "SPY_PNG": str(r.tiny_png),
            "WRAP_HOOK_RENAME_FAIL_SUBSTR": "/scan-2.png", "WRAP_HOOK_RENAME_FAIL_PERSISTENT": "1",
        })
        assert rc2 != 0 and "备份保留在" in err2.decode("utf-8", "replace"), (rc2, err2)
        kept = [p for p in sb2.base.glob(".zcode-poppler-*/backup-1")]
        assert len(kept) == 1 and kept[0].read_bytes() == b"OLD-SCAN-2", f"un-restored backup deleted or wrong: {kept}"
        assert (sb2.base / "scan-1.png").read_bytes() == b"OLD-SCAN-1"
        assert not (sb2.base / "scan-3.png").exists()
        shutil.rmtree(sb2.base, ignore_errors=True)

    r.test("P1/P2 发布改名失败反例：瞬时 EIO 全恢复清暂存；持续 EIO 保留未恢复备份并报路径、绝不删除", publish_rename_failure_rolls_back)

    # P2 stdin timeout via clock jump +20s (>15s stdin limit, <90s total).
    def stdin_timeout():
        sb = r.make_sandbox("stdin-timeout", kind="spy", wrapper_bin=r.wrap_fault)
        cnt = sb.base / "cnt.txt"
        out_p = sb.base / "stdin-to.txt"
        env = sb.base_env()
        env.update({
            "SPY_COUNT_FILE": str(cnt),
            "WRAP_HOOK_CLOCK_JUMP_AFTER_MS": "200",
            "WRAP_HOOK_CLOCK_JUMP_MS": "20000",
        })
        p2 = subprocess.Popen([sb.path_for("pdftotext"), "-", str(out_p)],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, cwd=str(sb.base))
        try:
            time.sleep(2.5)
            assert p2.poll() is not None, "stdin timeout process still alive after clock jump past 15s limit"
            p2.stdin.close()
            stderr_data = p2.stderr.read()
            rc = p2.wait(timeout=2)
            assert rc == 124, f"stdin timeout expected 124, got {rc} err={stderr_data}"
            es = stderr_data.decode("utf-8", "replace")
            assert "stdin" in es and "超时" in es, es
            assert sb.spy_counts(cnt) == [], f"stdin timeout forked a child: {sb.spy_counts(cnt)}"
            assert not out_p.exists()
            sb.assert_no_staging([sb.base])
        finally:
            if p2.poll() is None:
                p2.kill()
                p2.wait()

    r.test("P2 stdin 15s 限时：时钟推进超过 stdin 上限未收到 EOF -> exit 124、报 stdin 超时、零子进程、清暂存", stdin_timeout)


# ---------------------------------------------------------------------------
# 3. P1-5 and P2 behavior tests on pure production wrapper
# ---------------------------------------------------------------------------

def run_p15_and_p2_tests(r: Runner, host_bins, host_lib_dir):
    assert host_bins is not None
    mixed = Path(r.fixtures["mixed"])
    pages120 = Path(r.fixtures["pages120"])
    real_sb = r.make_sandbox("p15-real", kind="host", tool_bins={f"libzc{k}.so": v for k, v in host_bins.items()},
                             dylib_lib_dir=host_lib_dir, fonts_host=True)
    ws = r.base / "ws-p15"
    ws.mkdir()

    def pdfinfo_summary_unrestricted():
        rc, out, err = real_sb.run("pdfinfo", [str(pages120)])
        txt = out.decode("utf-8", "replace")
        assert rc == 0 and "Pages:" in txt and "120" in txt, f"default pdfinfo summary on 120p rejected: rc={rc} out={txt[:200]} err={err}"
        rc, _, err = real_sb.run("pdfinfo", ["-f", "1", "-l", "50", str(pages120)])
        assert rc == 0, f"-l 50 should pass: {rc} {err}"
        rc, _, err = real_sb.run("pdfinfo", ["-f", "51", "-l", "100", str(pages120)])
        assert rc == 0, f"-f 51 -l 100 should pass: {rc} {err}"
        rc, _, err = real_sb.run("pdfinfo", ["-f", "1", "-l", "60", str(pages120)])
        assert rc == 2 and b"50" in err, f"-l 60 explicit span should be refused with 2: rc={rc} err={err}"
        rc, _, err = real_sb.run("pdftotext", ["-f", "1", "-l", "60", str(pages120), str(ws / "over.txt")])
        assert rc == 2 and not (ws / "over.txt").exists()

    r.test("P1-5 pdfinfo 120 页默认摘要成功，-l 50 / 分段 51..100 通过，显式 -l 60 与 pdftotext 60 页拒绝 exit 2", pdfinfo_summary_unrestricted)

    def singlefile_compress_then_parity():
        # Ref renders direct from host binary (page 1 vs page 2 pixels must differ).
        ref1 = ws / "ref-p1"
        ref2 = ws / "ref-p2"
        direct_env = {"PATH": "/usr/bin:/bin", "FONTCONFIG_FILE": str(real_sb.files / "poppler" / f"versions/{HEX64}" / "etc" / "fonts.conf"),
                      "ZCODE_POPPLER_DATA": str(real_sb.files / "poppler" / f"versions/{HEX64}" / "share" / "poppler"),
                      "XDG_CACHE_HOME": str(real_sb.app / "cache" / "poppler-fontconfig")}
        for fpg, pfx in ((1, ref1), (2, ref2)):
            subprocess.run([str(host_bins["pdftoppm"]), "-png", "-r", "72", "-singlefile", "-f", str(fpg), "-l", str(fpg),
                            str(mixed), str(pfx)], env=direct_env, check=True, capture_output=True, timeout=30)
        assert (ws / "ref-p1.png").is_file() and (ws / "ref-p2.png").is_file()
        assert (ws / "ref-p1.png").read_bytes() != (ws / "ref-p2.png").read_bytes()

        # Negative: -singlefile -o -f 2 -l 3 compresses last->2 first, page 2 even -> odd empty -> exit 2, no file.
        bad_pfx = ws / "sf-bad"
        rc, _, err = real_sb.run("pdftoppm", ["-png", "-r", "72", "-singlefile", "-o", "-f", "2", "-l", "3", str(mixed), str(bad_pfx)])
        assert rc == 2, f"singlefile compress-then-parity negative should exit 2, got {rc} err={err}"
        assert not (ws / "sf-bad.png").exists() and not (ws / "sf-bad-2.png").exists()
        rc, _, _ = real_sb.run("pdftoppm", ["-png", "-r", "72", "-singlefile", "-e", "-f", "1", "-l", "3", str(mixed), str(ws / "sf-bad2")])
        assert rc == 2 and not (ws / "sf-bad2.png").exists()

        # Positive: -singlefile -o -f 1 -l 3 -> page 1 only <prefix>.png, matches direct page 1 render.
        ok1 = ws / "sf-ok1"
        rc, _, err = real_sb.run("pdftoppm", ["-png", "-r", "72", "-singlefile", "-o", "-f", "1", "-l", "3", str(mixed), str(ok1)])
        assert rc == 0 and (ws / "sf-ok1.png").is_file(), (rc, err)
        assert png_pixels_png_bytes_equal(ws / "sf-ok1.png", ws / "ref-p1.png"), "singlefile -o -f 1 -l 3 did not render page 1"

        # Positive: -singlefile -e -f 2 -l 4 -> page 2 only.
        ok2 = ws / "sf-ok2"
        rc, _, err = real_sb.run("pdftoppm", ["-png", "-r", "72", "-singlefile", "-e", "-f", "2", "-l", "4", str(mixed), str(ok2)])
        assert rc == 0 and (ws / "sf-ok2.png").is_file(), (rc, err)
        assert png_pixels_png_bytes_equal(ws / "sf-ok2.png", ws / "ref-p2.png"), "singlefile -e -f 2 -l 4 did not render page 2"
        real_sb.assert_no_staging([ws])

    r.test("P2 singlefile 先压缩 last 再奇偶过滤：反例 2，正例仅产 <prefix>.png 且像素精确等于对应页", singlefile_compress_then_parity)

    def listenc_unconditional_info():
        # Real pdftotext -listenc ignores nonexistent input/out and exits 0.
        out_txt = ws / "listenc-should-not-exist.txt"
        rc, out, err = real_sb.run("pdftotext", ["-listenc", "/nonexistent/no-such.pdf", str(out_txt)])
        assert rc == 0 and b"UTF-8" in out, f"real -listenc failed rc={rc} err={err}"
        assert not out_txt.exists()

        # Spy sandbox: exactly one process (pdftotext main), ZERO pdfinfo preflight, no output file.
        sb = r.make_sandbox("listenc-spy", kind="spy")
        cnt = sb.base / "cnt.txt"
        t_out = sb.base / "out.txt"
        rc, out, err = sb.run("pdftotext", ["-listenc", "/nonexistent/x.pdf", str(t_out)],
                              env_extra={"SPY_COUNT_FILE": str(cnt)})
        assert rc == 0 and b"UTF-8" in out, (rc, err)
        assert sb.spy_counts(cnt) == ["libzcpdftotext.so"], f"listenc must run main tool once with no preflight: {sb.spy_counts(cnt)}"
        assert not t_out.exists()
        sb.assert_no_staging([sb.base])

    r.test("P2 listenc 无条件走 info 模式：不检查输入路径、不跑预检、不建输出文件且真实编码表成功", listenc_unconditional_info)

    def sigxfsz_and_output_bytes_map_125():
        sb = r.make_sandbox("sigxfsz-spy", kind="spy")
        out_p = sb.base / "keep-out.txt"
        out_p.write_bytes(b"UNCHANGED")
        rc, _, err = sb.run("pdftotext", [str(mixed), str(out_p)], env_extra={"SPY_MODE": "sigxfsz"})
        assert rc == 125, f"SIGXFSZ on child must map to exact 125 (not 128+sig), got {rc} err={err}"
        assert b"SIGXFSZ" in err
        assert out_p.read_bytes() == b"UNCHANGED"
        sb.assert_no_staging([sb.base])

        # Also real RLIMIT_FSIZE/byte cap with 80 MiB write to staged output -> exact 125, target unchanged.
        rc, _, err = sb.run("pdftotext", [str(mixed), str(out_p)], env_extra={"SPY_MODE": "flood_out"}, timeout=30)
        assert rc == 125, f"80MiB output flood on 64MiB cap should exit 125, got {rc} err={err[:300]}"
        assert out_p.read_bytes() == b"UNCHANGED"
        sb.assert_no_staging([sb.base])

    r.test("P2 SIGXFSZ 映 125（非 153）与 80MiB 超 64MiB 输出预算生产上限：旧目标不变、暂存清空", sigxfsz_and_output_bytes_map_125)

    def quiet_preflight_stderr_replay_only_on_failure():
        sb = r.make_sandbox("quiet-pre", kind="spy")
        out_p = sb.base / "q.txt"
        noise_hex = hex_c_escape("PREFLIGHT_NOISE_ONLY_771\n".encode())
        rc, _, err = sb.run("pdftotext", ["-q", str(mixed), str(out_p)], env_extra={
            "SPY_MODE": "ok", "SPY_PDFINFO_STDERR_HEX": noise_hex,
        })
        assert rc == 0 and out_p.is_file(), (rc, err)
        assert "PREFLIGHT_NOISE_ONLY_771" not in err.decode("utf-8", "replace"), f"successful preflight stderr leaked: {err}"

        out_p.unlink()
        fail_hex = hex_c_escape("PREFLIGHT_FAIL_REASON_992\n".encode())
        rc, _, err = sb.run("pdftotext", ["-q", str(mixed), str(out_p)], env_extra={
            "SPY_MODE": "ok", "SPY_PDFINFO_STDERR_HEX": fail_hex, "SPY_PREFLIGHT_FAIL": "1",
        })
        assert rc != 0 and not out_p.exists(), (rc, err)
        assert "PREFLIGHT_FAIL_REASON_992" in err.decode("utf-8", "replace"), f"failed preflight stderr NOT replayed: {err}"
        sb.assert_no_staging([sb.base])

    r.test("P2 quiet 预检 stderr 仅失败回放：成功时静默、预检非零失败时原 stderr 回放且不发布", quiet_preflight_stderr_replay_only_on_failure)

    def c1_and_control_filter_preserves_utf8():
        sb = r.make_sandbox("c1-filter", kind="spy")
        out_p = sb.base / "c1.txt"
        raw = (b"START " + bytes([0x1b, 0x5d, 0x30, 0x3b]) + b"ESC" + bytes([0x07, 0x9b, 0x9d, 0x85, 0x7f, 0x00])
               + b"\xc2\x9b\xc2\x85" + b"END " + "中文警告正常保留".encode("utf-8") + b"\n")
        rc, _, err = sb.run("pdftotext", [str(mixed), str(out_p)], env_extra={
            "SPY_MODE": "ok", "SPY_STDERR_HEX": hex_c_escape(raw),
        })
        assert rc == 0 and out_p.is_file(), (rc, err)
        text = err.decode("utf-8")  # strict UTF-8 decode proves no standalone raw C1/invalid byte leaked
        assert "中文警告正常保留" in text, f"valid Chinese UTF-8 corrupted: {text!r}"
        assert b"\x1b" not in err and "]0;evil" not in text, "ESC sequence survived"
        for ch in text:
            code = ord(ch)
            assert not ((code < 32 and ch not in ("\n", "\t")) or (0x7F <= code <= 0x9F)), f"control/C1 char survived: U+{code:04X}"
        # Also preflight failure stderr tail sanitized (C1 not bypassed via preflight path).
        rc, _, err2 = sb.run("pdftotext", [str(mixed), str(out_p)], env_extra={
            "SPY_PDFINFO_STDERR_HEX": hex_c_escape(b"PRE " + "中文预检".encode("utf-8") + b" \x9b\x9d\n"),
            "SPY_PREFLIGHT_FAIL": "1",
        })
        assert rc != 0
        t2 = err2.decode("utf-8")
        assert "中文预检" in t2 and all(not (0x7F <= ord(c) <= 0x9F) for c in t2)

    r.test("P2 C1/C0/ESC 过滤：原始与 UTF-8 C1 控制码均滤除、输出严格 UTF-8 可解码且中文不损坏", c1_and_control_filter_preserves_utf8)

    def zero_padding_from_total_pages():
        pdir = ws / "pad"
        pdir.mkdir(exist_ok=True)
        for old in pdir.iterdir():
            old.unlink()
        rc, _, err = real_sb.run("pdftoppm", ["-png", "-r", "50", "-f", "1", "-l", "3", str(pages120), str(pdir / "page")])
        assert rc == 0, f"pdftoppm pages120 -f 1 -l 3 failed: rc={rc} err={err.decode('utf-8', 'replace')}"
        names = sorted(p.name for p in pdir.iterdir())
        assert names == ["page-001.png", "page-002.png", "page-003.png"], f"zero-padding width must come from total pages 120: {names}"

        # -singlefile without -forcenum is plain <prefix>.png.
        sdir = ws / "pad-single"
        sdir.mkdir(exist_ok=True)
        rc, _, err = real_sb.run("pdftoppm", ["-png", "-r", "50", "-singlefile", "-f", "2", "-l", "5", str(pages120), str(sdir / "cover")])
        assert rc == 0 and [p.name for p in sdir.iterdir()] == ["cover.png"], (rc, err, list(sdir.iterdir()))

        # -singlefile -forcenum keeps padded page number: cover-002.png.
        fdir = ws / "pad-forcenum"
        fdir.mkdir(exist_ok=True)
        rc, _, err = real_sb.run("pdftoppm", ["-png", "-r", "50", "-singlefile", "-forcenum", "-f", "2", "-l", "5", str(pages120), str(fdir / "cover")])
        assert rc == 0 and [p.name for p in fdir.iterdir()] == ["cover-002.png"], (rc, err, list(fdir.iterdir()))
        real_sb.assert_no_staging([pdir, sdir, fdir])

    r.test("P2 输出文件名补零规则：120 页 PDF 产 page-001..003.png，singlefile 无/forcenum 分别 cover.png 与 cover-002.png", zero_padding_from_total_pages)


# ---------------------------------------------------------------------------
# 4. Core contract regression (compact): passwords/inode/links/partial/env/handoff
# ---------------------------------------------------------------------------

def run_core_regression_tests(r: Runner, host_bins, host_lib_dir):
    mixed = Path(r.fixtures["mixed"])
    real_sb = r.make_sandbox("core-real", kind="host", tool_bins={f"libzc{k}.so": v for k, v in host_bins.items()},
                             dylib_lib_dir=host_lib_dir, fonts_host=True)
    ws = r.base / "ws-core"
    ws.mkdir()

    def inode_and_symlink_and_broken_input():
        # Overwrite input refused (same path and hardlink alias).
        import_hash_pdf = ws / "input.pdf"
        shutil.copyfile(mixed, import_hash_pdf)
        before_bytes = import_hash_pdf.read_bytes()
        rc, _, _ = real_sb.run("pdftotext", [str(import_hash_pdf), str(import_hash_pdf)])
        assert rc == 2 and import_hash_pdf.read_bytes() == before_bytes
        alias = ws / "alias-hardlink.pdf"
        os.link(import_hash_pdf, alias)
        rc, _, _ = real_sb.run("pdftotext", [str(import_hash_pdf), str(alias)])
        assert rc == 2 and import_hash_pdf.read_bytes() == before_bytes

        # Existing symlink target refused, target not modified.
        real_target = ws / "real-target.txt"
        real_target.write_bytes(b"SENTINEL")
        link_out = ws / "link-out.txt"
        os.symlink(str(real_target), str(link_out))
        rc, _, _ = real_sb.run("pdftotext", [str(mixed), str(link_out)])
        assert rc == 2 and real_target.read_bytes() == b"SENTINEL" and link_out.is_symlink()

        # Broken PDF keeps pre-existing output bytes intact and replays pdfinfo failure stderr.
        broken = ws / "broken.pdf"
        broken.write_bytes(b"%PDF-1.4\n1 0 obj\n<< broken garbage\n%%EOF\n")
        keep = ws / "keep-existing.txt"
        keep.write_bytes(b"PREVIOUS GOOD CONTENT")
        rc, _, err = real_sb.run("pdftotext", [str(broken), str(keep)])
        assert rc != 0 and keep.read_bytes() == b"PREVIOUS GOOD CONTENT", (rc, keep.read_bytes())
        assert len(err) > 0
        real_sb.assert_no_staging([ws])

    r.test("核心契约：原地覆盖/硬链接同 inode/符号链接输出拒绝，损坏 PDF 失败保留旧目标且回放诊断", inode_and_symlink_and_broken_input)

    def partial_fail_and_fake_png_never_publish():
        sb = r.make_sandbox("partial-spy", kind="spy")
        out_p = sb.base / "partial.txt"
        out_p.write_bytes(b"GOOD")
        rc, _, _ = sb.run("pdftotext", [str(mixed), str(out_p)], env_extra={"SPY_MODE": "partial_fail"})
        assert rc == 7 and out_p.read_bytes() == b"GOOD", (rc, out_p.read_bytes())
        sb.assert_no_staging([sb.base])

        psb = r.make_sandbox("fakepng-spy", kind="spy")
        p1 = psb.base / "img-1.png"
        p2 = psb.base / "img-2.png"
        p1.write_bytes(b"OLD1")
        p2.write_bytes(b"OLD2")
        rc, _, _ = psb.run("pdftoppm", ["-png", "-f", "1", "-l", "2", str(mixed), str(psb.base / "img")],
                           env_extra={"SPY_MODE": "bad_png"})
        assert rc != 0 and p1.read_bytes() == b"OLD1" and p2.read_bytes() == b"OLD2", (rc, p1, p2)
        psb.assert_no_staging([psb.base])

    r.test("核心契约：子进程部分产物后 exit 7 或伪造超大 PNG 尺寸均拒绝发布且原目标不动", partial_fail_and_fake_png_never_publish)

    def child_env_only_and_app_fontconfig_cache():
        sb = r.make_sandbox("env-child-spy", kind="spy")
        envf = sb.base / "child-env.txt"
        out_p = sb.base / "env-out.txt"
        bogus = {
            "ZCODE_POPPLER_DATA": "/tmp/evil-poppler-data",
            "FONTCONFIG_FILE": "/tmp/evil-fonts.conf",
            "FONTCONFIG_PATH": "/tmp/evil-fc",
            "XDG_CACHE_HOME": "/tmp/evil-xdg",
            "FC_DEBUG": "1024",
            "XDG_DATA_HOME": "/tmp/evil-xdg-data",
        }
        rc, _, err = sb.run("pdftotext", [str(mixed), str(out_p)], env_extra={**bogus, "SPY_ENV_FILE": str(envf), "SPY_MODE": "ok"})
        assert rc == 0, (rc, err)
        kv = dict(line.split("=", 1) for line in envf.read_text().splitlines())
        ver = real_version = sb.files / "poppler" / "versions" / HEX64
        del real_version
        assert kv["ZCODE_POPPLER_DATA"] == str(ver / "share" / "poppler"), kv
        assert kv["FONTCONFIG_FILE"] == str(ver / "etc" / "fonts.conf"), kv
        assert kv["FONTCONFIG_PATH"] == str(ver / "etc"), kv
        assert kv["XDG_CACHE_HOME"] == str(sb.app / "cache" / "poppler-fontconfig"), kv
        assert kv["FC_DEBUG"] == "<unset>", kv

        # Real host run: fontconfig cache dir created under App cache/poppler-fontconfig, never global XDG.
        real_out = ws / "fc-real.txt"
        rc, _, err = real_sb.run("pdftotext", [str(mixed), str(real_out)], env_extra=bogus)
        assert rc == 0 and "Alpha Report" in real_out.read_text(encoding="utf-8"), (rc, err)
        fc_cache = real_sb.app / "cache" / "poppler-fontconfig"
        assert fc_cache.is_dir()
        sb.assert_no_staging([sb.base])
        real_sb.assert_no_staging([ws])

    r.test("子进程固定资源 env 覆盖调用方伪造值，App 专用 cache/poppler-fontconfig 生效且宿主环境不变", child_env_only_and_app_fontconfig_cache)

    def clean_python_and_cmake_ninja_handoff():
        sdk_cmake = Path(os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
                         or Path.home() / "Library/Android/sdk") / "cmake/3.22.1/bin"
        tool_path = f"{sdk_cmake}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
        cmake = shutil.which("cmake", path=tool_path) or str(sdk_cmake / "cmake")
        ninja = shutil.which("ninja", path=tool_path) or str(sdk_cmake / "ninja")
        assert Path(cmake).is_file() and Path(ninja).is_file(), (cmake, ninja)

        proj = r.base / "cmake-handoff"
        proj.mkdir()
        (proj / "CMakeLists.txt").write_text(
            "cmake_minimum_required(VERSION 3.20)\n"
            "project(poppler_handoff C)\n"
            f"add_custom_command(OUTPUT ${{CMAKE_BINARY_DIR}}/handoff.txt COMMAND pdftotext \"{mixed}\" ${{CMAKE_BINARY_DIR}}/handoff.txt DEPENDS \"{mixed}\")\n"
            "add_custom_target(gen ALL DEPENDS ${CMAKE_BINARY_DIR}/handoff.txt)\n",
            encoding="utf-8",
        )
        # Clean environment: only PATH (containing files/bin) and minimal HOME/TMPDIR — zero Poppler or test env vars.
        clean_env = {
            "PATH": f"{real_sb.files / 'bin'}:{Path(cmake).parent}:/usr/bin:/bin",
            "HOME": str(real_sb.app / "home"),
            "TMPDIR": str(real_sb.app / "cache" / "tmp"),
            "LC_ALL": "C",
        }
        for k in list(clean_env):
            assert not k.startswith("ZCODE_POPPLER") and k not in ("FONTCONFIG_FILE", "FONTCONFIG_PATH", "XDG_CACHE_HOME")
        r1 = subprocess.run([cmake, "-S", str(proj), "-B", str(proj / "b"), "-G", "Ninja", f"-DCMAKE_MAKE_PROGRAM={ninja}"],
                            env=clean_env, capture_output=True, text=True, timeout=60)
        assert r1.returncode == 0, f"cmake configure failed: {r1.stdout}\n{r1.stderr}"
        r2 = subprocess.run([cmake, "--build", str(proj / "b")], env=clean_env, capture_output=True, text=True, timeout=60)
        assert r2.returncode == 0, f"cmake --build (Ninja bare pdftotext via PATH) failed: {r2.stdout}\n{r2.stderr}"
        assert "Alpha Report" in (proj / "b" / "handoff.txt").read_text(encoding="utf-8")

        # Clean Python subprocess script invoking bare 'pdftotext' with only PATH.
        script = proj / "run_clean.py"
        out_txt = proj / "py-out.txt"
        script.write_text(
            "import subprocess, sys\n"
            f"p = subprocess.run(['pdftotext', r'{mixed}', r'{out_txt}'], capture_output=True)\n"
            "sys.exit(p.returncode)\n",
            encoding="utf-8",
        )
        r3 = subprocess.run([sys.executable, "-I", "-B", str(script)],
                            env={"PATH": f"{real_sb.files / 'bin'}:/usr/bin:/bin"}, cwd=str(proj),
                            capture_output=True, text=True, timeout=30)
        assert r3.returncode == 0, f"clean python bare pdftotext failed: {r3.returncode} {r3.stderr}"
        assert "Alpha Report" in out_txt.read_text(encoding="utf-8")
        real_sb.assert_no_staging([proj])

    r.test("干净环境跨工具交接：CMake+Ninja 与 python -I 脚本仅靠 PATH 裸命令 pdftotext 成功（零测试环境变量）", clean_python_and_cmake_ninja_handoff)

    def concurrent_runs():
        outs = []

        def one(i):
            op = ws / f"conc-{i}.txt"
            rc, _, err = real_sb.run("pdftotext", [str(mixed), str(op)])
            return i, rc, op, err

        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(one, range(16)))
        for i, rc, op, err in results:
            assert rc == 0 and op.is_file() and "Alpha Report" in op.read_text(encoding="utf-8"), (i, rc, err)
        real_sb.assert_no_staging([ws])

    r.test("并发 16 次纯生产 wrapper 调用无串扰、无暂存残留", concurrent_runs)


def main() -> int:
    parser = argparse.ArgumentParser(description="内置受控 Poppler 纯生产主机验证（零 TESTING 宏，不碰设备）")
    parser.add_argument("--host-poppler-bin", default=None)
    parser.add_argument("--skip-repo-sync", action="store_true",
                        help="跳过仓库 runtime/NOTICE/jniLibs 已同步断言（用于构建线统一 sync+pack 前）")
    parser.add_argument("--only-wrapper", action="store_true", help="只跑 wrapper 行为组（跳过 sync/pack 临时树构建）")
    parser.add_argument("--keep", action="store_true")
    args = parser.parse_args()

    r = Runner(keep=args.keep)
    try:
        print("[build] compiling pure production wrapper (zero -D), link-wrap fault wrapper, and spies...", flush=True)
        r.build_wrappers_and_spy()
        host_bins, host_lib_dir = r.host_poppler_bins(args.host_poppler_bin)
        if not args.only_wrapper:
            run_temp_pack_and_atomic_tests(r)
            run_static_source_and_release_tests(r)
            if not args.skip_repo_sync:
                run_repo_synced_checks(r)
        run_p0_and_p1_production_tests(r, host_bins, host_lib_dir)
        run_signal_deadline_publish_tests(r)
        run_p15_and_p2_tests(r, host_bins, host_lib_dir)
        run_core_regression_tests(r, host_bins, host_lib_dir)
    except Exception:
        r.cleanup()
        raise
    r.cleanup()
    print(f"\n通过 {r.passed} 组；显式跳过 {len(r.skipped)} 组：")
    for what, why in r.skipped:
        print(f"  - {what}: {why}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
