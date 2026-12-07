// ar / ranlib（编出来叫 libzcar.so）。1.5.8。
//
// 一个最小版的 ar，给 C 工程打静态库（Makefile 里的 `ar rcs libfoo.a a.o b.o`）。
// 不用 Termux 的 binutils：那一套解包 19 MB，这里一百来 KB 就够了。tcc 认这种归档（它逐个成员加载，不靠符号索引），
// 所以一定要写符号索引（见下面 save）——没有它 tcc 一个成员都不加载。ranlib 和 rcs 里的 s 因此也是名副其实的。
//
// 支持的用法（POSIX 的写法，开头带不带 - 都行）：
//   ar rcs 库.a 成员…    建 / 更新（同名成员替换；c = 悄悄建；s = 不报错）
//   ar q 库.a 成员…      追加
//   ar d 库.a 成员…      删成员
//   ar t 库.a            列出成员
//   ar x 库.a [成员…]    取出来（放到当前目录）
//   ranlib 库.a          什么都不做（库不存在就建一个空的）
// 归档格式照 GNU ar：长文件名用「//」长名表加「/偏移」的写法，tcc 认这种。

/* 构建时由 tools/build-native.sh 用 -DZC_SOURCE_FP 传进来的源码指纹；--check 靠它核对二进制和源码对得上。 */
#ifdef ZC_SOURCE_FP
__attribute__((used)) static const char zc_source_fp[] = "zc-native-fp: " ZC_SOURCE_FP;
#endif

#define _GNU_SOURCE
#include <errno.h>
#include <libgen.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>


// 读目标文件（ELF）只要这几个常量，自己写上，不依赖 <elf.h>（Mac 上没有这个头，这样这个文件在电脑上也能编来调）。
#define ZC_ELF_MAGIC "\177ELF"
#define ZC_ELF_MAGIC_SIZE 4
#define ZC_SECTION_SYMBOL_TABLE 2  // SHT_SYMTAB

static uint16_t read16(const unsigned char *p) { return (uint16_t)(p[0] | (p[1] << 8)); }
static uint32_t read32(const unsigned char *p) { return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24); }
static uint64_t read64(const unsigned char *p) { return (uint64_t)read32(p) | ((uint64_t)read32(p + 4) << 32); }

struct Member {
    char *name;
    unsigned char *data;
    size_t size;
    mode_t mode;
};

static struct Member *members;
static size_t member_count;
static const char *program = "ar";

static void fail(const char *message, const char *detail) {
    fprintf(stderr, "%s：%s%s%s\n", program, message, detail ? "：" : "", detail ? detail : "");
    exit(1);
}

static void remember(struct Member member) {
    members = realloc(members, (member_count + 1) * sizeof(struct Member));
    if (!members) fail("内存不够", NULL);
    members[member_count++] = member;
}

/** 读文件的全部内容；不存在返回 -1。 */
static unsigned char *slurp(const char *path, size_t *size) {
    FILE *file = fopen(path, "rb");
    if (!file) return NULL;
    fseek(file, 0, SEEK_END);
    long length = ftell(file);
    if (length < 0) { fclose(file); return NULL; }
    fseek(file, 0, SEEK_SET);
    unsigned char *data = malloc((size_t)length + 1);
    if (!data) { fclose(file); fail("内存不够", path); }
    size_t read = fread(data, 1, (size_t)length, file);
    fclose(file);
    data[read] = 0;
    *size = read;
    return data;
}

/** 从 60 字节的头里取一个十进制数（两头可能有空格）。 */
static size_t field_number(const char *text, size_t length) {
    char buffer[32];
    size_t used = 0;
    for (size_t i = 0; i < length && used + 1 < sizeof buffer; i++) buffer[used++] = text[i];
    buffer[used] = 0;
    return (size_t)strtoul(buffer, NULL, 10);
}

