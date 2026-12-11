// `zc init <名字> --gradle` 用的工程模板（1.6.5）：Kotlin + Compose 的现代安卓工程，用项目级 Gradle 编。
//
// 为什么是这一套版本（2026-12-11 的实测记录，见 docs/1.6.5 第五节和桌面调研报告的附录 E）：
//   安卓插件 8.7.3 + Kotlin 2.0.21 + Compose BOM 2024.12.01 + Gradle 9.9.3 + JDK 17 —— 电脑和小米上都编过。
//   不用更新的 9.4.1（内置 Kotlin）当默认，是因为它那一代配套的 Compose 依赖已经要求 compileSdk 36/37
//   （androidx.compose.ui 1.12 的 aar-metadata 里写着 minCompileSdk=37、activity-compose 1.13 要 36），
//   而我们的 SDK 骨架只有 android-35 这一个平台：工程一开就会报「依赖要求 compileSdk 36/37」，还得去下接口包。
//   8.7.3 这一套的 Compose BOM（2024.12.01：ui 1.7.6、material3 1.3.1、activity-compose 1.9.3）只要 compileSdk 34 以上，
//   和 android-35 骨架对得上；Kotlin 版本也由我们显式钉住，不依赖 AGP 内置的那一版。
//
// 代价（写在生成的 README 里，给模型看）：Gradle 9.6 起官方不再保证兼容 8.x 的安卓插件，但 8.7.3 配 9.9.3 实测能编；
// 更老的插件（8.6 以下 / 7.x）大概率不行——那种工程得用户自己升插件。
//
// 模板只生成源码和 Gradle 脚本，不生成 Gradle wrapper（gradlew）：手机上用 `gradle` 命令（引擎提供，见 java-tools.mjs），
// wrapper 的脚本在安卓上执行不了，jar 也是多余的。
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isValidPackageId, slug } from "./scaffold.mjs";

/** 工程里用到的版本：只在这里写一份（脚本、README 都是从这里展开的）。 */
export const GRADLE_TEMPLATE = {
  agp: "8.7.3",
  kotlin: "2.0.21",
  composeBom: "2024.12.01",
  activityCompose: "1.9.3",
  composeUi: "1.7.6",
  material3: "1.3.1",
};

const escapeKotlin = (text) => String(text).replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\$/g, "\\$");

const settings = (name) => `// 仓库：谷歌的安卓仓库、Maven Central、Gradle 插件仓库。安卓插件 9 起内置 Kotlin，工程里不能再加
// org.jetbrains.kotlin.android（这一套是 8.7.3，还要显式加）。
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "${escapeKotlin(name)}"
include(":app")
`;

const rootBuild = `// 根工程只声明插件版本，不在这一层应用；app/ 里再 apply。
plugins {
    id("com.android.application") version "${GRADLE_TEMPLATE.agp}" apply false
    id("org.jetbrains.kotlin.android") version "${GRADLE_TEMPLATE.kotlin}" apply false
    // Compose 编译器从 Kotlin 2.0 起是一个独立的 Gradle 插件，版本必须和 Kotlin 一致。
    id("org.jetbrains.kotlin.plugin.compose") version "${GRADLE_TEMPLATE.kotlin}" apply false
}
`;

// 不要写 org.gradle.jvmargs：堆多大要看设备，由 gradle 命令按内存预算在命令行上给（engine/java-tools.mjs 的 gradle 函数）；
// 写在这里不生效（会被命令行上那份盖过），只会误导人。Gradle 9 不管怎样都会另起一个「单次守护进程」来干活，
// 靠 <JDK>/bin/java 的链接启动，所以这里也不放 wrapper。
const gradleProperties = `android.useAndroidX=true
android.nonTransitiveRClass=true
kotlin.code.style=official
`;

const appBuild = (appId) => `plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "${escapeKotlin(appId)}"
    compileSdk = 35

    defaultConfig {
        applicationId = "${escapeKotlin(appId)}"
        minSdk = 24
        targetSdk = 35
        versionCode = 1
        versionName = "1.0"
    }

    buildFeatures {
        compose = true
    }

    // Java 11 和现在的安卓工程模板一致。目标是 Java 9 以上时，安卓插件会直接执行 <JDK>/bin/javac、jmod、jlink，
    // 这三个在项目 JDK 里是指向启动器的链接（见 java-tools.mjs）。
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
    kotlinOptions {
        jvmTarget = "11"
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:${GRADLE_TEMPLATE.composeBom}"))
    implementation("androidx.activity:activity-compose:${GRADLE_TEMPLATE.activityCompose}")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    debugImplementation("androidx.compose.ui:ui-tooling")
}
`;

