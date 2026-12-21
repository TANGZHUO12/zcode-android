/*
 * ZCode CMake 项目依赖目录助手（1.7.6）。
 *
 * 作用：由 zcode-toolchain.cmake 调用，为当前项目准备：
 *   <files>/home/.zcode/projects/<sha256(项目根目录) 前 16 位>/cmake/{fetchcontent,cpm}
 * 并在项目缓存桶 <files>/home/.zcode/projects/<hash>/ 写 `project` 标记，供
 * 「设置 → 项目管理」(ProjectCaches) 识别。算法与 engine/project-tools.mjs /
 * project-deps.mjs 保持一致：
 *   - 项目根目录取 ZCODE_PROJECT_DIR；没有则由 --pwd（getcwd，真实 PWD）提供；
 *   - /data/user/0 与 /data/data 别名统一归一成 /data/data（与 JS/Kotlin/CMake 一致）；
 *   - 哈希 = sha256(root)（无换行）前 16 位十六进制，由 CMake string(SHA256) 传入并在本程序回算核对；
 *   - --files 必须正好由项目根推出（<files>/home/.zcode/workspace/<项目> 对应的 <files>），
 *     重复参数一律拒绝；
 *   - 根目录/缓存路径必须绝对、规范化、无 `.`/`..`/双斜杠/尾斜杠/控制字符；
 *   - files 下面的路径组件（home/.zcode/projects/<hash>/cmake/...）遇到软链
 *     或非目录一律拒绝，绝不跟随写出去；
 *   - FetchContent / CPM 路径若显式给了当前项目桶内的安全路径则保留，否则强制
 *     用 <bucket>/cmake/fetchcontent、<bucket>/cmake/cpm 默认值。
 *
 * 由 tools/build-native.sh 编译成 libzcprojectenv.so，EngineInstaller 链接 files/bin/zcode-project-env。
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

#include "cli-policy.h"

#ifdef ZC_SOURCE_FP
__attribute__((used)) static const char zc_source_fp[] = "zc-native-fp: " ZC_SOURCE_FP;
#endif

#define ZCODE_PATH_MAX 8192

static int fail_msg(char *err, size_t errsz, const char *fmt, const char *a, const char *b) {
    if (err && errsz) snprintf(err, errsz, fmt, a ? a : "", b ? b : "");
    return -1;
}

static int has_bad_chars(const char *path) {
    for (const unsigned char *p = (const unsigned char *)path; *p; ++p) {
        if (*p < 0x20 || *p == 0x7f || *p == ';') return 1;
    }
    return 0;
}

/* 校验路径是绝对、规范化、无异常段；不访问文件系统。 */
static int validate_absolute_path(const char *path, char *err, size_t errsz) {
    if (!path || !path[0]) return fail_msg(err, errsz, "%s", "路径为空", NULL);
    if (path[0] != '/') return fail_msg(err, errsz, "不是绝对路径：%s", path, NULL);
    if (has_bad_chars(path)) return fail_msg(err, errsz, "路径含控制字符或分号：%s", path, NULL);
    size_t len = strlen(path);
    if (len + 1 > ZCODE_PATH_MAX) return fail_msg(err, errsz, "路径太长：%s", path, NULL);
    if (len > 1 && path[len - 1] == '/') return fail_msg(err, errsz, "路径不能以 / 结尾：%s", path, NULL);
    const char *p = path;
    while (*p) {
        if (*p != '/') return fail_msg(err, errsz, "路径内部有异常字符：%s", path, NULL);
        p++;
        if (*p == '/') return fail_msg(err, errsz, "路径里有连续斜杠：%s", path, NULL);
        if (!*p) break;
        const char *start = p;
        while (*p && *p != '/') p++;
        size_t n = (size_t)(p - start);
        if ((n == 1 && start[0] == '.') || (n == 2 && start[0] == '.' && start[1] == '.')) {
            return fail_msg(err, errsz, "路径里不允许 . 或 ..：%s", path, NULL);
        }
    }
    return 0;
}

static int path_exists_or_err(const char *path, struct stat *st, int *exists, char *err, size_t errsz) {
    if (lstat(path, st) == 0) {
        *exists = 1;
        return 0;
    }
    if (errno == ENOENT) {
        *exists = 0;
        return 0;
    }
    return fail_msg(err, errsz, "无法检查路径 %s：%s", path, strerror(errno));
}

