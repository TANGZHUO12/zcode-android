#!/usr/bin/env node
// glibc 版的护栏和垫片在设备上的验证（1.6.8）。设备上跑的是 arm64 的 glibc 程序，开发机上跑不了，所以这一份必须连设备。
//
//   ANDROID_SERIAL=<设备的序列号> node tools/test-glibc-guard-on-device.cjs
//
// 1.6.8 把 glibc 版护栏和垫片「拿真正的函数」的办法从 dlsym 换成了自己查符号表（tools/native/next-symbol.h）。
// 这一份钉住两件事，都是 1.6.8 之前会出事的：
//   1. 不许卡死：一个「初始化时不可重入」的分配器（第一次调用时拿着锁，初始化途中去 open / read / fstat / close——
//      官方 rustc 链接的 jemalloc 就是这样）经加载器带着护栏和垫片跑，必须正常跑完。旧的护栏（1.6.7 发布包里的那份）
//      在这条上会自锁卡死：dlsym 内部要 calloc，重入还没初始化完的分配器。
//   2. 不许依赖 libdl：不链 libdl 的程序（Rust 编出来的就是）带着护栏和垫片跑，必须正常跑完；旧护栏或旧垫片会报
//      「undefined symbol: dlsym」。
// 两个探针：链了 libdl 的那个查第 1 条，不链 libdl 的那个查第 2 条。旧库从 dist/tuya-zcode-v1.6.7.apk 里取
// （lib/arm64-v8a/libzcguard31.so、libzcshim.so），取不到就只验新库，输出里会说没做对照。
//
// 1.6.9 又加两组，查的是安卓给 App 进程的那层系统调用白名单（白名单外的号发 SIGSYS）。调试身份（adb）和
// /data/local/tmp 下没有这层白名单——所以以前在设备上测都是绿的——只能让探针在自己的 main 里装一层 seccomp 过滤器
// 来模拟（只把一个号改成发 SIGSYS、其余放行；多层过滤器里最严的那层说了算）：
//   3. 被拦的调用如实失败：过滤器拦 getppid（无害），探针发 syscall(__NR_getppid, 0x55)。新护栏 + 新垫片下必须回
//      -1、errno = ENOSYS。对照：1.6.7 的旧护栏 + 旧垫片下处理函数什么都不做，回的是第一个参数 0x55、errno 不变
//      （假成功）；不带护栏和垫片时没有处理函数，进程被 SIGSYS 杀掉。
//   4. accept 真的能用：探针监听 127.0.0.1 的随机端口，fork 出的子进程连回去发一句，父进程用 libc 的 accept() 接。
//      过滤器拦掉 202（glibc 2.31 arm64 的 accept() 发的老号），和 App 进程一致。新垫片把 accept 转给了 accept4，
//      必须接到新的描述符（不是监听那个）、getpeername 是 127.0.0.1:非零端口、读到子进程发的内容。对照：旧垫片下
//      accept 回的是监听描述符本身（假成功）；不带垫片时被 SIGSYS 杀掉。另有一行不拦 202：包装在普通进程里也得无害。
// 这两个探针链了 libdl：对照组要装 1.6.7 的旧库，旧库自己用 dlsym，程序不链 libdl 的话旧库跑不起来，对照做不成。
//
// 做的事：用 NDK 的 clang + Debian 11 的 glibc 头文件和 crt 对象编两个小探针，连同 android/prebuilts 里的
// libzcguard31.so / libzcshim.so / libld231.so、engine/glibc 的运行库、一份真的规则文件（engine/guard-rules.cjs 生成）
// 一起推到设备的 /data/local/tmp 下自己的目录里，经加载器跑（和启动器同一个做法：LD_PRELOAD 护栏 + 垫片、
// --library-path 指到 glibc 目录），测完把设备上的目录删掉。只碰自己建的那个目录，不碰 App；真机和模拟器都能跑。
//
// 要 NDK、glibc 的头文件（python3 -I tools/fetch-glibc.py --dev）和一份链接环境（crt 对象、libgcc、一行的 libc.so
// 链接脚本）：仓库里随 Rust 工具带的那份在 engine/cli/rust-support/sysroot/lib；没有就用 ZCODE_GLIBC_SYSROOT 指。
'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const serial = process.env.ANDROID_SERIAL
if (!serial) {
  console.error('要先指定设备：ANDROID_SERIAL=<序列号> node tools/test-glibc-guard-on-device.cjs')
  process.exit(2)
}
const root = path.resolve(__dirname, '..')
const sdk = process.env.ANDROID_HOME || path.join(os.homedir(), 'Library/Android/sdk')
const ndk = process.env.ZCODE_NDK || path.join(sdk, 'ndk/27.2.12479018')
const bin = path.join(ndk, 'toolchains/llvm/prebuilt/darwin-x86_64/bin')
const clang = path.join(bin, 'clang')
const readelf = path.join(bin, 'llvm-readelf')
const adbPath = process.env.ZCODE_ADB || path.join(sdk, 'platform-tools/adb')
const glibcInc = process.env.ZCODE_GLIBC_INCLUDE || path.join(os.homedir(), '.zcode-android/deps-cache/debian11-glibc/include')
const sysroot = process.env.ZCODE_GLIBC_SYSROOT || path.join(root, 'engine/cli/rust-support/sysroot/lib')
const prebuilts = path.join(root, 'android/prebuilts/jniLibs/arm64-v8a')
const glibcDir = path.join(root, 'engine/glibc')
const oldApk = process.env.ZCODE_GUARD31_OLD_APK || path.join(root, 'dist/tuya-zcode-v1.6.7.apk')
const required = [
  clang, readelf, adbPath,
  path.join(glibcInc, 'stdio.h'),
  path.join(sysroot, 'Scrt1.o'), path.join(sysroot, 'crti.o'), path.join(sysroot, 'crtn.o'),
  path.join(sysroot, 'crtbeginS.o'), path.join(sysroot, 'crtendS.o'), path.join(sysroot, 'libc_nonshared.a'), path.join(sysroot, 'libc.so'),
  path.join(prebuilts, 'libzcguard31.so'), path.join(prebuilts, 'libzcshim.so'), path.join(prebuilts, 'libld231.so'),
  path.join(glibcDir, 'libc.so.6'), path.join(glibcDir, 'ld-2.31.so'),
]
const missing = required.filter(file => !fs.existsSync(file))
if (missing.length) {
  console.error(`缺少：\n${missing.map(file => `  ${file}`).join('\n')}\n（链接环境可以先用 ZCODE_GLIBC_SYSROOT 指一份；头文件用 python3 -I tools/fetch-glibc.py --dev 取）`)
  process.exit(2)
}

