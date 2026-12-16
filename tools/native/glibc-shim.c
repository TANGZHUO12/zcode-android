// glibc 程序的垫片（编成安装库目录里的 libzcshim.so，由启动器预加载到「官方 Linux 版」的命令行工具里）。1.6.6。
//
// 安卓给 App 进程的系统调用是白名单式的：466 个里 251 个直接 SIGSYS 杀掉。glibc 2.31 初始化撞上的那一个
// （set_robust_list）已经在取包时打补丁绕开；运行中还会撞上别的（rseq、faccessat2 等）。这个垫片做四件事：
//
//   1. 装 SIGSYS 处理函数：不让内核把整个进程杀掉，把那次调用如实回成「不支持」（-1、errno = ENOSYS）交给程序。
//      **SIG_IGN 不管用**（内核照样杀），必须是装处理函数并返回——施工说明实验 6–9 实测。
//      处理函数返回前必须把上下文里的返回值寄存器（aarch64 的 x0）写成 -ENOSYS，这一步不能省。以前这里写的是
//      「处理函数直接返回，内核就把那次调用改成 ENOSYS」，不对：1.6.9 在 REDMI K100（Android 17）的 App 进程里
//      实测 101 个被拦的号，直接返回的话调用对外返回的是它自己的第一个参数（传 0x55 进去返回 0x55、errno 不变），
//      也就是假成功。调试身份（adb run-as）和 /data/local/tmp 下没有这层白名单，所以以前在那些地方测都是绿的。
//      假成功比失败危险（下面几个都是这台机器上实测的）：accept 返回的是监听描述符本身，程序拿着它当连接用；
//      setuid / setgid / setgroups 返回 0，程序以为自己降了权限；shmget 返回 0，程序拿着 0 当共享内存的 id 往下走；
//      mount / chroot / swapon 返回 0，程序以为真挂上了。所以宁可让调用失败，程序自己的出错分支会处理。
//      （unshare、ptrace、personality 在这台机器上不在白名单外，返回的是内核的真实结果，不受影响。）
//   2. 路径重定向：pkg 打包的程序（libtv 就是）按 /proc/self/exe 读自己的代码，经加载器启动时那个路径指向加载器。
//      启动器用 ZC_OPEN_REDIRECT="<加载器路径>|<程序路径>" 告诉这里，open 到那个路径时改成打开程序自己。
//      只认完全相等的路径（不做前缀匹配，免得误伤）。
//   3. getaddrinfo：安卓没有 /etc/resolv.conf，glibc 解析不了域名。这里自己发 UDP DNS 查询（只做 IPv4 的 A 记录，
//      CNAME 跟着走），DNS 服务器从 ZC_DNS 来（引擎从系统网络里取；没给就用下面的缺省）。没给主机名的时候按 hints 里的
//      AI_PASSIVE 给通配地址或回环地址（1.6.9 加；之前一律回「不认识的名字」，外置 Python 起不了监听服务）。
//   4. accept 转给 accept4（1.6.9 加）：Debian 11 的 glibc（2.31，arm64）里 accept() 发的是老系统调用号 202，
//      安卓 App 进程的白名单里只有 accept4（242）。被拦的调用经第 1 件事回 ENOSYS，所以经 libc 的 accept()
//      接连接的程序，listen 之后一个连接也接不到。直接发 accept4 完全正常（REDMI K100 的 App 进程里实测）。
//      这里把 accept 包一层，里面调真正的 accept4，flags 给 0（和 accept 的语义一致，不替程序加 SOCK_CLOEXEC）。
//      这些老入口里只有 accept 需要这样：别的（epoll_wait → epoll_pwait、poll → ppoll、dup2 → dup3、pipe → pipe2
//      这些）glibc 本来就走的新号。
//
// 怎么介入（2026-12-13 改）：**只有要重定向的那一下才自己发系统调用**，其余原样交给真正的 open / fopen。
// 第一版是所有 open / fopen 都自己实现，fopen 的打开模式要自己解析，"w+" / "a+" 被解成了只写。
// 取「真正的函数」用 next-symbol.h 里的 next_symbol（自己查符号表，不经过 libdl、不分配内存）。1.6.8 之前是
// dlsym(RTLD_NEXT)，当时的注释写「glibc 2.31 把它导出在 libc 里」——那是错的：dlsym 只在 libdl.so.2 里，所以不链 libdl 的
// 程序（Rust 编出来的就是）一调这里的包装就崩；而且 dlsym 内部要 calloc，撞上正在初始化的分配器会自锁卡死（官方 rustc）。
// 加固版本的打开（__open_2 / __openat_2）也包着：编译器开着检查时，只读的 open 会换成这两个，不包的话重定向在这一条路上不生效。
//
// 两条实现约束（施工说明第六节，都是踩出来的）：
//   - 处理函数里不做任何可能失败的事（不分配内存、不写文件、不调别的函数；只改上下文里的返回值寄存器）。
//   - 只做「够用」的 DNS：IPv4 A 记录、单次查询、5 秒超时、两次重试；不用 IPv6、不用 TCP、不做 DNSSEC。

