// `:python` 进程的原生护栏预加载器（编出来叫 libzcpreload.so）。1.6.1。
//
// 为什么要有它：`:python` 是系统直接拉起来的常驻进程，不在模型命令的进程树里，没有 LD_PRELOAD 带来的
// libzcguard.so。模型把原生扩展写进 App 可写目录，Python 加载它时就直接走 libc，绕开 zcode_runner 的审计钩子
// （和 lxml 那条先例一样）。所以 Python 启动之前，先用这个加载器把 JDK 用的**同一个** libzcguard.so 以
// RTLD_GLOBAL 加载进本进程：之后加载的 libpython3.12.so 和各个包的原生扩展都经过它的 libc 包装，
// 规则读引擎写的同一份 files/run/guard-rules.json。Python 自己的审计钩子保持不动。
//
// 必须赶在 Python.start() 之前：它才加载 libpython3.12.so，护栏进得比它晚就包不住它。安卓的
// System.loadLibrary 是 local 组，所以这里不能直接 loadLibrary("zcguard")，要靠 dlopen 的 RTLD_GLOBAL
// （和 libzcjava.so 加载 libjli 的做法一样）。
//
// 环境变量：ZCODE_GUARD_RULES / ZCODE_GUARD_MODE 在这里设进进程环境，libzcguard.so 的构造函数读它们。
// 失败只往 stderr 写一句，返回非 0——调用方只记日志，不能因此不启动 Python。

#define _GNU_SOURCE
#include <dlfcn.h>
#include <jni.h>
#include <stdio.h>
#include <stdlib.h>

/* 构建时由 tools/build-native.sh 用 -DZC_SOURCE_FP 传进来的源码指纹；--check 靠它核对二进制和源码对得上。 */
#ifdef ZC_SOURCE_FP
__attribute__((used)) static const char zc_source_fp[] = "zc-native-fp: " ZC_SOURCE_FP;
#endif

#define VIS __attribute__((visibility("default")))

/**
 * 设好护栏的环境变量，把 [guardLib] 以 RTLD_NOW | RTLD_GLOBAL 加载进来。
 * 成功返回 0；失败把 dlerror() 写到 stderr 并返回非 0（1 = 参数不全，2 = dlopen 失败）。
 */
VIS int zc_preload(const char *guardLib, const char *rulesPath, const char *mode) {
    if (!guardLib || !guardLib[0]) {
        fprintf(stderr, "libzcpreload：没有给出护栏库的路径\n");
        return 1;
    }
    if (rulesPath && rulesPath[0]) setenv("ZCODE_GUARD_RULES", rulesPath, 1);
    if (mode && mode[0]) setenv("ZCODE_GUARD_MODE", mode, 1);
    dlerror();
    void *handle = dlopen(guardLib, RTLD_NOW | RTLD_GLOBAL);
    if (!handle) {
        const char *error = dlerror();
        fprintf(stderr, "libzcpreload：加载 %s 失败：%s\n", guardLib, error ? error : "未知原因");
        return 2;
    }
    return 0;
}

/** Kotlin 的 NativeGuardPreload.preload；字符串转成 C 的，交给 [zc_preload]。 */
VIS jint Java_com_tangzhuo_zcode_engine_NativeGuardPreload_preload(JNIEnv *env, jclass type, jstring guardLib, jstring rulesPath, jstring mode) {
    (void)type;
    const char *guard = guardLib ? (*env)->GetStringUTFChars(env, guardLib, NULL) : NULL;
    const char *rules = rulesPath ? (*env)->GetStringUTFChars(env, rulesPath, NULL) : NULL;
    const char *modeText = mode ? (*env)->GetStringUTFChars(env, mode, NULL) : NULL;
    jint result = 1;
    if (guard && rules && modeText) result = (jint)zc_preload(guard, rules, modeText);
    if (modeText) (*env)->ReleaseStringUTFChars(env, mode, modeText);
    if (rules) (*env)->ReleaseStringUTFChars(env, rulesPath, rules);
    if (guard) (*env)->ReleaseStringUTFChars(env, guardLib, guard);
    return result;
}