/** 把一个已有的归档读进来（没有就当空的）。 */
static void load(const char *path) {
    size_t size = 0;
    unsigned char *whole = slurp(path, &size);
    if (!whole) { if (errno != ENOENT) fail("读不了", path); return; }
    if (size < 8 || memcmp(whole, "!<arch>\n", 8) != 0) fail("不是一个归档", path);
    const char *long_names = NULL;
    size_t long_names_size = 0;
    size_t offset = 8;
    while (offset + 60 <= size) {
        const unsigned char *header = whole + offset;
        if (header[58] != '`' || header[59] != '\n') fail("归档坏了（头的结尾不对）", path);
        char name[17];
        memcpy(name, header, 16);
        name[16] = 0;
        size_t data_size = field_number((const char *)header + 48, 10);
        size_t body = offset + 60;
        if (body + data_size > size) fail("归档坏了（成员比文件还长）", path);
        char *member_name = NULL;
        unsigned char *data = whole + body;
        size_t content = data_size;
        if (name[0] == '/' && name[1] == '/') {
            // GNU 的长名表：记下来，后面「/偏移」的成员到这里取名字。
            long_names = (const char *)data;
            long_names_size = data_size;
        } else if (name[0] == '/' && name[1] == ' ') {
            // GNU 的符号索引：不认，跳过（我们也不写）。
        } else if (name[0] == '/' && name[1] >= '0' && name[1] <= '9') {
            size_t at = (size_t)strtoul(name + 1, NULL, 10);
            if (!long_names || at >= long_names_size) fail("归档坏了（长名表对不上）", path);
            const char *end = memchr(long_names + at, '/', long_names_size - at);
            size_t length = end ? (size_t)(end - (long_names + at)) : strlen(long_names + at);
            member_name = strndup(long_names + at, length);
        } else if (strncmp(name, "__.SYMDEF", 9) == 0 || strncmp(name, "#1/", 3) == 0) {
            // BSD 的索引 / BSD 的长名写法：不认（我们写出来的是 GNU 的）。
        } else {
            // 普通的名字：到第一个空格或者斜杠为止。
            size_t length = strcspn(name, " /");
            member_name = strndup(name, length);
        }
        if (member_name) {
            // 权限那一栏是八进制（GNU ar 的写法）；按十进制读会把 644 读成另一组权限。
            char mode_text[16];
            memcpy(mode_text, header + 40, 8);
            mode_text[8] = 0;
            struct Member member = { member_name, malloc(content + 1), content, (mode_t)strtoul(mode_text, NULL, 8) };
            if (!member.data) fail("内存不够", NULL);
            memcpy(member.data, data, content);
            member.data[content] = 0;
            remember(member);
        }
        offset = body + data_size + (data_size & 1);
    }
    free(whole);
}

/** 写成员头：60 字节。数字一律**靠左**写、后面补空格（GNU ar 的写法）：读的一方有的会把一栏的最后一个字符
 *  当成填充清掉（tcc 就是这样读大小的），靠右写的话清掉的正好是末位数字。 */
static void write_header(FILE *file, const char *stored, size_t stored_length, mode_t mode, size_t size) {
    char header[60];
    memset(header, ' ', sizeof header);
    memcpy(header, stored, stored_length < 16 ? stored_length : 16);
    char number[32];
    memcpy(header + 16, "0", 1);  // 修改时间统一写 0：同样的内容每次打出来是同一个库
    memcpy(header + 28, "0", 1);  // 属主
    memcpy(header + 34, "0", 1);  // 属组
    // 权限要如实写：ar x 取出来的时候按它设权限。写成 0 的话取出来的文件谁都读不了（开发机测试抓到的）。
    snprintf(number, sizeof number, "%o", (unsigned)(mode ? mode : 0644));
    memcpy(header + 40, number, strlen(number) < 8 ? strlen(number) : 8);
    snprintf(number, sizeof number, "%zu", size);
    memcpy(header + 48, number, strlen(number) < 10 ? strlen(number) : 10);
    header[58] = '`';
    header[59] = '\n';
    fwrite(header, 1, 60, file);
}

/* ── 符号索引 ─────────────────────────────────────────────────────────────
 * 库开头那张表：这个库里定义了哪些符号、各在哪个成员里（「/」那个成员）。tcc 读库只认它——
 * 按这张表挑「正好用得上」的成员加载；没有这张表，它一个成员都不加载。格式是 GNU 的（SysV）：
 * 4 字节的大端数 N，然后 N 个 4 字节的大端数（各成员头的位置），然后 N 个以 \0 结尾的符号名。 */

struct Exported {
    char *name;
    size_t member;
};

