# ZCode CMake 帮助函数（1.7.6）
#
# 普通 add_executable 已经由 Platform/ZCode.cmake 转成“导出 main 的 .so + zc-run”；
# zcode_add_program 只是为了显式表达意图/兼容旧项目，不改变普通 add_executable 的行为。

if(NOT DEFINED ZCODE_RUNNER)
  set(ZCODE_RUNNER "${ZCODE_BIN_DIR}/zc-run")
endif()

# 可执行程序：语法与 add_executable 相同；额外显式写 CROSSCOMPILING_EMULATOR。
function(zcode_add_program target)
  add_executable(${target} ${ARGN})
  set_target_properties(${target} PROPERTIES
    CROSSCOMPILING_EMULATOR "${ZCODE_RUNNER}")
endfunction()

# 普通 bionic 共享库 → 默认直接输出到项目根的 jniLibs/arm64-v8a（`zc build` 只扫项目根 jniLibs，
# 交给现有 Android 构建直接打包）。需要输出到 Gradle 的 app/src/main/jniLibs 时，用户显式传
# -DZCODE_JNI_OUT_DIR=...（或在包含本文件前设置该变量）即可覆盖。
# 用法：zcode_add_jni_library(foo src1.c src2.c)
if(NOT DEFINED ZCODE_JNI_OUT_DIR)
  set(ZCODE_JNI_OUT_DIR "${CMAKE_SOURCE_DIR}/jniLibs/arm64-v8a")
endif()
function(zcode_add_jni_library target)
  add_library(${target} SHARED ${ARGN})
  set_target_properties(${target} PROPERTIES
    LIBRARY_OUTPUT_DIRECTORY "${ZCODE_JNI_OUT_DIR}"
    ARCHIVE_OUTPUT_DIRECTORY "${ZCODE_JNI_OUT_DIR}"
    RUNTIME_OUTPUT_DIRECTORY "${ZCODE_JNI_OUT_DIR}")
endfunction()

# ── 显式 opt-in 的 GCC UBSan trap（undefined-trap）──────────────────────────────
# 用法：zcode_enable_sanitizer(<target> undefined-trap)
# 契约：
#   - 只对显式调用的目标生效（PRIVATE COMPILE_OPTIONS / 对可链接目标再加 PRIVATE LINK_OPTIONS）；
#     不改 CMAKE_C_FLAGS / CMAKE_CXX_FLAGS / 目录属性 / CACHE，也不影响兄弟目标与 try_compile/try_run 探测。
#     未调用本函数的旧目标 flags 和产物完全不变。
#   - 只用 GCC 已有的 trap 能力，不链接 libubsan / libasan 等运行库，不改 run.c / guard.c / LD_PRELOAD。
#     固定参数四元组（放在 target 选项尾部，CMake 里位于 CMAKE_<LANG>_FLAGS、LINK_FLAGS 以及此前追加的
#     target_*_options 之后，因此能压过调用前的 -fsanitize=undefined 或 @rsp 里的非 trap sanitizer）：
#       -fno-sanitize=all -fno-sanitize-trap=all -fsanitize=undefined -fsanitize-trap=undefined
#     依据（上游 GCC 16.2 opts.cc / gcc.cc，且已在随包 libzcgcc.so 的 sanitizer_opts 表和 link specs 核对）：
#       -fsanitize/-fno-sanitize 只改 flag_sanitize，-fsanitize-trap 只改 flag_sanitize_trap；
#       链接 spec 里 %:sanitize(undefined) 的条件是
#       (flag_sanitize & ~flag_sanitize_trap & (SANITIZE_UNDEFINED | SANITIZE_UNDEFINED_NONDEFAULT)) != 0。
#       先清空两个掩码再只开 undefined 组并 trap 它，保证链接行没有 -lubsan，也不会被环境里的
#       float-divide-by-zero 等未 trap 检查拖出 libubsan（-fsanitize=all 非法，-fno-sanitize=all 合法）。
#   - 顺序覆盖：本函数之后再调 target_compile_options / target_link_options（含其中的 @rsp 内容）时，
#     用户后加的参数排在四元组后面，可以显式覆盖。按 GCC 两个独立掩码规则：后加 -fno-sanitize-trap=... 或
#     -fno-sanitize=all 会关掉 trap（未 trap 的检查随之重新需要 libubsan）；而只后加 -fsanitize=undefined
#     不会清除已置位的 flag_sanitize_trap（undefined 仍 trap）。
#   - 重配置清理：结果只存在 target 的 COMPILE_OPTIONS / LINK_OPTIONS / ZCODE_SANITIZER_* 属性中（不进 CACHE）；
#     项目用 option() 包住调用并 -D<option>=OFF 重新配置同一 build 目录，即可彻底去掉这些 flags。
#   - 不承诺范围：不检查 vptr（-fsanitize-trap=undefined 会让 vptr 被禁用且 GCC 拒绝 -fsanitize-trap=vptr），
#     不做 ASan 级堆 UAF / 堆越界检测；触发时只以 SIGTRAP 结束（无 sanitizer 报告文本、不要匹配 "runtime error"）。