#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <time.h>
#include <ucontext.h>
#include <unistd.h>

/* 这个库只给 glibc 的程序用，所以直接要 next_symbol。 */
#define ZC_NEXT_SYMBOL 1
#include "next-symbol.h"

#ifndef ZC_SOURCE_FP
#define ZC_SOURCE_FP "unknown"
#endif

#define DEFAULT_DNS "223.5.5.5"
#define DNS_TIMEOUT_SECONDS 5
#define DNS_ATTEMPTS 2
#define DNS_MAX_SERVERS 4

/**
 * 这些包装必须导出，程序里的 open / fopen / getaddrinfo 才会绑到它们上。tools/build-native.sh 编这个库时带着
 * -fvisibility=hidden，不一个个标出来就全藏起来了：2026-12-13 查到，在那之前这个库一个符号都没导出，
 * 路径重定向和 DNS 其实是空的，只有构造函数里装的 SIGSYS 处理器起了作用。
 */
#define EXPORT __attribute__((visibility("default")))

/** open 的替身：直接系统调用（只用在要重定向的那一下，不经过 glibc 的 open，免得和路径重定向互相递归）。 */
static int raw_open(const char *path, int flags, mode_t mode) {
    return (int)syscall(SYS_openat, AT_FDCWD, path, flags, mode);
}

/** 真正的 open / openat / fopen（glibc 自己的）。 */
#define REAL(name) (r_##name ? r_##name : (r_##name = (typeof(r_##name))next_symbol(#name)))
#define DEFINE_REAL(type, name, parameters) static type (*r_##name) parameters
DEFINE_REAL(int, open, (const char *, int, ...));
DEFINE_REAL(int, openat, (int, const char *, int, ...));
DEFINE_REAL(int, __open_2, (const char *, int));
DEFINE_REAL(int, __openat_2, (int, const char *, int));
DEFINE_REAL(FILE *, fopen, (const char *, const char *));

/* ── 1. SIGSYS ───────────────────────────────────────────────────────────── */

/**
 * 被白名单拦下的系统调用发的 SIGSYS。把上下文里的返回值寄存器（aarch64 的 x0）写成 -ENOSYS，处理函数返回后
 * 那次调用对外就是「返回 -1、errno = ENOSYS」——glibc 的包装函数和程序自己发的原始系统调用都按失败处理。
 * 不写的话 x0 还是调用时的第一个参数，对外是假成功（实测，见文件头第 1 件）。
 * 这里不做任何可能失败的事：不分配内存、不写文件、不调别的函数，只改这一个寄存器。
 */
static void on_sigsys(int signal, siginfo_t *info, void *context) {
    (void)signal;
    (void)info;
    if (!context) return;
    ucontext_t *saved = (ucontext_t *)context;
    saved->uc_mcontext.regs[0] = (unsigned long long)-ENOSYS;
}

