# ZCode CMake 工具链（1.7.6 内置；项目依赖根由 zcode-project-env 校验）
#
# 使用方式（由 engine/cmake-tools.mjs 的 cmake 函数注入，或直接脚本显式传）：
#   cmake -S <源目录> -B <构建目录> -G Ninja \
#     -DCMAKE_TOOLCHAIN_FILE=<files>/share/zcode-cmake/zcode-toolchain.cmake
#
# 稳定性约定：
#   - 编译器入口固定是 <files>/bin/zc-gcc 和 <files>/bin/zc-g++（稳定软链，指向
#     nativeLibraryDir 里的 libzcwrap.so）；包装器运行时通过 <files>/gcc/current
#     稳定视图找 GCC 数据，再找到 nativeLibraryDir 里的真正驱动。
#   - 所以 CMakeCache / CMakeCCompiler.cmake 里只会出现 files/bin、files/gcc/current、
#     files/share/zcode-cmake 这类稳定路径，不会出现 files/gcc/<旧指纹> 或
#     nativeLibraryDir；覆盖升级后旧构建目录可以继续增量构建。
#   - 工具链文件目录被加入 CMAKE_MODULE_PATH，Platform/ZCode.cmake 与
#     ZCodeHelpers.cmake 随它一起被找到（都位于受保护的 files/share/zcode-cmake）。

if(DEFINED _ZCODE_TOOLCHAIN_INCLUDED)
  return()
endif()
set(_ZCODE_TOOLCHAIN_INCLUDED TRUE)

# ── 定位稳定资源目录 ──────────────────────────────────────────────────────────
# 正常情况下工具链文件就在 <files>/share/zcode-cmake/ 下，直接相对推导；
# 同时允许 ZCODE_P26_APP_DIR（EngineEnv 已导出）指向 <app 数据目录>/files。
get_filename_component(_ZCODE_CMAKE_DIR "${CMAKE_CURRENT_LIST_FILE}" DIRECTORY)
get_filename_component(_ZCODE_SHARE_DIR "${_ZCODE_CMAKE_DIR}" DIRECTORY)
get_filename_component(_ZCODE_FILES_FROM_FILE "${_ZCODE_SHARE_DIR}" DIRECTORY)

set(_ZCODE_FILES_DIR "")
if(DEFINED ENV{ZCODE_P26_APP_DIR} AND NOT "$ENV{ZCODE_P26_APP_DIR}" STREQUAL "")
  set(_ZCODE_ENV_FILES "$ENV{ZCODE_P26_APP_DIR}/files")
  if(EXISTS "${_ZCODE_ENV_FILES}/bin")
    set(_ZCODE_FILES_DIR "${_ZCODE_ENV_FILES}")
  endif()
endif()
if(_ZCODE_FILES_DIR STREQUAL "" AND EXISTS "${_ZCODE_FILES_FROM_FILE}/bin")
  set(_ZCODE_FILES_DIR "${_ZCODE_FILES_FROM_FILE}")
endif()
if(_ZCODE_FILES_DIR STREQUAL "")
  message(FATAL_ERROR
    "zcode-toolchain.cmake：找不到 ZCode files 目录。"
    "请确认工具链位于 <files>/share/zcode-cmake/，或设置 ZCODE_P26_APP_DIR。")
endif()
get_filename_component(ZCODE_FILES_DIR "${_ZCODE_FILES_DIR}" ABSOLUTE)

set(ZCODE_BIN_DIR "${ZCODE_FILES_DIR}/bin")
set(ZCODE_GCC_STABLE_ROOT "${ZCODE_FILES_DIR}/gcc/current")
set(ZCODE_SYSROOT "${ZCODE_GCC_STABLE_ROOT}/sysroot")
set(ZCODE_RUNNER "${ZCODE_BIN_DIR}/zc-run")
set(ZCODE_CMAKE_MODULE_DIR "${_ZCODE_CMAKE_DIR}")
set(ZCODE_TOOLCHAIN_FILE "${_ZCODE_CMAKE_DIR}/zcode-toolchain.cmake")
# 预留 YQ 真实 PATH 联动（不加 builtin）：项目可用 ${ZCODE_YQ} 在 custom command 里直接调真实 yq，
# 不依赖模型 shell 的 PATH/函数。文件不存在时不在这里报错，由使用它的项目按需检查。
set(ZCODE_YQ "${ZCODE_BIN_DIR}/yq")