function run(args, options = {}) {
  const result = spawnSync(args[0], args.slice(1), { encoding: 'utf8', ...options })
  if (result.error) throw new Error(`${args.join(' ')} 没能运行：${result.message}`)
  if (result.status !== 0) throw new Error(`${args.join(' ')} 退出码 ${result.status}\n${result.stdout}${result.stderr}`)
  return result.stdout
}
const adb = (...args) => run([adbPath, '-s', serial, ...args])
const deviceDir = `/data/local/tmp/zcglibc-test-${process.pid}`
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-glibc-guard-'))

// ── 探针 ────────────────────────────────────────────────────────────────────
// 分配器只有一块静态的 bump 区：第一次被调用时拿一把自旋锁，初始化途中去调被护栏钩住的函数（和 jemalloc 读
// /etc/malloc.conf 一样），初始化完了才放开。初始化途中如果又有人来分配（dlsym 内部的 calloc 就是这样进来的），
// 同一把锁上自锁，永远转下去——进程卡死、没有任何输出。main 里再正常读一个工作区里的文件，确认钩子之后照常工作。
const probeSource = `#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static volatile int init_lock;
static volatile int initialized;
static unsigned char arena[1 << 20];
static size_t arena_used;

static void *bump(size_t size) {
    size_t total = (size + 31) & ~(size_t)15;   /* 16 字节头（记大小）+ 对齐：可用 = total - 16，得 >= size。
                                               * 原来写的是 (size + 23)：size 模 16 落在 1–8 时会少给几字节，护栏读规则文件写过头，
                                               * 踩坏下一个块的头，规则文本最后一个 } 被改掉、收窄失败——文件大小随设备路径变，所以是偶发的。 */
    if (total < size || arena_used + total > sizeof arena) return NULL;
    unsigned char *block = arena + arena_used;
    arena_used += total;
    *(size_t *)(void *)block = size;
    return block + 16;
}

static void init_once(void) {
    while (__atomic_test_and_set(&init_lock, __ATOMIC_ACQUIRE)) { }
    if (!initialized) {
        int fd = open("/etc/malloc.conf", O_RDONLY);
        if (fd >= 0) {
            char buffer[64];
            struct stat info;
            ssize_t got = read(fd, buffer, sizeof buffer);
            int st = fstat(fd, &info);
            (void)got; (void)st;
            close(fd);
        }
        initialized = 1;
    }
    __atomic_clear(&init_lock, __ATOMIC_RELEASE);
}

void *malloc(size_t size) {
    if (!initialized) init_once();
    return bump(size);
}
void *calloc(size_t count, size_t size) {
    void *p = malloc(count * size);
    if (p) memset(p, 0, count * size);
    return p;
}
void *realloc(void *p, size_t size) {
    void *q = malloc(size);
    /* 不是我们分配的指针（libc 内部自己要的）不读它的头，免得读到别人的内存。 */
    if (p && q && (unsigned char *)p >= arena + 16 && (unsigned char *)p < arena + sizeof arena) {
        size_t old = *(size_t *)(void *)((unsigned char *)p - 16);
        memcpy(q, p, old < size ? old : size);
    }
    return q;
}
void free(void *p) { (void)p; }

int main(void) {
    const char *target = getenv("PROBE_FILE");
    int fd = target ? open(target, O_RDONLY) : -1;
    char buffer[64];
    ssize_t got = fd >= 0 ? read(fd, buffer, sizeof buffer - 1) : -1;
    if (fd >= 0) close(fd);
    if (got > 0) buffer[got] = 0; else buffer[0] = 0;
    printf("probe ok file=%s bytes=%zd\\n", target ? target : "-", got);
    fflush(stdout);
    return 0;
}
`

