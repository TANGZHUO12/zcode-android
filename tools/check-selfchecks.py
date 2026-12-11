#!/usr/bin/env python3
# 出包前核对：两份「给设备用的 Python 自检脚本」自身没坏。改坏了要在出包前发现，不能等到装到手机上跑才看见。

#   python3 -I tools/check-selfchecks.py

# 核两件事：拼起来语法对（都是 3.13 的语法：match、类型参数这些系统自带的 3.9 解析不了，得用构建机的 3.13）；
# 每一份都登记了检查、名字不重复、文件头一段说明在。不真跑（真跑要设备；电脑上跑见 docs/03）。
import ast
import re
import sys
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
FOLDER = TOOLS / "python-selfcheck"
DEVICE_SCRIPTS = (TOOLS / "python-guard-audit.py",)


def main():
    if sys.version_info[:2] != (3, 13):
        # 自检脚本里用了 match、类型参数这些 3.13 的语法：拿别的解释器解析会报一堆假的语法错。
        print(f"要用构建机的 Python 3.13 跑（现在是 {sys.version.split()[0]}）：先 source tools/env.sh，"
              f"或者用 $ZCODE_BUILD_PYTHON 这个解释器")
        return 2
    problems = []
    parts = sorted(FOLDER.glob("*.py"))
    if not parts:
        problems.append(f"{FOLDER} 里一个 .py 都没有")
    code = []
    names = {}
    for path in parts:
        text = path.read_text(encoding="utf-8")
        code.append(text)
        if not text.startswith("#"):
            problems.append(f"{path.name}：开头要有一段说明（# 开头的注释）")
        for match in re.finditer(r'@check\("([^"]+)"\)', text):
            name = match.group(1)
            if name in names:
                problems.append(f"{path.name}：检查名字和 {names[name]} 重复：{name}")
            names[name] = path.name
    # 框架那份要有 run_checks；收尾那份要调它
    joined = "\n\n".join(code)
    if "def run_checks(" not in joined:
        problems.append("00 框架里没有 run_checks()")
    if "run_checks()" not in (FOLDER / "Z9-run.py").read_text(encoding="utf-8") if (FOLDER / "Z9-run.py").is_file() else True:
        problems.append("Z9-run.py 没有调 run_checks()")
    try:
        ast.parse(joined)
    except SyntaxError as error:
        problems.append(f"拼起来语法不对（第 {error.lineno} 行）：{error.msg}")
    for path in DEVICE_SCRIPTS:
        text = path.read_text(encoding="utf-8")
        code.append(text)
        try:
            ast.parse(text)
        except SyntaxError as error:
            problems.append(f"{path.name} 语法不对（第 {error.lineno} 行）：{error.msg}")
        if "RESULT " not in text:
            problems.append(f"{path.name} 没有输出 RESULT 那一行")
    if problems:
        for line in problems:
            print(f"  ✗ {line}")
        return 1
    print(f"ok：{len(parts)} 份自检脚本、{len(names)} 条检查，拼起来语法对（{len(joined)} 字节）；"
          f"{len(DEVICE_SCRIPTS)} 份设备脚本语法对")
    return 0


if __name__ == "__main__":
    sys.exit(main())