foreach(_zcode_required
    "${ZCODE_BIN_DIR}/zc-gcc"
    "${ZCODE_BIN_DIR}/zc-g++"
    "${ZCODE_BIN_DIR}/gcc-ar"
    "${ZCODE_BIN_DIR}/gcc-ranlib"
    "${ZCODE_BIN_DIR}/zc-run"
    "${ZCODE_BIN_DIR}/zcode-build-env"
    "${ZCODE_BIN_DIR}/zcode-project-env"
    "${ZCODE_GCC_STABLE_ROOT}"
    "${ZCODE_SYSROOT}")
  if(NOT EXISTS "${_zcode_required}")
    message(FATAL_ERROR
      "zcode-toolchain.cmake：缺少稳定入口/视图 ${_zcode_required}。"
      "GCC 数据或安装链接未就绪，不会回落到宿主机编译器。")
  endif()
endforeach()

# ── 项目依赖根：fetched content / CPM / 项目库全部归当前项目缓存 ──────────────
# 项目根 = ZCODE_PROJECT_DIR（无则真实 PWD，由原生 helper 的 getcwd 取得）；
# /data/user/0 与 /data/data 是同一处，统一归一成 /data/data 后再算哈希和写 project 标记
# （与 engine/project-tools.mjs / project-deps.mjs / ProjectCaches.kt 一致）；
# 哈希 = sha256(root) 前 16 位；根 = <files>/home/.zcode/projects/<hash>/cmake；
# project 标记写在 <files>/home/.zcode/projects/<hash>/project（与 ProjectCaches 的识别规则一致）。
# 路径必须规范化且 files 下不能有软链；FetchContent/CPM 只允许显式指定当前项目桶
# cmake 目录下的安全子目录，越界或软链一律拒绝，否则用安全默认值。
function(_zcode_reject_unsafe_path label value)
  # 分号会被 CMake 当成列表分隔符，展开 execute_process 参数时可能注入重复 --files。
  string(ASCII 59 _zcode_semicolon)
  string(FIND "${value}" "${_zcode_semicolon}" _zcode_semicolon_at)
  if(NOT _zcode_semicolon_at EQUAL -1)
    message(FATAL_ERROR "zcode-toolchain.cmake：${label} 含分号，拒绝继续（请修正路径）")
  endif()
  foreach(_zcode_code RANGE 1 31)
    string(ASCII ${_zcode_code} _zcode_control)
    string(FIND "${value}" "${_zcode_control}" _zcode_control_at)
    if(NOT _zcode_control_at EQUAL -1)
      message(FATAL_ERROR "zcode-toolchain.cmake：${label} 含控制字符，拒绝继续（请修正路径）")
    endif()
  endforeach()
  string(ASCII 127 _zcode_del)
  string(FIND "${value}" "${_zcode_del}" _zcode_del_at)
  if(NOT _zcode_del_at EQUAL -1)
    message(FATAL_ERROR "zcode-toolchain.cmake：${label} 含控制字符，拒绝继续（请修正路径）")
  endif()
endfunction()

if(DEFINED ENV{ZCODE_PROJECT_DIR} AND NOT "$ENV{ZCODE_PROJECT_DIR}" STREQUAL "")
  set(_zcode_project_root "$ENV{ZCODE_PROJECT_DIR}")
else()
  execute_process(
    COMMAND "${ZCODE_BIN_DIR}/zcode-project-env" --pwd
    OUTPUT_VARIABLE _zcode_project_root
    OUTPUT_STRIP_TRAILING_WHITESPACE
    ERROR_VARIABLE _zcode_pwd_error
    RESULT_VARIABLE _zcode_pwd_rc)
  if(NOT _zcode_pwd_rc EQUAL 0 OR _zcode_project_root STREQUAL "")
    message(FATAL_ERROR
      "zcode-toolchain.cmake：无法取得真实 PWD（zcode-project-env --pwd 失败）：${_zcode_pwd_error}")
  endif()
endif()
string(REGEX REPLACE "^/data/user/0($|/)" "/data/data\\1" _zcode_project_root "${_zcode_project_root}")
_zcode_reject_unsafe_path("ZCODE_PROJECT_DIR" "${_zcode_project_root}")
string(SHA256 _zcode_project_hash_full "${_zcode_project_root}")
string(SUBSTRING "${_zcode_project_hash_full}" 0 16 _zcode_project_hash)

