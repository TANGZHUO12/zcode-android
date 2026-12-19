#!/usr/bin/env python3
# 外置 SQLLine 的包清单和附件（engine/cli/sqlline-packages.mjs + engine/cli/sqlline-support/）。1.7.4。
#
# 给谁用：清单里的 sqlline（界面名「SQLLine（外置）」）——JDBC 控制台，外置 JDK 的可选子项。它自己不带可执行文件，
# 只有几个 jar，启动时借外置 JDK 的 bin/java（清单的 runtime: "jdk"），所以必须先装好并打开 JDK（清单的 requires: "jdk"）。
#
# 装的是什么（都是 Maven 上的官方产物，一个字节没改；版本、字节数、sha256 都钉死在下面）：
#   · SQLLine 1.12.0 的「带全部依赖」单文件 jar（sqlline:sqlline:1.12.0:jar-with-dependencies）：SQLLine 本体（BSD-3-Clause）、
#     JLine 3.21.0 一族（BSD-3-Clause）、jansi 2.4.0（Apache-2.0）、JNA 5.9.0（LGPL-2.1-or-later OR Apache-2.0，这里按 Apache-2.0 用）。
#     也可以拆成 10 个 jar，单文件少 9 次下载，内容一样。
#   · SQLite 的 JDBC 驱动 sqlite-jdbc 3.55.0.0（Apache-2.0，含 BSD-2-Clause 的 zentus 部分）：让 SQLLine 能直接打开工作区里的
#     .sqlite / .db 文件，和内置 Python 的 sqlite3 读写同一种文件。
#   · MySQL 的 JDBC 驱动 mysql-connector-j 8.4.0（纯 Java；com.mysql:mysql-connector-j；GPL-2.0 with Universal FOSS Exception 1.0），
#     让 SQLLine 能连 MySQL。
#   · PostgreSQL 的 JDBC 驱动 postgresql 42.7.15（纯 Java；org.postgresql:postgresql；BSD-2-Clause，jar 里还带 4 个 OnGres 的
#     BSD-2-Clause 许可），让 SQLLine 能连 PostgreSQL。
#   · sqlite-jdbc 里 Linux aarch64 的原生库（glibc 版，最高只要求 GLIBC_2.17）：安装时从 jar 里取出来放到 lib/native/，
#     启动参数用 -Dorg.sqlite.lib.path 指过去直接加载。不这么做它会自己判断「这是安卓」去找 bionic 版的库（主 jar 里没有），
#     或者把库解压到临时目录再加载。
#
# 从哪下：四个公开的 Maven 仓库（阿里云、华为云、腾讯云、Maven Central），2026-12-18（SQLLine、sqlite-jdbc）和 2026-12-19
# （MySQL、PostgreSQL 驱动）逐个核对过每个文件的字节数和 sha256 都一样。国内镜像排前面（Mac 上实测每个 0.2–0.6 秒，
# Central 1.5–5 秒），Central 排最后。不用任何私有地址。
# 许可全文：JNA、sqlite-jdbc 和 PostgreSQL 驱动（含 jar 里的 OnGres 许可）的在它们自己的 jar 里；SQLLine、JLine 的 jar 里没有，
# 从它们 GitHub 仓库的固定提交取（raw.githubusercontent.com，取不到时走 gh-proxy 公开镜像），钉住 sha256；jansi 的 jar 里也没有，
# 用 jar 里 JNA 带的那份 Apache-2.0 标准全文（同一个许可证、文字相同）；MySQL 驱动的 jar 里也没有，从 mysql/mysql-connector-j
# 的 8.4.0 标签取 LICENSE（GPLv2 + Universal FOSS Exception 1.0 全文），同样钉住 sha256。都放在
# engine/cli/sqlline-support/LICENSES/，随工具装进工具目录。
#
#   python3 -I tools/build-sqlline-packages.py            生成（缓存里没有的文件从公开源下载；许可全文同理）
#   python3 -I tools/build-sqlline-packages.py --check    只核对、不联网：缓存里的文件和清单一致、生成物和现在重新算的一字不差
import argparse
import hashlib
import io
import json
import os
import sys
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = Path(os.environ.get("ZCODE_DEPS_CACHE") or (Path.home() / ".zcode-android" / "deps-cache")).expanduser() / "sqlline-maven"
LICENSE_CACHE = CACHE / "licenses"
OUT = ROOT / "engine" / "cli" / "sqlline-packages.mjs"
SUPPORT = ROOT / "engine" / "cli" / "sqlline-support"

