// `zc init` 用的工程模板：一个最小但什么都齐全的安卓工程——清单、字符串、布局、一个 Activity、资产目录。
// 只用安卓自带的 API 和 Java 8（不牵涉 AndroidX、Kotlin、Gradle，那些在这台手机上编不了）。
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

/** 目录名或应用名 → 包名的最后一段：只留小写字母和数字。 */
export function slug(text) {
  const cleaned = String(text).normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "").toLowerCase();
  return cleaned && /^[a-z]/.test(cleaned) ? cleaned : "app";
}

/** 包名每一 seg 都要是合法的 Java 标识符，不能只有数字、不能是关键字。 */
export function isValidPackageId(id) {
  const reserved = new Set(["abstract", "assert", "boolean", "break", "byte", "case", "catch", "char", "class", "const", "continue", "default", "do", "double", "else", "enum", "extends", "final", "finally", "float", "for", "goto", "if", "implements", "import", "instanceof", "int", "interface", "long", "native", "new", "package", "private", "protected", "public", "return", "short", "static", "strictfp", "super", "switch", "synchronized", "this", "throw", "throws", "transient", "try", "void", "volatile", "while", "true", "false", "null"]);
  const parts = String(id).split(".");
  return parts.length >= 2 && parts.every((p) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(p) && !reserved.has(p));
}

const manifest = (id) => `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="${id}">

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
    <string name="app_name">${name.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</string>
    <string name="hello">Hello! 这个 App 是在这台手机上、由涂鸦zcode 编出来的。</string>
</resources>
`;

const layout = `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:orientation="vertical"
    android:padding="24dp">

    <TextView
        android:id="@+id/message"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:textSize="20sp"
        android:text="@string/hello" />

    <Button
        android:id="@+id/count_button"
        android:layout_width="wrap_content"
        android:layout_height="wrap_content"
        android:layout_marginTop="16dp"
        android:text="点我计数" />
</LinearLayout>
`;

const activity = (id) => `package ${id};

import android.app.Activity;
import android.os.Bundle;
import android.widget.Button;
import android.widget.TextView;

public class MainActivity extends Activity {
    private int count = 0;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        TextView message = (TextView) findViewById(R.id.message);
        Button button = (Button) findViewById(R.id.count_button);
        // Java 8 的 lambda、静态接口方法、Stream 都能用（由 d8 转成安卓认的形式）。
        button.setOnClickListener(v -> {
            count += 1;
            message.setText(getString(R.string.hello) + "\\n已经点了 " + count + " 次");
        });
    }
}
`;

const readme = (id, name) => `# ${name}

在涂鸦zcode 里编的安卓 App（纯 Java 8，不依赖 AndroidX）。

- \`zc build\`：编出 APK，放在 \`build/${name}.apk\`
- \`zc install build/${name}.apk\`：安装（要在系统弹窗里点「安装」）
- \`zc run\`：编 + 装 + 打开

目录：\`src/\` Java 源码（按包名 ${id} 分目录）、\`res/\` 资源（strings、layout、drawable…）、\`assets/\` 原样打包的文件、
\`libs/\` 第三方的纯 Java jar、\`jniLibs/\` native 库（后两个可选，不用就不建）。包名、应用名、版本号在 \`zc.json\` 里改。

\`jniLibs/\` 放 native 库（\`.so\`）：只支持 \`arm64-v8a\`，按架构建目录（\`jniLibs/arm64-v8a/\`），文件名必须 \`lib\` 开头。
\`zc build\` 会把它们打进 APK 的 \`lib/arm64-v8a/\`；这个目录模板不会建，要用时自己建。
`;

/**
 * 在 [dir] 里生成工程。已经清单文件就拒绝（免得把别人写了一半的工程盖掉），除非 force。
 * 返回写入的文件（相对路径）。
 */
export function scaffold(dir, { id, name, force = false }) {
  const base = join(dir, ".").split("/").filter(Boolean).pop() || "app";
  const appId = id || `com.example.${slug(base)}`;
  const appName = name || base;
  if (!isValidPackageId(appId)) throw new Error(`包名不合法：${appId}（至少两段，每段是 Java 标识符，比如 com.example.hello）`);
  if (!force && existsSync(join(dir, "AndroidManifest.xml"))) throw new Error(`${dir} 里已经有 AndroidManifest.xml 了；确实要覆盖就加 --force`);
  const config = { id: appId, name: appName, minSdk: 24, targetSdk: 34, versionCode: 1, versionName: "1.0" };
  const sourceDir = join("src", ...appId.split("."));
  const files = {
    "zc.json": `${JSON.stringify(config, null, 2)}\n`,
    "AndroidManifest.xml": manifest(appId),
    "res/values/strings.xml": strings(appName),
    "res/layout/activity_main.xml": layout,
    [join(sourceDir, "MainActivity.java")]: activity(appId),
    "README.md": readme(appId, appName),
    "assets/说明.txt": "assets 目录里的文件会原样打进 APK；程序里用 getAssets().open(\"文件名\") 读取。\n",
  };
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  mkdirSync(join(dir, "libs"), { recursive: true });
  return { config, files: Object.keys(files) };
}
