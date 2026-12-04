# 构建环境：在 shell 里 `source tools/env.sh`（bash、zsh 都可以）。
# 项目根目录按这个文件自己的位置算：整个文件夹拷到别处（比如并行开工的「zcode分支」目录）也能直接用。
# zsh 和 bash 取「当前正在被 source 的文件」的写法不一样，分开取。
if [ -n "${ZSH_VERSION:-}" ]; then _zcode_env_src="${(%):-%x}"; else _zcode_env_src="${BASH_SOURCE[0]}"; fi
ZCODE_ROOT="$(cd "$(dirname "$_zcode_env_src")/.." 2>/dev/null && pwd -P)"
if [ ! -f "$ZCODE_ROOT/tools/build-release.sh" ]; then
  echo "env.sh：算不出项目根目录（应当在 <项目>/tools/env.sh 里 source）" >&2
  return 1 2>/dev/null || exit 1
fi
unset _zcode_env_src
export ZCODE_ROOT
# JDK 21：装了 Android Studio 的机器一般自带一个；也可以用 JAVA_HOME 指定。
if [ -z "${JAVA_HOME:-}" ] && [ -d "$HOME/.dshlauncher/tools/jdk-21.0.13.1+2/Contents/Home" ]; then
  export JAVA_HOME="$HOME/.dshlauncher/tools/jdk-21.0.13.1+2/Contents/Home"
fi
# ZCode 要求 Node >= 24.14
export NODE_HOME="$ZCODE_ROOT/tools/node-v24.14.0-darwin-arm64"
# 内置 Python（Chaquopy）构建时要用同大版本的 Python 3.12：用 ZCode 自带的那一个，不往电脑上另装。
# 路径找不到时留空，Chaquopy 会退回 PATH 上的 python3.12 / python3。
ZCODE_PYTHON="$HOME/.zcode/preinstalled-tools/production/tools/python/versions/python-3.12.16-20261026-darwin-arm64-r1/overlay/bin/python"
if [ -x "$ZCODE_PYTHON" ]; then export ZCODE_BUILD_PYTHON="$ZCODE_PYTHON"; fi
unset ZCODE_PYTHON
export PATH="$NODE_HOME/bin:$ZCODE_ROOT/tools/bin:$JAVA_HOME/bin:$PATH"
# npm 走国内镜像
export COREPACK_NPM_REGISTRY=https://registry.npmmirror.com
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
export npm_config_registry=https://registry.npmmirror.com
# 装 ZCode 依赖时不需要的东西
export HUSKY=0
export ELECTRON_SKIP_BINARY_DOWNLOAD=1
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
export PUPPETEER_SKIP_DOWNLOAD=1
export CYPRESS_INSTALL_BINARY=0