SQLLINE_VERSION = "1.12.0"
SQLITE_JDBC_VERSION = "3.55.0.0"
MYSQL_CONNECTOR_J_VERSION = "8.4.0"
POSTGRESQL_JDBC_VERSION = "42.7.15"
MAVEN_BASES = (
    ("aliyun", "https://maven.aliyun.com/repository/central/"),
    ("huawei", "https://repo.huaweicloud.com/repository/maven/"),
    ("tencent", "https://mirrors.cloud.tencent.com/nexus/repository/maven-public/"),
    ("central", "https://repo1.maven.org/maven2/"),
)
# 装到工具目录里的文件：Maven 仓库里的路径 → 工具目录下的位置。
FILES = (
    {
        "path": f"sqlline/sqlline/{SQLLINE_VERSION}/sqlline-{SQLLINE_VERSION}-jar-with-dependencies.jar",
        "bytes": 3127944,
        "sha256": "95106610c9e859e5ba0719139878f143107c5c2ef32dd613edebe6ca20c09077",
        "dest": f"lib/sqlline-{SQLLINE_VERSION}-jar-with-dependencies.jar",
    },
    {
        "path": f"org/xerial/sqlite-jdbc/{SQLITE_JDBC_VERSION}/sqlite-jdbc-{SQLITE_JDBC_VERSION}.jar",
        "bytes": 12391510,
        "sha256": "e3c658125a6faf6399baa84bb4418c739f4eab8266be9648c0c1a0df97ec2c0f",
        "dest": f"lib/sqlite-jdbc-{SQLITE_JDBC_VERSION}.jar",
    },
    {
        "path": f"com/mysql/mysql-connector-j/{MYSQL_CONNECTOR_J_VERSION}/mysql-connector-j-{MYSQL_CONNECTOR_J_VERSION}.jar",
        "bytes": 2533399,
        "sha256": "d77962877d010777cff997015da90ee689f0f4bb76848340e1488f2b83332af5",
        "dest": f"lib/mysql-connector-j-{MYSQL_CONNECTOR_J_VERSION}.jar",
    },
    {
        "path": f"org/postgresql/postgresql/{POSTGRESQL_JDBC_VERSION}/postgresql-{POSTGRESQL_JDBC_VERSION}.jar",
        "bytes": 1223422,
        "sha256": "9776fca62dfc84f312d5c1aff9791f6f3cf56d518a8eca4a3a8dca7a95ef8881",
        "dest": f"lib/postgresql-{POSTGRESQL_JDBC_VERSION}.jar",
    },
)
# 从 sqlite-jdbc 的 jar 里取出来的原生库（Linux aarch64，glibc）。
NATIVE = {
    "jar": f"lib/sqlite-jdbc-{SQLITE_JDBC_VERSION}.jar",
    "entry": "org/sqlite/native/Linux/aarch64/libsqlitejdbc.so",
    "dest": "lib/native/libsqlitejdbc.so",
    "bytes": 1150224,
    "sha256": "6b0c1e400353e0c917e2014523b1f1976fcd88cd2b75da91b353710f2588378d",
}
# 许可全文：jar 里没有的那几份，从 GitHub 仓库取（直连取不到时走两个公开的 gh-proxy 镜像）。
GITHUB_RAW = "https://raw.githubusercontent.com/"
GITHUB_PROXIES = ("", "https://gh-proxy.org/", "https://ghproxy.net/")
LICENSES = (
    {
        "name": "sqlline-LICENSE",
        "url": GITHUB_RAW + "julianhyde/sqlline/main/LICENSE",
        "bytes": 1432,
        "sha256": "c2c318603fb15111955fe322373fcfd1dd8d560cd563c44e324613c65317172f",
    },
    {
        "name": "sqlline-NOTICE",
        "url": GITHUB_RAW + "julianhyde/sqlline/main/NOTICE",
        "bytes": 1929,
        "sha256": "b1ec5a5a573d749413a7a7b9c3162bb6be0153c157a63731e195d0e66fc664b5",
    },
    {
        "name": "jline-LICENSE.txt",
        "url": GITHUB_RAW + "jline/jline3/jline-parent-3.21.0/LICENSE.txt",
        "bytes": 1529,
        "sha256": "7d9ca7d4eb3a2534869e7823b81b299321d49ceb3d169d11b995513fabd9fc7e",
    },
    {
        "name": "mysql-connector-j-LICENSE",
        "url": GITHUB_RAW + f"mysql/mysql-connector-j/{MYSQL_CONNECTOR_J_VERSION}/LICENSE",
        "bytes": 71098,
        "sha256": "eb49c5742c21ae55e49db010b624393cf65cc4c83905eac433ecabdf57bda40b",
    },
)
# jar 里自带的许可文件：{来源 jar 的 dest: [(jar 里的路径, 输出的文件名), …]}
JAR_LICENSES = {
    FILES[0]["dest"]: (
        ("META-INF/LICENSE", "jna-LICENSE"),
        ("META-INF/AL2.0", "jna-AL2.0"),
        ("META-INF/LGPL2.1", "jna-LGPL2.1"),
        ("META-INF/AL2.0", "jansi-LICENSE"),
    ),
    FILES[1]["dest"]: (
        ("META-INF/maven/org.xerial/sqlite-jdbc/LICENSE", "sqlite-jdbc-LICENSE"),
        ("META-INF/maven/org.xerial/sqlite-jdbc/LICENSE.zentus", "sqlite-jdbc-LICENSE.zentus"),
    ),
    FILES[3]["dest"]: (
        ("META-INF/LICENSE", "postgresql-LICENSE"),
        ("META-INF/licenses/com.ongres.scram/scram-client-3.2/META-INF/LICENSE", "postgresql-LICENSE-ongres-scram-client-3.2"),
        ("META-INF/licenses/com.ongres.scram/scram-common-3.2/META-INF/LICENSE", "postgresql-LICENSE-ongres-scram-common-3.2"),
        ("META-INF/licenses/com.ongres.stringprep/saslprep-2.2/META-INF/LICENSE", "postgresql-LICENSE-ongres-saslprep-2.2"),
        ("META-INF/licenses/com.ongres.stringprep/stringprep-2.2/META-INF/LICENSE", "postgresql-LICENSE-ongres-stringprep-2.2"),
    ),
}


