#!/bin/sh
set -eu

# 把 USAGE_READ_KEY 写入本机安全配置（~/Library/Application Support/ZCodeUsage/config.json，0600）。
# 不写入源码、不打印密钥、不经过命令行参数。用法：
#   scripts/configure-read-key.sh                 # 终端中隐藏输入
#   printf '%s' "$USAGE_READ_KEY" | scripts/configure-read-key.sh
# 写完后请手动打开一次 涂鸦Zcode用户统计.app，由承载 App 将密钥同步进小组件沙箱容器。

umask 077
DIR="$HOME/Library/Application Support/ZCodeUsage"
FILE="$DIR/config.json"
mkdir -p "$DIR"
chmod 700 "$DIR"

exec /usr/bin/python3 -I -c '
import getpass
import json
import os
import sys
import tempfile

path = sys.argv[1]
if sys.stdin.isatty():
    key = getpass.getpass("USAGE_READ_KEY (hidden): ")
else:
    key = sys.stdin.readline().rstrip("\r\n")

key = key.strip()
if not key or any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in key):
    sys.stderr.write("Invalid or empty key; configuration unchanged.\n")
    sys.exit(1)

directory = os.path.dirname(path)
os.makedirs(directory, mode=0o700, exist_ok=True)
os.chmod(directory, 0o700)
fd, tmp = tempfile.mkstemp(prefix=".config.", dir=directory)
try:
    os.fchmod(fd, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        json.dump({"readKey": key}, handle)
        handle.write("\n")
    os.replace(tmp, path)
    os.chmod(path, 0o600)
finally:
    if os.path.exists(tmp):
        os.unlink(tmp)

print("Read key config written to: " + path + " (0600).")
print("Open 涂鸦Zcode用户统计.app once by hand to sync it into the widget container.")
' "$FILE"
