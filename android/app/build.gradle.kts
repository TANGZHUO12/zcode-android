plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    // 内置 Python：Chaquopy（MIT）把 CPython 3.12 和标准库打进 APK，Python 跑在独立的 :python 进程里。
    id("com.chaquo.python")
}

android {
    namespace = "com.tangzhuo.zcode"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        // 竖屏版是独立的 App（用户 2026-12-07 定）：自己的包名、自己的签名钥匙，和方屏版（com.tangzhuo.zcode）互不相干，
        // 可以同时装在一台手机上，数据不互通。代码的命名空间还是 com.tangzhuo.zcode（上面的 namespace），不用动。
        applicationId = "com.tangzhuo.zcode.android"
        minSdk = 29
        targetSdk = 36
        // 内部版本号：系统靠它判断是不是降级（降级不让覆盖安装）。发正式包时 tools/build-release.sh 每次传一个更大的进来
        // （形如 2026120501）；平时编调试包不传，就是 1。显示给用户看的版本号是下面的 versionName。
        versionCode = (findProperty("zcode.versionCode") as String?)?.toIntOrNull() ?: 1
        // 竖屏版（zcode-android）自己的版本号，和方屏两台手机的 1.5.2 区分开（用户 2026-12-07 定）。
        // 1.5.5：修「项目依赖」卡片重叠。1.5.6：修 1.5.4 的光标卡顿（但闸门没修对，见 1.5.7）。
        // 1.5.7：模型重建的闸门从 Job 改成布尔标记（launch 返回值会覆盖 finally 里清的 null，导致后续帧全丢）。
        // 1.5.8：终端、C 工程、原生护栏、会话折叠 + 字体、应用文档、浏览器标签页与可靠性、NAS 辅助。
        // 1.5.9：Go 工具链（整套、进安装包、按项目分缓存）、文档查看面板与产物卡片、写文档的库和自检工具、
        //        numpy + pandas、工具的说明文字照桌面端改成人话、内置技能统一成 9 份。
        // 1.6.0：修「存到下载」崩溃；工作流写进引导技能；多模态读 PDF / 图片；JDK 项目级依赖；C++。
        // 1.6.1：Python 装包（py-data，和 JDK 一个方案，matplotlib 一组）、PDF 导出修复、7zz 压缩解压、
        //        体验套餐（权益查询 + 个人中心领取）、中间产物按会话存、状态胶囊面板可滚、浏览器标签页崩溃、
        //        进程空闲回收照官方收紧（补丁 0003）、Python 进程也预加载原生护栏（先 observe）。
        versionName = "1.6.3"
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
                    "要打正式包，但没有正式签名的配置。请用 tools/build-release.sh 构建（它从 ~/.zcode-android/signing.env 读那把固定的钥匙）；" +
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

// 内置 Python（用户 2026-12-06 要求）：模型在手机上真跑脚本，不只是格式化。
// 用的是 Chaquopy（MIT）：CPython 3.12 + 标准库打进 APK，跑在独立的 :python 进程里（卡死能杀、崩溃不连累界面）。
// 构建机要装同大版本的 Python 3.12——source tools/env.sh 之后 ZCODE_BUILD_PYTHON 指着 ZCode 自带的那个（3.12.16），
// 不往电脑上另装东西。纯 Python 的 wheel 都能装；带原生扩展的只能用 Chaquopy 自己的仓库里给安卓编译好的
// （Pillow、numpy 这些），版本要钉死——手机上没有编译器，装不了别的。
chaquopy {
    defaultConfig {
        version = "3.12"
        buildPython(System.getenv("ZCODE_BUILD_PYTHON") ?: "python3.12")
        pip {
            // 国内 PyPI 镜像加成「额外的源」，不能写成 -i：Chaquopy 的 pip 封装只要看到用户传了 -i / --index-url，
            // 就不再加它自己的包仓库（https://chaquo.com/pypi-13.1）——给安卓编译好的 Pillow 这类带原生扩展的包在那个仓库里。
            // 之前以为「Pillow 装不了」就是这么造成的（2026-12-07 查明）。
            options("--extra-index-url", "https://mirrors.aliyun.com/pypi/simple/")
            install("requests==2.34.2")
            install("tzdata")
            // PyYAML 在 PyPI 上没有纯 Python 的 wheel：用 tools/build-pyyaml-wheel.py 从源码包做的那一个。
            install("wheels/PyYAML-6.0.4-py3-none-any.whl")
            install("openpyxl==3.1.5")
            install("python-dateutil==4.0.0")
            install("black==26.10.1")
            install("isort==9.0.2")
            // flake8 本身用不了：它 import multiprocessing，而 Chaquopy 没有 _multiprocessing。
            // 装它的三个底层库（flake8 只是把它们串起来）：pyflakes 查错误、pycodestyle 查风格、mccabe 查复杂度。
            install("pyflakes==4.1.0")
            install("pycodestyle==2.15.0")
            install("mccabe==0.7.0")
            // Pillow：处理图片（建图、缩放、旋转、裁剪、按质量存 JPEG / PNG）。带原生扩展，来自 Chaquopy 自己的仓库。
            // 11.0.0 在 Q25 真机上验过（这个编译没带 WebP）。还要两处配合才加载得了，见 PythonHost.kt 的 config() 和
            // zcode_runner 的 boot()。
            install("Pillow==11.0.0")
            // numpy、pandas：做数据分析（用户 2026-12-08 定）。带原生扩展，只有 Chaquopy 自己的仓库有给安卓编好的版本
            // （PyPI 和国内镜像上都没有 android_21_arm64_v8a 的 wheel）。这两个包装在 app/wheels/ 里，从本地装：
            // 那台仓库单连接只有约 10KB/s 而且经常断，直接让 pip 拉会卡很久；本地 wheel 用 tools/fetch-wheel.sh
            // 分段并发下的（下完核对过是完整的 zip）。换版本时把新 wheel 放进 app/wheels/，改这里的文件名。
            // 它们的文件读写都走 Python 自己的接口，Python 那一侧的护栏看得见（2026-12-08 电脑上逐个验过）；
            // lxml 不一样——它自己在底层读写文件，护栏看不见，所以不给 python-docx、python-pptx 开门。
            // 只导入这两个库，Python 进程的常驻内存约 65MB；100 万行数据做分组统计约 210MB（上限 512MB，见 PythonHost.kt）。
            // numpy 还依赖两个带原生代码的包，同样只有 Chaquopy 的仓库有，也一起放在本地（不然每次构建都要去那台慢仓库拉）。
            install("wheels/chaquopy_libcxx-180000-0-py3-none-android_24_arm64_v8a.whl")
            install("wheels/chaquopy_openblas-0.2.20-5-py3-none-android_21_arm64_v8a.whl")
            install("wheels/numpy-1.26.2-0-cp312-cp312-android_21_arm64_v8a.whl")
            install("wheels/pandas-2.1.3-0-cp312-cp312-android_21_arm64_v8a.whl")
            // pytz 是纯 Python，走阿里云镜像就够了。
            install("pytz==2025.2")
        }
    }
    // 手工做的 wheel 放在 app/wheels/ 里（相对项目目录，install 里写相对路径）。
    sourceSets {
        getByName("main") {
            srcDir("src/main/python")
        }
    }
}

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