__attribute__((constructor)) static void install_sigsys_handler(void) {
    struct sigaction action;
    memset(&action, 0, sizeof action);
    action.sa_sigaction = on_sigsys;
    sigemptyset(&action.sa_mask);
    // 不加 SA_RESTART：被拦的那次调用不走「被打断后重发」那条路（内核不重启被 seccomp 拦下的调用），
    // 它的返回值就是上面写进上下文的那一个。
    action.sa_flags = SA_SIGINFO;
    sigaction(SIGSYS, &action, NULL);
}

/* ── 2. 路径重定向（给 pkg 打包的程序） ──────────────────────────────────── */

/** 解析 ZC_OPEN_REDIRECT="旧|新"。只认一个映射、只认完全相等。 */
static int redirect_path(const char *path, char *out, size_t capacity) {
    static int loaded = 0;
    static char from[4096], to[4096];
    if (!loaded) {
        loaded = 1;
        const char *value = getenv("ZC_OPEN_REDIRECT");
        const char *bar = value ? strchr(value, '|') : NULL;
        if (bar && (size_t)(bar - value) < sizeof from && strlen(bar + 1) < sizeof to) {
            memcpy(from, value, (size_t)(bar - value));
            from[bar - value] = '\0';
            snprintf(to, sizeof to, "%s", bar + 1);
        }
    }
    if (!from[0] || strcmp(path, from) != 0) return 0;
    snprintf(out, capacity, "%s", to);
    return 1;
}

/** 要重定向的绝对路径换成程序自己的路径。返回 1 表示换了。相对路径不改：重定向只针对那个绝对路径。 */
static int redirected(const char *path, char *out, size_t capacity) {
    return path && path[0] == '/' && redirect_path(path, out, capacity);
}

/** 变参里的第三个参数（创建文件时的权限位）。没有就是 0。 */
static mode_t mode_argument(int flags, va_list arguments) {
    return flags & (O_CREAT | O_TMPFILE) ? (mode_t)va_arg(arguments, int) : 0;
}

static int open_common(const char *path, int flags, mode_t mode) {
    char mapped[4096];
    if (redirected(path, mapped, sizeof mapped)) return raw_open(mapped, flags, mode);
    return REAL(open)(path, flags, mode);
}

/** open 的包装：要重定向的路径换成程序自己的路径，其余原样交给真正的 open。 */
EXPORT int open(const char *path, int flags, ...) {
    va_list arguments;
    va_start(arguments, flags);
    mode_t mode = mode_argument(flags, arguments);
    va_end(arguments);
    return open_common(path, flags, mode);
}

EXPORT int open64(const char *path, int flags, ...) {
    va_list arguments;
    va_start(arguments, flags);
    mode_t mode = mode_argument(flags, arguments);
    va_end(arguments);
    return open_common(path, flags, mode);
}

static int openat_common(int dirfd, const char *path, int flags, mode_t mode) {
    char mapped[4096];
    if (redirected(path, mapped, sizeof mapped)) return (int)syscall(SYS_openat, dirfd, mapped, flags, mode);
    return REAL(openat)(dirfd, path, flags, mode);
}

EXPORT int openat(int dirfd, const char *path, int flags, ...) {
    va_list arguments;
    va_start(arguments, flags);
    mode_t mode = mode_argument(flags, arguments);
    va_end(arguments);
    return openat_common(dirfd, path, flags, mode);
}

EXPORT int openat64(int dirfd, const char *path, int flags, ...) {
    va_list arguments;
    va_start(arguments, flags);
    mode_t mode = mode_argument(flags, arguments);
    va_end(arguments);
    return openat_common(dirfd, path, flags, mode);
}

/*
 * 加固版本的打开：编译器开着检查（_FORTIFY_SOURCE）时，只读的 open / openat 会被换成这两个函数，libc 里它们不走 open / openat。
 * 不包的话，pkg 的程序要是这样读自己（/proc/self/exe 那个路径），重定向就不生效（2026-12-13 查到）。
 * 这里只管重定向：判文件访问归护栏，它在预加载串里排在前面——__open_2 先进护栏的，放行了才轮到这里。
 */