/** 把一个目标文件（ELF）里定义的全局符号记下来：别的文件要引用的就是这些。 */
static void collect_symbols(size_t member_index, struct Exported **exported, size_t *exported_count) {
    const unsigned char *data = members[member_index].data;
    size_t size = members[member_index].size;
    if (size < 64 || memcmp(data, ZC_ELF_MAGIC, ZC_ELF_MAGIC_SIZE) != 0 || data[4] != 2 || data[5] != 1) return;
    uint64_t section_offset = read64(data + 40);
    uint64_t section_entry = read16(data + 58);  // 每个节头多大（2 字节）
    uint64_t section_count = read16(data + 60);  // 有几个节头（2 字节）
    if (!section_offset || !section_entry || section_count > 4096 || section_offset + section_count * section_entry > size) return;
    for (uint64_t i = 0; i < section_count; i++) {
        const unsigned char *section = data + section_offset + i * section_entry;
        if (read32(section + 4) != ZC_SECTION_SYMBOL_TABLE) continue;
        uint64_t table_offset = read64(section + 24);
        uint64_t table_size = read64(section + 32);
        uint32_t string_section = read32(section + 40);
        if (!table_offset || table_size < 24 || table_offset + table_size > size || string_section >= section_count) continue;
        const unsigned char *strings_section_header = data + section_offset + string_section * section_entry;
        uint64_t strings_offset = read64(strings_section_header + 24);
        uint64_t strings_size = read64(strings_section_header + 32);
        if (!strings_offset || strings_offset + strings_size > size) continue;
        for (uint64_t at = 0; at + 24 <= table_size; at += 24) {
            const unsigned char *symbol = data + table_offset + at;
            uint32_t name_at = read32(symbol);
            unsigned char information = symbol[4];
            unsigned char binding = information >> 4;
            uint16_t defined = read16(symbol + 6);
            if ((binding != 1 && binding != 2) || !defined || !name_at || name_at >= strings_size) continue;  // 只要全局 / 弱的、定义了的
            const char *name = (const char *)(data + strings_offset + name_at);
            if (!name[0]) continue;
            struct Exported entry = { strdup(name), member_index };
            *exported = realloc(*exported, (*exported_count + 1) * sizeof(struct Exported));
            if (!*exported) fail("内存不够", NULL);
            (*exported)[(*exported_count)++] = entry;
        }
    }
}

static void put_be32(unsigned char *out, uint32_t value) {
    out[0] = (unsigned char)(value >> 24);
    out[1] = (unsigned char)(value >> 16);
    out[2] = (unsigned char)(value >> 8);
    out[3] = (unsigned char)value;
}

/** 把现在的成员写出去（先写临时文件再改名，写到一半不会留下一个坏库）。 */
static void save(const char *path) {
    char temporary[4096];
    snprintf(temporary, sizeof temporary, "%s.tmp.%d", path, (int)getpid());
    FILE *file = fopen(temporary, "wb");
    if (!file) fail("写不了", path);
    // 长名表：名字超过 15 个字符（或者带空格）的都在这里。
    char table[65536];
    size_t table_size = 0;
    size_t *offsets = calloc(member_count ? member_count : 1, sizeof(size_t));
    if (!offsets) fail("内存不够", NULL);
    for (size_t i = 0; i < member_count; i++) {
        const char *name = members[i].name;
        if (strlen(name) > 15 || strchr(name, ' ')) {
            offsets[i] = table_size;
            size_t length = strlen(name);
            if (table_size + length + 2 > sizeof table) fail("成员名太长", name);
            memcpy(table + table_size, name, length);
            table_size += length;
            table[table_size++] = '/';
            table[table_size++] = '\n';
        }
    }
    // 符号索引：每个成员里定义的全局符号，和它所在的成员头的位置。
    struct Exported *exported = NULL;
    size_t exported_count = 0;
    for (size_t i = 0; i < member_count; i++) collect_symbols(i, &exported, &exported_count);
    size_t names_size = 0;
    for (size_t i = 0; i < exported_count; i++) names_size += strlen(exported[i].name) + 1;
    size_t index_size = 4 + exported_count * 4 + names_size;
    unsigned char *index = malloc(index_size + 1);
    if (!index) fail("内存不够", NULL);
    memset(index, 0, index_size + 1);

    // 先算每个成员头在文件里的位置：魔数 8 + （符号索引）+（长名表）+ 逐个成员。
    size_t cursor = 8;
    if (exported_count) cursor += 60 + index_size + (index_size & 1);
    if (table_size) cursor += 60 + table_size + (table_size & 1);
    size_t *positions = calloc(member_count ? member_count : 1, sizeof(size_t));
    if (!positions) fail("内存不够", NULL);
    for (size_t i = 0; i < member_count; i++) {
        positions[i] = cursor;
        cursor += 60 + members[i].size + (members[i].size & 1);
    }
    put_be32(index, (uint32_t)exported_count);
    unsigned char *offsets_out = index + 4;
    char *names_out = (char *)index + 4 + exported_count * 4;
    for (size_t i = 0; i < exported_count; i++) {
        put_be32(offsets_out + i * 4, (uint32_t)positions[exported[i].member]);
        size_t length = strlen(exported[i].name) + 1;
        memcpy(names_out, exported[i].name, length);
        names_out += length;
    }

    fwrite("!<arch>\n", 1, 8, file);
    if (exported_count) {
        write_header(file, "/", 1, 0, index_size);
        fwrite(index, 1, index_size, file);
        if (index_size & 1) fputc('\n', file);
    }
    if (table_size) {
        write_header(file, "//", 2, 0, table_size + (table_size & 1));
        fwrite(table, 1, table_size, file);
        if (table_size & 1) fputc('\n', file);
    }
    for (size_t i = 0; i < member_count; i++) {
        char stored[24];
        if (offsets[i] || strlen(members[i].name) > 15 || strchr(members[i].name, ' ')) snprintf(stored, sizeof stored, "/%zu", offsets[i]);
        else snprintf(stored, sizeof stored, "%s/", members[i].name);
        write_header(file, stored, strlen(stored), members[i].mode ? members[i].mode : 0644, members[i].size);
        fwrite(members[i].data, 1, members[i].size, file);
        if (members[i].size & 1) fputc('\n', file);
    }
    for (size_t i = 0; i < exported_count; i++) free(exported[i].name);
    free(exported);
    free(index);
    free(offsets);
    free(positions);
    if (fflush(file) != 0 || fclose(file) != 0) fail("写不了", temporary);
    if (rename(temporary, path) != 0) {
        unlink(temporary);
        fail("改名失败", path);
    }
}

