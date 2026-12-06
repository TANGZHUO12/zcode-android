plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.kotlin.compose) apply false
    alias(libs.plugins.kotlin.serialization) apply false
    // 内置 Python（用户 2026-12-06 要求）：把 CPython 打进 APK，模型能真跑脚本。见 app/build.gradle.kts 的 chaquopy 块。
    id("com.chaquo.python") version "17.2.0" apply false
}