class CheckError(Exception):
    pass


def digest(data):
    return hashlib.sha256(data).hexdigest()


def cached(path):
    return CACHE / path


def fetch(urls, log):
    last = None
    for url in urls:
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "zcode-android-build"})
            with urllib.request.urlopen(request, timeout=120) as response:
                data = response.read()
            log(f"  下了 {len(data)} 字节 ← {url}")
            return data
        except Exception as error:  # 换下一个来源
            last = error
            log(f"  取不到 {url}：{error}")
    raise CheckError(f"所有来源都取不到：{urls[0]}（{last}）")


def load_file(item, log, network):
    """ 缓存里的文件（没有、且允许联网时就下载并核对）。"""
    target = cached(item["path"])
    if not target.is_file():
        if not network:
            raise CheckError(f"缓存里没有 {item['path']}（{target}）")
        data = fetch([base + item["path"] for _, base in MAVEN_BASES], log)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    data = target.read_bytes()
    if len(data) != item["bytes"] or digest(data) != item["sha256"]:
        raise CheckError(f"{target} 和清单对不上：{len(data)} 字节 / {digest(data)}，清单是 {item['bytes']} / {item['sha256']}")
    return data


def load_license(item, log, network):
    target = LICENSE_CACHE / item["name"]
    if not target.is_file():
        if not network:
            raise CheckError(f"缓存里没有许可全文 {item['name']}（{target}）")
        data = fetch([proxy + item["url"] for proxy in GITHUB_PROXIES], log)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    data = target.read_bytes()
    if len(data) != item["bytes"] or digest(data) != item["sha256"]:
        raise CheckError(f"{target} 和钉住的许可全文对不上：{len(data)} 字节 / {digest(data)}")
    return data