function buildProbe(name, source, extraLink) {
  const file = path.join(work, `${name}.c`)
  const output = path.join(work, name)
  fs.writeFileSync(file, source)
  run([clang, '--target=aarch64-linux-gnu', '-fuse-ld=lld', '-O1', '-Wall',
    '-isystem', glibcInc, '-isystem', path.join(glibcInc, 'aarch64-linux-gnu'),
    '-nostdlib', '-nostartfiles',
    path.join(sysroot, 'Scrt1.o'), path.join(sysroot, 'crti.o'), path.join(sysroot, 'crtbeginS.o'),
    file,
    path.join(sysroot, 'crtendS.o'), path.join(sysroot, 'crtn.o'),
    '-L', sysroot, '-lc', '-lgcc_s', '-lm', '-lpthread', ...extraLink, '-Wl,--export-dynamic', '-o', output])
  return output
}

// 1.6.9 的两个探针共用的一段：在自己的 main 里装一层 seccomp 过滤器，只把一个系统调用号改成「发 SIGSYS」，其余放行。
// 安卓给 App 进程的白名单就是这么做的；调试身份下进程身上没有它，只能自己装一层来模拟。
// 要先 PR_SET_NO_NEW_PRIVS（否则装不上）。护栏自己那层「系统调用底线」不受影响：多层里最严的说了算，TRAP 比 ALLOW 严。
const seccompSource = `#include <linux/filter.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <sys/prctl.h>
#include <sys/syscall.h>

/* 只拦 number 这一个号；装不上返回 -1。 */
static int trap_syscall(unsigned int number) {
    struct sock_filter code[] = {
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, number, 0, 1),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_TRAP),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
    };
    struct sock_fprog program = { (unsigned short)(sizeof code / sizeof code[0]), code };
    if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) return -1;
    return (int)syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, 0, &program);
}
`

// 被拦的调用如实失败。参数故意给 0x55：被拦时它原样回来的话一眼就认得出（假成功）。
const blockedSource = `#define _GNU_SOURCE
#include <errno.h>
#include <stdio.h>
#include <sys/syscall.h>
#include <unistd.h>
${seccompSource}
int main(void) {
    if (trap_syscall(SYS_getppid) != 0) {
        printf("seccomp-failed errno=%d\\n", errno);
        return 2;
    }
    errno = 0;
    long ret = syscall(SYS_getppid, 0x55);
    int saved = errno;
    printf("blocked ret=%ld errno=%d\\n", ret, saved);
    fflush(stdout);
    return 0;
}
`