set(_zcode_fc_candidate "")
if(DEFINED CACHE{FETCHCONTENT_BASE_DIR} AND NOT "$CACHE{FETCHCONTENT_BASE_DIR}" STREQUAL "")
  set(_zcode_fc_candidate "$CACHE{FETCHCONTENT_BASE_DIR}")
elseif(DEFINED ENV{FETCHCONTENT_BASE_DIR} AND NOT "$ENV{FETCHCONTENT_BASE_DIR}" STREQUAL "")
  set(_zcode_fc_candidate "$ENV{FETCHCONTENT_BASE_DIR}")
endif()
set(_zcode_cpm_candidate "")
if(DEFINED CACHE{CPM_SOURCE_CACHE} AND NOT "$CACHE{CPM_SOURCE_CACHE}" STREQUAL "")
  set(_zcode_cpm_candidate "$CACHE{CPM_SOURCE_CACHE}")
elseif(DEFINED ENV{CPM_SOURCE_CACHE} AND NOT "$ENV{CPM_SOURCE_CACHE}" STREQUAL "")
  set(_zcode_cpm_candidate "$ENV{CPM_SOURCE_CACHE}")
endif()

_zcode_reject_unsafe_path("ZCODE files 目录" "${ZCODE_FILES_DIR}")
_zcode_reject_unsafe_path("FETCHCONTENT_BASE_DIR" "${_zcode_fc_candidate}")
_zcode_reject_unsafe_path("CPM_SOURCE_CACHE" "${_zcode_cpm_candidate}")
set(_zcode_project_env_args
  --prepare
  --files "${ZCODE_FILES_DIR}"
  --project-root "${_zcode_project_root}"
  --hash "${_zcode_project_hash}")
if(NOT _zcode_fc_candidate STREQUAL "")
  list(APPEND _zcode_project_env_args --fetchcontent "${_zcode_fc_candidate}")
endif()
if(NOT _zcode_cpm_candidate STREQUAL "")
  list(APPEND _zcode_project_env_args --cpm "${_zcode_cpm_candidate}")
endif()
execute_process(
  COMMAND "${ZCODE_BIN_DIR}/zcode-project-env" ${_zcode_project_env_args}
  RESULT_VARIABLE _zcode_project_env_rc
  OUTPUT_VARIABLE _zcode_project_env_out
  OUTPUT_STRIP_TRAILING_WHITESPACE
  ERROR_VARIABLE _zcode_project_env_err)
if(NOT _zcode_project_env_rc EQUAL 0)
  message(FATAL_ERROR
    "zcode-toolchain.cmake：项目依赖目录被拒绝或无法准备：${_zcode_project_env_err}")
endif()
set(_zcode_project_deps_root "")
set(_zcode_fetchcontent_base_dir "")
set(_zcode_cpm_source_cache "")
set(_zcode_parsed_project_hash "")
string(REPLACE "\n" ";" _zcode_project_env_lines "${_zcode_project_env_out}")
foreach(_zcode_line IN LISTS _zcode_project_env_lines)
  if(_zcode_line MATCHES "^ZCODE_PROJECT_DEPS_ROOT=(.*)$")
    set(_zcode_project_deps_root "${CMAKE_MATCH_1}")
  elseif(_zcode_line MATCHES "^ZCODE_FETCHCONTENT_BASE_DIR=(.*)$")
    set(_zcode_fetchcontent_base_dir "${CMAKE_MATCH_1}")
  elseif(_zcode_line MATCHES "^ZCODE_CPM_SOURCE_CACHE=(.*)$")
    set(_zcode_cpm_source_cache "${CMAKE_MATCH_1}")
  elseif(_zcode_line MATCHES "^ZCODE_PROJECT_HASH=(.*)$")
    set(_zcode_parsed_project_hash "${CMAKE_MATCH_1}")
  endif()
endforeach()
if(_zcode_project_deps_root STREQUAL "" OR _zcode_fetchcontent_base_dir STREQUAL "" OR
   _zcode_cpm_source_cache STREQUAL "" OR _zcode_parsed_project_hash STREQUAL "" OR
   NOT _zcode_parsed_project_hash STREQUAL _zcode_project_hash)
  message(FATAL_ERROR
    "zcode-toolchain.cmake：zcode-project-env 输出不完整或哈希不一致。")
endif()

