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
# 内置 Python（Chaquopy）构建时要用同大版本的 Python 3.13（1.6.5 从 3.12 换上来：3.12 的 numpy / pandas 等
# 原生库是 4KB 对齐的，16KB 内存页的手机上加载失败）。用 ~/.zcode-android/build-python/ 下装好的那一个，
# 不往系统目录装东西。ZCode 自带的 3.12 不能再用：buildPython 的主次版本必须和 App 里的一致。
# 找不到时留空并说清楚，Chaquopy 会退回 PATH 上的 python3.13 / python3（退回去的多半版本不对，构建会在
# “不是有效的 Python 3.13”那一步停住，比悄悄拿 3.12 编出一包坏轮子好）。
ZCODE_PYTHON="${ZCODE_BUILD_PYTHON:-$HOME/.zcode-android/build-python/python-3.13/bin/python3.13}"
if [ -z "${ZCODE_BUILD_PYTHON:-}" ] && [ -x "$ZCODE_PYTHON" ]; then
  export ZCODE_BUILD_PYTHON="$ZCODE_PYTHON"
elif [ -z "${ZCODE_BUILD_PYTHON:-}" ]; then
  echo "env.sh：没找到 Python 3.13（$ZCODE_PYTHON），ZCODE_BUILD_PYTHON 留空；Chaquopy 构建会退回 PATH 上的 python3.13 / python3。" >&2
fi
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
