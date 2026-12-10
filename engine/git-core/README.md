# git-core：git 自己带的脚本和模板，加上我们写的 https 远端助手

这个目录整体进引擎包（`engine/build-engine.mjs`），装在手机的 `files/engine/<版本>/git-core/`。

## 哪些是生成的、哪些是手写的

| 文件 | 谁生成的 | 说明 |
|---|---|---|
| `libzcgit.so`（在 `android/prebuilts/jniLibs/arm64-v8a/`） | `tools/build-git.py` | git 本体。安装后在 `files/bin/git` 建链接 |
| `git-submodule`、`git-sh-setup`、`git-sh-i18n` | `tools/build-git.py` | git 源码里自带的三个脚本，解释器行换成 `/system/bin/sh` |
| `templates/` | `tools/build-git.py` | `git init` 用的模板（各色 hook 样例、`info/exclude`） |
| `SOURCES.txt` | `tools/build-git.py` | 版本、源码和每个产物的校验值、怎么编的 |
| `git-remote-https`、`git-remote-http` | **手写** | https / http 远端助手的入口脚本 |
| `git-remote-https.mjs` | **手写** | 上面两个脚本真正跑的实现：用 App 自带的 Node 走 git 的智能 HTTP 协议 |

`tools/build-git.py` 只写它自己生成的那几样，不会动两个手写的文件。
核对：`python3 -I tools/build-git.py --check`；助手的测试：`node tools/test-git-https.cjs`。

## 手机上怎么摆（`EngineInstaller.linkGitTools` + `engine/git-tools.mjs`）

- `files/bin/git`、`git-upload-pack`、`git-receive-pack`、`git-upload-archive` → 安装库目录里的 `libzcgit.so`
  （git 按「自己被叫什么名字」办事：叫 `git` 是主程序，叫 `git-upload-pack` 就只干那一件事；本地克隆、本地推送要靠后三个）。
- `files/bin/git-remote-https`、`git-remote-http`、`git-submodule`、`git-sh-setup`、`git-sh-i18n` → 这个目录里的脚本。
- `GIT_EXEC_PATH=<这个目录>`、`GIT_TEMPLATE_DIR=<这个目录>/templates`（`EngineEnv.kt`）。
- 这个目录里的脚本要能执行：解出来是只读的 0644，`engine/git-tools.mjs` 每次启动补上执行位（引擎目录对模型只读，它改不了）。
