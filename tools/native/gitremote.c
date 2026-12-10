// git 的远端助手和脚本的启动器（1.6.2）。
//
// 为什么要有它：安卓不允许 App 直接 execve 一个「以 #! 开头的脚本」——不管解释器写 /system/bin/sh 还是 App 自带的 bash，
// 都报 `bad interpreter: Permission denied`（2026-12-10 在小米上实测）。而 git 找 git-remote-https / git-submodule
// 这些名字时是**直接执行它们**的，所以这些名字不能是脚本，必须是安装库目录里的 ELF。这个启动器就是那个 ELF：
//
//   git-remote-https / git-remote-http  →  node [--use-env-proxy] <引擎目录>/git-core/git-remote-https.mjs <原参数...>
//   git-submodule 等其它名字            →  bash <引擎目录>/git-core/<名字> <原参数...>
//
// 路径从环境变量拿（EngineEnv 每次启动写，随覆盖安装变）：
//   ZCODE_NODE_BIN        App 自带的 node（安装库目录里的 libdshnode.so）
//   ZCODE_ENGINE_DIR      引擎目录（git-core 在它下面）
//   ZCODE_BASH            自带的 bash（可选；没有就用 PATH 上的 bash）
// 程序里不放任何绝对路径，也不做别的判断——出问题只会是「exec 失败」，把 errno 说清楚。

#include <errno.h>
#include <libgen.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#ifndef ZC_SOURCE_FP
#define ZC_SOURCE_FP "unknown"
#endif

static void fail(const char *what, const char *detail) {
    fprintf(stderr, "fatal: git 启动器：%s%s%s\n", what, detail ? "：" : "", detail ? detail : "");
    exit(127);
}

/** 以 argv 执行 file；失败时把 errno 说清楚（不给手机用户看裸 errno）。 */
static void run(char *const argv[]) {
    execvp(argv[0], argv);
    const char *reason = strerror(errno);
    fprintf(stderr, "fatal: git 启动器：执行 %s 失败：%s\n", argv[0], reason);
    exit(errno == ENOENT ? 127 : 126);
}

/** 按名字选一条路：git-remote-* 跑 node，别的名字跑 bash + git-core 下的同名脚本。 */
int main(int argc, char **argv) {
    (void)argc;
    if (!argv[0] || !argv[0][0]) fail("没有拿到程序名", NULL);
    // basename 可能改字符串，拷一份。
    char name[256];
    snprintf(name, sizeof name, "%s", argv[0]);
    const char *base = basename(name);

    const char *engine = getenv("ZCODE_ENGINE_DIR");
    if (!engine || !engine[0]) fail("没有设 ZCODE_ENGINE_DIR", NULL);
    const char *node = getenv("ZCODE_NODE_BIN");
    if (!node || !node[0]) node = "node";

    if (strcmp(base, "git-remote-https") == 0 || strcmp(base, "git-remote-http") == 0) {
        char helper[4096];
        if (snprintf(helper, sizeof helper, "%s/git-core/git-remote-https.mjs", engine) >= (int)sizeof helper) {
            fail("引擎目录太长", engine);
        }
        // node --use-env-proxy <helper> <原来的参数…>（git 传给远端助手的是「远端名 地址」）
        char **next = calloc((size_t)argc + 4, sizeof(char *));
        if (!next) fail("内存不够", NULL);
        int n = 0;
        next[n++] = (char *)node;
        next[n++] = (char *)"--use-env-proxy";
        next[n++] = helper;
        for (int i = 1; i < argc; i++) next[n++] = argv[i];
        next[n] = NULL;
        run(next);
    }

    // 其它：git 自带的脚本（git-submodule 之类）。直接 exec 脚本会被系统拒，交给 bash 读它。
    const char *bash = getenv("ZCODE_BASH");
    if (!bash || !bash[0]) bash = "bash";
    char script[4096];
    if (snprintf(script, sizeof script, "%s/git-core/%s", engine, base) >= (int)sizeof script) {
        fail("引擎目录太长", engine);
    }
    char **next = calloc((size_t)argc + 3, sizeof(char *));
    if (!next) fail("内存不够", NULL);
    int n = 0;
    next[n++] = (char *)bash;
    next[n++] = script;
    for (int i = 1; i < argc; i++) next[n++] = argv[i];
    next[n] = NULL;
    run(next);
}

// 源码指纹（build-native.sh 的 --check 靠它核对二进制和源码对不对得上）。
__attribute__((used)) const char zc_native_fp[] = "zc-native-fp: " ZC_SOURCE_FP;
