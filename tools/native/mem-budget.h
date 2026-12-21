// 内存预算的共用小件（1.6.7）：「这个 App 的后台进程加起来不超过设备内存的 45%」那套算法。
// 原来只在 java.c（JDK 启动器）里；CLI 的启动器（ldlaunch.c）也要同一个算法——抽到这里，两边共用，不复制。
// 界面进程不算进预算（A73）。都是 static inline：哪个文件没用到的，不报「没用到」。
//
// 2026-12-15 起「已占多少」按 PSS（/proc/<pid>/smaps_rollup 的 Pss）加，不再把每个进程的 VmRSS 直接相加：
// 这个 App 有好几个 Node 进程（引擎、智能体、MCP 子进程）和 Python / 媒体进程，共享的 60 多 MB libnode
// 那种库页在每个进程的 VmRSS 里都算了一遍，加起来能虚高一倍多（平板实测 RSS 合计 1.5 GB，PSS 合计只有 ~0.67 GB）。
// 老内核没有 smaps_rollup 的退回 VmRSS。
#ifndef ZC_MEM_BUDGET_H
#define ZC_MEM_BUDGET_H

#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <unistd.h>

/** 设备内存（kB）。读不到返回 -1。 */
static inline long mem_total_kb(void) {
    FILE *file = fopen("/proc/meminfo", "r");
    if (!file) return -1;
    char line[256];
    long value = -1;
    while (fgets(line, sizeof line, file)) {
        if (strncmp(line, "MemTotal:", 9) != 0) continue;
        char *end = NULL;
        value = strtol(line + 9, &end, 10);
        if (end == line + 9 || value <= 0) value = -1;
        break;
    }
    fclose(file);
    return value;
}

static inline int read_text_file(const char *path, char *buffer, size_t size) {
    FILE *file = fopen(path, "r");
    if (!file) return 0;
    size_t length = fread(buffer, 1, size - 1, file);
    fclose(file);
    buffer[length] = '\0';
    return 1;
}

/** /proc/<pid>/status：有效 uid（Uid: 那行的第二个数）和 VmRSS（kB）。读不到的项给 -1。 */
static inline long parse_status(const char *text, int *out_uid) {
    long rss = -1;
    int uid = -1;
    const char *line = text;
    while (line && *line) {
        const char *next = strchr(line, '\n');
        size_t length = next ? (size_t)(next - line) : strlen(line);
        if (length > 4 && strncmp(line, "Uid:", 4) == 0) {
            const char *cursor = line + 4;
            while (*cursor == '\t' || *cursor == ' ') cursor++;
            char *end = NULL;
            (void)strtol(cursor, &end, 10); /* 第一个是真实 uid，跳过 */
            if (end != cursor) {
                cursor = end;
                while (*cursor == '\t' || *cursor == ' ') cursor++;
                char *effective_end = NULL;
                long effective = strtol(cursor, &effective_end, 10);
                if (effective_end != cursor) uid = (int)effective;
            }
        } else if (length > 6 && strncmp(line, "VmRSS:", 6) == 0) {
            char *end = NULL;
            long value = strtol(line + 6, &end, 10);
            if (end != line + 6) rss = value;
        }
        line = next ? next + 1 : NULL;
    }
    *out_uid = uid;
    return rss;
}

/** /proc/<pid>/smaps_rollup 里的 Pss（kB）；读不到 / 没有这一行返回 -1。 */
static inline long parse_smaps_pss(const char *text) {
    const char *line = text;
    while (line && *line) {
        if (strncmp(line, "Pss:", 4) == 0) {
            char *end = NULL;
            long value = strtol(line + 4, &end, 10);
            return end != line + 4 ? value : -1;
        }
        const char *next = strchr(line, '\n');
        line = next ? next + 1 : NULL;
    }
    return -1;
}

/**
 * 界面进程不算进内存预算（A73：只算 App 的后台进程）。安卓把它启动成
 * app_process … --nice-name=<包名>；引擎、智能体这些是 --nice-name=<包名>:engine 这种（有冒号）。
 */
