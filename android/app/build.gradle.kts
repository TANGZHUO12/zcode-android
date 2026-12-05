plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

android {
    namespace = "com.tangzhuo.zcode"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        applicationId = "com.tangzhuo.zcode"
        minSdk = 29
        targetSdk = 36
        // 内部版本号：系统靠它判断是不是降级（降级不让覆盖安装）。发正式包时 tools/build-release.sh 每次传一个更大的进来
        // （形如 2026120501）；平时编调试包不传，就是 1。显示给用户看的版本号是下面的 versionName。
        versionCode = (findProperty("zcode.versionCode") as String?)?.toIntOrNull() ?: 1
        // 显示给用户的版本号（1.0 → 1.1，2026-12-05；docs/01 第 48、57 条）：设置 → 常规的最底下显示的就是它，别在别处再写一份。
        // 设置 → 常规的最底下显示的就是它（GeneralSection.kt 从这里读，别在别处再写一份）。
        versionName = "1.4.1"
        ndk { abiFilters += "arm64-v8a" }
    }

    // release 构建不跑 lintVital：它会联网查依赖新版本，国内网络下会一直挂着（DSH 项目实测卡 8 分钟）。
    lint {
        checkReleaseBuilds = false
        abortOnError = false
    }

    // 签名从 Gradle 属性读取（~/.gradle/gradle.properties 或 -P）：zcode.signing.storeFile / storePassword / keyAlias / keyPassword。
    // 没有配置时不许打正式包（见下面 buildTypes 里的检查）：换成调试钥匙的包，用户装上之后就再也覆盖不了正式包了。
    val signingProp = { k: String -> providers.gradleProperty("zcode.signing.$k").orNull }
    signingConfigs {
        if (signingProp("storeFile") != null) create("release") {
            storeFile = file(signingProp("storeFile")!!)
            storePassword = signingProp("storePassword")
            keyAlias = signingProp("keyAlias")
            keyPassword = signingProp("keyPassword")
            // 部分手机的自带安装器只认 v1 签名文件，所以三种都带。
            enableV1Signing = true
            enableV2Signing = true
            enableV3Signing = true
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            isShrinkResources = false
            // 「诊断包」：正式钥匙签的正式包，只是打开了调试开关（能 run-as、能看 WebView 的调试接口），为的是能直接覆盖装在
            // 手机上的正式包之上排查问题（数据不动）。tools/build-release.sh --diagnostic 出这种包，它不是给用户的。
            isDebuggable = providers.gradleProperty("zcode.diagnostic").orNull == "true"
            // 诊断包：正式签名、可覆盖安装在正式包上（数据不动），但打开了调试开关（run-as、WebView 远程调试）。
            // 只在排查问题时用 -Pzcode.diagnostic 手动打，不发出去。
            isDebuggable = providers.gradleProperty("zcode.diagnostic").isPresent
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release")
        }
    }
    // 打正式包却没给正式签名的配置：直接失败，不悄悄换一把钥匙。覆盖安装能保留数据的前提是前后两版是同一把钥匙签的。
    if (signingProp("storeFile") == null) {
        gradle.taskGraph.whenReady {
            if (allTasks.any { it.name == "packageRelease" }) {
                throw GradleException(
                    "要打正式包，但没有正式签名的配置。请用 tools/build-release.sh 构建（它从 ~/.zcode-p26/signing.env 读那把固定的钥匙）；" +
                        "直接跑 gradlew assembleRelease 会打出调试钥匙签的包，用户装上以后就覆盖不了正式更新了。",
                )
            }
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    packaging {
        jniLibs {
            // extractNativeLibs=true：node 启动器、ripgrep 要作为可执行文件落在 nativeLibraryDir 里。
            useLegacyPackaging = true
        }
        // 引擎包里的许可声明有重复的文件名模式，只保留我们放到 assets 里的那一份即可。
        resources { excludes += "META-INF/DEPENDENCIES" }
    }

    // 原生库（libnode 等）与引擎包（engine.zip）都在 Gradle 之外准备好，这里只指向它们的目录。
    sourceSets["main"].jniLibs.directories += providers.gradleProperty("zcode.nativeOut").orElse("../prebuilts/jniLibs").get()
    sourceSets["main"].assets.directories += providers.gradleProperty("zcode.engineOut").orElse("../../engine/out").get()
}

kotlin { jvmToolchain(21) }

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.service)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.okhttp)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.compose.foundation)
    implementation(libs.compose.material3)
    implementation(libs.markdown.m3)
    implementation(libs.highlights)
    debugImplementation(libs.compose.ui.tooling)
    testImplementation(libs.junit)
}