set(ZCODE_PROJECT_ROOT "${_zcode_project_root}" CACHE INTERNAL "Current ZCode project root")
set(ZCODE_PROJECT_HASH "${_zcode_project_hash}" CACHE INTERNAL "Current ZCode project hash (sha256[:16])")
set(ZCODE_PROJECT_DEPS_ROOT "${_zcode_project_deps_root}" CACHE PATH "Current ZCode project CMake dependency root" FORCE)
set(FETCHCONTENT_BASE_DIR "${_zcode_fetchcontent_base_dir}" CACHE PATH "ZCode managed FetchContent base (current project dependency cache)" FORCE)
set(CPM_SOURCE_CACHE "${_zcode_cpm_source_cache}" CACHE PATH "ZCode managed CPM source cache (current project dependency cache)" FORCE)
# 同时把当前进程环境换成校验后的安全值，避免子进程读到被模型改到范围外的旧值。
set(ENV{FETCHCONTENT_BASE_DIR} "${_zcode_fetchcontent_base_dir}")
set(ENV{CPM_SOURCE_CACHE} "${_zcode_cpm_source_cache}")

# 让 CMake 在加载 Platform/ZCode.cmake 与帮助函数时找到本目录。
if(DEFINED CMAKE_MODULE_PATH AND NOT CMAKE_MODULE_PATH STREQUAL "")
  list(PREPEND CMAKE_MODULE_PATH "${ZCODE_CMAKE_MODULE_DIR}")
else()
  set(CMAKE_MODULE_PATH "${ZCODE_CMAKE_MODULE_DIR}")
endif()

# ── 目标系统、编译器、binutils ───────────────────────────────────────────────
# 自定义 ZCode 平台：目标 aarch64 / bionic（API 29+），可执行目标由 Platform/ZCode.cmake
# 按“导出 main 的共享库”规则链接，交给 zc-run 加载。
set(CMAKE_SYSTEM_NAME ZCode)
set(CMAKE_SYSTEM_PROCESSOR aarch64)
set(CMAKE_SYSTEM_VERSION 29)

# ZCode 的 GCC 把动态 libgcc 命名为 libgcc_s_asneeded/libegcc，CMake 的编译器 ABI 检测会把
# 它们记进隐式链接库并追加在 Platform/ZCode.cmake 的 -static-libgcc 之后，导致产物仍依赖
# libegcc.so。用 CMake 4.1+ 的官方排除入口只在本工具链作用域剔除这两个名字；其它平台不受影响。
set(ENV{CMAKE_C_IMPLICIT_LINK_LIBRARIES_EXCLUDE} "gcc_s;gcc_s_asneeded")
set(ENV{CMAKE_CXX_IMPLICIT_LINK_LIBRARIES_EXCLUDE} "gcc_s;gcc_s_asneeded")

set(CMAKE_C_COMPILER "${ZCODE_BIN_DIR}/zc-gcc")
set(CMAKE_CXX_COMPILER "${ZCODE_BIN_DIR}/zc-g++")
set(CMAKE_AR "${ZCODE_BIN_DIR}/gcc-ar")
set(CMAKE_RANLIB "${ZCODE_BIN_DIR}/gcc-ranlib")
set(CMAKE_NM "${ZCODE_BIN_DIR}/nm")
set(CMAKE_OBJCOPY "${ZCODE_BIN_DIR}/objcopy")
set(CMAKE_STRIP "${ZCODE_BIN_DIR}/strip")
set(CMAKE_LINKER "${ZCODE_BIN_DIR}/ld")
if(EXISTS "${ZCODE_BIN_DIR}/ninja" AND NOT CMAKE_MAKE_PROGRAM)
  set(CMAKE_MAKE_PROGRAM "${ZCODE_BIN_DIR}/ninja" CACHE FILEPATH "Ninja program" FORCE)
endif()

# 稳定 sysroot：只保存 files/gcc/current/sysroot，不保存版本指纹目录。
# GCC 的 5 个路径参数由 files/bin/zc-gcc / zc-g++ 包装器统一补齐，这里不重复维护。
set(CMAKE_SYSROOT "${ZCODE_SYSROOT}")
set(CMAKE_FIND_ROOT_PATH "${ZCODE_SYSROOT}")
set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_PACKAGE ONLY)
set(CMAKE_FIND_NO_INSTALL_PREFIX TRUE)

