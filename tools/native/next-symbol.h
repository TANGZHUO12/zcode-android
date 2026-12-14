// 不分配内存的 RTLD_NEXT（1.6.8）。给 glibc 版的护栏（libzcguard31.so）和垫片（libzcshim.so）用。
//
// 为什么不用 dlsym：dlsym 内部要 calloc（存 dlerror 的状态）。程序的分配器如果正在初始化、而初始化途中又调了被我们
// 钩住的函数（实测：官方 rustc 链接的 jemalloc 在 malloc_init_hard 里 open("/etc/malloc.conf")），钩子里再 dlsym 就会
// 重入分配器：同一把 init_lock 上自锁，进程卡死、没有任何输出（cargo 不带 jemalloc，所以没事）。
// 顺带的好处：dlsym 只在 libdl.so.2 里（libc.so.6 不导出它），不链 libdl 的程序（Rust 编出来的就是）一调被钩住的
// 函数就崩（symbol lookup error: undefined symbol: dlsym）。
//
// 做法：按「本库之后的已加载对象」的顺序查符号表（dl_iterate_phdr + GNU/SysV 哈希表），不经过 libdl、不分配内存。
// 语义同 dlsym(RTLD_NEXT, 名字)：本库之后第一个定义了它的对象里的地址；都找不到返回 NULL（和 dlsym 一样）。
//
// 安卓版（bionic）不用这个：那边链着 libdl，没有这两个问题，换掉等于让最关键的那一层重跑全套（docs/01 的 A125）。
//
// 和 dlsym(RTLD_NEXT) 的两处细微差别（判定规则不受影响，但要知道）：
//   1. dl_iterate_phdr 遍历默认命名空间里的全部对象（含 RTLD_LOCAL 的），RTLD_NEXT 只查全局作用域。预加载的护栏和垫片
//      排在程序自己 dlopen 的库前面，所以实际上找到的是同一个对象；只有「排在护栏之后、RTLD_LOCAL、又定义了同名 libc
//      函数」的库才会不一样。
//   2. 查符号表时不看版本（dlsym 也不看），也不解析 IFUNC（dlsym 会调它的解析函数）。被钩的那些名字在 aarch64 的
//      glibc 2.31 里既没有第二个版本、也不是 IFUNC——tools/test-native-guard.cjs 里逐个核对着。
#ifndef ZC_NEXT_SYMBOL_H
#define ZC_NEXT_SYMBOL_H

#if defined(ZC_GLIBC) && !defined(ZC_NEXT_SYMBOL)
#define ZC_NEXT_SYMBOL 1
#endif

#ifdef ZC_NEXT_SYMBOL

#include <elf.h>
#include <link.h>
#include <stdint.h>
#include <string.h>

#ifndef ELF_ST_VISIBILITY
#define ELF_ST_VISIBILITY(other) ((other) & 0x3)
#endif

typedef struct {
    const char *name;
    void *address;
    int passed_self;
} next_symbol_query;

static uint32_t next_symbol_gnu_hash(const char *name) {
    uint32_t hash = 5381;
    for (const unsigned char *p = (const unsigned char *)name; *p; p++) hash = (hash << 5) + hash + *p;
    return hash;
}

static uint32_t next_symbol_sysv_hash(const char *name) {
    uint32_t hash = 0;
    for (const unsigned char *p = (const unsigned char *)name; *p; p++) {
        hash = (hash << 4) + *p;
        uint32_t high = hash & 0xf0000000u;
        if (high) hash ^= high >> 24;
        hash &= ~high;
    }
    return hash;
}

/* 定义了的、而且没藏起来的（DEFAULT / PROTECTED）才算数；只是引用的（UND）不算。 */
static int next_symbol_usable(const ElfW(Sym) *symbol) {
    if (symbol->st_shndx == SHN_UNDEF) return 0;
    unsigned visibility = ELF_ST_VISIBILITY(symbol->st_other);
    return visibility == STV_DEFAULT || visibility == STV_PROTECTED;
}