function(zcode_enable_sanitizer target mode)
  if(NOT ARGC EQUAL 2 OR "${mode}" STREQUAL "")
    message(FATAL_ERROR "zcode_enable_sanitizer：用法为 zcode_enable_sanitizer(<target> undefined-trap)")
  endif()
  if(NOT "${mode}" STREQUAL "undefined-trap")
    message(FATAL_ERROR
      "zcode_enable_sanitizer：不支持模式 '${mode}'（仅支持 undefined-trap）。"
      "内置 GCC 没有 libubsan/libasan 运行库，不提供完整 UBSan、ASan/HWASan/TSan 或 vptr trap。")
  endif()
  if(NOT TARGET "${target}")
    message(FATAL_ERROR "zcode_enable_sanitizer：目标不存在：${target}")
  endif()
  get_target_property(_zcode_ut_imported "${target}" IMPORTED)
  if(_zcode_ut_imported)
    message(FATAL_ERROR "zcode_enable_sanitizer：不能修改 IMPORTED 目标 ${target}")
  endif()
  get_target_property(_zcode_ut_type "${target}" TYPE)
  if(_zcode_ut_type STREQUAL "EXECUTABLE" OR _zcode_ut_type STREQUAL "SHARED_LIBRARY" OR _zcode_ut_type STREQUAL "MODULE_LIBRARY")
    set(_zcode_ut_has_link TRUE)
  elseif(_zcode_ut_type STREQUAL "STATIC_LIBRARY" OR _zcode_ut_type STREQUAL "OBJECT_LIBRARY")
    set(_zcode_ut_has_link FALSE)
  else()
    message(FATAL_ERROR
      "zcode_enable_sanitizer：目标 ${target} 类型为 ${_zcode_ut_type}，没有自己的编译步骤；"
      "请对具体的 C/C++ 目标启用（INTERFACE 库请改用各自的实现目标）。")
  endif()

  get_target_property(_zcode_ut_managed "${target}" _ZCODE_UBSAN_TRAP_MANAGED)
  if(_zcode_ut_managed)
    # 重复启用同一模式是幂等的：不重复追加参数，顺序保持第一次调用时的位置。
    return()
  endif()

  set(_zcode_ut_flags
    -fno-sanitize=all
    -fno-sanitize-trap=all
    -fsanitize=undefined
    -fsanitize-trap=undefined)
  target_compile_options("${target}" PRIVATE ${_zcode_ut_flags})
  if(_zcode_ut_has_link)
    target_link_options("${target}" PRIVATE ${_zcode_ut_flags})
  endif()
  set_property(TARGET "${target}" PROPERTY ZCODE_SANITIZER_MODE "undefined-trap")
  set_property(TARGET "${target}" PROPERTY ZCODE_SANITIZER_FLAGS "${_zcode_ut_flags}")
  set_property(TARGET "${target}" PROPERTY _ZCODE_UBSAN_TRAP_MANAGED TRUE)
endfunction()