static int path_inside_dir(const char *path, const char *dir) {
    size_t n = strlen(dir);
    if (strncmp(path, dir, n) != 0) return 0;
    return path[n] == '\0' || path[n] == '/';
}

/* 项目根目录归一化：安卓上 /data/user/0/<包名> 和 /data/data/<包名> 是同一处，
 * 和 project-tools.mjs / project-deps.mjs / ProjectCaches.kt / zcode-toolchain.cmake 一致统一成 /data/data。 */
static int normalize_project_root(const char *in, char *out, size_t capacity) {
    if (!in || !out || capacity == 0) return -1;
    static const char from[] = "/data/user/0";
    size_t from_length = sizeof from - 1;
    int written;
    if (strncmp(in, from, from_length) == 0 && (in[from_length] == '/' || in[from_length] == 0)) {
        written = snprintf(out, capacity, "/data/data%s", in + from_length);
    } else {
        written = snprintf(out, capacity, "%s", in);
    }
    return written > 0 && (size_t)written < capacity ? 0 : -1;
}

/* 从项目根推出对应的 App files 根，只接受 <files>/home/.zcode/workspace/<项目> 之下的路径；
 * 返回的目录名必须正好是 files，避免 --files 被指到 Download 或其它根。 */
static int derive_files_from_root(const char *root, char *out, size_t capacity) {
    static const char marker[] = "/home/.zcode/workspace/";
    const char *at = strstr(root, marker);
    if (!at || at == root) return -1;
    const char *leaf = at + sizeof marker - 1;
    if (!leaf[0] || strcmp(leaf, ".") == 0 || strcmp(leaf, "..") == 0) return -1;
    size_t length = (size_t)(at - root);
    if (length == 0 || length + 1 > capacity) return -1;
    memcpy(out, root, length);
    out[length] = '\0';
    const char *base = strrchr(out, '/');
    if (!base || strcmp(base + 1, "files") != 0) return -1;
    return 0;
}

/* files 目录必须存在、是目录、本身不是软链（允许它上面的系统别名如 /data/user/0）。 */
static int validate_files_dir(const char *files, char *err, size_t errsz) {
    if (validate_absolute_path(files, err, errsz) != 0) return -1;
    struct stat st;
    int exists = 0;
    if (path_exists_or_err(files, &st, &exists, err, errsz) != 0) return -1;
    if (!exists) return fail_msg(err, errsz, "files 目录不存在：%s", files, NULL);
    if (S_ISLNK(st.st_mode)) return fail_msg(err, errsz, "拒绝软链 files 目录：%s", files, NULL);
    if (!S_ISDIR(st.st_mode)) return fail_msg(err, errsz, "files 不是目录：%s", files, NULL);
    return 0;
}

/* 检查 path 中位于 files 之下的每个已有组件：不能是软链，必须是目录。缺失的尾部允许后续创建。 */
static int check_no_symlink_below(const char *files, const char *path, char *err, size_t errsz) {
    if (!path_inside_dir(path, files)) return fail_msg(err, errsz, "路径不在受控 files 目录内：%s", path, NULL);
    size_t files_len = strlen(files);
    if (strlen(path) == files_len) return 0;
    char prefix[ZCODE_PATH_MAX];
    int length = snprintf(prefix, sizeof prefix, "%s", files);
    if (length <= 0 || (size_t)length >= sizeof prefix) return fail_msg(err, errsz, "路径太长：%s", path, NULL);
    const char *p = path + files_len;
    while (*p == '/') p++;
    while (*p) {
        const char *slash = strchr(p, '/');
        size_t n = slash ? (size_t)(slash - p) : strlen(p);
        if (strlen(prefix) + 1 + n + 1 >= sizeof prefix) return fail_msg(err, errsz, "路径太长：%s", path, NULL);
        strcat(prefix, "/");
        strncat(prefix, p, n);
        struct stat st;
        int exists = 0;
        if (path_exists_or_err(prefix, &st, &exists, err, errsz) != 0) return -1;
        if (exists) {
            if (S_ISLNK(st.st_mode)) return fail_msg(err, errsz, "拒绝软链路径组件：%s", prefix, NULL);
            if (!S_ISDIR(st.st_mode)) return fail_msg(err, errsz, "路径组件不是目录：%s", prefix, NULL);
        } else {
            break;
        }
        if (!slash) break;
        p = slash + 1;
        while (*p == '/') p++;
    }
    return 0;
}

