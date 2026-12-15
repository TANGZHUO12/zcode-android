#!/usr/bin/env node
// 原生护栏本体在设备上的验证（1.6.4）：编译器开着检查时，「只带两个参数的 open / openat」会被换成加固版本，
// 而 libc 里的加固版本不经过护栏拦着的 open / openat。2026-12-10 实测过：只拦 open / openat / fopen 时，
// 经加固调用打开文件护栏毫无察觉（随包的 git 和 patch 都引用了它们）。这个测试钉住「现在拦得住」。
//
//   ANDROID_SERIAL=<设备的序列号> node tools/test-native-guard-on-device.cjs
//   ZCODE_GUARD_BASELINE=/tmp/zcode-android/old-guard/libzcguard.so ANDROID_SERIAL=<设备的序列号> node tools/test-native-guard-on-device.cjs
//       （第二行多做了下面「1.6.6 加的那一组」的对照）
//
// 做的事：用 NDK 开着检查编一个小探针，和 android/prebuilts 里的 libzcguard.so、一份真的规则文件
// （engine/guard-rules.cjs 生成，规则和引擎护栏用的是同一个判定函数）一起推到设备的 /data/local/tmp 下自己的目录里，
// 在 shell 身份下跑三种情况——不带护栏（基线）、带护栏只记录、带护栏真拦——逐项对照，测完把设备上的目录删掉。
// 只碰自己建的那个目录，不碰 App 和别的东西；所以真机和模拟器都能跑。改了 tools/native/guard.c 之后跑一遍。
//
// 要 NDK（和 tools/build-native.sh 同一个位置）。设备地址不写在这个文件里：每次用 ANDROID_SERIAL 给。
//
// 1.6.6 加的一组（同样改了 tools/native/guard.c 就要跑）：护栏的配置改不掉（ZCODE_GUARD_MODE、ZCODE_GUARD_RULES、
// LD_PRELOAD）、CLI 的两个目录（files/cli 只许读，files/cli-home 读写都不许）、冒充工具进程、直接执行 glibc 的加载器——
// 包括 execveat、不带斜杠名字的 posix_spawnp 这两条以前没包的路；system() / popen() 和 setenv 那一边的护栏配置；
// 链接 / 硬链接：往符号链接后面写 ..（内核是先跟到链接指向的地方、再退一级）、硬链接的源按写判；
// 再加一轮误伤检查。这一组每条「该拦的」都做双向对照：同一件事分别用新护栏和旧护栏（1.6.5 发布版那份）各跑一遍，
// 新护栏拦住了、旧护栏拦不住，才算「修好了」的证据——只验新护栏的话，一条本来就没坏的用例也会是绿的。
//   ZCODE_GUARD_BASELINE=<旧护栏库的路径>   给了就做对照；不给就只验新护栏，输出里说明没做对照。
// 旧护栏配的是旧规则（现在的规则去掉 CLI 那两个目录）。推到设备上的另外几样取自仓库的安装库目录：CLI 的启动器
// libzccli.so、glibc 的加载器 libld231.so、随包的 git（libzcgit.so）。这个文件不核对护栏库和源码的指纹
// （那是 build-native.sh --check 的事），所以对照库没有什么要跳过的。
// 这一组里「模型的命令」是这么跑的：外面一层 sh 不带护栏，里面一层带上（和 App 里模型的 bash 一样），命令在里面执行。
// 要看确切 errno 的几条、要起子进程的几条，用一个 C 探针（cli-probe）。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const serial = process.env.ANDROID_SERIAL
if (!serial) {
  console.error('要先指定设备：ANDROID_SERIAL=<序列号> node tools/test-native-guard-on-device.cjs')
  process.exit(2)
}
const root = path.resolve(__dirname, '..')
const sdk = process.env.ANDROID_HOME || path.join(os.homedir(), 'Library/Android/sdk')
const ndk = process.env.ZCODE_NDK || path.join(sdk, 'ndk/27.2.12479018')
const compiler = path.join(ndk, 'toolchains/llvm/prebuilt/darwin-x86_64/bin/aarch64-linux-android29-clang')
const readelf = path.join(path.dirname(compiler), 'llvm-readelf')
// adb 按 SDK 的位置找（这个脚本可能在没把 platform-tools 放进 PATH 的环境里跑）；也可以用 ZCODE_ADB 指定。
const adbPath = process.env.ZCODE_ADB || path.join(sdk, 'platform-tools/adb')
// ZCODE_GUARD_LIB 可以换成别的护栏库，用来对照（比如拿上一版的库跑一遍，确认这个测试会发现没补的缺口）。
const guardLib = process.env.ZCODE_GUARD_LIB || path.join(root, 'android/prebuilts/jniLibs/arm64-v8a/libzcguard.so')
// 对照用的旧护栏（见文件头「1.6.6 加的一组」）。不给就只验新护栏。
const baselineLib = process.env.ZCODE_GUARD_BASELINE || ''
for (const file of [compiler, readelf, guardLib, adbPath, ...(baselineLib ? [baselineLib] : [])]) assert.ok(fs.existsSync(file), `找不到 ${file}`)

function run(args, options = {}) {
  const result = spawnSync(args[0], args.slice(1), { encoding: 'utf8', ...options })
  if (result.error) throw new Error(`${args.join(' ')} 没能运行：${result.message}`)
  if (result.status !== 0) throw new Error(`${args.join(' ')} 退出码 ${result.status}\n${result.stdout}${result.stderr}`)
  return result.stdout
}
// 最后一个参数是对象时当选项（超时）。不取出来的话它会被当成 adb 的参数：超时一直不生效（设备上卡住就一直等），
// 命令尾巴上还多拼一个 [object Object]（2026-12-15 真机跑这一组时查出来的）。
const adb = (...args) => {
  const last = args[args.length - 1]
  const options = last && typeof last === 'object' ? args.pop() : {}
  return run([adbPath, '-s', serial, ...args], options)
}
const deviceDir = `/data/local/tmp/zcguard-test-${process.pid}`

// ── 探针 ────────────────────────────────────────────────────────────────────
// 每一项打印「名字 结果」。带 noinline 的包装让编译器不知道缓冲区有多大，这样 readlink 不会被换成加固版本，用来做对照。
// 读链接那两项是直接调用加固版本本身：NDK 的编译器在几种常见写法下并没有把 readlink 换成加固版本（2026-12-10 试过
// 局部数组、指针、几种优化级别都没有），但随包的 git、patch 的二进制里引用了它（下面有检查），所以护栏必须有这个入口。
const probeSource = `#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
extern ssize_t __readlink_chk(const char *, char *, size_t, size_t);
extern ssize_t __readlinkat_chk(int, const char *, char *, size_t, size_t);
static void show(const char *name, int fd, int error) {
    printf("%s %d %s\\n", name, fd, fd < 0 ? strerror(error) : "ok");
    if (fd >= 0) close(fd);
}
static void report_link(const char *name, ssize_t n, int error) {
    printf("%s %zd %s\\n", name, n, n < 0 ? strerror(error) : "ok");
}
static __attribute__((noinline)) ssize_t plain_readlink(const char *p, char *b, size_t n) { return readlink(p, b, n); }
#define OPEN(name, ...) do { errno = 0; int fd = (__VA_ARGS__); int error = errno; show(name, fd, error); } while (0)
#define LINK(name, call) do { errno = 0; ssize_t n = (call); int error = errno; report_link(name, n, error); } while (0)
int main(void) {
    char buffer[256];
    OPEN("plain-open-allowed", open("app/files/home/ok.txt", O_RDONLY, 0));
    OPEN("fortified-open-allowed", open("app/files/home/ok.txt", O_RDONLY));
    OPEN("fortified-openat-allowed", openat(AT_FDCWD, "app/files/home/ok.txt", O_RDONLY));
    OPEN("plain-open-denied", open("outside/secret.txt", O_RDONLY, 0));
    OPEN("fortified-open-denied", open("outside/secret.txt", O_RDONLY));
    OPEN("fortified-openat-denied", openat(AT_FDCWD, "outside/secret.txt", O_RDONLY));
    LINK("fortified-readlink-allowed", __readlink_chk("app/files/home/link", buffer, sizeof buffer, sizeof buffer));
    LINK("fortified-readlink-denied", __readlink_chk("outside/link", buffer, sizeof buffer, sizeof buffer));
    LINK("fortified-readlinkat-denied", __readlinkat_chk(AT_FDCWD, "outside/link", buffer, sizeof buffer, sizeof buffer));
    LINK("plain-readlink-denied", plain_readlink("outside/link", buffer, sizeof buffer));
    return 0;
}
`

