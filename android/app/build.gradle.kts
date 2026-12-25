plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    // 内置 Python：Chaquopy（MIT）把 CPython 3.13 和标准库打进 APK（1.6.5 起是 3.13，之前是 3.12），Python 跑在独立的 :python 进程里。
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
    // 1.6.6：CLI 环境（能跑官方 Linux / 安卓版的命令行工具，设置里装和删）、图片 / 视频 / 音频 / 字幕工具、
    //        Python 进程的内存上限从 500MB 改成 1GB。
    // 1.6.7：换图标（桌面图标、主题层、常驻通知）；CLI 重构——外置 Python 3.13 和外置 ffmpeg 9.1、设置页安装、
    //        每工具开关和两档、随行技能、窄权限（不碰下载文件夹）、45% 内存预算和看门狗、公共 CA 证书。
    // 1.6.8：外置 curl / Rust、Excel 公式（xlsx_calc）、对话里选字复制、截图修根因、无线调试本机路径护栏、
    //        glibc 版护栏不再依赖 dlsym、启动器放行当前工作区里编出来的程序。
    // 1.6.9：设置 → CLI 新增外置 JDK 21（和项目级 JDK 17 并存）；中英双语（界面层，设置 → 外观里切换，默认中文）；
    //        对话流里不再显示钩子调用（收进一轮底部的按钮）；修内置 Python 的内存看门狗读不到内存时误杀；
    //        修外置 Python 起不了监听服务；Python / ffmpeg 的下载多一个镜像。
    // 1.7.0：设置 → CLI 新增外置 R 4.5.1（「R工程」）和 GNU Octave 6.2.0（「科学计算」）；修钩子删不掉、个人套餐额度卡的数字；
    //        设置 → 通用加问题反馈邮箱；护栏补上 execl 一家。
    // 1.7.1：修登录页「暂时跳过」没反应——过过登录页之后不再自己弹回来，不登录也能进主界面。
    // 1.7.2：外置 PHP 8.4（PHP（外置））、ImageMagick 7.1.1（ImageMagick（外置））、.NET 10 SDK（C#（外置））；第二套 glibc（2.41）；
    //        时区按工具跟设备走；套餐额度卡的数字改成剩余口径。
    // 1.7.3：紧急更新——修「项目管理」里移除 / 恢复项目报错（发给服务端的参数形状不对）；修计划模式的确认卡（不能滚、不显示计划正文、
    //        点「批准」被当成拒绝；普通提问的答案也传不到模型）；顺带修项目页做完一次操作后按钮一直变灰。
    // 1.7.4：设置 → CLI 新增 SQLLine（外置）（JDBC 控制台，自带 SQLite 驱动；外置 JDK 的可选子项：借 JDK 的 java 运行，
    //        JDK 装好并打开之后才出现在 JDK 卡片底下）。
    // 1.7.5：OCR / LaTeX 两个 Python 子项、受控 GDB 调试；外置工具依赖与缓存统一按项目管理；
    //        除 libtv 外显示名统一带「外置」；诊断探针控制文件收进秘密目录。
    // 1.7.6：外观新增「美术风格」：时尚涂鸦 / 国风简约；新增开源霞鹜文楷 GB 作为新国风体；
    //        内置 YQ v4.55.1（真实 files/bin/yq，不是外置 CLI），CMake / CTest / Ninja 与 GCC、zc-run、项目依赖联动。
    //        CMake / CTest / Ninja 使用稳定 GCC 入口 files/gcc/current，资源受保护，FetchContent / CPM 缓存进入项目管理。
    // 1.7.7：应用显示名改为「涂鸦打工人」；美术风格保留时尚涂鸦 / 水彩极简，国风简约退役，新国风体独立保留；
    //        外置 Pandoc、内置 Poppler、受控 PDB / JDB、显式 GCC UBSan trap；修复子智能体活动胶囊重复投影。
    // 1.7.8：文档审阅/编辑/diff、受控 JS 调试器、小屏/NAS/通知修复与 P0 稳定性修复。
    versionName = "1.7.8"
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
// 用的是 Chaquopy（MIT）：CPython 3.13 + 标准库打进 APK，跑在独立的 :python 进程里（卡死能杀、崩溃不连累界面）。
// 1.6.5 从 3.12 换到 3.13：Chaquopy 仓库里给 3.13 编的 numpy / pandas / matplotlib 等原生库是 16KB 对齐的，
// 给 3.12 编的那批是 4KB 对齐、在 16KB 内存页的手机上加载失败。接口和版本号基本不变，只是要重新编一遍。
// 构建机要装同大版本的 Python 3.13——source tools/env.sh 之后 ZCODE_BUILD_PYTHON 指着
// ~/.zcode-android/build-python/python-3.13 下装好的那一个（不往系统目录装东西）。纯 Python 的 wheel 都能装；
// 带原生扩展的只能用 Chaquopy 自己的仓库里给安卓编译好的（Pillow、numpy 这些），版本要钉死——
// 手机上没有编译器，装不了别的。
chaquopy {
    defaultConfig {
        version = "3.13"
        buildPython(System.getenv("ZCODE_BUILD_PYTHON") ?: "python3.13")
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
            // freetype：Pillow 的 _imagingft 和 matplotlib 的 ft2font 都要它。官方那份（chaquopy-freetype 2.9.1-2）是 4KB 对齐的，
            // 16KB 内存页的手机上加载不了；这里用涂鸦zcode 从同一个版本源码重编的 16KB 对齐版（构建号 3 > 2，pip 会选它）。
            install("wheels/chaquopy_freetype-2.9.1-3-py3-none-android_24_arm64_v8a.whl")
            install("Pillow==11.0.0")
            // numpy、pandas：做数据分析（用户 2026-12-08 定）。带原生扩展，只有 Chaquopy 自己的仓库有给安卓编好的版本
            // （PyPI 和国内镜像上都没有安卓 arm64 的 wheel；3.13 这一批的平台标签是 android_24_arm64_v8a）。这两个包装在
            // app/wheels/ 里，从本地装：那台仓库单连接只有约 10KB/s 而且经常断，直接让 pip 拉会卡很久；本地 wheel 用
            // tools/fetch-wheel.sh 分段并发下的（下完核对过是完整的 zip）。换版本时把新 wheel 放进 app/wheels/，改这里的文件名。
            // 3.13 的 numpy / pandas 和 3.12 那批版本号一样（pandas 的构建号从 0 变成 1），但每个 .so 的加载段都按
            // 16KB 对齐编的——16KB 内存页的手机靠这个才加载得了。例外是 openblas 依赖的 libgfortran（上游只有 2015 年
            // 前后的老构建）：见下面那一行。
            // 它们的文件读写都走 Python 自己的接口，Python 那一侧的护栏看得见（2026-12-08 电脑上逐个验过）；
            // lxml 不一样——它自己在底层读写文件，护栏看不见，所以不给 python-docx、python-pptx 开门。
            // 只导入这两个库，Python 进程的常驻内存约 65MB；100 万行数据做分组统计约 210MB（上限 1GB，见 PythonHost.kt）。
            // numpy 还依赖几个带原生代码的包，同样只有 Chaquopy 的仓库有，也一起放在本地（不然每次构建都要去那台慢仓库拉）。
            install("wheels/chaquopy_libcxx-180000-0-py3-none-android_24_arm64_v8a.whl")
            install("wheels/chaquopy_openblas-0.2.20-5-py3-none-android_21_arm64_v8a.whl")
            // libgfortran（openblas 依赖它）：上游那一份的 RELRO 段结尾不在 16KB 页边界上，16KB 内存页的手机上一加载就
            // 段错误、Python 反复重启（2026-12-11 在 16KB 模拟器上抓到）。这里装的是从 GCC 4.9.4 源码重编的简化版
            // （构建号 2）：只导出 openblas 要的 11 个符号，三个加载段按 16KB 对齐、RELRO 结尾落在页边界上。
            // 由来、做法和许可见 tools/build-gfortran-wheel.py 和 tools/gfortran/；出包前 build-release.sh 会核对。
            install("wheels/chaquopy_libgfortran-4.9-2-py3-none-android_21_arm64_v8a.whl")
            install("wheels/numpy-1.26.2-0-cp313-cp313-android_24_arm64_v8a.whl")
            install("wheels/pandas-2.1.3-1-cp313-cp313-android_24_arm64_v8a.whl")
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
    // 媒体处理（1.6.6）：在 :media 进程里跑（见 docs/1.6.6 的「媒体」一节）。
    implementation(libs.media3.transformer)
    implementation(libs.media3.effect)
    implementation(libs.media3.common)
    implementation(libs.media3.exoplayer)
    implementation(libs.media3.muxer)
    implementation(libs.heifwriter)
    implementation(libs.exifinterface)
    debugImplementation(libs.compose.ui.tooling)
    testImplementation(libs.junit)
}

// 让真实 Poppler 安装包参与 Android 全量单测：通过 -Ppoppler.real.* 传入本次构建产物路径。
// 不传时该用例按原设计跳过；出包回归显式传入，避免把“缺参数的跳过”误当成真实安装验证。
tasks.withType<Test>().configureEach {
    listOf("zip", "sha", "manifest", "jni").forEach { key ->
        val propertyName = "poppler.real.$key"
        providers.gradleProperty(propertyName).orNull?.let { value -> systemProperty(propertyName, value) }
    }
}