/* 在 files 之下逐段创建目录，遇到软链/非目录立刻拒绝。 */
static int ensure_dir_below(const char *files, const char *path, char *err, size_t errsz) {
    if (!path_inside_dir(path, files)) return fail_msg(err, errsz, "路径不在受控 files 目录内：%s", path, NULL);
    size_t files_len = strlen(files);
    char prefix[ZCODE_PATH_MAX];
    int length = snprintf(prefix, sizeof prefix, "%s", files);
    if (length <= 0 || (size_t)length >= sizeof prefix) return fail_msg(err, errsz, "路径太长：%s", path, NULL);
    const char *p = path + files_len;
    while (*p == '/') p++;
    while (*p) {
        const char *slash = strchr(p, '/');
        size_t n = slash ? (size_t)(slash - p) : strlen(p);
        if (strlen(prefix) + 1 + n + 1 >= sizeof prefix) return fail_msg(err, errsz, "路径太长：%s", path, NULL);
        strcat(prefix, "/");
        strncat(prefix, p, n);
        struct stat st;
        int exists = 0;
        if (path_exists_or_err(prefix, &st, &exists, err, errsz) != 0) return -1;
        if (exists) {
            if (S_ISLNK(st.st_mode)) return fail_msg(err, errsz, "拒绝软链路径组件：%s", prefix, NULL);
            if (!S_ISDIR(st.st_mode)) return fail_msg(err, errsz, "路径组件不是目录：%s", prefix, NULL);
        } else {
            if (mkdir(prefix, 0700) != 0) {
                return fail_msg(err, errsz, "创建目录失败 %s：%s", prefix, strerror(errno));
            }
            if (lstat(prefix, &st) != 0 || !S_ISDIR(st.st_mode) || S_ISLNK(st.st_mode)) {
                return fail_msg(err, errsz, "创建后的路径不是真实目录：%s", prefix, NULL);
            }
        }
        if (!slash) break;
        p = slash + 1;
        while (*p == '/') p++;
    }
    return 0;
}

static int join_path(const char *a, const char *b, char *out, size_t outsz, char *err, size_t errsz) {
    int n = snprintf(out, outsz, "%s/%s", a, b);
    if (n <= 0 || (size_t)n >= outsz) return fail_msg(err, errsz, "路径太长（拼接 %s）", a, NULL);
    return 0;
}

static int read_small_file(const char *path, char *buffer, size_t size) {
    FILE *file = fopen(path, "r");
    if (!file) return -1;
    size_t length = fread(buffer, 1, size - 1, file);
    int failed = ferror(file);
    fclose(file);
    if (failed) return -1;
    buffer[length] = '\0';
    return (int)length;
}

/* project 标记：与 project-tools / project-deps 一致，内容为项目根目录 + 换行；拒绝软链/目录。 */
static int write_project_marker(const char *bucket, const char *root, char *err, size_t errsz) {
    char marker[ZCODE_PATH_MAX];
    if (join_path(bucket, "project", marker, sizeof marker, err, errsz) != 0) return -1;
    struct stat st;
    int exists = 0;
    if (path_exists_or_err(marker, &st, &exists, err, errsz) != 0) return -1;
    if (exists) {
        if (S_ISLNK(st.st_mode)) return fail_msg(err, errsz, "拒绝软链 project 标记：%s", marker, NULL);
        if (!S_ISREG(st.st_mode)) return fail_msg(err, errsz, "project 标记不是普通文件：%s", marker, NULL);
        char buffer[ZCODE_PATH_MAX];
        int length = read_small_file(marker, buffer, sizeof buffer);
        if (length >= 0) {
            while (length > 0 && (buffer[length - 1] == '\n' || buffer[length - 1] == '\r')) buffer[--length] = '\0';
            if (strcmp(buffer, root) == 0) return 0; /* 内容一样不动 mtime */
        }
    }
    char temp[ZCODE_PATH_MAX];
    int n = snprintf(temp, sizeof temp, "%s/.project.tmp.%ld", bucket, (long)getpid());
    if (n <= 0 || (size_t)n >= sizeof temp) return fail_msg(err, errsz, "project 标记临时路径太长", NULL, NULL);
    int fd = open(temp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0600);
    if (fd < 0) return fail_msg(err, errsz, "无法创建 project 临时标记 %s：%s", temp, strerror(errno));
    size_t root_len = strlen(root);
    char payload[ZCODE_PATH_MAX];
    int payload_len = snprintf(payload, sizeof payload, "%s\n", root);
    if (payload_len <= 0 || (size_t)payload_len >= sizeof payload) {
        close(fd);
        unlink(temp);
        return fail_msg(err, errsz, "project 标记内容太长", NULL, NULL);
    }
    ssize_t written = write(fd, payload, (size_t)payload_len);
    int close_result = close(fd);
    if (written != payload_len || close_result != 0) {
        unlink(temp);
        return fail_msg(err, errsz, "写 project 标记失败：%s", strerror(errno), NULL);
    }
    (void)root_len;
    if (rename(temp, marker) != 0) {
        int saved = errno;
        unlink(temp);
        return fail_msg(err, errsz, "替换 project 标记失败：%s", strerror(saved), NULL);
    }
    return 0;
}