const manifest = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <application
        android:label="@string/app_name"
        android:theme="@android:style/Theme.Material.Light.NoActionBar">
        <activity
            android:name=".MainActivity"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>

</manifest>
`;

const strings = (name) => `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">${String(name).replace(/&/g, "&amp;").replace(/</g, "&lt;")}</string>
</resources>
`;

const activity = (appId) => `package ${appId}

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme {
                Surface(modifier = Modifier.fillMaxSize()) {
                    Counter()
                }
            }
        }
    }
}

@Composable
private fun Counter() {
    var count by remember { mutableIntStateOf(0) }
    Column(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(text = "这个 App 是在手机上、由涂鸦zcode 编出来的", style = MaterialTheme.typography.titleMedium)
        Text(text = "已经点了 $count 次", modifier = Modifier.padding(top = 16.dp))
        Button(onClick = { count += 1 }, modifier = Modifier.padding(top = 16.dp)) {
            Text("点我计数")
        }
    }
}
`;

const readme = (appId, name) => `# ${name}

Kotlin + Compose 的安卓工程（安卓插件 ${GRADLE_TEMPLATE.agp} + Kotlin ${GRADLE_TEMPLATE.kotlin} + Gradle 9.9.3），用涂鸦zcode
在手机上编：JDK、Gradle、安卓 SDK 骨架都是项目级依赖，第一次编的时候自动装到当前项目的缓存里。

- \`gradle assembleDebug\`：编调试包，产物在 \`app/build/outputs/apk/debug/app-debug.apk\`
- \`zc install app/build/outputs/apk/debug/app-debug.apk --launch\`：安装（系统弹窗里点「安装」），装完打开
- \`gradle clean\`：清掉工程自己的中间产物（不等于清项目缓存）

第一次编要下依赖（Compose 那一套约 220MB，走阿里云镜像），之后大部分是增量编译。
构建的时候最好把别的后台应用关掉：Compose 工程编译时内存峰值约 1.7GB，手机内存紧的话会更慢。

注意：这台手机上只有安卓接口 35 的 SDK 骨架（android-35）。工程里的 \`compileSdk\` 别写 36/37——
那样要去下对应的接口包（约 61MB，目前还不支持自动装）。安卓插件也别降到 8.6 以下：那会找不到接口 35。

包名 ${appId}、应用名 \`app/src/main/res/values/strings.xml\` 里的 app_name、版本号在 \`app/build.gradle.kts\` 里改。
`;

/**
 * 在 [dir] 里生成 Kotlin + Compose 工程。已经有 settings.gradle.kts 或 app/ 时拒绝，除非 force。
 * 返回 { config, files }（和 scaffold 一样的形状）。
 */
export function scaffoldGradle(dir, { id, name, force = false }) {
  const base = join(dir, ".").split("/").filter(Boolean).pop() || "app";
  const appId = id || `com.example.${slug(base)}`;
  const appName = name || base;
  if (!isValidPackageId(appId)) throw new Error(`包名不合法：${appId}（至少两段，每段是 Java 标识符，比如 com.example.hello）`);
  if (!force && (existsSync(join(dir, "settings.gradle.kts")) || existsSync(join(dir, "app", "build.gradle.kts")) || existsSync(join(dir, "zc.json")))) {
    throw new Error(`${dir} 里已经有工程了（settings.gradle.kts / app/build.gradle.kts / zc.json）；确实要覆盖就加 --force`);
  }
  const config = { id: appId, name: appName, minSdk: 24, targetSdk: 35, versionCode: 1, versionName: "1.0", build: "gradle" };
  const files = {
    "zc.json": `${JSON.stringify(config, null, 2)}\n`,
    "settings.gradle.kts": settings(appName),
    "build.gradle.kts": rootBuild,
    "gradle.properties": gradleProperties,
    "app/build.gradle.kts": appBuild(appId),
    "app/src/main/AndroidManifest.xml": manifest,
    "app/src/main/res/values/strings.xml": strings(appName),
    [join("app/src/main/java", ...appId.split("."), "MainActivity.kt")]: activity(appId),
    "README.md": readme(appId, appName),
  };
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  return { config, files: Object.keys(files) };
}