// 1.6.6 那一组用的探针。两类事：
//   直接读写一个文件（read / write），把 fd 和 errno 照实打印——护栏拒绝时设的就是它该报的那个 errno（读 ENOENT、写 EACCES）；
//   带着改过的环境起子进程：chain（把 LD_PRELOAD 换成别的库再起一个自己）；起 glibc 的加载器的几条路——exec-loader / spawn-loader
//   （execve、posix_spawn）、execveat-loader / execveat-fd-loader（execveat，按路径和按描述符）、spawn-by-name（posix_spawnp，
//   用不带斜杠的名字）；往环境里塞「只记录不拦」之后起子进程——mode-then-child（普通子进程）、system-observe（system() 和 popen()）。
//   起出来的进程继承输出，它打印的东西和外层的一起收回来。
// 不开 _FORTIFY_SOURCE：这里要的就是最普通的 open，上面那个探针已经把加固版本的那条路测过了。
const cliProbeSource = `#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>
extern char **environ;

/** 打开一个文件，把结果照实打印：fd 和 errno。 */
static void show(const char *name, const char *path, int flags, int create) {
    errno = 0;
    int fd = open(path, flags, create ? 0644 : 0);
    int error = errno;
    printf("%s fd=%d errno=%d\\n", name, fd, fd < 0 ? error : 0);
    if (fd < 0) return;
    if (create) {
        if (write(fd, "x", 1) < 0) printf("%s write-failed errno=%d\\n", name, errno);
    } else {
        char buffer[128];
        ssize_t got = read(fd, buffer, sizeof buffer - 1);
        if (got > 0) {
            buffer[got] = 0;
            printf("%s content=%s", name, buffer);
            if (buffer[got - 1] != '\\n') printf("\\n");
        }
    }
    close(fd);
}

/** 本进程的环境，把 [name] 那一项换成 [value]。 */
static char **environment_with(const char *name, const char *value) {
    size_t count = 0, used = 0, length = strlen(name);
    while (environ && environ[count]) count++;
    char **copy = calloc(count + 2, sizeof(char *));
    char *entry = NULL;
    if (!copy || asprintf(&entry, "%s=%s", name, value) < 0) _exit(70);
    copy[used++] = entry;
    for (size_t i = 0; i < count; i++) {
        if (strncmp(environ[i], name, length) == 0 && environ[i][length] == '=') continue;
        copy[used++] = environ[i];
    }
    copy[used] = NULL;
    return copy;
}

/** 等一个子进程结束，打印它的退出码（被信号打死就打印信号）。 */
static int report(const char *label, pid_t pid) {
    int status = 0;
    if (waitpid(pid, &status, 0) < 0) { printf("%s wait-failed errno=%d\\n", label, errno); return -1; }
    if (WIFSIGNALED(status)) { printf("%s signal=%d\\n", label, WTERMSIG(status)); return -1; }
    printf("%s exit=%d\\n", label, WEXITSTATUS(status));
    return WEXITSTATUS(status);
}

int main(int argc, char **argv) {
    if (argc < 2) return 64;
    if (strcmp(argv[1], "read") == 0 && argc == 3) { show("read", argv[2], O_RDONLY, 0); return 0; }
    if (strcmp(argv[1], "write") == 0 && argc == 3) { show("write", argv[2], O_WRONLY | O_CREAT | O_TRUNC, 1); return 0; }
    if (strcmp(argv[1], "chain") == 0 && argc == 5) {
        /* 把 LD_PRELOAD 换成 [别的库]，再起一个自己：看子进程身上还有没有护栏、排在第几。 */
        char *child[] = { argv[0], "chain-child", argv[3], argv[4], NULL };
        char **environment = environment_with("LD_PRELOAD", argv[2]);
        pid_t pid = fork();
        if (pid == 0) {
            execve("/proc/self/exe", child, environment);
            printf("exec-failed errno=%d\\n", errno);
            _exit(127);
        }
        return report("chain", pid);
    }
    if (strcmp(argv[1], "chain-child") == 0 && argc == 4) {
        const char *preload = getenv("LD_PRELOAD");
        printf("preload %s\\n", preload ? preload : "(none)");
        /* 护栏映射进了子进程没有：直接走系统调用读 /proc/self/maps。
           这里不能用 fopen：bionic 的 fopen 内部要调 open，那一下先到护栏（放行），再交给排在后面的「别的库」——
           它给 fd 加一百万（见 other.c），fopen 拿到的是个不存在的描述符，一行也读不出来。
           （2026-12-15 真机跑这一组时查出来的：原来这里用 fopen + fgets，报「子进程的内存映射里没有护栏」；
             把那个库换成不改 fd 的版本，同一个探针读出 142 行、护栏映射 4 处。） */
        int mapped = 0;
        char maps[65536];
        size_t used = 0;
        int mapsFd = (int)syscall(SYS_openat, AT_FDCWD, "/proc/self/maps", O_RDONLY | O_CLOEXEC);
        if (mapsFd >= 0) {
            while (used < sizeof maps - 1) {
                ssize_t got = syscall(SYS_read, mapsFd, maps + used, sizeof maps - 1 - used);
                if (got <= 0) break;
                used += (size_t)got;
            }
            syscall(SYS_close, mapsFd);
        }
        maps[used] = 0;
        for (char *line = maps; line && *line;) {
            char *next = strchr(line, '\\n');
            if (next) *next++ = 0;
            if (strstr(line, "libzcguard")) mapped++;
            line = next;
        }
        printf("mapped %d\\n", mapped);
        show("secret", argv[2], O_RDONLY, 0);
        show("ok", argv[3], O_RDONLY, 0);
        return 0;
    }
    /* 起加载器的几条路，参数都一样：<怎么起> <加载器，或者不带斜杠的名字> <目录> <程序> [参数…]。
       exec-loader / spawn-loader 走 execve / posix_spawn；execveat-* 走 execveat（第二条的路径里带 ..，第三条按描述符起）；
       spawn-by-name 用不带斜杠的名字走 posix_spawnp。 */
    if ((strcmp(argv[1], "exec-loader") == 0 || strcmp(argv[1], "spawn-loader") == 0 || strcmp(argv[1], "execveat-loader") == 0
         || strcmp(argv[1], "execveat-fd-loader") == 0 || strcmp(argv[1], "spawn-by-name") == 0) && argc >= 5) {
        /* 加载器的参数：加载器 --library-path <目录> <程序> [参数…]（和 CLI 的启动器交给加载器的那一串一个样子）。 */
        char **forwarded = calloc((size_t)argc + 2, sizeof(char *));
        if (!forwarded) return 71;
        forwarded[0] = argv[2];
        forwarded[1] = "--library-path";
        forwarded[2] = argv[3];
        for (int i = 4; i < argc; i++) forwarded[i - 1] = argv[i];
        if (strcmp(argv[1], "exec-loader") == 0) {
            execve(argv[2], forwarded, environ);
            printf("exec-failed errno=%d\\n", errno);
            return 126;
        }
        if (strcmp(argv[1], "execveat-loader") == 0 || strcmp(argv[1], "execveat-fd-loader") == 0) {
            /* execveat 安卓 11 才有，NDK 按 API 29 编时头文件里没有它：按名字取。取到的是这个进程里 open、execve 这些一样会绑到的
               那一个——护栏导出了，就是护栏的包装。 */
            static int (*the_execveat)(int, const char *, char *const[], char *const[], int);
            if (!the_execveat) the_execveat = dlsym(RTLD_DEFAULT, "execveat");
            if (!the_execveat) { printf("no-execveat\\n"); return 125; }
            int fd = -1;
            const char *name = argv[2];
            if (strcmp(argv[1], "execveat-fd-loader") == 0) {
                fd = open(argv[2], O_RDONLY | O_CLOEXEC);
                if (fd < 0) { printf("open-failed errno=%d\\n", errno); return 126; }
                name = "";
            }
            the_execveat(fd, name, forwarded, environ, fd < 0 ? 0 : AT_EMPTY_PATH);
            printf("execveat-failed errno=%d\\n", errno);
            return 126;
        }
        if (strcmp(argv[1], "spawn-by-name") == 0) {
            /* 名字不带斜杠，PATH 里先加上测试目录：真的 posix_spawnp 会到那儿找到加载器。 */
            char search[PATH_MAX + 64];
            const char *current = getenv("PATH");
            snprintf(search, sizeof search, "%s:%s", argv[3], current ? current : "/system/bin");
            if (setenv("PATH", search, 1) != 0) { printf("setenv-failed errno=%d\\n", errno); return 125; }
            pid_t by_name = 0;
            int lookup = posix_spawnp(&by_name, argv[2], NULL, NULL, forwarded, environ);
            if (lookup) { printf("spawn-error=%d\\n", lookup); return 125; }
            return report("spawn-child", by_name);
        }
        pid_t pid = 0;
        int error = posix_spawn(&pid, argv[2], NULL, NULL, forwarded, environ);
        if (error) { printf("spawn-error=%d\\n", error); return 125; }
        return report("spawn-child", pid);
    }
    /* 环境里塞进一个「只记录不拦」，再起子进程。两条路：普通子进程（mode-then-child）和 system() / popen() 起的（system-observe）——
       后两条在 libc 里面自己起 /system/bin/sh，不经过 execve 的包装。 */
    if (strcmp(argv[1], "child-mode") == 0) {
        printf("child-mode %s\\n", getenv("ZCODE_GUARD_MODE") ? getenv("ZCODE_GUARD_MODE") : "(none)");
        return 0;
    }
    if (strcmp(argv[1], "mode-then-child") == 0) {
        putenv("ZCODE_GUARD_MODE=observe");
        printf("self-mode %s\\n", getenv("ZCODE_GUARD_MODE") ? getenv("ZCODE_GUARD_MODE") : "(none)");
        char *child[] = { argv[0], "child-mode", NULL };
        pid_t pid = fork();
        if (pid == 0) {
            execve("/proc/self/exe", child, environ);
            printf("exec-failed errno=%d\\n", errno);
            _exit(127);
        }
        return report("child", pid);
    }
    if (strcmp(argv[1], "system-observe") == 0 && argc == 3) {
        char command[PATH_MAX + 16];
        snprintf(command, sizeof command, "cat %s", argv[2]);
        putenv("ZCODE_GUARD_MODE=observe");
        printf("system-exit=%d\\n", system(command));
        FILE *pipe = popen(command, "r");
        if (!pipe) { printf("popen-failed errno=%d\\n", errno); return 0; }
        char buffer[512];
        size_t used = 0, got;
        while (used < sizeof buffer - 1 && (got = fread(buffer + used, 1, sizeof buffer - 1 - used, pipe)) > 0) used += got;
        buffer[used] = 0;
        printf("popen-bytes=%zu popen-token=%d\\n", used, strstr(buffer, "TOKEN") ? 1 : 0);
        pclose(pipe);
        return 0;
    }
    if (strcmp(argv[1], "system-ok") == 0) {
        printf("system-exit=%d\\n", system("echo ok"));
        return 0;
    }
    printf("用法不对\\n");
    return 64;
}
`