EXPORT int __open_2(const char *path, int flags) {
    char mapped[4096];
    if (redirected(path, mapped, sizeof mapped)) return raw_open(mapped, flags, 0);
    return REAL(__open_2)(path, flags);
}

EXPORT int __openat_2(int dirfd, const char *path, int flags) {
    char mapped[4096];
    if (redirected(path, mapped, sizeof mapped)) return (int)syscall(SYS_openat, dirfd, mapped, flags, 0);
    return REAL(__openat_2)(dirfd, path, flags);
}

EXPORT FILE *fopen(const char *path, const char *mode) {
    char mapped[4096];
    if (redirected(path, mapped, sizeof mapped)) path = mapped;
    return REAL(fopen)(path, mode);
}

EXPORT FILE *fopen64(const char *path, const char *mode) { return fopen(path, mode); }

/* ── 3. getaddrinfo：自己发 UDP DNS（只做 A 记录） ───────────────────────── */

/** 跳过域名前面的点、去掉末尾的点。 */
static void trim_name(const char *in, char *out, size_t capacity) {
    while (*in == '.') in++;
    size_t length = strlen(in);
    while (length > 0 && in[length - 1] == '.') length--;
    if (length >= capacity) length = capacity - 1;
    memcpy(out, in, length);
    out[length] = '\0';
}

/** 名字是不是一个 IPv4 字面量（是的话交给原来的 getaddrinfo，不用查 DNS）。 */
static int is_ipv4_literal(const char *name) {
    struct in_addr address;
    return inet_pton(AF_INET, name, &address) == 1;
}

/** 把 DNS 服务器列表解析出来（ZC_DNS，逗号或空格分隔；可以带 :端口）。 */
static int dns_servers(struct sockaddr_in *servers, int capacity) {
    const char *value = getenv("ZC_DNS");
    if (!value || !value[0]) value = DEFAULT_DNS;
    int count = 0;
    const char *cursor = value;
    while (*cursor && count < capacity) {
        while (*cursor == ',' || *cursor == ' ' || *cursor == ';') cursor++;
        if (!*cursor) break;
        char item[128];
        size_t used = 0;
        while (*cursor && *cursor != ',' && *cursor != ' ' && *cursor != ';' && used + 1 < sizeof item) item[used++] = *cursor++;
        item[used] = '\0';
        char host[128] = {0};
        int port = 53;
        char *colon = strrchr(item, ':');
        if (colon) {
            *colon = '\0';
            port = atoi(colon + 1);
        }
        snprintf(host, sizeof host, "%s", item);
        struct sockaddr_in address;
        memset(&address, 0, sizeof address);
        address.sin_family = AF_INET;
        address.sin_port = htons((uint16_t)port);
        if (inet_pton(AF_INET, host, &address.sin_addr) == 1) servers[count++] = address;
    }
    return count;
}

/** 构造一个 A 记录的查询包，返回长度。 */
static size_t build_query(const char *name, unsigned char *packet, size_t capacity) {
    if (capacity < 512) return 0;
    memset(packet, 0, 12);
    uint16_t identifier = (uint16_t)((getpid() ^ (int)time(NULL)) & 0xffff);
    packet[0] = (unsigned char)(identifier >> 8);
    packet[1] = (unsigned char)(identifier & 0xff);
    packet[2] = 0x01;  // 标准查询、递归期望
    packet[5] = 0x01;  // 一个问题
    size_t used = 12;
    const char *label = name;
    while (*label) {
        const char *dot = strchr(label, '.');
        size_t length = dot ? (size_t)(dot - label) : strlen(label);
        if (length == 0 || length > 63 || used + length + 2 >= capacity) return 0;
        packet[used++] = (unsigned char)length;
        memcpy(packet + used, label, length);
        used += length;
        if (!dot) break;
        label = dot + 1;
    }
    packet[used++] = 0;                 // 名字结束
    packet[used++] = 0;                 // 类型 A
    packet[used++] = 1;
    packet[used++] = 0;                 // 类 IN
    packet[used++] = 1;
    return used;
}

