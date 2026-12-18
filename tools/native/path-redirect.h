// 目录级路径重定向的纯字符串逻辑（glibc 垫片和电脑上的小测试共用）。不碰系统调用、不分配内存。
//
// 规则串来自启动器设的 ZC_PATH_REDIRECT："<前缀>|<真实目标>;<前缀>|<真实目标>…"（最多 4 对，启动器那边已经核过）。
// 这里把 [path] 按路径段匹配前缀：
//   /usr/share/zoneinfo/UTC  → <目标>/UTC
//   /usr/share/zoneinfo      → <目标>
//   /usr/share/zoneinfo2/x   → 不匹配（前缀后面不是 / 或结束，不做子串匹配）
// 不合法的那对跳过（两段都非空、都以 / 开头、没有控制字符）；拼出来超过 [capacity] 也不改。
#ifndef ZC_PATH_REDIRECT_H
#define ZC_PATH_REDIRECT_H

#include <stddef.h>
#include <string.h>

/** [start, start+length) 是不是合法的一段：非空、以 / 开头、没有控制字符。 */
static int zc_path_redirect_segment_ok(const char *start, size_t length) {
    if (!start || length == 0 || start[0] != '/') return 0;
    for (size_t i = 0; i < length; i++) {
        unsigned char byte = (unsigned char)start[i];
        if (byte < 0x20 || byte == 0x7f) return 0;
    }
    return 1;
}

/**
 * 按 [rules]（ZC_PATH_REDIRECT 的值）把绝对路径 [path] 映射到 [out]，成功返回 1；不匹配、规则不合法或放不下返回 0。
 * [rules] 为空或 NULL 时返回 0（没设变量时行为和原来一样）。
 */
static int zc_path_redirect_map(const char *rules, const char *path, char *out, size_t capacity) {
    if (!rules || !rules[0] || !path || path[0] != '/' || !out || capacity == 0) return 0;
    size_t path_length = strlen(path);
    const char *cursor = rules;
    while (*cursor) {
        const char *item_end = strchr(cursor, ';');
        size_t item_length = item_end ? (size_t)(item_end - cursor) : strlen(cursor);
        const char *bar = memchr(cursor, '|', item_length);
        if (bar) {
            size_t prefix_length = (size_t)(bar - cursor);
            const char *target = bar + 1;
            size_t target_length = item_length - prefix_length - 1;
            if (zc_path_redirect_segment_ok(cursor, prefix_length) && zc_path_redirect_segment_ok(target, target_length)) {
                if (path_length >= prefix_length && memcmp(path, cursor, prefix_length) == 0) {
                    char next = path[prefix_length];  // path_length == prefix_length 时这里是 '\0'
                    if (next == '\0' || next == '/') {
                        size_t rest_length = path_length - prefix_length;
                        if (target_length + rest_length < capacity) {
                            memcpy(out, target, target_length);
                            memcpy(out + target_length, path + prefix_length, rest_length + 1);
                            return 1;
                        }
                    }
                }
            }
        }
        if (!item_end) break;
        cursor = item_end + 1;
    }
    return 0;
}

#endif
