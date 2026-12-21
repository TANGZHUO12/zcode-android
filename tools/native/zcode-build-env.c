/*
 * ZCode CMake/Ninja 并行入口（1.7.6）。
 *
 * 复用同目录 tools/native/mem-budget.h 的「后台进程 PSS 合计 + 本次预留 <= 设备内存 45%」
 * 算法（只读包含）。默认输出 0 / 1 / 2：
 *   - 两路预算够（zc_memory_budget_allows(2 个任务) == 1） -> 2
 *   - 两路不够但一路够（1 个任务 == 1）或读不到 /proc（-1） -> 1（读不到时保守 1）
 *   - 连一路都不够（1 个任务 == 0） -> 0（调用方必须安全失败，不启动构建）
 * 不读取任何环境变量：模型不能靠 ZCODE_BUILD_JOBS / ZCODE_MAX_JOBS / 类似变量提高上限。
 *
 * 由 tools/build-native.sh 编译成 libzcodebuildenv.so；EngineInstaller 链接
 * files/bin/zcode-build-env；zcode-toolchain.cmake、engine/cmake-tools.mjs 与 Ninja wrapper 都调用它取 jobs。
 *
 * 预留估算：每个并行编译/链接任务按 512MB 保守估计（两路 1GB）；这是首版保守值，
 * 真机测得 cc1/cc1plus 峰值后再校准。
 */
#include <stdio.h>
#include <string.h>
#include "mem-budget.h"

#ifdef ZC_SOURCE_FP
__attribute__((used)) static const char zc_source_fp[] = "zc-native-fp: " ZC_SOURCE_FP;
#endif

#define ZCODE_BUILD_JOB_NEED_KB (512L * 1024L)

int main(int argc, char **argv) {
    long used_kb = -1;
    long budget_kb = -1;
    long need_kb = 2 * ZCODE_BUILD_JOB_NEED_KB;
    int allowed = zc_memory_budget_allows(need_kb, &used_kb, &budget_kb);
    int jobs;
    if (allowed == 1) {
        jobs = 2;
    } else if (allowed == -1) {
        jobs = 1;
    } else {
        long used_one = -1;
        long budget_one = -1;
        int one_allowed = zc_memory_budget_allows(ZCODE_BUILD_JOB_NEED_KB, &used_one, &budget_one);
        /* 读不到 /proc 保守 1 路；一路预算都不够才安全失败（0）。 */
        jobs = (one_allowed == 0) ? 0 : 1;
    }
    if (argc > 1 && strcmp(argv[1], "--explain") == 0) {
        printf("jobs=%d allowed=%d used_kb=%ld budget_kb=%ld need_kb=%ld\n",
               jobs, allowed, used_kb, budget_kb, need_kb);
        return 0;
    }
    printf("%d\n", jobs);
    return 0;
}