def render(packages, log, network):
    """ 算出两样生成物：清单文件的内容、附件目录里的文件（相对路径 → 内容）。"""
    support = {}
    installed = 0
    installed_files = 0
    for item in FILES:
        data = load_file(item, log, network)
        installed += len(data)
        installed_files += 1
        jar = zipfile.ZipFile(io.BytesIO(data))
        names = set(jar.namelist())
        for entry, name in JAR_LICENSES.get(item["dest"], ()):
            if entry not in names:
                raise CheckError(f"{item['dest']} 里没有 {entry}（许可文件的位置变了？）")
            support[f"LICENSES/{name}"] = jar.read(entry)
    for item in LICENSES:
        support[f"LICENSES/{item['name']}"] = load_license(item, log, network)
    # 原生库：从 sqlite-jdbc 的 jar 里取，核字节数和 sha256（安装器在手机上做的是同一件事）。
    driver = cached(FILES[1]["path"]).read_bytes()
    native = zipfile.ZipFile(io.BytesIO(driver)).read(NATIVE["entry"])
    if len(native) != NATIVE["bytes"] or digest(native) != NATIVE["sha256"]:
        raise CheckError(f"sqlite-jdbc 里的 {NATIVE['entry']} 和清单对不上")
    installed += len(native)
    installed_files += 1

    sources = [
        "外置 SQLLine（engine/cli/sqlline-support/SOURCES.txt）——由 tools/build-sqlline-packages.py 生成。",
        "",
        "装到工具目录里的文件都是公开的 Maven 仓库里的官方产物，一个字节没改（版本、字节数、sha256 见 sqlline-packages.mjs）：",
        f"  SQLLine {SQLLINE_VERSION}（含全部依赖）  https://github.com/julianhyde/sqlline           BSD-3-Clause",
        "    · JLine 3.21.0（terminal / reader / builtins / console / style / terminal-jna / terminal-jansi）",
        "                                           https://github.com/jline/jline3              BSD-3-Clause",
        "    · jansi 2.4.0                           https://github.com/fusesource/jansi          Apache-2.0",
        "    · JNA 5.9.0                             https://github.com/java-native-access/jna    LGPL-2.1-or-later OR Apache-2.0（按 Apache-2.0 用）",
        f"  sqlite-jdbc {SQLITE_JDBC_VERSION}（SQLite 的 JDBC 驱动，内含 SQLite 3.55.0；com.xerial:sqlite-jdbc）",
        "                                           https://github.com/xerial/sqlite-jdbc       Apache-2.0（含 BSD-2-Clause 的 zentus 部分）",
        "    · lib/native/libsqlitejdbc.so 是从这个 jar 里取出来的 Linux aarch64 原生库（glibc 版）",
        f"  mysql-connector-j {MYSQL_CONNECTOR_J_VERSION}（MySQL 的 JDBC 驱动；com.mysql:mysql-connector-j，纯 Java）",
        "                                           https://github.com/mysql/mysql-connector-j    GPL-2.0 with Universal FOSS Exception 1.0",
        f"  postgresql {POSTGRESQL_JDBC_VERSION}（PostgreSQL 的 JDBC 驱动；org.postgresql:postgresql，纯 Java；jar 里带 4 个 OnGres 的 BSD-2-Clause 许可）",
        "                                           https://github.com/pgjdbc/pgjdbc             BSD-2-Clause",
        "",
        "许可全文都在 LICENSES/ 里：JNA、sqlite-jdbc 和 PostgreSQL 驱动（META-INF/LICENSE 与 META-INF/licenses/ 下的 OnGres 许可）的取自它们自己的 jar；",
        "SQLLine、JLine、MySQL 驱动的 jar 里没有，取自它们 GitHub 仓库（julianhyde/sqlline 的 main/LICENSE、main/NOTICE；jline/jline3 的",
        "jline-parent-3.21.0/LICENSE.txt；mysql/mysql-connector-j 的 8.4.0/LICENSE），字节数和 sha256 钉在生成器里；jansi 的 jar 里也没有，",
        "用 JNA jar 里那份 Apache-2.0 标准全文（同一个许可证，文字相同）。",
        "",
    ]
    support["SOURCES.txt"] = ("\n".join(sources)).encode("utf-8")
    for content in support.values():
        installed += len(content)
        installed_files += 1

    download = sum(item["bytes"] for item in FILES)
    lines = [
        "// 外置 SQLLine 的包清单（engine/cli/sqlline-packages.mjs）。1.7.4。",
        "//",
        "// 由 tools/build-sqlline-packages.py 生成，不要手改：换版本、换文件都在那个脚本里改，然后重新生成：",
        "//   python3 -I tools/build-sqlline-packages.py            生成（缓存里没有的文件从公开的 Maven 仓库下载）",
        "//   python3 -I tools/build-sqlline-packages.py --check    只核对、不联网",
        "//",
        f"// 装的是什么：SQLLine {SQLLINE_VERSION} 的「带全部依赖」单文件 jar（含 JLine 3.21.0、jansi 2.4.0、JNA 5.9.0），",
        f"// 加上三个纯 Java 的 JDBC 驱动：SQLite（sqlite-jdbc {SQLITE_JDBC_VERSION}）、MySQL（mysql-connector-j {MYSQL_CONNECTOR_J_VERSION}）、",
        f"// PostgreSQL（postgresql {POSTGRESQL_JDBC_VERSION}）。安装器的 files 格式：每个文件走各自的多个来源、",
        "// 逐个核字节数和 sha256，落到工具目录下的 dest。四个公开的 Maven 仓库（阿里云、华为云、腾讯云、Maven Central）",
        "// 2026-12-18（SQLLine、sqlite-jdbc）和 2026-12-19（MySQL、PostgreSQL 驱动）逐个核对过，每个文件的字节数和 sha256",
        "// 都一样；国内镜像排前面（快），Central 排最后。",
        "",
        f"export const SQLLINE_VERSION = {json.dumps(SQLLINE_VERSION)};",
        f"export const SQLITE_JDBC_VERSION = {json.dumps(SQLITE_JDBC_VERSION)};",
        f"export const MYSQL_CONNECTOR_J_VERSION = {json.dumps(MYSQL_CONNECTOR_J_VERSION)};",
        f"export const POSTGRESQL_JDBC_VERSION = {json.dumps(POSTGRESQL_JDBC_VERSION)};",
        "",
        "export const SQLLINE_PACKAGES = Object.freeze([",
    ]
    for item in FILES:
        urls = [base + item["path"] for _, base in MAVEN_BASES]
        lines.append("  {")
        lines.append(f"    file: {json.dumps(item['path'])},")
        lines.append("    urls: [")
        for url in urls:
            lines.append(f"      {json.dumps(url)},")
        lines.append("    ],")
        lines.append(f"    sha256: {json.dumps(item['sha256'])},")
        lines.append(f"    bytes: {item['bytes']},")
        lines.append(f"    dest: {json.dumps(item['dest'])},")
        lines.append("  },")
    lines += [
        "]);",
        "",
        "// sqlite-jdbc 的 Linux aarch64 原生库：安装时从这个 jar 里取出来放到 dest（安装器的 extract 字段），",
        "// 启动参数用 -Dorg.sqlite.lib.path=<工具目录>/lib/native 直接加载它（见文件头和 cli-sqlline 技能）。",
        "export const SQLLINE_NATIVE_EXTRACT = Object.freeze({",
        f"  jar: {json.dumps(NATIVE['jar'])},",
        f"  entry: {json.dumps(NATIVE['entry'])},",
        f"  dest: {json.dumps(NATIVE['dest'])},",
        f"  bytes: {NATIVE['bytes']},",
        f"  sha256: {json.dumps(NATIVE['sha256'])},",
        "});",
        "",
        "// 启动的类路径（相对工具目录，逐个列出、不用 *：shell 函数那条路拼参数时会展开通配符）。",
        f"export const SQLLINE_CLASSPATH = {json.dumps(':'.join(item['dest'] for item in FILES))};",
        "",
        f"export const SQLLINE_DOWNLOAD_BYTES = {download};",
        f"export const SQLLINE_INSTALLED_BYTES = {installed};",
        f"export const SQLLINE_INSTALLED_FILES = {installed_files};",
        "",
    ]
    return ("\n".join(lines)), support


