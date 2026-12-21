#!/usr/bin/env node
// mem-budget.h 的宿主模拟测试（1.7.6 安全收紧）：
//   - 正常 45% 预算允许/拒绝；
//   - used + need 的加法溢出边界：need = LONG_MAX 时旧写法会溢出成负数误判允许，新写法必须拒绝；
//   - used > budget / used == budget 边界、负 need 按 0 处理。
//
// 用临时 C 夹具重定向 /proc（fopen/opendir/readdir/closedir/getuid），直接包含 tools/native/mem-budget.h。
// 需要宿主 C 编译器（cc/clang）；没有时明确跳过，不伪造通过。
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const harness = `#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <unistd.h>

static long sim_total_kb = 8388608;
static long sim_rss_kb = 921600;
static long sim_pss_kb = 307200;
static int sim_uid = 10001;

FILE *sim_fopen(const char *path, const char *mode);
DIR *sim_opendir(const char *name);
struct dirent *sim_readdir(DIR *dir);
int sim_closedir(DIR *dir);
uid_t sim_getuid(void);

#define fopen sim_fopen
#define opendir sim_opendir
#define readdir sim_readdir
#define closedir sim_closedir
#define getuid sim_getuid
#include "mem-budget.h"
#undef fopen
#undef opendir
#undef readdir
#undef closedir
#undef getuid

FILE *sim_fopen(const char *path, const char *mode) {
    (void)mode;
    static char buffer[1024];
    if (strcmp(path, "/proc/meminfo") == 0) {
        int n = snprintf(buffer, sizeof buffer, "MemTotal: %ld kB\\nMemAvailable: %ld kB\\n", sim_total_kb, sim_total_kb / 4);
        return fmemopen(buffer, (size_t)n, "r");
    }
    if (strcmp(path, "/proc/101/status") == 0) {
        int n = snprintf(buffer, sizeof buffer,
                         "Name:\\tfake\\nUid:\\t%d\\t%d\\t%d\\t%d\\nVmRSS:\\t%ld kB\\n",
                         sim_uid, sim_uid, sim_uid, sim_uid, sim_rss_kb);
        return fmemopen(buffer, (size_t)n, "r");
    }
    if (strcmp(path, "/proc/101/smaps_rollup") == 0) {
        int n = snprintf(buffer, sizeof buffer, "Pss:\\t%ld kB\\n", sim_pss_kb);
        return fmemopen(buffer, (size_t)n, "r");
    }
    return NULL;
}

static int sim_step = 0;

DIR *sim_opendir(const char *name) {
    if (strcmp(name, "/proc") != 0) return NULL;
    sim_step = 0;
    return (DIR *)calloc(1, 16);
}

struct dirent *sim_readdir(DIR *dir) {
    (void)dir;
    static struct dirent entry;
    memset(&entry, 0, sizeof entry);
    if (sim_step == 0) {
        sim_step = 1;
        strcpy(entry.d_name, "101");
        return &entry;
    }
    if (sim_step == 1) {
        sim_step = 2;
        strcpy(entry.d_name, ".");
        return &entry;
    }
    if (sim_step == 2) {
        sim_step = 3;
        strcpy(entry.d_name, "..");
        return &entry;
    }
    return NULL;
}

int sim_closedir(DIR *dir) {
    free(dir);
    return 0;
}

uid_t sim_getuid(void) { return (uid_t)sim_uid; }

static int failures = 0;
static void check(const char *name, long got, long want) {
    if (got != want) {
        fprintf(stderr, "FAIL %s: got %ld, want %ld\\n", name, got, want);
        failures++;
    } else {
        printf("PASS %s\\n", name);
    }
}

int main(void) {
    long used = -1, budget = -1;
    sim_total_kb = 8388608; sim_rss_kb = 921600; sim_pss_kb = 307200;
    int r = zc_memory_budget_allows(1048576, &used, &budget);
    check("allow2.allowed", r, 1);
    check("allow2.used_kb", used, 307200);
    check("allow2.budget_kb", budget, 3774873);

    sim_total_kb = 4194304; sim_rss_kb = 1572864; sim_pss_kb = 1572864;
    r = zc_memory_budget_allows(1048576, &used, &budget);
    check("deny2.allowed", r, 0);
    check("deny2.used_kb", used, 1572864);
    check("deny2.budget_kb", budget, 1887436);

    // 加法溢出回归：used + LONG_MAX 在旧写法里会溢出成负数（used + need <= budget 误判为真）。
    sim_total_kb = 8388608; sim_rss_kb = 921600; sim_pss_kb = 307200;
    r = zc_memory_budget_allows(LONG_MAX, &used, &budget);
    check("overflow.need_long_max_rejected", r, 0);

    // used 已经用完预算：need=1 拒绝，need=0 允许。
    sim_total_kb = 1000000; sim_rss_kb = 450000; sim_pss_kb = 450000;
    r = zc_memory_budget_allows(1, &used, &budget);
    check("edge.used_equals_budget_need1", r, 0);
    r = zc_memory_budget_allows(0, &used, &budget);
    check("edge.used_equals_budget_need0", r, 1);

    // 负 need 按 0 处理。
    sim_total_kb = 8388608; sim_rss_kb = 921600; sim_pss_kb = 307200;
    r = zc_memory_budget_allows(-5, &used, &budget);
    check("edge.negative_need_treated_zero", r, 1);

    return failures == 0 ? 0 : 1;
}
`;

const scratch = mkdtempSync(join(tmpdir(), "zcode-mem-budget-"));
try {
  const source = join(scratch, "harness.c");
  const binary = join(scratch, "harness");
  writeFileSync(source, harness);
  let compiled = null;
  for (const compiler of [process.env.CC, "cc", "clang"]) {
    if (!compiler) continue;
    const result = spawnSync(
      compiler,
      ["-std=gnu11", "-O2", "-Wall", "-Wextra", "-I", join(root, "tools", "native"), source, "-o", binary],
      { encoding: "utf8" },
    );
    if (result.status === 0 && existsSync(binary)) {
      compiled = { compiler, stderr: result.stderr };
      break;
    }
  }
  if (!compiled) {
    console.log("skip：没有宿主 C 编译器，无法离线运行 mem-budget.h 模拟测试");
    process.exit(0);
  }
  const run = spawnSync(binary, [], { encoding: "utf8" });
  process.stdout.write(run.stdout);
  process.stderr.write(run.stderr);
  if (run.status !== 0) process.exit(run.status ?? 1);
  console.log("ok：mem-budget.h 模拟测试全部通过");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