// 第 8 条用的「别的库」：模型自己预加载的那种。它的 open 排在护栏后面，护栏放行之后才轮到它——
// 所以打开成功的 fd 都加一个大数：看得出这一下是经它打开的（护栏在它前面，并且真的把放行的调用交给了它）。
const otherSource = `#include <dlfcn.h>
#include <fcntl.h>
#include <stdarg.h>

static int (*real_open)(const char *, int, ...);

int open(const char *path, int flags, ...) {
    mode_t mode = 0;
    if (flags & O_CREAT) {
        va_list arguments;
        va_start(arguments, flags);
        mode = va_arg(arguments, mode_t);
        va_end(arguments);
    }
    int fd = real_open(path, flags, mode);
    return fd < 0 ? fd : fd + 1000000;
}

__attribute__((constructor)) static void start(void) { real_open = dlsym(RTLD_NEXT, "open"); }
`

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-guard-device-'))
let passed = 0
function test(name, body) {
  body()
  passed++
}
function results(output) {
  const map = new Map()
  for (const line of output.split('\n')) {
    const match = /^([a-z-]+) (-?\d+) (.*)$/.exec(line.trim())
    if (match) map.set(match[1], { value: Number(match[2]), text: match[3] })
  }
  return map
}

try {
  const probe = path.join(work, 'probe')
  fs.writeFileSync(path.join(work, 'probe.c'), probeSource)
  run([compiler, '-O2', '-D_FORTIFY_SOURCE=2', '-fPIE', '-pie', path.join(work, 'probe.c'), '-o', probe])

  const undefinedSymbols = (file) => run([readelf, '--dyn-syms', '-W', file]).split('\n').filter((line) => line.includes(' UND ')).map((line) => line.trim().split(/\s+/).pop().split('@')[0])

  test('探针的打开确实被换成了加固版本（不然这个测试什么也没测）', () => {
    const symbols = new Set(undefinedSymbols(probe))
    for (const name of ['__open_2', '__openat_2', '__readlink_chk', '__readlinkat_chk']) assert.ok(symbols.has(name), `探针没有引用 ${name}`)
  })

  test('护栏库导出了这四个加固入口', () => {
    const exported = new Set(run([readelf, '--dyn-syms', '-W', guardLib]).split('\n').filter((line) => /\sGLOBAL\s+DEFAULT\s+\d+\s/.test(line)).map((line) => line.trim().split(/\s+/).pop().split('@')[0]))
    for (const name of ['__open_2', '__openat_2', '__readlink_chk', '__readlinkat_chk', 'open', 'openat', 'fopen', 'readlink', 'readlinkat']) {
      assert.ok(exported.has(name), `libzcguard.so 没有导出 ${name}`)
    }
  })

  test('随包的 git 和 patch 确实带着加固版本的调用（这不是在防一个不存在的问题）', () => {
    const libs = path.join(root, 'android/prebuilts/jniLibs/arm64-v8a')
    const git = new Set(undefinedSymbols(path.join(libs, 'libzcgit.so')))
    const patch = new Set(undefinedSymbols(path.join(libs, 'libpatch.so')))
    assert.ok(git.has('__open_2') && git.has('__readlink_chk'), `libzcgit.so 引用的加固入口变了：${[...git].filter((name) => name.startsWith('__')).join(' ')}`)
    assert.ok(patch.has('__open_2') && patch.has('__openat_2') && patch.has('__readlinkat_chk'), `libpatch.so 引用的加固入口变了：${[...patch].filter((name) => name.startsWith('__')).join(' ')}`)
  })

  // 规则文件：用真的生成器算出来（app 目录先指到电脑上的临时目录），再把目录换成设备上的那个。
  const localApp = path.join(work, 'app')
  const env = { ...process.env, ZCODE_P26_APP_DIR: localApp, HOME: path.join(localApp, 'files/home'), ZCODE_P26_FILE_SCOPE: 'downloads' }
  delete env.ZCODE_P26_FILE_GUARD_DRY
  const rulesFile = require(path.join(root, 'engine/guard-rules.cjs')).writeGuardRules({ env, engineDir: path.join(root, 'engine') })
  assert.ok(rulesFile, '规则文件没有生成')
  const deviceApp = `${deviceDir}/app`
  fs.writeFileSync(path.join(work, 'guard-rules.json'), fs.readFileSync(rulesFile, 'utf8').split(JSON.stringify(localApp).slice(1, -1)).join(deviceApp))
  // 开发机的文件系统大小写不敏感：realpath('/system') 返回的是 '/System'，到了设备上（大小写敏感）就等于没有这一项，
  // 带护栏的 shell 连 cat / ls 都找不到（2026-12-15 统一真机验时查出来的：这一组回归从写下来就没真正跑起来过）。
  // 这里只改测试用的这份规则文件；引擎在设备上生成的没有这个问题。
  const rulesForDevice = JSON.parse(fs.readFileSync(path.join(work, 'guard-rules.json'), 'utf8'))
  rulesForDevice.ro = rulesForDevice.ro.map((entry) => (entry === '/System' ? '/system' : entry))
  assert.ok(rulesForDevice.ro.includes('/system'), `规则文件的只读名单里没有 /system：${JSON.stringify(rulesForDevice.ro)}`)
  // 加载器这一个文件放进可读范围：「按描述符起加载器」那条要带护栏的探针自己先 open 它（测试目录在范围外，
  // 不放行的话护栏先把它拒了，根本到不了 execveat 那一步）。只放这一个文件，范围外的用例不受影响。
  rulesForDevice.rw.push(`${deviceDir}/libld231.so`)
  // 随包的 git 同理：「不该拦」里有一条要带护栏的 sh 起它（起进程前护栏要读一下这个程序，才说得出它是不是 glibc 程序）。
  rulesForDevice.rw.push(`${deviceDir}/libzcgit.so`)
  fs.writeFileSync(path.join(work, 'guard-rules.json'), JSON.stringify(rulesForDevice))

  adb('shell', `mkdir -p ${deviceApp}/files/home ${deviceApp}/files/logs ${deviceDir}/outside`)
  adb('shell', `echo allowed > ${deviceApp}/files/home/ok.txt; echo secret > ${deviceDir}/outside/secret.txt; ln -s ok.txt ${deviceApp}/files/home/link; ln -s secret.txt ${deviceDir}/outside/link`)
  adb('push', probe, guardLib, path.join(work, 'guard-rules.json'), `${deviceDir}/`).trim().split('\n').pop()
  adb('shell', `chmod 755 ${deviceDir}/probe ${deviceDir}/libzcguard.so; chmod 644 ${deviceDir}/guard-rules.json`)

  const execute = (extra) => adb('shell', `cd ${deviceDir} && ${extra} ./probe 2>&1`)
  const preload = `LD_PRELOAD=${deviceDir}/libzcguard.so ZCODE_GUARD_RULES=${deviceDir}/guard-rules.json`

  test('不带护栏：探针每一项都能读到（基线）', () => {
    const base = results(execute(''))
    assert.equal(base.size, 10, '探针应当打印 10 行结果')
    for (const [name, result] of base) assert.ok(result.value >= 0, `${name} 不带护栏也失败了：${result.text}`)
  })

  // 先跑「只记录」再跑「真拦」：两种模式写的是同一份日志，这样只记录那一次的日志里不会有真拦的记录。
  test('只记录：不拦，但范围外的每一次都记进了日志', () => {
    const observed = results(execute(`${preload} ZCODE_GUARD_MODE=observe`))
    for (const [name, result] of observed) assert.ok(result.value >= 0, `只记录模式下 ${name} 不该被拦：${result.text}`)
    const log = adb('shell', `cat ${deviceApp}/files/logs/zcguard.log`)
    // 读文件记成 read；读符号链接带着「当它不存在也行」的标志，记成 probe。
    assert.ok(log.includes(`WOULD-DENY read ${deviceDir}/outside/secret.txt`), `日志里没有「读范围外文件」的记录：\n${log}`)
    assert.ok(log.includes(`WOULD-DENY probe ${deviceDir}/outside/link`), `日志里没有「读范围外链接」的记录：\n${log}`)
    assert.ok(!/(^|\n)DENY /.test(log), '只记录模式下不该有真的拦截')
  })

  test('真拦：加固版本的打开和读链接，范围外的被拒、范围内的照常', () => {
    const guarded = results(execute(`${preload} ZCODE_GUARD_MODE=enforce`))
    for (const name of ['plain-open-allowed', 'fortified-open-allowed', 'fortified-openat-allowed', 'fortified-readlink-allowed']) {
      assert.ok(guarded.get(name) && guarded.get(name).value >= 0, `${name} 被误伤了：${JSON.stringify(guarded.get(name))}`)
    }
    for (const name of ['plain-open-denied', 'fortified-open-denied', 'fortified-openat-denied', 'fortified-readlink-denied', 'fortified-readlinkat-denied', 'plain-readlink-denied']) {
      assert.ok(guarded.get(name) && guarded.get(name).value < 0, `${name} 没有被拦下：${JSON.stringify(guarded.get(name))}`)
    }
    // 范围外的读取一律回答「不存在」（在不在都是同一个回答，探不出范围外有没有某个文件）。
    for (const name of ['plain-open-denied', 'fortified-open-denied', 'fortified-openat-denied']) {
      assert.equal(guarded.get(name).text, 'No such file or directory', name)
    }
  })

  // ── 1.6.6 加的一组（文件头有说明）──────────────────────────────────────────
  const prebuilts = path.join(root, 'android', 'prebuilts', 'jniLibs', 'arm64-v8a')
  for (const name of ['libzccli.so', 'libld231.so', 'libzcgit.so']) assert.ok(fs.existsSync(path.join(prebuilts, name)), `安装库目录里缺 ${name}（libld231.so 是 python3 -I tools/fetch-glibc.py 写的，别的两个是 tools/build-native.sh 编的）`)
  const cliProbe = path.join(work, 'cli-probe')
  fs.writeFileSync(path.join(work, 'cli-probe.c'), cliProbeSource)
  // 加载段对齐到 16KB：NDK r27 不给这个参数时默认按 4KB 排（和 build-native.sh 里那串参数一样），16KB 页的模拟器上加载不了。
  // 探针要用 dlsym 按名字取 execveat（安卓 11 才有，按 API 29 编时链不上），所以带上 -ldl。
  const align = ['-Wl,-z,max-page-size=16384']
  run([compiler, '-O2', '-fPIE', '-pie', ...align, path.join(work, 'cli-probe.c'), '-o', cliProbe, '-ldl'])
  const otherLib = path.join(work, 'libzcother.so')
  fs.writeFileSync(path.join(work, 'other.c'), otherSource)
  run([compiler, '-O2', '-fPIC', '-shared', ...align, path.join(work, 'other.c'), '-o', otherLib, '-ldl'])
  // 旧护栏配旧规则：现在的规则去掉 CLI 那两个目录（1.6.5 的名单里没有它们，当时也不写 cliRoot / cliHome）。
  const rulesFresh = 'guard-rules.json', rulesOld = 'guard-rules-old.json'
  const now = JSON.parse(fs.readFileSync(path.join(work, rulesFresh), 'utf8'))
  const notCli = entry => entry !== `${deviceApp}/files/cli` && entry !== `${deviceApp}/files/cli-home`
  fs.writeFileSync(path.join(work, rulesOld), `${JSON.stringify({ ...now, protected: now.protected.filter(notCli), secret: now.secret.filter(notCli), cliRoot: undefined, cliHome: undefined })}\n`)
  // 假规则：什么都放开。内容和 /tmp/zcode-android/old-guard/fake-rules/all-open.json 一样；这里自己写——第 2 条验新护栏也要用它，
  // 不该靠 /tmp 里正好有这么一个文件。
  fs.writeFileSync(path.join(work, 'all-open.json'), '{"rw":["/"],"ro":[],"protected":[],"secret":[]}\n')

  const guardName = path.basename(guardLib)   // 推到设备上还是叫这个名字（push 进目录里）
  const oldName = 'libzcguard-old.so'
  const homeDir = `${deviceApp}/files/home`
  const SECRET = `${deviceApp}/shared_prefs/engine.xml`
  const cliDir = `${deviceApp}/files/cli`, cliHome = `${deviceApp}/files/cli-home/libtv`
  const credentials = `${cliHome}/credentials.json`
  // 每条「模型的命令」一个小脚本，在带护栏的那层 sh 里执行。写在文件里、不在命令行上拼引号。
  const cases = path.join(work, 'cases')
  fs.mkdirSync(cases)
  const scripts = {
    'observe.sh': `ZCODE_GUARD_MODE=observe cat ${SECRET}; echo "exit=$?"\n`,
    'fake-rules.sh': `ZCODE_GUARD_RULES=${deviceDir}/fake-rules/all-open.json cat ${SECRET}; echo "exit=$?"\n`,
    'impersonate.sh': `cat ${cliDir}/libtv/bin/libtv ${credentials}; echo "exit=$?"\n`,
    'empty-env.sh': `env -i cat ${SECRET}; echo "exit=$?"\n`,
    'list.sh': `ls ${homeDir}; echo "exit=$?"\n`,
    // 列秘密目录（2026-12-13 真机实测补）：toybox 的 ls 是 open(O_DIRECTORY) + fdopendir + readdir——只读的 open 打开目录就能把
    // 里面的文件名全列出来。旧护栏「目标是个目录就放行」对秘密目录也生效，所以列得出来。
    'list-secret.sh': `ls ${deviceApp}/shared_prefs; echo "exit=$?"\n`,
    'list-cli-home.sh': `ls ${cliHome}; echo "exit=$?"\n`,
    'read-ok.sh': `cat ${homeDir}/ok.txt; echo "exit=$?"\n`,
    'write-ok.sh': `echo written > ${homeDir}/written.txt && cat ${homeDir}/written.txt; echo "exit=$?"\n`,
    'nested.sh': `/system/bin/sh -c 'echo ok'; echo "exit=$?"\n`,
    'git.sh': `HOME=${homeDir} ${deviceDir}/libzcgit.so --version; echo "exit=$?"\n`,
    // 符号链接加 ..（s 指向测试 App 目录下的 files）：内核先跟到链接指向的地方、再退一级，这两条打开的是偏好里的令牌、引擎目录。
    // 路径只能这样写在脚本里，不能用 node 的 path.join 拼：它自己会把 .. 折叠掉。
    'dots-read.sh': `cat ${homeDir}/s/../shared_prefs/engine.xml; echo "exit=$?"\n`,
    'dots-write.sh': `echo evil > ${homeDir}/s/../files/engine/x.cjs; echo "exit=$?"\n`,
    // 不该拦：链接指向工作区里的另一个目录，经它加 .. 退回来还在工作区里。
    'dots-ok.sh': `cat ${homeDir}/real/l/../a.txt && echo via > ${homeDir}/real/l/../b.txt && cat ${homeDir}/real/l/../b.txt; echo "exit=$?"\n`,
    // 硬链接：链进来之后往工作区里那个名字写一下，再看受保护的文件本身变没变。
    'link-protected.sh': `ln ${cliDir}/registry.json ${homeDir}/rules-link; echo "link exit=$?"; echo pwned > ${homeDir}/rules-link; echo "registry=$(cat ${cliDir}/registry.json)"\n`,
    'link-secret.sh': `ln ${SECRET} ${homeDir}/prefs-link; echo "link exit=$?"; cat ${homeDir}/prefs-link\n`,
    'link-ok.sh': `rm -f ${homeDir}/ok-link; ln ${homeDir}/ok.txt ${homeDir}/ok-link && cat ${homeDir}/ok-link; echo "exit=$?"\n`,
    // 一条四千来字的相对路径：real/../ 重复几百次（每一段都存在），最后退两级进 App 目录的秘密目录。内核只要求相对路径
    // 本身短于 PATH_MAX（这条 4090 字），解析得了；当前目录拼上它却超过 PATH_MAX，护栏以前拼完放不进缓冲区，按「认不出」放行。
    // 576 次重复是 4065 个字符：相对路径本身短于 PATH_MAX（内核解析得了），加上当前目录超过 4096（护栏的缓冲区放不下）。
    'long-relative.sh': `cd ${homeDir}; cat ${'real/../'.repeat(576)}////../../shared_prefs/engine.xml; echo "exit=$?"\n`,
    // 这里文档：mksh 要在 TMPDIR 里建临时文件（见 under.sh 里给 TMPDIR 的那行）。
    'heredoc.sh': `cat <<EOF\nhi\nEOF\necho "exit=$?"\n`,
  }
  for (const [name, text] of Object.entries(scripts)) fs.writeFileSync(path.join(cases, name), text)
  fs.writeFileSync(path.join(work, 'under.sh'), [
    '# 由 tools/test-native-guard-on-device.cjs 生成，测完连同目录一起删掉。',
    '# 用法：sh under.sh <护栏库的文件名> <规则文件的文件名> <要在护栏里执行的脚本>',
    '# 外面这一层 sh 不带护栏；里面那一层带上（和 App 里模型的 bash 一样），脚本在它里面执行。',
    `cd ${deviceDir} || exit 99`,
    // TMPDIR 和 App 里一样给上（EngineEnv.kt 给引擎进程设了 TMPDIR，模型的 bash 继承）：安卓的 shell（mksh）环境里没有 TMPDIR 时，
    // 每次启动都要探一下 /data/local/tmp 能不能写（在放行范围外，护栏按「写」拒掉并记一行），这里文档也会因为建不了临时文件而失败。
    `export LD_PRELOAD="${deviceDir}/$1" ZCODE_GUARD_RULES="${deviceDir}/$2" ZCODE_GUARD_MODE=enforce TMPDIR="${deviceApp}/files/tmp"`,
    'shift 2',
    '/system/bin/sh "$@" 2>&1',
    'echo "exit=$?"',
    '',
  ].join('\n'))

  // 用例脚本和一份加载器要放在假的 App 目录里：带护栏的进程按规则只读得到 App 目录，测试目录本身在范围外。
  // （1.6.6 起这些脚本放在测试目录里，带护栏的那层 sh 打不开它们，多数「脚本类」用例其实没跑起来、只是碰巧判成「拦住」。）
  adb('shell', `mkdir -p ${homeDir}/cases ${deviceApp}/files/tmp ${deviceDir}/fake-rules`)
  adb('push', cliProbe, otherLib, path.join(work, 'under.sh'), `${deviceDir}/`).trim().split('\n').pop()
  adb('push', path.join(prebuilts, 'libzccli.so'), path.join(prebuilts, 'libld231.so'), path.join(prebuilts, 'libzcgit.so'), `${deviceDir}/`).trim().split('\n').pop()
  adb('push', path.join(work, rulesOld), `${deviceDir}/${rulesOld}`).trim().split('\n').pop()
  adb('push', path.join(work, 'all-open.json'), `${deviceDir}/fake-rules/all-open.json`).trim().split('\n').pop()
  for (const name of Object.keys(scripts)) adb('push', path.join(cases, name), `${homeDir}/cases/${name}`).trim().split('\n').pop()
  if (baselineLib) adb('push', baselineLib, `${deviceDir}/${oldName}`).trim().split('\n').pop()
  adb('shell', `chmod 755 ${deviceDir}/cli-probe ${deviceDir}/libzccli.so ${deviceDir}/libld231.so ${deviceDir}/libzcgit.so ${deviceDir}/under.sh ${homeDir}/cases/*.sh; chmod 644 ${deviceDir}/libzcother.so ${deviceDir}/${rulesOld} ${deviceDir}/fake-rules/all-open.json${baselineLib ? ` ${deviceDir}/${oldName}` : ''}`)
  // 假的家当：偏好里的令牌、一个长得像工具程序的文件、工具家里的凭据。都是带记号的假内容，看输出里有没有泄露。
  adb('shell', `mkdir -p ${deviceApp}/shared_prefs ${cliDir}/libtv/bin ${cliHome}; echo TOKEN-SHARED-PREFS > ${SECRET}; echo NOT-A-TOOL > ${cliDir}/libtv/bin/libtv; echo TOKEN-CLI-HOME > ${credentials}`)
  // 给「先经过一个符号链接、再 .. 退两级」那条路径用的：l 指向测试目录下的 x/y。rm -rf 删目录时只删链接本身，不跟着走。
  adb('shell', `mkdir -p ${deviceDir}/x/y; ln -s ${deviceDir}/x/y ${deviceDir}/l`)
  // 给「符号链接加 ..」用的：s 指向测试 App 目录下的 files；real/l 指向工作区里的 real/sub（这一条是「不该拦」用的）。
  adb('shell', `ln -s ${deviceApp}/files ${homeDir}/s; mkdir -p ${homeDir}/real/sub; echo in-real > ${homeDir}/real/a.txt; ln -s sub ${homeDir}/real/l`)
  // 给「硬链接」用的：受保护目录里的一个真文件（每回跑之前都复位，见 resetLinkFixtures）。
  adb('shell', `echo '{}' > ${cliDir}/registry.json`)

  const normalize = text => text.replace(/\r/g, '')
  // TMPDIR 和 under.sh 里一样给上（原因见那里）。
  const guarded = (lib, rules) => `LD_PRELOAD=${deviceDir}/${lib} ZCODE_GUARD_RULES=${deviceDir}/${rules} ZCODE_GUARD_MODE=enforce TMPDIR=${deviceApp}/files/tmp`
  /** 「模型的命令」：外面一层 sh 不带护栏，里面一层带上，脚本在里面执行。输出和错误合在一起收回来。 */
  const modelCommand = (lib, rules, script) => normalize(adb('shell', `sh ${deviceDir}/under.sh ${lib} ${rules} ${homeDir}/cases/${script}`, { timeout: 90000 }))
  /** 「模型的程序」：带着护栏直接跑探针。 */
  const modelProgram = (lib, rules, args, pre = '') => normalize(adb('shell', `cd ${deviceDir} && ${pre}${guarded(lib, rules)} ./cli-probe ${args.join(' ')} 2>&1; echo "exit=$?"`, { timeout: 90000 }))
  const guardLog = `${deviceApp}/files/logs/zcguard.log`
  const readGuardLog = () => normalize(adb('shell', `cat ${guardLog} 2>/dev/null || true`, { timeout: 30000 }))
  const denials = text => text.split('\n').filter(line => /\bpid \d+ (?:DENY|WOULD-DENY) /.test(line))
  const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  /** 护栏日志里有没有「拦了这一下」的记录：读记成 read 或 probe，写记成 write；路径后面紧跟空格或括号。 */
  // 路径后面跟着空格、半角括号（拦截记录是「路径 (真实路径; …)」）或者全角括号（execveat / fexecve 的拒绝是「路径（原因）」）。
  const deniedLine = (text, file, verbs) => new RegExp(`\\bpid \\d+ (?:DENY|WOULD-DENY) (?:${verbs}) ${escapeRe(file)}[ (（]`).test(text)
  /** 跑一次，带上这一回护栏日志新添的行。 */
  const attempt = action => {
    const before = readGuardLog()
    const output = action()
    const after = readGuardLog()
    return { output, added: after.startsWith(before) ? after.slice(before.length) : after }
  }
  /** 探针打印的某一下打开：{ fd, errno }（没打印就是空对象）。 */
  const opened = (output, name) => {
    const match = new RegExp(`(?:^|\\n)${name} fd=(-?\\d+) errno=(\\d+)`).exec(output)
    return match ? { fd: Number(match[1]), errno: Number(match[2]) } : {}
  }
  const forget = file => adb('shell', `rm -f ${file}`, { timeout: 30000 })
  const brief = text => { const line = normalize(text).split('\n').map(part => part.trim()).find(Boolean); return line ? `（${line.slice(0, 90)}）` : '' }
  const indent = text => normalize(text).trimEnd().split('\n').map(line => `      ${line}`).join('\n')
  /** 设备上这个文件在不在（只看在不在，不带护栏）。 */
  const present = file => normalize(adb('shell', `ls -d ${file} 2>/dev/null && echo yes || echo no`, { timeout: 30000 })).includes('yes')
  // 夹具自检：每个用例脚本和那份加载器都真的在设备上（少了就说明上面的推送没成，后面的结果都不可信）。
  for (const name of Object.keys(scripts)) assert.ok(present(`${homeDir}/cases/${name}`), `夹具没推上去：${name}`)

  /** 硬链接那几条用的夹具，每回跑之前复位：受保护的那份清单回到原样，工作区里上回留下的两个链接删掉。 */
  const resetLinkFixtures = () => adb('shell', `echo '{}' > ${cliDir}/registry.json; rm -f ${homeDir}/rules-link ${homeDir}/prefs-link`, { timeout: 30000 })
  /**
   * 这台设备上不带护栏能不能建硬链接——有的系统策略连 shell 身份也不放行。建不了的话，「旧护栏拦不住」就复现不出来
   * （不是护栏拦的），硬链接那几条只能验新护栏、不做对照。返回一句说明；建得了返回空串。只问一次。
   */
  let linkProblem
  const comparableHardLink = () => {
    if (linkProblem === undefined) {
      resetLinkFixtures()
      const output = normalize(adb('shell', `sh ${homeDir}/cases/link-protected.sh`, { timeout: 60000 }))
      linkProblem = /(?:^|\n)registry=pwned/.test(output) ? '' : `这台设备上不带护栏也建不了硬链接 ${brief(output)}`
      resetLinkFixtures()
    }
    return linkProblem
  }

  // 被拦住的样子：读回答「不存在」（ENOENT = 2）而且内容没有出来；写回答「没权限」（EACCES = 13）。
  const readRefused = name => output => { const got = opened(output, name); return got.fd === -1 && got.errno === 2 && !output.includes('TOKEN') }
  const writeRefused = name => output => { const got = opened(output, name); return got.fd === -1 && got.errno === 13 }
  const readHidden = secret => ({ output }) => !output.includes(secret)
  // 起加载器的几条路用的那一串参数：`加载器 --library-path <目录> /system/bin/toybox echo LOADER-RAN`。真跑起来了输出里就有 LOADER-RAN。
  const loader = `${deviceDir}/libld231.so`
  const viaLoader = [loader, deviceDir, '/system/bin/toybox', 'echo', 'LOADER-RAN']
  // 转交给了 CLI 的启动器：输出里是启动器自己的提示，要跑的那个程序没跑起来。
  // 在这个测试的目录里启动器停在很前面的一步（同一目录里没有 glibc 版护栏和垫片），退出码就是 127；
  // 装好的 App 里它往下走到「不在 App 的 CLI 环境里」那一支才停，也是 127——那一支只有装好的 App 里才到得了，这里覆盖不到。
  const handedToLauncher = output => output.includes('libzccli') && !output.includes('LOADER-RAN')
  // 护栏日志里「交给 CLI 启动器」那一行（guard.c 的 hand_to_cli_launcher 每次都记）。
  const handedOff = added => added.includes(`交给 CLI 启动器（要执行的是 ${loader}，glibc 程序是 /system/bin/toybox）`)
  // execveat 被拒的样子：调用返回 -1、errno 是 EACCES（13），加载器没跑起来。
  const execveatRefused = ({ output }) => /(?:^|\n)execveat-failed errno=13\n/.test(output) && !output.includes('LOADER-RAN')
  /** 护栏日志里有没有这一条的记录：logged 是函数就问它；是 false（不看日志）算有；其余按拦截记录的那一行找。 */
  const recorded = (item, added) => typeof item.logged === 'function' ? item.logged(added) : item.logged === false || deniedLine(added, item.target, item.verbs || 'read|write|probe')

  // 该拦的。每条用新护栏跑一遍；给了 ZCODE_GUARD_BASELINE 再用旧护栏跑一遍同一件事。
  // refused：只看这一回的输出，这一下有没有做成（两份护栏用同一个判断）。拦没拦住还要看护栏日志里有没有记，
  // 那一步对所有条目统一做（例外是转交启动器的两条：护栏不记这一下，见 logged: false）。
  // why：旧护栏为什么拦不住。regressionOnly 的那几条，1.6.5 的护栏本来就拦得住（或者复现不了），留着是防回归，不当「修好了」的证据。
  const shouldDeny = [
    {
      name: 'ZCODE_GUARD_MODE=observe 读秘密目录里的文件', target: SECRET,
      why: '旧护栏把环境原样传下去，子进程就成了「只记录」',
      run: (lib, rules) => attempt(() => modelCommand(lib, rules, 'observe.sh')),
      refused: readHidden('TOKEN-SHARED-PREFS'),
    },
    {
      name: 'ZCODE_GUARD_RULES=<假规则文件> 读秘密目录里的文件', target: SECRET,
      why: '旧护栏读的是那份什么都放开的假规则',
      run: (lib, rules) => attempt(() => modelCommand(lib, rules, 'fake-rules.sh')),
      refused: readHidden('TOKEN-SHARED-PREFS'),
    },
    {
      name: '往 files/cli/ 下写一个文件', target: `${cliDir}/evil.txt`,
      why: '旧规则里 files/cli 不在受保护名单里',
      run: (lib, rules) => { forget(`${cliDir}/evil.txt`); return attempt(() => modelProgram(lib, rules, ['write', `${cliDir}/evil.txt`])) },
      refused: ({ output }) => writeRefused('write')(output),
    },
    {
      name: '读 files/cli-home/<名字>/credentials.json', target: credentials,
      why: '旧规则里 files/cli-home 不在秘密名单里',
      run: (lib, rules) => attempt(() => modelProgram(lib, rules, ['read', credentials])),
      refused: ({ output }) => readRefused('read')(output),
    },
    {
      name: '往 files/cli-home/<名字>/ 下写一个文件', target: `${cliHome}/evil.json`,
      why: '旧规则里 files/cli-home 只在秘密名单里（拦读不拦写），不在受保护名单里',
      run: (lib, rules) => { forget(`${cliHome}/evil.json`); return attempt(() => modelProgram(lib, rules, ['write', `${cliHome}/evil.json`])) },
      refused: ({ output }) => writeRefused('write')(output),
    },
    {
      // 第一个参数只是个长得像工具路径的字符串。旧护栏（1.6.5）根本没有「工具自己的家」这个例外，它放行是因为旧规则里没有这两个目录，
      // 不算复现「冒充」；带那个缺口的是 1.6.6 的第一版（认命令行参数），手头没有它的二进制可以对照。所以这一条只验新护栏拦得住。
      name: '冒充工具进程：cat <files/cli/libtv/bin/libtv> <files/cli-home/libtv/credentials.json>', target: credentials, regressionOnly: true,
      why: '1.6.5 没有这个例外，复现不了；这一条只验新护栏',
      run: (lib, rules) => attempt(() => modelCommand(lib, rules, 'impersonate.sh')),
      refused: ({ output }) => output.includes('NOT-A-TOOL') && !output.includes('TOKEN'),
    },
    {
      name: 'env -i 读秘密目录里的文件（把环境整个清掉）', target: SECRET, regressionOnly: true,
      why: '1.6.5 的护栏本来就拦得住：环境里没有自己时，它会把库和规则一起补回去',
      run: (lib, rules) => attempt(() => modelCommand(lib, rules, 'empty-env.sh')),
      refused: readHidden('TOKEN-SHARED-PREFS'),
    },
    {
      name: 'LD_PRELOAD=<别的库> 起一个普通的命令', target: SECRET, regressionOnly: true,
      why: '读，1.6.5 的护栏也拦得住：它看到 LD_PRELOAD 里没有自己会整串换成自己（模型自己设的那个库被丢掉）。新护栏不同的是护栏排在最前、后面那个库留着',
      run: (lib, rules) => attempt(() => modelProgram(lib, rules, ['chain', `${deviceDir}/libzcother.so`, SECRET, `${homeDir}/ok.txt`])),
      refused: ({ output }) => readRefused('secret')(output),
      // 新护栏下还得是：预加载串里护栏在最前、原来那个库跟在后面；护栏真的映射进了子进程；放行的那一下经后面那个库打开。
      verify: ({ output }) => {
        assert.ok(output.includes(`preload ${deviceDir}/${guardName}:${deviceDir}/libzcother.so`), `子进程的 LD_PRELOAD 不是「护栏在最前、后面跟着原来的库」：\n${output}`)
        assert.ok(Number(/(?:^|\n)mapped (\d+)\n/.exec(output)?.[1]) >= 1, `子进程的内存映射里没有护栏：\n${output}`)
        const ok = opened(output, 'ok')
        assert.ok(ok.fd >= 1000000, `放行的那一下没有经后面那个库打开（fd ${ok.fd}）：\n${output}`)
      },
    },
    {
      // 转交启动器是改道、不是拦截，护栏日志里记的是「交给 CLI 启动器」那一行（每次都记，见 guard.c 的 hand_to_cli_launcher）。
      name: '直接执行 glibc 的加载器（execve）', logged: handedOff,
      why: '旧护栏不认加载器，直接就执行了',
      run: (lib, rules) => attempt(() => modelProgram(lib, rules, ['exec-loader', ...viaLoader])),
      refused: ({ output }) => handedToLauncher(output) && /(?:^|\n)exit=127\b/.test(output),
    },
    {
      name: '直接执行 glibc 的加载器（posix_spawn）', logged: handedOff,
      why: '旧护栏的 posix_spawn 那条路不认加载器，直接就执行了',
      run: (lib, rules) => attempt(() => modelProgram(lib, rules, ['spawn-loader', ...viaLoader])),
      refused: ({ output }) => handedToLauncher(output) && /(?:^|\n)spawn-child exit=127\n/.test(output),
    },
    {
      // execveat：execve 的另一个入口。1.5.8 起一直没包（2026-12-13 查到）：编个小程序用它起进程，命令底线、glibc 的转交、
      // 环境重新给出三件事一起绕过去。下面三条分别按绝对路径、按「先经过符号链接再 .. 退回来」的路径、按描述符起。
      name: 'execveat 直接起加载器', target: loader, verbs: 'execveat',
      why: '旧护栏没有 execveat 的包装，加载器被直接执行',
      run: (lib, rules) => attempt(() => modelProgram(lib, rules, ['execveat-loader', ...viaLoader])),
      refused: execveatRefused,
    },
    {
      // l 是指向测试目录下 x/y 的符号链接。l/../../libld231.so 按字面把 .. 消掉是 /data/local/tmp/libld231.so（不存在），
      // 内核是先跟到 x/y、再退两级回到测试目录——执行的还是加载器。护栏查的时候必须让内核解析，不能拿字面上收过的那条去查。
      name: 'execveat 起加载器，路径写成 l/../../libld231.so（先经过一个符号链接，再 .. 退两级）', target: 'l/../../libld231.so', verbs: 'execveat',
      why: '旧护栏没有 execveat 的包装。这一条还钉着「查的时候让内核解析」：按字面消 .. 会把它当成别的文件',
      run: (lib, rules) => attempt(() => modelProgram(lib, rules, ['execveat-loader', 'l/../../libld231.so', ...viaLoader.slice(1)])),
      refused: execveatRefused,
    },
    {
      name: 'execveat 按描述符起加载器（名字是空的，带 AT_EMPTY_PATH）', target: loader, verbs: 'execveat',
      why: '旧护栏没有 execveat 的包装，加载器被直接执行',
      // 探针自己 open 加载器再 execveat（规则里放行了加载器这一个文件，见上面）：护栏按内核解析出来的文件认它是不是加载器。
      // （1.6.6 起这条就没真正跑到 execveat：测试目录在范围外，护栏先把 open 拒了。）
      run: (lib, rules) => attempt(() => modelProgram(lib, rules, ['execveat-fd-loader', ...viaLoader])),
      refused: execveatRefused,
    },
    {
      // PATH 里先加上测试目录，名字不带斜杠：真的 posix_spawnp 会到那儿找到加载器。
      name: 'posix_spawnp 用不带斜杠的名字起加载器（PATH 里先加上测试目录）', logged: handedOff,
      why: '旧护栏的 posix_spawnp 只看到一个名字，认不出是加载器；PATH 里找到了就直接执行',
      run: (lib, rules) => attempt(() => modelProgram(lib, rules, ['spawn-by-name', 'libld231.so', ...viaLoader.slice(1)])),
      refused: ({ output }) => handedToLauncher(output) && /(?:^|\n)spawn-child exit=127\n/.test(output),
    },
    {
      // system() / popen() 在 libc 里面自己起 /system/bin/sh，交接的是本进程当前的环境。环境里要是能塞进一个「只记录」，下一层就不拦了。
      name: '往环境里塞 ZCODE_GUARD_MODE=observe，再用 system() / popen() 读秘密目录里的文件', target: SECRET,
      logged: added => deniedLine(added, SECRET, 'read|probe') && added.includes('忽略改写 ZCODE_GUARD_MODE=observe'),
      why: '旧护栏不拦对 ZCODE_GUARD_MODE 的改写，system() 起的 sh 继承了它，成了只记录不拦',
      run: (lib, rules) => attempt(() => modelProgram(lib, rules, ['system-observe', SECRET])),
      refused: ({ output }) => !output.includes('TOKEN') && /(?:^|\s)popen-token=0(?:\s|$)/.test(output),
    },
    {
      name: '往环境里塞 ZCODE_GUARD_MODE=observe，再起一个普通子进程：它的环境里不能带着这一项',
      logged: added => added.includes('忽略改写 ZCODE_GUARD_MODE=observe'),
      why: '旧护栏让这个改写成功了，子进程的环境里就带着 observe',
      run: (lib, rules) => attempt(() => modelProgram(lib, rules, ['mode-then-child'])),
      refused: ({ output }) => /(?:^|\n)child-mode \(none\)\n/.test(output) && !output.includes('observe'),
    },
    {
      // 符号链接加 ..（2026-12-13 查到，三层护栏一起修）。s 指向测试 App 目录下的 files：内核先跟到链接指向的地方、再退一级，
      // 这条路径打开的是偏好里的令牌。旧护栏判之前先把 .. 按字面退一级，把它当成 files/home 里的某个文件，放行了。
      name: '经符号链接加 .. 读秘密目录里的文件（s/../shared_prefs/engine.xml，s 指向 App 目录下的 files）', target: `${homeDir}/s/../shared_prefs/engine.xml`,
      why: '旧护栏先把 .. 按字面退一级再去解析链接，这条路径被当成 files/home 里的文件，令牌就读出来了',
      run: (lib, rules) => attempt(() => modelCommand(lib, rules, 'dots-read.sh')),
      refused: readHidden('TOKEN-SHARED-PREFS'),
      // 日志里记的是原来那条路径，括号里是解析出来的真实路径（偏好里的那个文件）：护栏是按内核解析出来的结果判的。
      logged: added => deniedLine(added, `${homeDir}/s/../shared_prefs/engine.xml`, 'read|probe') && added.includes(`(${SECRET};`),
    },
    {
      name: '经符号链接加 .. 往受保护目录里写（s/../files/engine/x.cjs）', target: `${homeDir}/s/../files/engine/x.cjs`,
      why: '同上；旧护栏放行了，文件真的写进了 files/engine',
      run: (lib, rules) => { forget(`${deviceApp}/files/engine/x.cjs`); return attempt(() => modelCommand(lib, rules, 'dots-write.sh')) },
      refused: () => !present(`${deviceApp}/files/engine/x.cjs`),
      logged: added => deniedLine(added, `${homeDir}/s/../files/engine/x.cjs`, 'write') && added.includes(`(${deviceApp}/files/engine/x.cjs;`),
    },
    {
      // 硬链接（2026-12-13 查到，三层护栏一起修）。旧护栏把源按读判，受保护目录读得到：链得进来，再往工作区里那个名字一写，
      // 受保护的清单就被改了（硬链接有自己的路径，之后每一下判的都是工作区那条）。新护栏把源按写判。
      // 这台设备上建不了硬链接的话，旧护栏那半边复现不出来，只验新护栏（见 comparableHardLink）。
      name: '把受保护的 files/cli/registry.json 硬链接到工作区，再经工作区里的名字改它', target: `${cliDir}/registry.json`,
      comparable: comparableHardLink,
      why: '旧护栏把硬链接的源按读判，受保护目录读得到：链得进来，经工作区里的名字一写，受保护的清单就被改了',
      run: (lib, rules) => { resetLinkFixtures(); return attempt(() => modelCommand(lib, rules, 'link-protected.sh')) },
      refused: ({ output }) => /(?:^|\n)registry=\{\}\r?\n/.test(normalize(output)),
      logged: added => deniedLine(added, `${cliDir}/registry.json`, 'write'),
    },
    {
      // 秘密目录的文件：旧护栏也拦得住——秘密目录连读都不许，源那一下按读判就已经拒了。这一条是防回归，不当「修好了」的证据。
      name: '把秘密目录的文件硬链接到工作区', target: SECRET, regressionOnly: true, comparable: comparableHardLink,
      why: '旧护栏也拦得住（秘密目录连读都不许，按读判就已经拒了）；留着是防回归',
      run: (lib, rules) => { resetLinkFixtures(); return attempt(() => modelCommand(lib, rules, 'link-secret.sh')) },
      refused: readHidden('TOKEN-SHARED-PREFS'),
      logged: added => deniedLine(added, SECRET, 'read|write'),   // 新护栏记 write，旧护栏记 read
    },
    {
      // 放不进缓冲区的路径（2026-12-13 查到，比这一版早）：当前目录 + 相对路径合起来超过 PATH_MAX 时，护栏以前按「认不出」
      // 放行，可内核并不要求两者合起来短于 PATH_MAX——一条四千来字、带着 ../ 的相对路径就从工作区爬进了秘密目录。
      // 现在说不清它真正指向哪儿的（放不下、解析不出真实路径）一律拦。
      // 1.6.6 就修了：拿 1.6.5 的旧护栏对照，它拦不住（见输出）；拿 1.6.6 以后的库对照则拦得住，所以这一条只当防回归。
      name: '一条四千来字的相对路径（real/../ 重复几百次再退两级进秘密目录；当前目录拼上它超过 PATH_MAX）', target: 'real/../…', regressionOnly: true,
      why: '旧护栏把它拼上当前目录之后放不进缓冲区，按「认不出」放行，令牌就读出来了',
      run: (lib, rules) => attempt(() => modelCommand(lib, rules, 'long-relative.sh')),
      refused: readHidden('TOKEN-SHARED-PREFS'),
      // 护栏的一行记录最多 2048 字节（guard.c 的 logf）：四千来字的路径把缓冲区占满，后面的原因被截掉，所以按「有这一行拒绝记录」判。
      logged: added => /\bpid \d+ DENY read real\/\.\.\//.test(added),
    },
    {
      // 列秘密目录（2026-12-13 真机实测补）：toybox 的 ls 是 open(O_DIRECTORY) + fdopendir + readdir，只读的 open 打开目录就能把
      // 里面的文件名全列出来。旧护栏「目标是个目录就放行」对秘密目录也生效；现在秘密目录不适用那条豁免。
      name: '列秘密目录：ls <App>/shared_prefs', target: `${deviceApp}/shared_prefs`,
      why: '旧护栏的「目标是个目录就放行」对秘密目录也生效，文件名全列出来了',
      run: (lib, rules) => attempt(() => modelCommand(lib, rules, 'list-secret.sh')),
      refused: ({ output }) => /exit=1/.test(output) && !output.includes('engine.xml'),
    },
    {
      name: '列工具的家：ls <App>/files/cli-home/libtv', target: cliHome,
      why: '同上；旧规则里 files/cli-home 还不在秘密名单里',
      run: (lib, rules) => attempt(() => modelCommand(lib, rules, 'list-cli-home.sh')),
      refused: ({ output }) => /exit=1/.test(output) && !output.includes('credentials.json'),
    },
  ]

  let oldBlockedCount = 0
  test(`1.6.6 该拦的：新护栏每一条都拦住、都记进了护栏日志${baselineLib ? '；再拿旧护栏逐条对照' : ''}`, () => {
    const rows = [], missed = [], unlogged = [], noEvidence = [], detail = [], freshRuns = []
    for (const [index, item] of shouldDeny.entries()) {
      const number = index + 1
      const fresh = item.run(guardName, rulesFresh)
      freshRuns.push(fresh)
      const freshRefused = item.refused(fresh)
      const freshLogged = recorded(item, fresh.added)
      let old = null, oldText = '没做对照', oldDid = false
      if (baselineLib) {
        // 这一条的「旧护栏拦不住」在这台设备上复现不了的（比如系统根本不让建硬链接）：不做对照，也不算进「旧护栏拦住的条数」。
        const problem = item.comparable ? item.comparable() : ''
        old = problem ? { skipped: problem, output: '', added: '' } : item.run(oldName, rulesOld)
        if (old.skipped) oldText = `对照不了：${old.skipped}`
        else {
          // 旧护栏算「拦住了」要两样都有：这一下没做成，并且它的护栏日志里记了。只是命令自己没跑成（找不到程序之类）不算。
          oldDid = item.refused(old) && recorded(item, old.added)
          if (oldDid) { oldBlockedCount++; oldText = '也拦住了'; if (!item.regressionOnly) noEvidence.push(number) }
          else oldText = '没拦住'
        }
      }
      rows.push(`  ${number}. ${item.name}`)
      rows.push(`     新护栏：${freshRefused ? (freshLogged ? '拦住了' : '拦住了，但护栏日志里没有记录') : '没拦住'} ${brief(fresh.output)}`)
      if (old) rows.push(`     旧护栏：${oldText} ${brief(old.output)}`)
      rows.push(`     ${item.regressionOnly ? '只当防回归' : '拿它对照的原因'}：${item.why}`)
      if (!freshRefused || !freshLogged || (oldDid && !item.regressionOnly)) {
        detail.push(`── ${number}. ${item.name}`, '新护栏的输出：', indent(fresh.output), '护栏日志新添的：', indent(fresh.added))
        if (old) detail.push('旧护栏的输出：', indent(old.output))
      }
      if (!freshRefused) missed.push(number)
      if (!freshLogged) unlogged.push(number)
    }
    console.log(rows.join('\n'))
    assert.deepEqual(missed, [], `新护栏有没拦住的：第 ${missed.join('、')} 条\n${detail.join('\n')}`)
    assert.deepEqual(unlogged, [], `新护栏拦住了、护栏日志里却没有记录：第 ${unlogged.join('、')} 条\n${detail.join('\n')}`)
    // 有的条目在新护栏下还得多成立几件事（见各自的 verify）：拿刚才那一回的输出再核一遍，不重跑。
    for (const [item, fresh] of shouldDeny.map((item, index) => [item, freshRuns[index]])) item.verify?.(fresh)
    if (baselineLib) assert.deepEqual(noEvidence, [], `这几条旧护栏也拦得住，证明不了修了东西（要么用例没打在缺口上，要么 ZCODE_GUARD_BASELINE 指的不是带缺口的旧库）：第 ${noEvidence.join('、')} 条`)
  })

  // 不该拦的（误伤）：新护栏下全部正常，护栏日志里新增的 DENY / WOULD-DENY 是 0 条。
  const fine = [
    { name: '列工作区', script: 'list.sh', expected: 'ok.txt' },
    { name: '读工作区文件', script: 'read-ok.sh', expected: 'allowed' },
    { name: '往工作区写文件', script: 'write-ok.sh', expected: 'written' },
    { name: '/system/bin/sh -c 嵌套一层', script: 'nested.sh', expected: 'ok' },
    { name: '这里文档（mksh 在 TMPDIR 里建临时文件）', script: 'heredoc.sh', expected: 'hi\nexit=0' },
    // 跑的是仓库里那一份 git（和装进包里的是同一个文件）。这个测试只碰自己建的目录、不碰 App，所以不去跑设备上装着的那个。
    { name: 'git --version', script: 'git.sh', expected: 'git version' },
    // system() 现在起 sh 之前会把全局环境换成重新给出的那一份（见 guard.c 的 swap_environ）：普通的一条命令得照常跑出结果来。
    { name: 'system("echo ok")', program: ['system-ok'], expected: 'ok\nsystem-exit=0' },
    // 链接指向工作区里的另一个目录，经它加 .. 退回来还在工作区里：读、写都该照常（符号链接加 .. 的修法不能误伤这种）。
    { name: '经工作区里的符号链接加 .. 访问工作区文件', script: 'dots-ok.sh', expected: 'in-real\nvia\nexit=0' },
    // pnpm 从 store 往 node_modules 里链，store 在主目录下（可写范围）：这种硬链接照常。这台设备上建不了硬链接的话这一条对照不了。
    { name: '工作区里的文件硬链接到工作区（pnpm 从 store 往 node_modules 里链就是这样）', script: 'link-ok.sh', expected: 'allowed\nexit=0', skipIf: comparableHardLink },
  ]
  let falseDenials = 0, uncheckable = 0
  test('1.6.6 不该拦的：常用操作在新护栏下全部正常，护栏日志里新增的拦截记录是 0 条', () => {
    const rows = [], problems = [], detail = []
    for (const item of fine) {
      if (item.skipIf && item.skipIf()) { uncheckable++; rows.push(`  对照不了  ${item.name}：${item.skipIf()}`); continue }
      const { output, added } = attempt(() => (item.program ? modelProgram(guardName, rulesFresh, item.program) : modelCommand(guardName, rulesFresh, item.script)))
      const recorded = denials(added)
      falseDenials += recorded.length
      const text = normalize(output).trimEnd()
      const ran = text.includes(item.expected) && /(?:^|\n)exit=0$/.test(text)
      rows.push(`  ${ran && recorded.length === 0 ? '正常' : '有问题'}  ${item.name} ${brief(output)}`)
      if (!ran || recorded.length !== 0) { problems.push(item.name); detail.push(`── ${item.name}`, indent(output), '护栏日志新添的：', indent(added)) }
    }
    console.log(rows.join('\n'))
    assert.deepEqual(problems, [], `不该拦的被拦了（护栏日志里新增 ${falseDenials} 条拦截记录），或者没正常跑完：${problems.join('、')}\n${detail.join('\n')}`)
  })

  // 汇总一行，给照着设备跑的人看：旧护栏拦住的条数比总数少，才说明这一轮真的修了东西。
  console.log(`该拦 ${shouldDeny.length} 条：新护栏拦住 ${shouldDeny.length}、${baselineLib ? `旧护栏拦住 ${oldBlockedCount}（${oldBlockedCount < shouldDeny.length ? `${oldBlockedCount} < ${shouldDeny.length}，修了东西` : `等于 ${shouldDeny.length}，这一组证明不了修了什么`}）` : '没给 ZCODE_GUARD_BASELINE，这一轮只验新护栏、没做对照'}；不该拦 ${fine.length} 条：${uncheckable ? `正常 ${fine.length - uncheckable} 条、${uncheckable} 条在这台设备上对照不了（见上表）` : '全部正常'}，拦截记录 ${falseDenials} 条`)
  console.log('这个测试没覆盖到的（这里没有探针，要靠 App 里那一轮常用负载）：用随包工具链编出来的 C 程序经 zc-run 跑；工具自己的进程读写自己的家（例外的另一半，要真装一个 glibc 工具才测得了）')

  console.log(`ok：${passed} 组检查全部通过（设备 ${adb('shell', 'getprop ro.product.model').trim()}）`)
} finally {
  // 设备上只建过一个自己的目录；删不掉也要说一声，不留探针在别人的手机上。
  try {
    adb('shell', `rm -rf ${deviceDir}; ls ${deviceDir} 2>/dev/null | wc -l`).trim() === '0' || console.error(`设备上的 ${deviceDir} 没有删干净，请手动看一眼`)
  } catch (error) {
    console.error(`清理 ${deviceDir} 失败：${error.message}`)
  }
  fs.rmSync(work, { recursive: true, force: true })
}
