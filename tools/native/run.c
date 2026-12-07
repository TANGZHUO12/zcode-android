// 启动器（编出来叫 libzcrun.so，命令名 zc-run）。1.5.8。
//
// C 工程「编出来的程序」其实是一个导出了 main 的共享库：安卓不让 App 执行自己数据目录里的文件
// （SELinux 对 app_data_file 只有 execute、没有 execute_no_trans），只允许加载。所以 tcc 把程序编成 .so，
// 由这里加载后调用它的 main，参数、标准输入输出、退出码都和普通程序一样。
//
// 平时不用手敲它：护栏看到有人要执行这样一个文件，会把那一下转交过来（见 guard.c 的 execve）。
// 只有在护栏不在的场合（比如模型那边把增强保护关了）才需要 `zc-run 程序 参数…`。
//
// 护栏（guard.c）也编在这里面：编出来的程序做的文件访问、它再起的子进程，和模型跑命令守同一套规矩。
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

/** guard.c 里的：这个文件能不能当「程序」加载（必须在允许写的范围里，且不在受保护的目录里）。 */
int zc_guard_allows_load(const char *path);

int main(int argc, char **argv) {
    // 两种调用：zc-run 程序 参数…（手敲）；zc-run -- 程序的名字 程序的真实路径 参数…（护栏转交时用，把用户敲的那个名字带过来）。
    const char *zero;
    const char *target;
    char **rest;
    int rest_count;
    if (argc >= 4 && strcmp(argv[1], "--") == 0) {
        zero = argv[2];
        target = argv[3];
        rest = argv + 4;
        rest_count = argc - 4;
    } else {
        if (argc < 2) {
            fprintf(stderr, "用法：zc-run <编出来的程序> [参数…]\n");
            return 125;
        }
        zero = argv[1];
        target = argv[1];
        rest = argv + 2;
        rest_count = argc - 2;
    }
    char real[PATH_MAX];
    if (!realpath(target, real)) {
        fprintf(stderr, "zc-run：找不到 %s（%s）\n", target, strerror(errno));
        return 127;
    }
    if (!zc_guard_allows_load(real)) {
        fprintf(stderr, "zc-run：不加载 %s：它不在允许的范围里（工作区和设置里允许的文件夹）\n", real);
        return 126;
    }
    void *handle = dlopen(real, RTLD_NOW | RTLD_LOCAL);
    if (!handle) {
        fprintf(stderr, "zc-run：加载 %s 失败：%s\n", real, dlerror());
        return 126;
    }
    void *symbol = dlsym(handle, "main");
    if (!symbol) {
        fprintf(stderr, "zc-run：%s 里没有 main，它不是一个程序（是不是一个普通的库？）\n", real);
        return 126;
    }
    // 程序看到的是自己的名字和它自己的参数，启动器和路径都不露出来。
    char **program_argv = calloc((size_t)rest_count + 2, sizeof(char *));
    if (!program_argv) return 71;
    program_argv[0] = (char *)zero;
    for (int i = 0; i < rest_count; i++) program_argv[i + 1] = rest[i];
    int (*entry)(int, char **, char **) = (int (*)(int, char **, char **))symbol;
    return entry(rest_count + 1, program_argv, environ);
}