/* 在一个对象里找 name：先 GNU 哈希表，没有再用 SysV 哈希表。 */
static void *next_symbol_in(const ElfW(Sym) *symtab, const char *strtab, const uint32_t *gnu_hash, const uint32_t *sysv_hash, uintptr_t bias, const char *name) {
    if (gnu_hash) {
        uint32_t buckets_count = gnu_hash[0], symbols_offset = gnu_hash[1], bloom_count = gnu_hash[2], bloom_shift = gnu_hash[3];
        const uintptr_t *bloom = (const uintptr_t *)(const void *)(gnu_hash + 4);
        const uint32_t *buckets = (const uint32_t *)(const void *)(bloom + bloom_count);
        const uint32_t *chain = buckets + buckets_count;
        uint32_t hash = next_symbol_gnu_hash(name);
        const unsigned bits_in_word = (unsigned)(sizeof(uintptr_t) * 8);
        uintptr_t mask = ((uintptr_t)1 << (hash % bits_in_word)) | ((uintptr_t)1 << ((hash >> bloom_shift) % bits_in_word));
        if ((bloom[(hash / bits_in_word) % bloom_count] & mask) != mask) return NULL;
        uint32_t index = buckets[hash % buckets_count];
        if (index < symbols_offset) return NULL; /* 空桶（0）也在这一档 */
        for (;; index++) {
            uint32_t chain_hash = chain[index - symbols_offset];
            if ((chain_hash | 1) == (hash | 1) && strcmp(strtab + symtab[index].st_name, name) == 0 && next_symbol_usable(&symtab[index])) {
                return (void *)(bias + symtab[index].st_value);
            }
            if (chain_hash & 1) return NULL; /* 链尾 */
        }
    }
    if (sysv_hash) {
        uint32_t buckets_count = sysv_hash[0], chain_count = sysv_hash[1];
        const uint32_t *buckets = sysv_hash + 2;
        const uint32_t *chain = buckets + buckets_count;
        for (uint32_t index = buckets[next_symbol_sysv_hash(name) % buckets_count]; index != 0 && index < chain_count; index = chain[index]) {
            if (strcmp(strtab + symtab[index].st_name, name) == 0 && next_symbol_usable(&symtab[index])) {
                return (void *)(bias + symtab[index].st_value);
            }
        }
    }
    return NULL;
}

/*
 * dl_iterate_phdr 的回调：本库自己和它前面的对象跳过（RTLD_NEXT 就是从本库往后找），之后逐个查。
 * 「本库」靠 next_symbol_visit 自己的地址落在哪个对象的 PT_LOAD 段里来认——所以这个函数不许被内联掉，
 * 内联了它的地址可能不在本库里，认自己就会认错。
 */
__attribute__((noinline)) static int next_symbol_visit(struct dl_phdr_info *info, size_t size, void *data) {
    (void)size;
    next_symbol_query *query = (next_symbol_query *)data;
    if (!query->passed_self) {
        for (int i = 0; i < info->dlpi_phnum; i++) {
            const ElfW(Phdr) *phdr = &info->dlpi_phdr[i];
            if (phdr->p_type != PT_LOAD) continue;
            uintptr_t start = (uintptr_t)info->dlpi_addr + (uintptr_t)phdr->p_vaddr;
            if ((uintptr_t)&next_symbol_visit >= start && (uintptr_t)&next_symbol_visit < start + (uintptr_t)phdr->p_memsz) query->passed_self = 1;
        }
        return 0;
    }
    const ElfW(Dyn) *dynamic = NULL;
    for (int i = 0; i < info->dlpi_phnum; i++) {
        const ElfW(Phdr) *phdr = &info->dlpi_phdr[i];
        if (phdr->p_type == PT_DYNAMIC) dynamic = (const ElfW(Dyn) *)((uintptr_t)info->dlpi_addr + (uintptr_t)phdr->p_vaddr);
    }
    if (!dynamic) return 0;
    const ElfW(Sym) *symtab = NULL;
    const char *strtab = NULL;
    const uint32_t *gnu_hash = NULL;
    const uint32_t *sysv_hash = NULL;
    for (const ElfW(Dyn) *entry = dynamic; entry->d_tag != DT_NULL; entry++) {
        /* glibc 在加载时把 d_ptr 改成了绝对地址；没改的（少见）按相对地址补上加载基址。 */
        uintptr_t pointer = (uintptr_t)entry->d_un.d_ptr;
        if (pointer < (uintptr_t)info->dlpi_addr) pointer += (uintptr_t)info->dlpi_addr;
        switch (entry->d_tag) {
            case DT_SYMTAB: symtab = (const ElfW(Sym) *)pointer; break;
            case DT_STRTAB: strtab = (const char *)pointer; break;
            case DT_GNU_HASH: gnu_hash = (const uint32_t *)pointer; break;
            case DT_HASH: sysv_hash = (const uint32_t *)pointer; break;
            default: break;
        }
    }
    if (!symtab || !strtab || (!gnu_hash && !sysv_hash)) return 0;
    void *address = next_symbol_in(symtab, strtab, gnu_hash, sysv_hash, (uintptr_t)info->dlpi_addr, query->name);
    if (address) {
        query->address = address;
        return 1;
    }
    return 0;
}

/* 和 dlsym(RTLD_NEXT, name) 一样：返回本库之后第一个定义了它的对象里的地址；找不到返回 NULL。 */
static void *next_symbol(const char *name) {
    next_symbol_query query = { name, NULL, 0 };
    dl_iterate_phdr(next_symbol_visit, &query);
    return query.address;
}

#endif /* ZC_NEXT_SYMBOL */

#endif /* ZC_NEXT_SYMBOL_H */