static ssize_t find(const char *name) {
    for (size_t i = 0; i < member_count; i++) if (strcmp(members[i].name, name) == 0) return (ssize_t)i;
    return -1;
}

int main(int argc, char **argv) {
    program = basename(argv[0]);
    const char *keys;
    const char *archive;
    char **operands;
    int operand_count;
    if (strcmp(program, "ranlib") == 0) {
        if (argc < 2) fail("用法：ranlib 库.a", NULL);
        keys = "s";
        archive = argv[1];
        operands = NULL;
        operand_count = 0;
    } else {
        if (argc < 3) fail("用法：ar rcs 库.a 成员…（r 建/更新、d 删、t 列出、x 取出）", NULL);
        keys = argv[1];
        if (keys[0] == '-') keys++;
        archive = argv[2];
        operands = argv + 3;
        operand_count = argc - 3;
    }
    int remove = strchr(keys, 'd') != NULL, extract = strchr(keys, 'x') != NULL, print = strchr(keys, 'p') != NULL;
    int list = strchr(keys, 't') != NULL, append = strchr(keys, 'q') != NULL, replace = strchr(keys, 'r') != NULL;
    int verbose = strchr(keys, 'v') != NULL;
    if (!remove && !extract && !print && !list && !append && !replace && strchr(keys, 's')) {
        // 只有 s（ranlib）：库里没有要索引的，什么都不用做。
        FILE *probe = fopen(archive, "rb");
        if (probe) fclose(probe);
        else save(archive);
        return 0;
    }
    if (!remove && !extract && !print && !list && !append && !replace) fail("不知道要做什么（r / q / d / t / x / p）", keys);
    load(archive);

    if (list || print || extract) {
        for (size_t i = 0; i < member_count; i++) {
            int wanted = operand_count == 0;
            for (int k = 0; k < operand_count && !wanted; k++) wanted = strcmp(operands[k], members[i].name) == 0;
            if (!wanted) continue;
            if (list) printf("%s\n", members[i].name);
            if (print) fwrite(members[i].data, 1, members[i].size, stdout);
            if (extract) {
                FILE *out = fopen(members[i].name, "wb");
                if (!out) fail("写不了", members[i].name);
                fwrite(members[i].data, 1, members[i].size, out);
                fclose(out);
                chmod(members[i].name, members[i].mode ? members[i].mode : 0644);
            }
        }
        return 0;
    }

    int changed = 0;
    if (remove) {
        for (int k = 0; k < operand_count; k++) {
            ssize_t at = find(operands[k]);
            if (at < 0) { fprintf(stderr, "%s：库里没有 %s\n", program, operands[k]); continue; }
            free(members[at].name);
            free(members[at].data);
            memmove(members + at, members + at + 1, (member_count - (size_t)at - 1) * sizeof(struct Member));
            member_count--;
            changed = 1;
        }
    }
    if (replace || append) {
        for (int k = 0; k < operand_count; k++) {
            const char *path = operands[k];
            size_t size = 0;
            unsigned char *data = slurp(path, &size);
            if (!data) fail("读不了成员文件", path);
            char *name = basename((char *)path);
            struct stat status;
            mode_t mode = stat(path, &status) == 0 ? status.st_mode & 0777 : 0644;
            ssize_t at = replace ? find(name) : -1;
            if (at >= 0) {
                free(members[at].data);
                members[at].data = data;
                members[at].size = size;
                members[at].mode = mode;
                if (verbose) printf("r - %s\n", name);
            } else {
                struct Member member = { strdup(name), data, size, mode };
                remember(member);
                if (verbose) printf("a - %s\n", name);
            }
            changed = 1;
        }
    }
    if (changed) save(archive);
    return 0;
}