/* 选择 FETCHCONTENT_BASE_DIR / CPM_SOURCE_CACHE：
 *   - 空 -> 默认值；
 *   - 显式且在当前项目桶的 cmake 目录下、无软链/异常 -> 保留；
 *   - 显式为异常路径、软链或越出 <bucket>/cmake -> 拒绝（返回错误）。
 * 缓存只允许落在当前项目桶的 cmake 下面，不能借环境变量/缓存参数跑到别处。 */
static int choose_cache_path(const char *label, const char *candidate, const char *default_path,
                             const char *cmake_dir, const char *files, char *out, size_t outsz,
                             char *err, size_t errsz) {
    if (!candidate || !candidate[0]) {
        if (strlen(default_path) + 1 > outsz) return fail_msg(err, errsz, "%s 默认路径太长", label, NULL);
        strcpy(out, default_path);
        return check_no_symlink_below(files, out, err, errsz);
    }
    if (validate_absolute_path(candidate, err, errsz) != 0) {
        char tmp[ZCODE_PATH_MAX];
        snprintf(tmp, sizeof tmp, "%s（%s）", label, candidate);
        return fail_msg(err, errsz, "拒绝异常路径：%s", tmp, NULL);
    }
    size_t cmake_len = strlen(cmake_dir);
    if (strlen(candidate) <= cmake_len || !path_inside_dir(candidate, cmake_dir)) {
        char tmp[ZCODE_PATH_MAX];
        snprintf(tmp, sizeof tmp, "%s（%s）", label, candidate);
        return fail_msg(err, errsz, "缓存路径必须在当前项目桶的 cmake 目录下，拒绝越界：%s", tmp, NULL);
    }
    if (check_no_symlink_below(files, candidate, err, errsz) != 0) return -1;
    if (strlen(candidate) + 1 > outsz) return fail_msg(err, errsz, "%s 路径太长", label, NULL);
    strcpy(out, candidate);
    return 0;
}

static int valid_hash(const char *hash) {
    if (!hash || strlen(hash) != 16) return 0;
    for (const char *p = hash; *p; ++p) {
        if (!((*p >= '0' && *p <= '9') || (*p >= 'a' && *p <= 'f'))) return 0;
    }
    return 1;
}

static int do_pwd(void) {
    char cwd[ZCODE_PATH_MAX];
    if (!getcwd(cwd, sizeof cwd)) {
        fprintf(stderr, "zcode-project-env：取不到真实当前目录：%s\n", strerror(errno));
        return 1;
    }
    char normalized[ZCODE_PATH_MAX];
    if (normalize_project_root(cwd, normalized, sizeof normalized) != 0) {
        fprintf(stderr, "zcode-project-env：当前目录路径太长\n");
        return 1;
    }
    printf("%s\n", normalized);
    return 0;
}

static int do_normalize(int argc, char **argv) {
    if (argc != 3) {
        fprintf(stderr, "zcode-project-env：--normalize 需要且只需要一个路径参数\n");
        return 2;
    }
    char normalized[ZCODE_PATH_MAX];
    if (normalize_project_root(argv[2], normalized, sizeof normalized) != 0) {
        fprintf(stderr, "zcode-project-env：路径太长\n");
        return 2;
    }
    printf("%s\n", normalized);
    return 0;
}