// accept 真的能用。父进程用 libc 的 accept() 接（经 PLT，新垫片把它转给 accept4）；带上环境变量 PROBE_BLOCK_ACCEPT 时
// 先装过滤器拦掉 202，和 App 进程一致。
const acceptSource = `#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <netinet/in.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>
${seccompSource}
int main(void) {
    if (getenv("PROBE_BLOCK_ACCEPT") && trap_syscall(SYS_accept) != 0) {
        printf("seccomp-failed errno=%d\\n", errno);
        return 2;
    }
    int listener = socket(AF_INET, SOCK_STREAM, 0);
    struct sockaddr_in address;
    socklen_t length = sizeof address;
    memset(&address, 0, sizeof address);
    address.sin_family = AF_INET;
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    address.sin_port = 0;   /* 端口给 0，内核挑一个空闲的 */
    if (listener < 0 || bind(listener, (struct sockaddr *)&address, sizeof address) != 0 || listen(listener, 4) != 0 ||
        getsockname(listener, (struct sockaddr *)&address, &length) != 0) {
        printf("listen-failed errno=%d\\n", errno);
        return 2;
    }
    pid_t child = fork();
    if (child < 0) {
        printf("fork-failed errno=%d\\n", errno);
        return 2;
    }
    if (child == 0) {
        /* 子进程：连回去发一句。三次握手不等人 accept，发完就走。 */
        int client = socket(AF_INET, SOCK_STREAM, 0);
        if (client >= 0 && connect(client, (struct sockaddr *)&address, sizeof address) == 0)
            send(client, "hello from child", 16, MSG_NOSIGNAL);
        _exit(0);
    }
    struct sockaddr_in peer;
    socklen_t peer_length = sizeof peer;
    memset(&peer, 0, sizeof peer);
    errno = 0;
    int connection = accept(listener, (struct sockaddr *)&peer, &peer_length);
    if (connection < 0) {
        printf("accept-failed errno=%d\\n", errno);
        kill(child, SIGKILL);
        waitpid(child, NULL, 0);
        return 1;
    }
    /* 回的是监听描述符本身就是假成功（老垫片）：它没连着谁，读不到东西，不去读。 */
    int fake = connection == listener;
    struct sockaddr_in name;
    socklen_t name_length = sizeof name;
    memset(&name, 0, sizeof name);
    int named = fake ? -1 : getpeername(connection, (struct sockaddr *)&name, &name_length);
    char text[64];
    ssize_t got = fake ? -1 : read(connection, text, sizeof text - 1);
    if (got > 0) text[got] = 0; else text[0] = 0;
    /* addr 是 accept() 自己填出来的对端地址（验包装有没有把它拷出来），peer 是 getpeername 问出来的。 */
    char address_text[INET_ADDRSTRLEN] = "0.0.0.0", peer_text[INET_ADDRSTRLEN] = "0.0.0.0";
    inet_ntop(AF_INET, &peer.sin_addr, address_text, sizeof address_text);
    inet_ntop(AF_INET, &name.sin_addr, peer_text, sizeof peer_text);
    int status = 0;
    waitpid(child, &status, 0);
    printf("accept connection=%d listener=%d addr=%s:%u peer=%s:%u named=%d read=%zd text=%s child=%d\\n",
           connection, listener,
           address_text, (unsigned)ntohs(peer.sin_port), peer_text, (unsigned)ntohs(name.sin_port), named, got, text,
           WIFEXITED(status) ? WEXITSTATUS(status) : -1);
    fflush(stdout);
    return fake || named != 0 || got <= 0 ? 1 : 0;
}
`
const needed = file => run([readelf, '-d', file]).split('\n').filter(line => line.includes('(NEEDED)')).map(line => line.match(/\[(.+)\]/)[1]).sort()

function extractFromApk(entry, output) {
  const result = spawnSync('unzip', ['-p', oldApk, entry], { maxBuffer: 64 * 1024 * 1024 })
  if (result.status !== 0 || !result.stdout || result.stdout.length === 0) return ''
  fs.writeFileSync(output, result.stdout)
  return output
}

let passed = 0
function test(name, body) {
  body()
  passed++
}

