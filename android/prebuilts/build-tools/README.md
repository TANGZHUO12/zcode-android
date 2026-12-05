# 在手机上编安卓 App 的工具包（不装 JDK）

由 `tools/fetch-build-tools.py` 生成，不要手改；要换版本就重跑那个脚本（先 `--update-lock`）。

| 文件 | 是什么 | 从哪来 |
|---|---|---|
| `jars/ecj.jar` | Eclipse 的 Java 编译器，dex 形式——借系统自带的运行时（`app_process`）跑 | Termux 软件源的 `ecj` 包 |
| `jars/d8.jar` | class → dex，dex 形式 | 安卓 SDK build-tools 的 `d8.jar`，用 d8 自己转的 |
| `jars/apksigner.jar` | 签名、验签，dex 形式 | 安卓 SDK build-tools 的 `apksigner.jar`，同上 |
| `jars/android.jar` | 编译时对着它编的 API 桩 | 安卓 SDK platforms/android-35 |
| `jars/lambda-stub.jar` | `LambdaMetafactory` 的占位类（只有签名；安卓的 android.jar 里没有它，ECJ 编 lambda 时要看到） | `tools/build-tools-src/LambdaMetafactory.java` |
| `MANIFEST.sha256` | 上面每个 jar 的校验值（`engine/build-engine.mjs` 打包前核对） | 脚本生成 |
| `SOURCES.txt` | 每个文件的来源和版本 | 脚本生成 |
| `termux.lock.json` | 用到的 Termux 包：版本、下载地址、校验值 | `--update-lock` 时按软件源重写 |

aapt2 不在这里：它是要执行的程序，安卓只让执行安装包库目录里的，所以以 `libaapt2.so` 的名字和它依赖的 53 个共享库
一起放在 `../jniLibs/arm64-v8a/`（同一个脚本生成，`../jniLibs/SHA256SUMS.txt` 一并更新）。

用法和踩过的坑见 `docs/04-进度日志.md`「不装 JDK 的轻量工具链」。
