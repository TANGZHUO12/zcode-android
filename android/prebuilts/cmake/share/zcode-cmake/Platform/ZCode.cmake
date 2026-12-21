# ZCode 目标平台规则（1.7.6 内置）
#
# 目标不是 Linux PIE，而是当前 zcode-run 能加载的“导出 main 的共享库”：
#   add_executable(foo foo.c) -> build/foo.so
#   zc-run build/foo.so [参数...]
#
# 做法是覆盖正式 CMake 的 C/CXX executable link rule（CMAKE_C_LINK_EXECUTABLE /
# CMAKE_CXX_LINK_EXECUTABLE）并设置 CMAKE_EXECUTABLE_SUFFIX ".so"，没有伪造编译器
# 检测结果，也没有改 CMAKE_C_COMPILER_WORKS。普通 add_executable 与 zcode_add_program
# 因此走同一条真实 Ninja 链接规则；add_library(SHARED) 仍走正常共享库规则，供 jniLibs。

if(_ZCODE_PLATFORM_INCLUDED)
  return()
endif()
set(_ZCODE_PLATFORM_INCLUDED TRUE)

# ELF/共享库基础规则来自上游 Linux 平台模块；查找根路径再由工具链限制到 stable sysroot。
include(Platform/Linux)

# 宿主机上的 /usr 等前缀不能进入目标查找路径。跨平台 find_* 会把这里的前缀重新
# 根到 CMAKE_FIND_ROOT_PATH（stable sysroot）下；"/" 对应 sysroot/lib、sysroot/include。
set(CMAKE_SYSTEM_PREFIX_PATH "/")
set(CMAKE_SYSTEM_INCLUDE_PATH "")
set(CMAKE_SYSTEM_LIBRARY_PATH "")
set(CMAKE_SYSTEM_PROGRAM_PATH "")
set(CMAKE_PLATFORM_IMPLICIT_LINK_DIRECTORIES "")

set(CMAKE_DL_LIBS "dl")
set(CMAKE_SHARED_LIBRARY_SONAME_C_FLAG "-Wl,-soname,")
set(CMAKE_SHARED_LIBRARY_SONAME_CXX_FLAG "-Wl,-soname,")
set(CMAKE_SHARED_LIBRARY_RUNTIME_C_FLAG "-Wl,-rpath,")
set(CMAKE_SHARED_LIBRARY_RUNTIME_CXX_FLAG "-Wl,-rpath,")
set(CMAKE_SHARED_LIBRARY_RUNTIME_C_FLAG_SEP ":")
set(CMAKE_SHARED_LIBRARY_RUNTIME_CXX_FLAG_SEP ":")
set(CMAKE_EXE_EXPORTS_C_FLAG "-Wl,--export-dynamic")
set(CMAKE_EXE_EXPORTS_CXX_FLAG "-Wl,--export-dynamic")

# Android 16KB 页要求：可执行程序和共享库的 LOAD 段按 16KB 对齐（后续真机仍要复核 GCC ld 接受）。
set(CMAKE_EXE_LINKER_FLAGS_INIT "-Wl,-z,max-page-size=16384")
set(CMAKE_SHARED_LINKER_FLAGS_INIT "-Wl,-z,max-page-size=16384")
set(CMAKE_MODULE_LINKER_FLAGS_INIT "-Wl,-z,max-page-size=16384")

# 所有目标都用 -fPIC：可执行目标会链接成共享库；不引入 -fPIE。
# C++ 带 -pthread，std::thread 开箱可用；C 保持项目自己的选择。
string(APPEND CMAKE_C_FLAGS_INIT " -fPIC")
string(APPEND CMAKE_CXX_FLAGS_INIT " -fPIC -pthread")

# 普通 add_executable 产物：.so，共享链接，入口符号 main，不链 crt 启动文件。
set(CMAKE_EXECUTABLE_SUFFIX ".so")
set(CMAKE_C_LINK_EXECUTABLE
  "<CMAKE_C_COMPILER> <FLAGS> <LINK_FLAGS> -shared -fPIC -nostartfiles -Wl,-e,main -static-libgcc <OBJECTS> -o <TARGET> <LINK_LIBRARIES>")
set(CMAKE_CXX_LINK_EXECUTABLE
  "<CMAKE_CXX_COMPILER> <FLAGS> <LINK_FLAGS> -shared -fPIC -nostartfiles -Wl,-e,main -static-libstdc++ -static-libgcc -Wl,--defsym,__dso_handle=0 -pthread <OBJECTS> -o <TARGET> <LINK_LIBRARIES>")

# 共享库（jniLibs）：保持 CMake 正常 SHARED 规则（不加 -nostartfiles / -e main）；
# C/C++ 共享库都静态链接 libgcc，C++ 再静态链接 libstdc++，避免产物依赖未随 APK 打包的
# libestdc++.so / libegcc.so。
# 用 <CMAKE_SHARED_LIBRARY_CREATE_C_FLAGS>/<CMAKE_SHARED_LIBRARY_CREATE_CXX_FLAGS> 兼容 3.22
# （模板里展开 -shared）与 4.x（该占位符映射为空，由生成器在规则外统一追加 -shared）。
set(CMAKE_C_CREATE_SHARED_LIBRARY
  "<CMAKE_C_COMPILER> <CMAKE_SHARED_LIBRARY_C_FLAGS> <LANGUAGE_COMPILE_FLAGS> <LINK_FLAGS> <CMAKE_SHARED_LIBRARY_CREATE_C_FLAGS> -static-libgcc <SONAME_FLAG><TARGET_SONAME> -o <TARGET> <OBJECTS> <LINK_LIBRARIES>")
set(CMAKE_CXX_CREATE_SHARED_LIBRARY
  "<CMAKE_CXX_COMPILER> <CMAKE_SHARED_LIBRARY_CXX_FLAGS> <LANGUAGE_COMPILE_FLAGS> <LINK_FLAGS> <CMAKE_SHARED_LIBRARY_CREATE_CXX_FLAGS> -static-libstdc++ -static-libgcc <SONAME_FLAG><TARGET_SONAME> -o <TARGET> <OBJECTS> <LINK_LIBRARIES>")