# CTest 真实 SIGTRAP 断言：zcode_add_trap_test(<test_name> <target> [args...])
# 为什么不用 add_test(COMMAND target) + WILL_FAIL TRUE：
#   GCC UBSan trap 让进程被信号杀死（zc-run 进程收到 SIGTRAP），CTest 对信号死亡判为失败（SIGTRAP***Exception:），
#   WILL_FAIL 只反转非零退出码、不会把信号死亡反转成通过（Q25 已实测）。
# 本函数生成的测试在 cmake -P 脚本里用 execute_process 运行「目标产物」（有 CROSSCOMPILING_EMULATOR 时带上
# emulator，例如 ZCode 工具链下的 zc-run），断言 RESULT_VARIABLE 恰为字符串 "SIGTRAP"，并断言输出里没有
# 运行库报告文本（trap 模式本来就不该有报告）。目标必须已构建（先 cmake --build 再 ctest）。
function(zcode_add_trap_test test_name target)
  if(NOT TARGET "${target}")
    message(FATAL_ERROR "zcode_add_trap_test：目标不存在：${target}")
  endif()
  get_target_property(_zcode_tt_type "${target}" TYPE)
  if(NOT _zcode_tt_type STREQUAL "EXECUTABLE")
    message(FATAL_ERROR "zcode_add_trap_test：目标 ${target} 必须是 add_executable / zcode_add_program 的可执行目标（实际 ${_zcode_tt_type}）")
  endif()

  get_target_property(_zcode_tt_emu "${target}" CROSSCOMPILING_EMULATOR)
  if(NOT _zcode_tt_emu OR _zcode_tt_emu MATCHES "-NOTFOUND$")
    set(_zcode_tt_emu "")
  endif()

  get_property(_zcode_tt_script DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}" PROPERTY _ZCODE_TRAP_ASSERT_SCRIPT)
  if(NOT _zcode_tt_script)
    set(_zcode_tt_script "${CMAKE_CURRENT_BINARY_DIR}/zcode-expect-sigtrap.cmake")
    file(GENERATE OUTPUT "${_zcode_tt_script}" CONTENT [==[
# 由 ZCodeHelpers.cmake 的 zcode_add_trap_test 生成；只用 execute_process 检查真实信号结果。
if(NOT DEFINED ZCODE_TRAP_TARGET OR "${ZCODE_TRAP_TARGET}" STREQUAL "")
  message(FATAL_ERROR "zcode trap test：缺少 ZCODE_TRAP_TARGET")
endif()
if(NOT EXISTS "${ZCODE_TRAP_TARGET}")
  message(FATAL_ERROR "zcode trap test：目标产物不存在：${ZCODE_TRAP_TARGET}（请先构建该目标）")
endif()
set(_zcode_trap_cmd ${ZCODE_TRAP_EMULATOR} "${ZCODE_TRAP_TARGET}" ${ZCODE_TRAP_ARGS})
execute_process(
  COMMAND ${_zcode_trap_cmd}
  RESULT_VARIABLE _zcode_trap_rv
  OUTPUT_VARIABLE _zcode_trap_out
  ERROR_VARIABLE _zcode_trap_err
  TIMEOUT 30)
if(NOT "${_zcode_trap_rv}" STREQUAL "SIGTRAP")
  message(FATAL_ERROR
    "期望 SIGTRAP 终止，实际 RESULT_VARIABLE=[${_zcode_trap_rv}]。\n"
    "stdout=[${_zcode_trap_out}]\nstderr=[${_zcode_trap_err}]")
endif()
set(_zcode_trap_all "${_zcode_trap_out}\n${_zcode_trap_err}")
foreach(_zcode_bad_text IN ITEMS "runtime error:" "UndefinedBehaviorSanitizer" "AddressSanitizer" "ThreadSanitizer" "MemorySanitizer")
  string(FIND "${_zcode_trap_all}" "${_zcode_bad_text}" _zcode_bad_at)
  if(NOT _zcode_bad_at EQUAL -1)
    message(FATAL_ERROR "trap 产物不应打印运行库报告（发现「${_zcode_bad_text}」）：${_zcode_trap_all}")
  endif()
endforeach()
]==])
    set_property(DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}" PROPERTY _ZCODE_TRAP_ASSERT_SCRIPT "${_zcode_tt_script}")
  endif()

  set(_zcode_tt_args "${ARGN}")
  add_test(NAME "${test_name}"
    COMMAND "${CMAKE_COMMAND}"
      "-DZCODE_TRAP_TARGET=$<TARGET_FILE:${target}>"
      "-DZCODE_TRAP_EMULATOR=${_zcode_tt_emu}"
      "-DZCODE_TRAP_ARGS=${_zcode_tt_args}"
      -P "${_zcode_tt_script}")
  set_tests_properties("${test_name}" PROPERTIES LABELS "zcode-ubsan-trap")
endfunction()