# 禁用用户/系统 package registry（不读 ~/.cmake/packages，也不写全局注册表）。
set(CMAKE_FIND_USE_PACKAGE_REGISTRY OFF)
set(CMAKE_FIND_USE_SYSTEM_PACKAGE_REGISTRY OFF)
set(CMAKE_FIND_PACKAGE_NO_PACKAGE_REGISTRY ON)
set(CMAKE_FIND_PACKAGE_NO_SYSTEM_PACKAGE_REGISTRY ON)
set(CMAKE_EXPORT_NO_PACKAGE_REGISTRY ON)
set(CMAKE_EXPORT_PACKAGE_REGISTRY OFF)

# 默认安装前缀落在构建目录下，避免默认 /usr/local 不可写；用户显式传其它可写目录时保留。
if(NOT DEFINED CMAKE_INSTALL_PREFIX
    OR CMAKE_INSTALL_PREFIX STREQUAL ""
    OR CMAKE_INSTALL_PREFIX STREQUAL "/usr/local")
  set(CMAKE_INSTALL_PREFIX "${CMAKE_BINARY_DIR}/install"
    CACHE PATH "ZCode workspace-local install prefix (not /usr/local)" FORCE)
endif()

# 所有对象都用 PIC；可执行目标实际链接成共享库，必须 PIC。
# 不设置 CMAKE_POSITION_INDEPENDENT_CODE：CMake 会对 EXECUTABLE 目标改加 -fPIE，
# 这里直接在 C/CXX 基础 flags 里强制 -fPIC（见 Platform/ZCode.cmake）。

# ── 并行与内存入口 ───────────────────────────────────────────────────────────
# 默认保守 1/2 路：只调用原生 files/bin/zcode-build-env（复用主工程
# tools/native/mem-budget.h 的 45% 后台 PSS 预算）取结果；不读取
# ZCODE_BUILD_JOBS 等模型可改的环境变量。辅助程序缺失/失败/输出异常/读不到
# /proc 时退回 1 路；输出 0 表示连 1 路预算都不够，直接安全失败。
set(_ZCODE_JOBS 1)
if(EXISTS "${ZCODE_BIN_DIR}/zcode-build-env")
  execute_process(
    COMMAND "${ZCODE_BIN_DIR}/zcode-build-env"
    RESULT_VARIABLE _zcode_jobs_rc
    OUTPUT_VARIABLE _zcode_jobs_out
    OUTPUT_STRIP_TRAILING_WHITESPACE
    ERROR_QUIET
    TIMEOUT 5)
  if(_zcode_jobs_rc EQUAL 0 AND _zcode_jobs_out MATCHES "^0$")
    message(FATAL_ERROR
      "zcode-toolchain.cmake：内存预算连 1 路都不够（zcode-build-env 输出 0），拒绝配置/构建。")
  endif()
  if(_zcode_jobs_rc EQUAL 0 AND _zcode_jobs_out MATCHES "^([12])$")
    set(_ZCODE_JOBS "${CMAKE_MATCH_1}")
  endif()
endif()
set(ZCODE_BUILD_JOBS "${_ZCODE_JOBS}" CACHE STRING "ZCode bounded Ninja job count" FORCE)
set(CMAKE_JOB_POOLS
  "zcode_compile=${_ZCODE_JOBS};zcode_link=1;zcode_custom=1"
  CACHE STRING "ZCode Ninja job pools" FORCE)
set(CMAKE_JOB_POOL_COMPILE zcode_compile)
set(CMAKE_JOB_POOL_LINK zcode_link)

# ── CTest / try_run：正式 emulator 机制接 zc-run ──────────────────────────────
# 不是全局假成功：add_test / 自定义命令里的可执行目标、try_run 都真正调用 zc-run。
# 独立脚本显式调用工具链时，建议与模型 shell 一样提供稳定的 ZCODE_PROJECT_DIR：否则 try_compile 子 cmake
# 用真实 cwd（CMakeTmp）算出不同项目哈希，可能因继承父进程 FETCHCONTENT_BASE_DIR 而被判越界。
set(CMAKE_CROSSCOMPILING_EMULATOR "${ZCODE_RUNNER}")

# 显式 opt-in：zcode_enable_sanitizer(<target> undefined-trap) / zcode_add_trap_test(...)（默认不加任何 sanitizer flags）。
include("${ZCODE_CMAKE_MODULE_DIR}/ZCodeHelpers.cmake")
