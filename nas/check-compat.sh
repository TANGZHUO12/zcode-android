#!/bin/bash
# 用新老两代 docker-compose 工具各读一遍启动文件，确认它到处都能用。
#
#   tools 里：bash check-compat.sh            （验桌面上「上传到NAS/docker-compose.yml」）
#   bash check-compat.sh 某个/docker-compose.yml
#
# 为什么要验：NAS 厂商自带的 Docker 工具常常比官方落后好几年。新写法在最新工具上没事，在老工具上
# 会被判成「无效的配置文件」（绿联上就这么栽过一次）。所以给所有人用的启动文件一律按最老的写法写，
# 并且改完都用这个脚本过一遍。
#
# 两代工具装在临时目录里（/tmp/nas-compose-check），第一次跑会各装一次，不碰系统。需要能连上一个 PyPI 镜像。
set -u
FILE="${1:-$(cd "$(dirname "$0")/.." && pwd)/上传到NAS/docker-compose.yml}"
WORK=/tmp/nas-compose-check
MIRRORS="https://mirrors.aliyun.com/pypi/simple/ https://pypi.tuna.tsinghua.edu.cn/simple https://pypi.org/simple"

[ -f "$FILE" ] || { echo "找不到文件：$FILE" >&2; exit 2; }
mkdir -p "$WORK"
failed=0

install_version() {
  local version="$1" dir="$WORK/venv-$2"
  [ -x "$dir/bin/docker-compose" ] && return 0
  python3 -m venv "$dir" >/dev/null 2>&1 || return 1
  for mirror in $MIRRORS; do
    host="$(echo "$mirror" | sed -E 's#https?://([^/]+).*#\1#')"
    if "$dir/bin/pip" install -q --disable-pip-version-check --timeout 25 -i "$mirror" --trusted-host "$host" "docker-compose==$version" >/dev/null 2>&1; then
      return 0
    fi
  done
  return 1
}

check() {
  local version="$1" dir="$2"
  if ! install_version "$version" "$dir"; then
    echo "  没装上 docker-compose $version（网络？），这一代没验"
    failed=1
    return
  fi
  # 临时目录里放一个假的程序文件：老工具在校验时会去看挂载的源文件在不在。
  local try="$WORK/try-$version"
  mkdir -p "$try"
  cp "$FILE" "$try/docker-compose.yml"
  [ -f "$try/nas-mcp.mjs" ] || echo "# placeholder" > "$try/nas-mcp.mjs"
  if (cd "$try" && "$WORK/venv-$dir/bin/docker-compose" -f docker-compose.yml config >/dev/null 2>"$WORK/err-$version"); then
    echo "  ok   docker-compose $version 读得通"
  else
    echo "  出错 docker-compose $version 读不通："
    grep -v "NotOpenSSLWarning\|warnings.warn" "$WORK/err-$version" | sed 's/^/         /' | cut -c1-200
    failed=1
  fi
}

echo "验：$FILE"
check 1.25.5 125
check 1.29.2 129
[ "$failed" = 0 ] && echo "两代都读得通。" || { echo "有不读的：按老写法改 src/docker-compose.yml.template，改完重新打包再验。" >&2; exit 1; }
