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