def compare_support(support, problems):
    """ 附件目录里多出来的文件也算不对（生成器写什么、目录里就只有什么）。"""
    wanted = set(support)
    if SUPPORT.is_dir():
        for path in sorted(SUPPORT.rglob("*")):
            if path.is_dir():
                continue
            relative = path.relative_to(SUPPORT).as_posix()
            if relative not in wanted:
                problems.append(f"engine/cli/sqlline-support/{relative} 不该在这里（生成器不产它）")
    for relative, content in sorted(support.items()):
        target = SUPPORT / relative
        if not target.is_file():
            problems.append(f"engine/cli/sqlline-support/{relative} 不在")
        elif target.read_bytes() != content:
            problems.append(f"engine/cli/sqlline-support/{relative} 和生成器现在算出来的不一样")


def main():
    parser = argparse.ArgumentParser(description="外置 SQLLine 的包清单和附件（engine/cli/sqlline-packages.mjs + engine/cli/sqlline-support/）")
    parser.add_argument("--check", action="store_true", help="只核对、不联网：缓存里的文件和清单一致、生成物和现在重新算的一字不差")
    args = parser.parse_args()
    log = (lambda message: print(f"  {message}", file=sys.stderr)) if not args.check else (lambda message: None)
    try:
        text, support = render(FILES, log, network=not args.check)
        if args.check:
            problems = []
            if not OUT.is_file():
                problems.append(f"{OUT} 不在")
            elif OUT.read_text(encoding="utf-8") != text:
                problems.append(f"{OUT} 和生成器现在算出来的不一样（改了清单没重新生成？）")
            compare_support(support, problems)
            if problems:
                for line in problems:
                    print(f"  - {line}", file=sys.stderr)
                raise CheckError("engine/cli/sqlline-packages.mjs 或 engine/cli/sqlline-support/ 和生成器对不上")
            print(f"ok：缓存里的 {len(FILES)} 个文件和清单一致、原生库和许可全文都对得上；sqlline-packages.mjs 和附件目录（{len(support)} 个文件）一字不差")
            return
        OUT.write_text(text, encoding="utf-8")
        for relative, content in support.items():
            target = SUPPORT / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            if not target.is_file() or target.read_bytes() != content:
                target.write_bytes(content)
                log(f"写了 engine/cli/sqlline-support/{relative}")
        # 清掉以前生成、现在不再产的文件。
        for path in sorted(SUPPORT.rglob("*"), reverse=True):
            if path.is_file() and path.relative_to(SUPPORT).as_posix() not in support:
                path.unlink()
                log(f"删了 engine/cli/sqlline-support/{path.relative_to(SUPPORT).as_posix()}")
        for path in sorted(SUPPORT.rglob("*"), reverse=True):
            if path.is_dir() and not any(path.iterdir()):
                path.rmdir()
        print(f"已生成 engine/cli/sqlline-packages.mjs（{len(FILES)} 个文件，下载 {sum(item['bytes'] for item in FILES)} 字节）和 engine/cli/sqlline-support/（{len(support)} 个文件）")
    except CheckError as error:
        print(f"不对：{error}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