static inline int is_ui_process(const char *pid) {
    char path[PATH_MAX];
    int length = snprintf(path, sizeof path, "/proc/%s/cmdline", pid);
    if (length <= 0 || (size_t)length >= sizeof path) return 0;
    FILE *file = fopen(path, "rb");
    if (!file) return 0;
    char buffer[4096];
    size_t size = fread(buffer, 1, sizeof buffer, file);
    fclose(file);
    static const char marker[] = "--nice-name=";
    const size_t marker_length = sizeof marker - 1;
    for (size_t i = 0; i + marker_length < size; i++) {
        if (memcmp(buffer + i, marker, marker_length) != 0) continue;
        const char *name = buffer + i + marker_length;
        size_t limit = size - (i + marker_length);
        size_t name_length = 0;
        while (name_length < limit && name[name_length] != '\0') name_length++;
        if (name_length == 0) continue;
        /* 有冒号的不是界面进程（界面进程就是包名本身）。 */
        return memchr(name, ':', name_length) == NULL;
    }
    return 0;
}

/** 这个 App 的所有进程（有效 uid 和 getuid() 相同的）的 PSS 加起来（读不到 smaps_rollup 的退回 VmRSS）。
 *  一个都读不到就返回 0（不拦）。 */
static inline int processes_used_kb(long *total) {
    DIR *directory = opendir("/proc");
    if (!directory) return 0;
    char *buffer = malloc(32768);
    if (!buffer) {
        closedir(directory);
        return 0;
    }
    long sum = 0;
    int seen = 0;
    int uid = (int)getuid();
    struct dirent *entry;
    while ((entry = readdir(directory))) {
        if (!isdigit((unsigned char)entry->d_name[0])) continue;
        char path[PATH_MAX];
        int length = snprintf(path, sizeof path, "/proc/%s/status", entry->d_name);
        if (length <= 0 || (size_t)length >= sizeof path) continue;
        if (!read_text_file(path, buffer, 32768)) continue;
        int process_uid = -1;
        long rss = parse_status(buffer, &process_uid);
        if (process_uid != uid || rss < 0) continue;
        if (is_ui_process(entry->d_name)) continue;
        long used = -1;
        char pss_path[PATH_MAX];
        int pss_length = snprintf(pss_path, sizeof pss_path, "/proc/%s/smaps_rollup", entry->d_name);
        if (pss_length > 0 && (size_t)pss_length < sizeof pss_path && read_text_file(pss_path, buffer, 32768)) {
            used = parse_smaps_pss(buffer);
        }
        if (used < 0) used = rss;   /* 老内核（4.14 之前）没有 smaps_rollup：照旧用 VmRSS */
        if (used > LONG_MAX - sum) {
            sum = LONG_MAX;
            break;
        }
        sum += used;
        seen++;
    }
    free(buffer);
    closedir(directory);
    if (!seen) return 0;
    *total = sum;
    return 1;
}

/**
 * 45% 的后台内存预算：已占（这个 App 的后台进程 PSS 之和，读不到的退回 VmRSS）+ 这次要用的 [need_kb]，不超过设备内存的 45% 就够。
 * 返回 1 = 够；0 = 不够；-1 = 读不到 /proc（按不拦处理）。[used_kb] / [budget_kb] 带回数字（读不到时是 -1）。
 */
static inline int zc_memory_budget_allows(long need_kb, long *used_kb, long *budget_kb) {
    *used_kb = -1;
    *budget_kb = -1;
    long total_kb = mem_total_kb();
    if (total_kb <= 0) return -1;
    long used = 0;
    if (!processes_used_kb(&used)) return -1;
    long budget = total_kb * 45 / 100;
    *used_kb = used;
    *budget_kb = budget;
    if (need_kb < 0) need_kb = 0;
    /* 不用 used + need_kb（可能加法溢出）：先排除已超预算，再比较剩余额度。 */
    if (used > budget || need_kb > budget - used) return 0;
    return 1;
}

#endif