static int do_prepare(int argc, char **argv) {
    const char *files = NULL;
    const char *root = NULL;
    const char *hash = NULL;
    const char *fc_candidate = "";
    const char *cpm_candidate = "";
    int seen_files = 0, seen_root = 0, seen_hash = 0, seen_fc = 0, seen_cpm = 0;
    for (int i = 1; i < argc; i++) {
        const char *arg = argv[i];
        if (strcmp(arg, "--prepare") == 0) continue;
        if (i + 1 >= argc) {
            fprintf(stderr, "zcode-project-env：参数 %s 缺少值\n", arg);
            return 2;
        }
        const char *value = argv[++i];
        if (strcmp(arg, "--files") == 0) {
            if (seen_files++) { fprintf(stderr, "zcode-project-env：重复参数 --files\n"); return 2; }
            files = value;
        } else if (strcmp(arg, "--project-root") == 0) {
            if (seen_root++) { fprintf(stderr, "zcode-project-env：重复参数 --project-root\n"); return 2; }
            root = value;
        } else if (strcmp(arg, "--hash") == 0) {
            if (seen_hash++) { fprintf(stderr, "zcode-project-env：重复参数 --hash\n"); return 2; }
            hash = value;
        } else if (strcmp(arg, "--fetchcontent") == 0) {
            if (seen_fc++) { fprintf(stderr, "zcode-project-env：重复参数 --fetchcontent\n"); return 2; }
            fc_candidate = value;
        } else if (strcmp(arg, "--cpm") == 0) {
            if (seen_cpm++) { fprintf(stderr, "zcode-project-env：重复参数 --cpm\n"); return 2; }
            cpm_candidate = value;
        } else {
            fprintf(stderr, "zcode-project-env：不认识的参数 %s\n", arg);
            return 2;
        }
    }
    if (!files || !root || !hash) {
        fprintf(stderr, "zcode-project-env：--files、--project-root、--hash 都是必需的\n");
        return 2;
    }
    char err[1024];
    err[0] = '\0';
    char normalized_root[ZCODE_PATH_MAX];
    if (normalize_project_root(root, normalized_root, sizeof normalized_root) != 0) {
        fail_msg(err, sizeof err, "项目根路径太长：%s", root, NULL);
        goto fail;
    }
    root = normalized_root;
    if (validate_files_dir(files, err, sizeof err) != 0) goto fail;
    if (!valid_hash(hash)) {
        fail_msg(err, sizeof err, "项目哈希不是 16 位小写十六进制：%s", hash, NULL);
        goto fail;
    }
    if (validate_absolute_path(root, err, sizeof err) != 0) goto fail;
    char expected_files[ZCODE_PATH_MAX];
    if (derive_files_from_root(root, expected_files, sizeof expected_files) != 0) {
        fail_msg(err, sizeof err, "项目根不是 App 工作区根（应为 <files>/home/.zcode/workspace/<项目>）：%s", root, NULL);
        goto fail;
    }
    char normalized_files[ZCODE_PATH_MAX];
    if (normalize_project_root(files, normalized_files, sizeof normalized_files) != 0) {
        fail_msg(err, sizeof err, "files 目录路径太长：%s", files, NULL);
        goto fail;
    }
    if (strcmp(normalized_files, expected_files) != 0) {
        fail_msg(err, sizeof err, "--files 必须是项目根对应的 App files 根（期望 %s，收到 %s）", expected_files, normalized_files);
        goto fail;
    }
    char computed_hash[17];
    zc_sha256_hex16(root, computed_hash);
    if (strcmp(hash, computed_hash) != 0) {
        fail_msg(err, sizeof err, "项目哈希与归一化项目根不匹配（期望 %s，收到 %s）", computed_hash, hash);
        goto fail;
    }
    struct stat root_st;
    int root_exists = 0;
    if (path_exists_or_err(root, &root_st, &root_exists, err, sizeof err) != 0) goto fail;
    if (!root_exists) {
        fail_msg(err, sizeof err, "项目根目录不存在：%s", root, NULL);
        goto fail;
    }
    if (S_ISLNK(root_st.st_mode)) {
        fail_msg(err, sizeof err, "拒绝软链项目根目录：%s", root, NULL);
        goto fail;
    }
    if (!S_ISDIR(root_st.st_mode)) {
        fail_msg(err, sizeof err, "项目根目录不是目录：%s", root, NULL);
        goto fail;
    }

    char projects[ZCODE_PATH_MAX], bucket[ZCODE_PATH_MAX], cmake_dir[ZCODE_PATH_MAX];
    char default_fc[ZCODE_PATH_MAX], default_cpm[ZCODE_PATH_MAX];
    char chosen_fc[ZCODE_PATH_MAX], chosen_cpm[ZCODE_PATH_MAX];
    if (join_path(files, "home/.zcode/projects", projects, sizeof projects, err, sizeof err) != 0) goto fail;
    if (join_path(projects, hash, bucket, sizeof bucket, err, sizeof err) != 0) goto fail;
    if (join_path(bucket, "cmake", cmake_dir, sizeof cmake_dir, err, sizeof err) != 0) goto fail;
    if (join_path(cmake_dir, "fetchcontent", default_fc, sizeof default_fc, err, sizeof err) != 0) goto fail;
    if (join_path(cmake_dir, "cpm", default_cpm, sizeof default_cpm, err, sizeof err) != 0) goto fail;

    if (check_no_symlink_below(files, bucket, err, sizeof err) != 0) goto fail;
    if (check_no_symlink_below(files, cmake_dir, err, sizeof err) != 0) goto fail;
    if (choose_cache_path("FETCHCONTENT_BASE_DIR", fc_candidate, default_fc, cmake_dir, files,
                          chosen_fc, sizeof chosen_fc, err, sizeof err) != 0) goto fail;
    if (choose_cache_path("CPM_SOURCE_CACHE", cpm_candidate, default_cpm, cmake_dir, files,
                          chosen_cpm, sizeof chosen_cpm, err, sizeof err) != 0) goto fail;

    /* 先检查 project 标记（存在时）：是软链/非普通文件就拒绝，然后才创建/写任何东西。 */
    char marker_path[ZCODE_PATH_MAX];
    if (join_path(bucket, "project", marker_path, sizeof marker_path, err, sizeof err) != 0) goto fail;
    {
        struct stat marker_st;
        int marker_exists = 0;
        if (path_exists_or_err(marker_path, &marker_st, &marker_exists, err, sizeof err) != 0) goto fail;
        if (marker_exists) {
            if (S_ISLNK(marker_st.st_mode)) {
                fail_msg(err, sizeof err, "拒绝软链 project 标记：%s", marker_path, NULL);
                goto fail;
            }
            if (!S_ISREG(marker_st.st_mode)) {
                fail_msg(err, sizeof err, "project 标记不是普通文件：%s", marker_path, NULL);
                goto fail;
            }
        }
    }

    if (ensure_dir_below(files, bucket, err, sizeof err) != 0) goto fail;
    if (ensure_dir_below(files, cmake_dir, err, sizeof err) != 0) goto fail;
    if (ensure_dir_below(files, chosen_fc, err, sizeof err) != 0) goto fail;
    if (ensure_dir_below(files, chosen_cpm, err, sizeof err) != 0) goto fail;
    if (write_project_marker(bucket, root, err, sizeof err) != 0) goto fail;

    printf("ZCODE_PROJECT_ROOT=%s\n", root);
    printf("ZCODE_PROJECT_HASH=%s\n", hash);
    printf("ZCODE_PROJECT_DEPS_ROOT=%s\n", cmake_dir);
    printf("ZCODE_FETCHCONTENT_BASE_DIR=%s\n", chosen_fc);
    printf("ZCODE_CPM_SOURCE_CACHE=%s\n", chosen_cpm);
    return 0;

fail:
    fprintf(stderr, "zcode-project-env：%s\n", err[0] ? err : "未知错误");
    return 2;
}

int main(int argc, char **argv) {
    if (argc == 2 && strcmp(argv[1], "--pwd") == 0) return do_pwd();
    if (argc >= 2 && strcmp(argv[1], "--normalize") == 0) return do_normalize(argc, argv);
    if (argc >= 2 && strcmp(argv[1], "--prepare") == 0) return do_prepare(argc, argv);
    fprintf(stderr, "用法：zcode-project-env --pwd | --normalize <path> | --prepare --files <files> --project-root <root> --hash <hash> [--fetchcontent <path>] [--cpm <path>]\n");
    return 2;
}
