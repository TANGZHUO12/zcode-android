#!/usr/bin/env node
// 校验 CMake 帮助函数与 jniLibs 出口文档（1.7.6）：
//   - zcode_add_jni_library 默认输出到 <项目根>/jniLibs/arm64-v8a（zc build 只扫项目根 jniLibs）；
//   - 用户显式 -DZCODE_JNI_OUT_DIR=... 可改到 Gradle app/src/main/jniLibs；
//   - c-go-projects / java-projects 写清内置 bionic 产物与外置 glibc JNI 库边界。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const helpers = readFileSync(join(root, "android/prebuilts/cmake/share/zcode-cmake/ZCodeHelpers.cmake"), "utf8");
assert.ok(helpers.includes('set(ZCODE_JNI_OUT_DIR "${CMAKE_SOURCE_DIR}/jniLibs/arm64-v8a")'), "默认输出应是项目根 jniLibs/arm64-v8a");
assert.equal(helpers.includes("${CMAKE_BINARY_DIR}/jniLibs"), false, "不应再默认写到构建目录 jniLibs");
assert.match(helpers, /if\(NOT DEFINED ZCODE_JNI_OUT_DIR\)/);
assert.match(helpers, /-DZCODE_JNI_OUT_DIR/);
assert.match(helpers, /zc build/);
assert.match(helpers, /function\(zcode_enable_sanitizer target mode\)/);
assert.match(helpers, /function\(zcode_add_trap_test test_name target\)/);

const cgo = readFileSync(join(root, "engine/skills/c-go-projects/SKILL.md"), "utf8");
assert.ok(cgo.includes("<项目根>/jniLibs/arm64-v8a/"));
assert.ok(cgo.includes("-DZCODE_JNI_OUT_DIR="));
assert.equal(cgo.includes("<build>/jniLibs/arm64-v8a/"), false, "c-go-projects 里不能还写旧默认目录");
for (const needle of ["zcode_enable_sanitizer", "undefined-trap", "zcode_add_trap_test", "-mandroid-version-min=29", "SIGTRAP", "try_run"]) {
  assert.ok(cgo.includes(needle), `c-go-projects 里缺少 sanitizer/API29 说明「${needle}」`);
}

const java = readFileSync(join(root, "engine/skills/java-projects/SKILL.md"), "utf8");
assert.ok(java.includes("zcode_add_jni_library"));
assert.ok(java.includes("app/src/main/jniLibs/arm64-v8a"));
assert.ok(java.includes("外置 JDK 是 glibc 进程") && java.includes("不能放进 jniLibs"));

console.log("ok：zcode_add_jni_library 默认项目根 jniLibs、显式覆盖和 Java/C 技能说明一致");