/** 在响应里跳过名字（可能是压缩指针），返回跳过之后的偏移；出错返回 0。 */
static size_t skip_name(const unsigned char *packet, size_t length, size_t offset) {
    while (offset < length) {
        unsigned char piece = packet[offset];
        if (piece == 0) return offset + 1;
        if ((piece & 0xc0) == 0xc0) return offset + 2;  // 压缩指针：两个字节就够
        offset += 1 + piece;
    }
    return 0;
}

/**
 * 查一次：填 [out]（最多 capacity 个地址），返回地址个数；0 是失败。
 * 只处理「回答段里的 A 记录」，跟着 CNAME 走（CNAME 之后的 A 记录都收）。
 */
static int query_a(const char *name, struct in_addr *out, int capacity) {
    struct sockaddr_in servers[DNS_MAX_SERVERS];
    int server_count = dns_servers(servers, DNS_MAX_SERVERS);
    if (server_count == 0) return 0;
    unsigned char query[512];
    size_t query_length = build_query(name, query, sizeof query);
    if (query_length == 0) return 0;
    for (int attempt = 0; attempt < DNS_ATTEMPTS; attempt++) {
        for (int s = 0; s < server_count; s++) {
            int socket_fd = (int)syscall(SYS_socket, AF_INET, SOCK_DGRAM, 0);
            if (socket_fd < 0) continue;
            struct timeval timeout = {DNS_TIMEOUT_SECONDS, 0};
            syscall(SYS_setsockopt, socket_fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof timeout);
            if (syscall(SYS_sendto, socket_fd, query, query_length, 0, &servers[s], sizeof servers[s]) < 0) {
                syscall(SYS_close, socket_fd);
                continue;
            }
            unsigned char answer[2048];
            ssize_t got = syscall(SYS_recvfrom, socket_fd, answer, sizeof answer, 0, NULL, NULL);
            syscall(SYS_close, socket_fd);
            if (got < 12) continue;
            // 事务号要对得上、响应位要开、rcode 要是 0（没有错误）
            if (answer[0] != query[0] || answer[1] != query[1]) continue;
            if ((answer[2] & 0x80) == 0) continue;
            if ((answer[3] & 0x0f) != 0) continue;
            int questions = (answer[4] << 8) | answer[5];
            int answers = (answer[6] << 8) | answer[7];
            size_t offset = skip_name(answer, (size_t)got, 12);
            if (offset == 0) continue;
            offset += 4;  // 类型 + 类
            for (int i = 1; i < questions; i++) {
                offset = skip_name(answer, (size_t)got, offset);
                if (offset == 0) break;
                offset += 4;
            }
            if (offset == 0) continue;
            int found = 0;
            for (int i = 0; i < answers && offset + 10 < (size_t)got; i++) {
                offset = skip_name(answer, (size_t)got, offset);
                if (offset == 0 || offset + 10 > (size_t)got) break;
                int type = (answer[offset] << 8) | answer[offset + 1];
                int length = (answer[offset + 8] << 8) | answer[offset + 9];
                offset += 10;
                if (offset + (size_t)length > (size_t)got) break;
                if (type == 1 && length == 4 && found < capacity) {
                    memcpy(&out[found++], answer + offset, 4);
                }
                offset += (size_t)length;
            }
            if (found > 0) return found;
        }
    }
    return 0;
}

/** 服务名或端口字符串 → 端口号。解析不出来是 0。 */
static int service_port(const char *service) {
    if (!service || !service[0]) return 0;
    int port = atoi(service);
    if (port == 0) {
        struct servent *entry = getservbyname(service, "tcp");
        if (entry) port = ntohs((uint16_t)entry->s_port);
    }
    return port;
}

/**
 * 拼一条 IPv4 的结果：地址、端口，套接字类型按 hints 里给的（没给按 TCP）。
 * 地址紧跟在节点后面、和节点在同一块内存里：glibc 自己的 freeaddrinfo 只一个一个释放节点，不会单独释放 ai_addr。
 */