let localApp = ''
try {
  // ── 1. 编探针 ────────────────────────────────────────────────────────────
  const probeDl = buildProbe('probe-dl', probeSource, ['-Wl,--no-as-needed', '-ldl'])
  const probeNoDl = buildProbe('probe-nodl', probeSource, [])
  const probeBlocked = buildProbe('probe-blocked', blockedSource, ['-Wl,--no-as-needed', '-ldl'])
  const probeAccept = buildProbe('probe-accept', acceptSource, ['-Wl,--no-as-needed', '-ldl'])
  test('两个探针按预期链 / 不链 libdl', () => {
    assert.ok(needed(probeDl).includes('libdl.so.2'), `链了 libdl 的探针没有 libdl.so.2：${needed(probeDl).join(' ')}`)
    assert.ok(!needed(probeNoDl).includes('libdl.so.2'), `不链 libdl 的探针却带了 libdl.so.2：${needed(probeNoDl).join(' ')}`)
    for (const [name, file] of [['probe-dl', probeDl], ['probe-nodl', probeNoDl]]) {
      assert.ok(needed(file).includes('libc.so.6'), `${name} 没有链 libc.so.6：${needed(file).join(' ')}`)
      assert.match(run([readelf, '-h', file]), /AArch64/)
      assert.match(run([readelf, '-l', file]), /ld-linux-aarch64\.so\.1/, `${name} 没有 PT_INTERP（护栏认不出它是 glibc 程序）`)
    }
  })

  test('1.6.9 的两个探针（被拦的调用、accept）是 glibc 程序、链了 libdl；accept 那个引用的是 libc 的 accept()', () => {
    for (const [name, file] of [['probe-blocked', probeBlocked], ['probe-accept', probeAccept]]) {
      const libraries = needed(file)
      assert.ok(libraries.includes('libc.so.6') && libraries.includes('libdl.so.2'), `${name} 的依赖不对：${libraries.join(' ')}`)
      assert.match(run([readelf, '-h', file]), /AArch64/)
      assert.match(run([readelf, '-l', file]), /ld-linux-aarch64\.so\.1/, `${name} 没有 PT_INTERP（护栏认不出它是 glibc 程序）`)
    }
    // accept 探针调的是 libc 的 accept()（动态符号，才会绑到垫片的包装上），不是 accept4、更不是自己发系统调用。
    const symbols = run([readelf, '--dyn-syms', '-W', probeAccept]).split('\n')
    const imports = name => symbols.some(line => new RegExp(`\\sUND\\s+${name}(@|\\s|$)`).test(line))
    assert.ok(imports('accept'), 'probe-accept 没有引用 libc 的 accept')
    assert.ok(!imports('accept4'), 'probe-accept 引用了 accept4：那样测不到垫片的包装')
  })

  // ── 2. 规则文件：和引擎用的是同一个生成函数，路径换成设备上的 ────────────────
  localApp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-glibc-app-')))
  for (const dir of ['files/home/.zcode/workspace/ws-probe', 'files/home/.zcode/projects', 'files/run', 'files/logs', 'files/cli', 'files/cli-home', 'files/engine/glibc', 'files/engine/cli-certs', 'cache/tmp']) {
    fs.mkdirSync(path.join(localApp, dir), { recursive: true })
  }
  const rulesFile = require(path.join(root, 'engine/guard-rules.cjs')).writeGuardRules({
    env: { ZCODE_P26_APP_DIR: localApp, ZCODE_P26_FILE_SCOPE: 'downloads', HOME: path.join(localApp, 'files/home'), TMPDIR: path.join(localApp, 'cache/tmp') },
    engineDir: path.join(root, 'engine'),
  })
  assert.ok(rulesFile, '规则文件没有生成')
  const deviceApp = `${deviceDir}/app`
  const deviceEngine = `${deviceApp}/files/engine`
  const deviceRules = path.join(work, 'guard-rules.json')
  fs.writeFileSync(deviceRules, fs.readFileSync(rulesFile, 'utf8')
    .split(JSON.stringify(localApp).slice(1, -1)).join(deviceApp)
    .split(path.join(root, 'engine')).join(deviceEngine))
  assert.ok(JSON.parse(fs.readFileSync(deviceRules, 'utf8')).cliPolicy.tools.python, '规则文件里的 cliPolicy 没有 python 这一条（收窄方案会失败）')

  // ── 3. 推到设备上 ─────────────────────────────────────────────────────────
  const workspace = `${deviceApp}/files/home/.zcode/workspace/ws-probe`
  const glibc = `${deviceEngine}/glibc`
  const loader = `${deviceDir}/libld231.so`
  const newGuard = `${deviceDir}/libzcguard31.so`
  const newShim = `${deviceDir}/libzcshim.so`
  adb('shell', `mkdir -p ${workspace} ${deviceApp}/files/home/.zcode/projects ${deviceApp}/files/logs ${deviceApp}/files/run ${deviceApp}/files/cli ${deviceApp}/files/cli-home ${deviceEngine}/cli-certs ${deviceDir}/old`)
  adb('shell', `echo probe-file > ${workspace}/ok.txt`)
  adb('push', probeDl, probeNoDl, probeBlocked, probeAccept, path.join(prebuilts, 'libzcguard31.so'), path.join(prebuilts, 'libzcshim.so'), path.join(prebuilts, 'libld231.so'), deviceRules, `${deviceDir}/`).trim().split('\n').pop()
  adb('push', glibcDir, `${deviceEngine}/`).trim().split('\n').pop()
  let oldGuard = '', oldShim = ''
  if (fs.existsSync(oldApk)) {
    // 旧库保持原来的文件名放进自己的目录：护栏按名字找同目录下的垫片，改了名它就找不到了。
    const oldLocal = path.join(work, 'old')
    fs.mkdirSync(oldLocal)
    const guard = extractFromApk('lib/arm64-v8a/libzcguard31.so', path.join(oldLocal, 'libzcguard31.so'))
    const shim = extractFromApk('lib/arm64-v8a/libzcshim.so', path.join(oldLocal, 'libzcshim.so'))
    if (guard && shim) {
      oldGuard = `${deviceDir}/old/libzcguard31.so`
      oldShim = `${deviceDir}/old/libzcshim.so`
      adb('push', oldLocal, `${deviceDir}/`).trim().split('\n').pop()
      const listed = adb('shell', `ls -l ${deviceDir}/old/`)
      assert.match(listed, /libzcguard31\.so/, `旧护栏没有推到设备上：\n${listed}`)
      assert.match(listed, /libzcshim\.so/, `旧垫片没有推到设备上：\n${listed}`)
    }
  }
  adb('shell', `chmod 755 ${deviceDir}/probe-dl ${deviceDir}/probe-nodl ${deviceDir}/probe-blocked ${deviceDir}/probe-accept ${loader} ${newGuard} ${newShim}${oldGuard ? ` ${oldGuard} ${oldShim}` : ''}; chmod 644 ${deviceDir}/guard-rules.json`)

  // ── 4. 跑 ────────────────────────────────────────────────────────────────
  // 经加载器跑，环境和启动器给的同一套：LD_PRELOAD 护栏 + 垫片、--library-path 指到 glibc 目录；
  // ZCODE_CLI_TOOL / ZCODE_PROJECT_DIR 是护栏收窄权限要用的（glibc 版加载规则后一律按 cliPolicy 收窄）。
  const attempt = (probe, guard, shim, seconds = 20, environment = '') => {
    const preload = guard ? `LD_PRELOAD=${guard}:${shim} ZCODE_GUARD_RULES=${deviceDir}/guard-rules.json ZCODE_CLI_TOOL=python ZCODE_PROJECT_DIR=${workspace}` : ''
    // 环境变量要交给加载器那个进程（它才是被 exec 的程序，LD_PRELOAD 由它处理）；不能写在 timeout 前面——那样是让
    // bionic 的 timeout 自己去预加载 glibc 的库，当场就报 CANNOT LINK EXECUTABLE。
    const settings = [preload, environment, `PROBE_FILE=${workspace}/ok.txt`].filter(Boolean).join(' ')
    const command = `cd ${deviceDir} && timeout ${seconds} env LD_LIBRARY_PATH=${glibc} ${settings} ${loader} --library-path ${glibc} ${deviceDir}/${path.basename(probe)} 2>&1; echo "exit=$?"`
    const result = spawnSync(adbPath, ['-s', serial, 'shell', command], { encoding: 'utf8', timeout: (seconds + 40) * 1000 })
    if (result.error) throw new Error(`设备上的命令没跑起来：${result.message}`)
    const output = (result.stdout || '').replace(/\r/g, '')
    const match = output.match(/exit=(\d+)\s*$/)
    return { output, code: match ? Number(match[1]) : -1, ok: /probe ok file=\S+ bytes=[1-9]/.test(output) && !!match && Number(match[1]) === 0 }
  }
  const cases = [
    { name: '探针自己（不带护栏）', probe: probeDl, expect: 'ok', always: true },
    { name: '探针自己（不带护栏，不链 libdl）', probe: probeNoDl, expect: 'ok', always: true },
    { name: '链了 libdl 的探针 + 新护栏 + 新垫片', probe: probeDl, guard: newGuard, shim: newShim, expect: 'ok', always: true },
    { name: '不链 libdl 的探针 + 新护栏 + 新垫片', probe: probeNoDl, guard: newGuard, shim: newShim, expect: 'ok', always: true },
    { name: '链了 libdl 的探针 + 旧护栏 + 新垫片（dlsym 里的 calloc 重入分配器 → 自锁卡死）', probe: probeDl, guard: oldGuard, shim: newShim, expect: 'hang' },
    { name: '不链 libdl 的探针 + 新护栏 + 旧垫片（垫片还在用 dlsym）', probe: probeNoDl, guard: newGuard, shim: oldShim, expect: 'fail' },
    { name: '不链 libdl 的探针 + 旧护栏 + 新垫片（护栏还在用 dlsym）', probe: probeNoDl, guard: oldGuard, shim: newShim, expect: 'fail' },
  ]
  const rows = [], problems = []
  let checked = 0
  for (const item of cases) {
    if (!item.always && !oldGuard) { rows.push(`  对照不了  ${item.name}：没取到 1.6.7 的旧库（${oldApk}）`); continue }
    const { output, code, ok } = attempt(item.probe, item.guard, item.shim)
    const verdict = item.expect === 'ok' ? ok : item.expect === 'hang' ? code === 124 : code !== 0 && !ok
    const shown = `exit=${code}${code === 124 ? '（超时被杀）' : ''}`
    rows.push(`  ${verdict ? '符合预期' : '有问题'}  ${item.name}  ${shown}`)
    if (!verdict) problems.push(`── ${item.name}（预期 ${item.expect}）\n${output}`)
    checked++
  }
  console.log(rows.join('\n'))
  assert.deepEqual(problems, [], `有不符合预期的：\n${problems.join('\n')}`)

  // ── 4b. 被拦的调用如实失败、accept 真的能用（1.6.9；见文件头第 3、4 条） ────────────
  // 探针自己装一层 seccomp 来模拟 App 进程的系统调用白名单。被 SIGSYS 杀掉时 shell 报的退出码是 128 + 31，
  // 有的 timeout 原样报信号号，两个都认。
  const killedBySigsys = code => code === 31 || code === 159
  const acceptLine = output => output.match(/^accept connection=(-?\d+) listener=(\d+) addr=(\S+) peer=(\S+) named=(-?\d+) read=(-?\d+) text=(.*) child=(-?\d+)$/m)
  const loopbackPort = text => text.startsWith('127.0.0.1:') && Number(text.slice('127.0.0.1:'.length)) > 0
  const judge = {
    enosys: ({ output }) => /^blocked ret=-1 errno=38$/m.test(output),
    'blocked-fake': ({ output }) => /^blocked ret=85 errno=0$/m.test(output),
    accepted: ({ output, code }) => {
      const line = acceptLine(output)
      // 新的描述符（不是监听那个）；accept 填出来的和 getpeername 问出来的都是 127.0.0.1:非零端口；读到了子进程发的那一句。
      return code === 0 && !!line && Number(line[1]) > 0 && line[1] !== line[2] && loopbackPort(line[3]) && loopbackPort(line[4]) &&
        line[5] === '0' && line[6] === '16' && line[7] === 'hello from child' && line[8] === '0'
    },
    'accept-fake': ({ output }) => { const line = acceptLine(output); return !!line && line[1] === line[2] },
    killed: ({ output, code }) => killedBySigsys(code) && !/^(blocked|accept) /m.test(output),
  }
  const blockedCase = '被拦的系统调用（探针自己拦 getppid，发 syscall(…, 0x55)）'
  const acceptCase = 'libc 的 accept()'
  const newer = [
    { name: `${blockedCase} + 新护栏 + 新垫片：如实失败（-1、ENOSYS）`, probe: probeBlocked, guard: newGuard, shim: newShim, expect: 'enosys', always: true },
    { name: `${blockedCase} + 旧护栏 + 旧垫片（对照：处理函数什么都不做 → 假成功，回第一个参数 0x55、errno 不变）`, probe: probeBlocked, guard: oldGuard, shim: oldShim, expect: 'blocked-fake' },
    { name: `${blockedCase} + 不带护栏和垫片（对照：没有处理函数 → 被 SIGSYS 杀掉）`, probe: probeBlocked, expect: 'killed', always: true },
    { name: `${acceptCase}（探针自己拦掉 202，和 App 进程一致）+ 新护栏 + 新垫片：转给 accept4，接到了`, probe: probeAccept, guard: newGuard, shim: newShim, environment: 'PROBE_BLOCK_ACCEPT=1', expect: 'accepted', always: true },
    { name: `${acceptCase}（拦掉 202）+ 旧护栏 + 旧垫片（对照：假成功，回的是监听描述符本身）`, probe: probeAccept, guard: oldGuard, shim: oldShim, environment: 'PROBE_BLOCK_ACCEPT=1', expect: 'accept-fake' },
    { name: `${acceptCase}（拦掉 202）+ 不带护栏和垫片（对照：被 SIGSYS 杀掉）`, probe: probeAccept, environment: 'PROBE_BLOCK_ACCEPT=1', expect: 'killed', always: true },
    { name: `${acceptCase}（不拦 202 的普通进程）+ 新护栏 + 新垫片：包装在没有白名单的地方也得无害`, probe: probeAccept, guard: newGuard, shim: newShim, expect: 'accepted', always: true },
    { name: `${acceptCase}（不拦 202 的普通进程）+ 旧护栏 + 旧垫片（调试身份下本来就过——以前在设备上测都是绿的，就是这个原因）`, probe: probeAccept, guard: oldGuard, shim: oldShim, expect: 'accepted' },
  ]
  const newerRows = [], newerProblems = []
  let recent = 0
  for (const item of newer) {
    if (!item.always && !oldGuard) { newerRows.push(`  对照不了  ${item.name}：没取到 1.6.7 的旧库（${oldApk}）`); continue }
    const result = attempt(item.probe, item.guard, item.shim, 20, item.environment || '')
    const verdict = judge[item.expect](result)
    const { output, code } = result
    const detail = (output.match(/^(?:blocked|accept) .*/m) || [`exit=${code}${killedBySigsys(code) ? '（被 SIGSYS 杀掉）' : code === 124 ? '（超时被杀）' : ''}`])[0]
    newerRows.push(`  ${verdict ? '符合预期' : '有问题'}  ${item.name}  ${detail}`)
    if (!verdict) newerProblems.push(`── ${item.name}（预期 ${item.expect}）\n${output}`)
    recent++
  }
  console.log(['  ── 1.6.9 新加：安卓 App 进程的系统调用白名单（探针自己装一层 seccomp 来模拟）──', ...newerRows].join('\n'))
  assert.deepEqual(newerProblems, [], `有不符合预期的：\n${newerProblems.join('\n')}`)

  // ── 5. 收窄那一层真的跑了 ────────────────────────────────────────────────
  test('glibc 版护栏加载规则后按 cliPolicy 收窄了（构造函数里那一段 realloc / strdup 也走过了探针的分配器）', () => {
    const log = adb('shell', `cat ${deviceApp}/files/logs/zcguard.log 2>/dev/null`)
    assert.match(log, /外置工具 python：权限已收窄（工作区 .*ws-probe/, `护栏日志里没有收窄的记录：\n${log.slice(-600)}`)
  })

  console.log(`${oldGuard ? '旧库对照做了（取自 dist/tuya-zcode-v1.6.7.apk）' : '没取到 1.6.7 的旧库，这一轮只验了新库、没有对照'}`)
  console.log(`ok：${checked} 个组合 + ${recent} 个组合（1.6.9 新加：被拦的调用如实失败、accept 转给 accept4）+ ${passed} 组检查全部通过（设备 ${adb('shell', 'getprop ro.product.model').trim()}）`)
} finally {
  // 设备上只建过一个自己的目录；删不掉也要说一声，不留探针在别人的手机上。
  try {
    adb('shell', `rm -rf ${deviceDir}; ls ${deviceDir} 2>/dev/null | wc -l`).trim() === '0' || console.error(`设备上的 ${deviceDir} 没有删干净，请手动看一眼`)
  } catch (error) {
    console.error(`清理 ${deviceDir} 失败：${error.message}`)
  }
  fs.rmSync(work, { recursive: true, force: true })
  if (localApp) fs.rmSync(localApp, { recursive: true, force: true })
}
