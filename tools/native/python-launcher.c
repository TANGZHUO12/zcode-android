// Python 的启动器（编成安装库目录里的 libzcpython.so）。1.6.4。
//
// 为什么要有它：Python 跑在 App 的 `:python` 进程里，这个进程是系统拉起来的，没法在启动前给它设 LD_PRELOAD，
// 所以原生护栏贴不到它的 libc 门口——Python 里带原生代码的库（SQLite 的 ATTACH、ssl 的证书加载）能绕开
// Python 那一层的检查，读写范围外的文件（2026-12-11 实测）。
//
// 现在的做法和 node 一样：由我们自己的进程**执行**这个启动器，执行前在环境里放好 LD_PRELOAD=libzcguard.so，
// 护栏就排在 libpython 和所有扩展前面，按真实路径拦得住任何原生代码。
//
// 运行时不链接 libpython：用 dlopen 按安装库目录里的路径打开（打包时不需要在编译机上拿到 Python 库）。
// 之后调 Py_BytesMain——和系统自带的 python3 程序同一个入口，参数、退出码、标准输入输出都一样。

#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#ifndef ZC_SOURCE_FP
#define ZC_SOURCE_FP "unknown"
#endif

int main(int argc, char **argv) {
    char exe[PATH_MAX];
    ssize_t length = readlink("/proc/self/exe", exe, sizeof exe - 1);
    if (length <= 0) {
        fprintf(stderr, "libzcpython：读不到自己的路径：%s\n", strerror(errno));
        return 127;
    }
    exe[length] = '\0';
    char *slash = strrchr(exe, '/');
    if (slash) *slash = '\0';
    char library[PATH_MAX];
    // 库名跟着 App 里的 Python 版本走（app/build.gradle.kts 的 chaquopy version = "3.13"）：
    // Chaquopy 把运行时放在安装库目录里，3.13 的名字是 libpython3.13.so（3.12 时是 libpython3.12.so）。
    if (snprintf(library, sizeof library, "%s/libpython3.13.so", exe) >= (int)sizeof library) {
        fprintf(stderr, "libzcpython：安装库目录太长\n");
        return 127;
    }
    void *handle = dlopen(library, RTLD_NOW | RTLD_GLOBAL);
    if (!handle) {
        fprintf(stderr, "libzcpython：打开 %s 失败：%s\n", library, dlerror());
        return 127;
    }
    int (*entry)(int, char **) = (int (*)(int, char **))dlsym(handle, "Py_BytesMain");
    if (!entry) {
        fprintf(stderr, "libzcpython：%s 里找不到 Py_BytesMain\n", library);
        return 127;
    }
    // CPython 按 argv[0] 找它的前缀；把程序名写成 python，免得它按 libzcpython.so 的路径乱猜。
    char *python_argv[argc + 1];
    python_argv[0] = (char *)"python";
    for (int i = 1; i < argc; i++) python_argv[i] = argv[i];
    python_argv[argc] = NULL;
    return entry(argc, python_argv);
}

// 源码指纹（build-native.sh 的 --check 靠它核对二进制和源码对不对得上）。
__attribute__((used)) const char zc_native_fp[] = "zc-native-fp: " ZC_SOURCE_FP;