static struct addrinfo *ipv4_result(struct in_addr address, int port, const struct addrinfo *hints) {
    struct addrinfo *one = calloc(1, sizeof(struct addrinfo) + sizeof(struct sockaddr_in));
    if (!one) return NULL;
    struct sockaddr_in *sock = (struct sockaddr_in *)(one + 1);
    sock->sin_family = AF_INET;
    sock->sin_port = htons((uint16_t)port);
    sock->sin_addr = address;
    one->ai_family = AF_INET;
    one->ai_socktype = hints && hints->ai_socktype ? hints->ai_socktype : SOCK_STREAM;
    one->ai_protocol = hints && hints->ai_protocol ? hints->ai_protocol : 0;
    one->ai_addrlen = sizeof(struct sockaddr_in);
    one->ai_addr = (struct sockaddr *)sock;
    return one;
}

EXPORT int getaddrinfo(const char *node, const char *service, const struct addrinfo *hints, struct addrinfo **result) {
    if (result) *result = NULL;
    if (!node || !node[0]) {
        // 没给主机名：带 AI_PASSIVE 的是要 bind 的通配地址（Python 的 bind(("", 端口))、http.server、Flask 开发服务器都这么调），
        // 给 0.0.0.0；没带的是「连本机」，给 127.0.0.1。1.6.8 及之前这里一律回 EAI_NONAME，外置 Python 起不了任何监听服务。
        if (hints && hints->ai_family == AF_INET6) return EAI_NONAME;  // 这个垫片只做 IPv4
        struct in_addr local;
        local.s_addr = (hints && (hints->ai_flags & AI_PASSIVE)) ? htonl(INADDR_ANY) : htonl(INADDR_LOOPBACK);
        struct addrinfo *one = ipv4_result(local, service_port(service), hints);
        if (!one) return EAI_MEMORY;
        if (result) *result = one;
        return 0;
    }
    if (is_ipv4_literal(node)) {
        // 字面量：自己拼一个结果，免得走 glibc 那条要找 /etc/resolv.conf 的路。
        struct in_addr address;
        inet_pton(AF_INET, node, &address);
        struct addrinfo *one = ipv4_result(address, service_port(service), hints);
        if (!one) return EAI_MEMORY;
        if (result) *result = one;
        return 0;
    }
    if (hints && hints->ai_family == AF_INET6) return EAI_NONAME;  // 这个垫片只做 IPv4
    char name[256];
    trim_name(node, name, sizeof name);
    if (!name[0]) return EAI_NONAME;
    struct in_addr addresses[8];
    int count = query_a(name, addresses, 8);
    if (count == 0) return EAI_NONAME;
    int port = service_port(service);
    struct addrinfo *head = NULL;
    for (int i = count - 1; i >= 0; i--) {
        struct addrinfo *one = ipv4_result(addresses[i], port, hints);
        if (!one) break;
        one->ai_next = head;
        head = one;
    }
    if (!head) return EAI_MEMORY;
    if (result) *result = head;
    return 0;
}

/* ── 4. accept：转给 accept4 ─────────────────────────────────────────────── */

DEFINE_REAL(int, accept4, (int, struct sockaddr *, socklen_t *, int));

/**
 * accept 的包装：调真正的 accept4，flags 给 0（和 accept 的语义一致：不替程序加 SOCK_CLOEXEC / SOCK_NONBLOCK）。
 * 原因见文件头第 4 件。取真正的函数和上面一样走 next_symbol（不经过 libdl、不分配内存）；accept4 在 glibc 里
 * 就是带取消点的那一个，所以线程取消的语义和原来的 accept 一样。
 */
EXPORT int accept(int fd, struct sockaddr *addr, socklen_t *addrlen) {
    return REAL(accept4)(fd, addr, addrlen, 0);
}

// 源码指纹（build-native.sh 的 --check 靠它核对二进制和源码对不对得上）。
__attribute__((used)) const char zc_native_fp[] = "zc-native-fp: " ZC_SOURCE_FP;
