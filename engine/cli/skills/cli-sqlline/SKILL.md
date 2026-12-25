---
name: cli-sqlline
description: "在手机上使用外置 SQLLine 1.12.0（JDBC 控制台，外置 JDK 的可选子项，借「JDK（外置）」的 java 运行，自带 SQLite / MySQL / PostgreSQL 驱动）：非交互执行 SQL、看表结构、换输出格式、跑 .sql 脚本、连 MySQL / PostgreSQL、和内置 python_run 的 sqlite3 分工；窄权限、退出码与失败回话。这份技能随 SQLLine（外置）出现，没装或关掉开关时不存在。"
when_to_use: "手机上已安装并开启「SQLLine（外置）」，且任务要看 SQLite 表结构、成批执行 SQL、要 csv / json 等输出格式、跑 .sql 脚本，或要连 MySQL / PostgreSQL 时使用（平时查一条 SQLite 仍先用内置 python_run）。"
---

# 外置 SQLLine 1.12.0（JDBC 控制台，借外置 JDK 运行）

你看到这份技能，说明用户已经在「设置 → CLI」里装了并打开了「SQLLine（外置）」（没装这个工具时不存在；**开关关掉时也不出现**；卸载工具后消失）。

- **装了什么**：SQLLine 1.12.0（JDBC 控制台，BSD-3-Clause；内含 JLine，BSD-3-Clause；jansi、JNA 等依赖）和三个纯 Java 的 JDBC 驱动：SQLite 的 sqlite-jdbc 3.55.0.0（Apache-2.0，内含 SQLite 3.55.0）、MySQL 的 mysql-connector-j 8.4.0（GPL-2.0 with FOSS License Exception）、PostgreSQL 的 postgresql 42.7.15（BSD-2-Clause）。它自己只有几个 jar，**借用外置 JDK（`jdk`）的 `bin/java` 运行**——清单里是 `runtime: jdk`、`requires: jdk`（外置 JDK 的可选子项）；必须先在「设置 → CLI」里装好并打开「JDK（外置）」；JDK 没装或被停用时，它装不了、也跑不了（`cli_run` 退出码 **126**，原因写在 stderr）。下载约 **19 MB**、装好约 **20 MB**。
- **设备建议**：**建议 12 GB 内存及以上的手机使用**（内存建议同 JDK——它离不开外置 JDK 的 JVM）。
- **控制权**：安装、卸载、开关和换档**全由用户在「设置 → CLI」里做**，你没有安装、卸载或改设置的工具。它**有两档**（默认「省着用」/「大活优先」），和内置 Python 的 `sqlite3` 重叠。外置工具清单共 17 个；SQLLine 版本钉死 1.12.0（不升版，新能力另立新工具）。
- **已经验证的**：下面「能做什么」里的 SQLite 命令和输出格式都在 Mac 上用同版本 Temurin（21.0.13.1）+ 同一套 jar + SQLite 驱动 3.55.0.0 实跑通过（非交互 `-e`、相对路径、中文路径 / 表名 / 数据、输出格式、元命令、只读、WAL / busy_timeout、和内置 Python 的 `sqlite3` 互相读写同一个库文件）。**在 pad 的 App 自己的进程里（经启动器和 glibc 加载器、窄权限护栏）也逐一实测过**（2026-12-18）：能启动（加载器 `libld231.so`、glibc 2.31、护栏与垫片都在）；sqlite-jdbc 的 Linux aarch64 原生库（glibc 版，最高只要 GLIBC_2.17）从 `lib/native` 直接加载成功；建库、中文表名 / 数据 / 带空格的中文路径、五种输出格式、元命令、FTS5、事务、只读、脚本、多条语句、`--help` 退出码 1、SQL 出错退出码 2、stderr 默认干净，全过；窄权限逐条验过（自己的家可写；工作区外的库、别的工具的家、JDK 的目录只读、logs 目录都拦下）；JDK 被停用 / 没装时退出码 126。
  **MySQL / PostgreSQL 只带了纯 Java 驱动 jar（类路径里能加载 `com.mysql.cj.jdbc.Driver` / `org.postgresql.Driver`），这一轮没有在真机上连过这两种数据库（pad 上没有数据库服务端），连通性未实测**；用户真的让连时，照第四节给参数，报错就如实回话，不要说已经验证过。

---

## 一、和内置 Python 的 sqlite3 的分工与两档

内置 `python_run` 的 `sqlite3` 是单条查询的首选；SQLLine 是「SQLite 的高阶替代」，不是换掉内置的 sqlite3。

| 场景 | 用什么 |
|---|---|
| 顺手查一条、改几行、CSV 导入、把查询结果直接拿去算 | 内置 `python_run`（标准库 `sqlite3`） |
| 看表结构（`!tables` / `!columns` / `!indexes` / `!primarykeys` 等）、成批 SQL、要 csv / json 等输出格式、跑 `.sql` 脚本 | 外置 SQLLine（用户装了并开着时） |
| 连 MySQL / PostgreSQL | 外置 SQLLine（用户装了并开着时）：`-d com.mysql.cj.jdbc.Driver` 或 `-d org.postgresql.Driver`，`-u` 给 JDBC 地址，`-n` / `-p` 给账号密码（见第三节）；也可以继续用内置 `python_run` + `zc_dep_ensure py-db` |
| 连 Redis 等其它数据库 | 内置 `python_run` + `zc_dep_ensure py-db` |

**两档的区别**

- **省着用（默认）**：平时查 SQLite 用内置 `python_run`；要看表结构、换输出格式、跑 `.sql` 脚本时才用 SQLLine。
- **大活优先**：成批 SQL、大库、反复查直接用 SQLLine。

**三条底线（两档都遵守）**

1. **用户点名听用户的**：用户明确要求用 SQLLine 时照办；如果开关在会话中途被关掉，按第十节如实告知去「设置 → CLI」打开开关，**不要自行绕过或擅自换路子**。
2. **内置 sqlite3 仍是单条查询的首选**：顺手查一条、改几行，内置 `python_run` 更快更省内存。
3. **CSV 导入仍靠 `python_run`**：SQLLine **没有 CSV 导入**（见第五节），要导入数据用内置 `python_run` 的 `sqlite3` 或自己拼 `INSERT`。

---

## 二、入口与用法（只能非交互）

模型只有 `cli_run`：**`name` 填 `sqlline`，`args` 就是 SQLLine 自己的参数**（主入口，没有别的入口、**不给 `program`**）。命令行直跑时 shell 函数名就是 `sqlline`；`zc_cli sqlline …` 等价。

**只能非交互**：`cli_run` 的标准输入不是终端，所以用 `-e "<SQL或元命令>"` 执行后退出（可以多次 `-e`），或 `-f <脚本>` 跑 `.sql` 文件；交互模式（提示符 `sqlline>`）用不了，不要不带 `-e` / `-f` 直接跑（交互模式等标准输入）。

```json
{ "name": "sqlline", "args": ["-d", "org.sqlite.JDBC", "-u", "jdbc:sqlite:data/app.db", "-e", "select count(*) from items;"], "timeoutMs": 60000 }
{ "name": "sqlline", "args": ["--outputformat=csv", "-d", "org.sqlite.JDBC", "-u", "jdbc:sqlite:data/app.db", "-e", "select * from items limit 20;"], "timeoutMs": 60000 }
{ "name": "sqlline", "args": ["-d", "org.sqlite.JDBC", "-u", "jdbc:sqlite:data/app.db", "-f", "查询.sql"], "timeoutMs": 120000 }
{ "name": "sqlline", "args": ["-d", "com.mysql.cj.jdbc.Driver", "-u", "jdbc:mysql://192.168.1.10:3306/app?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=UTC", "-n", "<用户>", "-p", "<密码>", "-e", "select count(*) from items;"], "timeoutMs": 60000 }
{ "name": "sqlline", "args": ["-d", "org.postgresql.Driver", "-u", "jdbc:postgresql://192.168.1.10:5432/app", "-n", "<用户>", "-p", "<密码>", "-e", "select count(*) from items;"], "timeoutMs": 60000 }
```

命令行里写出来是这样：

```bash
sqlline -d org.sqlite.JDBC -u "jdbc:sqlite:data/app.db" -e "select count(*) from items;"
zc_cli sqlline -d org.sqlite.JDBC -u "jdbc:sqlite:data/app.db" -e "!tables"
sqlline -d com.mysql.cj.jdbc.Driver -u "jdbc:mysql://192.168.1.10:3306/app?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=UTC" -n app -p '<密码>' -e "select 1;"
sqlline -d org.postgresql.Driver -u "jdbc:postgresql://192.168.1.10:5432/app" -n app -p '<密码>' -e "!tables"
```

**路径**：`cli_run` 已把工作目录设在当前工作区，但不经 shell、不展开 `$PWD`。数据库路径写**绝对路径**（工作区的绝对路径模型从 `ZCODE_PROJECT_DIR` 或先 `pwd` 知道），或者**相对当前工作区的相对路径**也行（Mac 上验过相对路径可以，上面的 `data/app.db` 就是；路径里的目录要先存在，SQLite 不会替你建目录）。工作区外的库打不开（见第七节）。

### 入口固定带的默认值（用户没给才补，用户给了以用户的为准）

启动入口已经替你把类路径、主类 `sqlline.SqlLine` 和下面这组默认值都拼好了，**你只给 SQLLine 自己的参数**：

- **JVM 参数**：`-Xmx256m`（堆上限 256m；要更大自己给 `-Xmx512m` 这类，入口见你给了就不补）、`-Djava.awt.headless=true` 等 JVM 通用参数、`-Dorg.sqlite.lib.path=<工具目录>/lib/native`（SQLite 驱动从固定目录直接加载 glibc 版原生库；不指定它会自己判断「这是安卓」去找 bionic 版的库而失败）、`-Dorg.jline.terminal.jna=false -Dorg.jline.terminal.jansi=false -Dorg.jline.terminal.exec=false -Dorg.jline.terminal.dumb=true`（关掉 JLine 的原生终端，走纯 Java 的哑终端；不关它会在 stderr 上报「建不了系统终端」，还会去加载用不了的 JNA / jansi 原生库）。
- **SQLLine 选项**：`--maxWidth=200`（哑终端下表格宽度是 0，不给这个表格会被截成空的）、`--connectInteractionMode=notAskCredentials`（不然它会去读标准输入当用户名密码）、`--isolation=TRANSACTION_SERIALIZABLE`（不然每次都警告 REPEATABLE_READ 不支持）、`--silent=true`（不然 stderr 上有「sqlline version」「N rows selected」这类杂音）。

**SQLLine 的选项先出现的生效**；`--maxWidth` 写成 `--maxWidth=120` 这种 `--选项=值` 的形式。要改默认值就自己写一个（入口见你给了就不补默认的）。

**`--silent` 的小坑**（SQLLine 1.12.0 自己的实现，pad / Mac 都实测过）：参数里只要出现 `--silent`（不管值是 `true` 还是 `false`）它就静音——`--silent=false` 也不会把版本横幅和「N rows selected」放出来。所以 stderr 默认是干净的，不用、也没法用 `--silent=false` 去打开杂音。

### 五条硬规矩

1. **只有 `sqlline` 一个入口，不给 `program`**：没有 `sqlline-jdbc` 之类的入口名；`zc_cli sqlline …` 只等价于 `sqlline …`。
2. **只能非交互**：用 `-e`（可多次）或 `-f <脚本>`；交互提示符 `sqlline>` 用不了。
3. **不要自己拼参数去跑 jar 或 JDK 的 `bin/java`**：入口补的 classpath、`-Dorg.sqlite.lib.path`、JLine 哑终端参数、`--silent=true` 等一个都没有，会报建不了系统终端 / SQLite 原生库加载失败 / 表格为空 / 要读用户名密码。
4. **写进独立 `.sh` 脚本 / 构建系统时函数就不在了**：用统一入口的短写法 `zc-tool run --program bin/java sqlline …` 就行（它借外置 JDK 的 `bin/java`；工具进程 `PATH` 实际是 `<App>/files/bin:/system/bin:/system/xbin`，但 PATH 可见不等于跨 bionic/glibc 或权限都能直接调，脚本仍写完整路径 `"$ZCODE_NATIVE_DIR/libzctool.so"`）。**入口会按规则补齐 JVM 参数、`-cp`、主类、默认参数和 `LC_ALL=C.UTF-8`**：

   ```bash
   "$ZCODE_NATIVE_DIR/libzctool.so" run --program bin/java sqlline \
     -d org.sqlite.JDBC -u "jdbc:sqlite:data/app.db" -e "select count(*) from items;"
   ```

   完整写法仍然可用（参数里已经带了主类 `sqlline.SqlLine` 时入口不会再补，也不会改环境；模板）：

   ```bash
   SQLLINE_DIR="$ZCODE_P26_APP_DIR/files/cli/sqlline"
   LC_ALL=C.UTF-8 "$ZCODE_NATIVE_DIR/libzctool.so" run --program bin/java sqlline \
     -Djava.io.tmpdir="$ZCODE_P26_APP_DIR/files/cli-home/sqlline/tmp" -Djava.awt.headless=true \
     -Dfile.encoding=UTF-8 -Dsun.jnu.encoding=UTF-8 -Dstdout.encoding=UTF-8 -Dstderr.encoding=UTF-8 \
     -Djdk.lang.Process.launchMechanism=fork -Xmx256m \
     -Dorg.jline.terminal.jna=false -Dorg.jline.terminal.jansi=false -Dorg.jline.terminal.exec=false -Dorg.jline.terminal.dumb=true \
     -Dorg.sqlite.lib.path="$SQLLINE_DIR/lib/native" \
     -cp "$SQLLINE_DIR/lib/sqlline-1.12.0-jar-with-dependencies.jar:$SQLLINE_DIR/lib/sqlite-jdbc-3.55.0.0.jar:$SQLLINE_DIR/lib/mysql-connector-j-8.4.0.jar:$SQLLINE_DIR/lib/postgresql-42.7.15.jar" \
     sqlline.SqlLine --maxWidth=200 --connectInteractionMode=notAskCredentials --isolation=TRANSACTION_SERIALIZABLE --silent=true \
     -d org.sqlite.JDBC -u "jdbc:sqlite:data/app.db" -e "select count(*) from items;"
   ```

   退出码 125 用法 / 126 拒绝 / 127 没装或缺东西，其余见第九节。平时用 `cli_run` 或命令行函数更方便（它们会自动补上面这些参数）。
5. **不要把大结果整段打印出来**：`cli_run` 的 stdout、stderr 各截断 **200 KB**，默认超时 **120 秒**、最长 **600 秒**；大结果用 `--outputformat=csv` 加 SQL 里的 `limit`，或用 `-f` 脚本分步跑、把中间结果落文件。

具体选项以 `sqlline --help` 为准（注意它退出码是 1，见第十节），不要凭记忆猜。

---

## 三、连接 SQLite / MySQL / PostgreSQL

三个驱动都在类路径里：SQLite（`sqlite-jdbc 3.55.0.0`）、MySQL（`mysql-connector-j 8.4.0`）、PostgreSQL（`postgresql 42.7.15`）。带上驱动类 **`-d`** 更明确（不带它 SQLLine 也会按地址自己找到驱动、照样能用；例子都带着）：

| 数据库 | `-d` 驱动类 | `-u` JDBC 地址（示例） |
|---|---|---|
| SQLite | `org.sqlite.JDBC` | `jdbc:sqlite:data/app.db` |
| MySQL | `com.mysql.cj.jdbc.Driver` | `jdbc:mysql://<主机>:3306/<库名>?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=UTC` |
| PostgreSQL | `org.postgresql.Driver` | `jdbc:postgresql://<主机>:5432/<库名>` |

**账号怎么给**：用 SQLLine 自己的选项 **`-n <用户名>`**、**`-p <密码>`**（MySQL / PostgreSQL 一般都要；没给账号密码时会连不上）。**账号和密码由用户提供**——用户没给就先问，不要猜、不要编；密码会出现在 `cli_run` 的参数里，回复用户时不要复述密码。

**SQLite**：地址用 **`-u "jdbc:sqlite:<路径>"`**。路径是工作区里的绝对路径，或相对当前工作区的相对路径；**路径里的目录要先存在**（SQLite 不会替你建目录，目录不在报 `SQLITE_CANTOPEN`）：

- 普通读写：`-u "jdbc:sqlite:data/app.db"`（路径是工作区里的绝对路径，或相对当前工作区）。
- 内存库：`-u "jdbc:sqlite::memory:"`。
- 只读：`-u "jdbc:sqlite:file:<绝对路径>?mode=ro"`（只读打开后写入报 `SQLITE_READONLY`）。
- 带参数：`-u "jdbc:sqlite:data/app.db?journal_mode=WAL&busy_timeout=5000"`。

它读写的就是内置 Python `sqlite3` 用的那种 `.db` / `.sqlite` 文件，两边互通（Mac 上验过：Python 建的库 SQLLine 能读，SQLLine 建的库 Python 能读）。默认日志模式是 `delete`、`busy_timeout` 3000 毫秒。

**MySQL**：地址 `jdbc:mysql://<主机>:<端口>/<库名>`，驱动类 `com.mysql.cj.jdbc.Driver`，账号密码用 `-n` / `-p`：

- 本机/局域网示例：`-d com.mysql.cj.jdbc.Driver -u "jdbc:mysql://192.168.1.10:3306/app?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=UTC" -n app -p '<密码>'`
- 常见参数：`useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=UTC` 用于非 SSL 连接的 MySQL 8 默认认证（`caching_sha2_password`）和时区；要加密连接改成 `sslMode=REQUIRED` 之类。参数名写在地址的查询串里。
- 手机没有本机 MySQL，只能连网络可达的远端 / 局域网服务；连不上时先查主机、端口、库名、账号和网络（见第十节）。

**PostgreSQL**：地址 `jdbc:postgresql://<主机>:<端口>/<库名>`，驱动类 `org.postgresql.Driver`，账号密码用 `-n` / `-p`：

- 示例：`-d org.postgresql.Driver -u "jdbc:postgresql://192.168.1.10:5432/app" -n app -p '<密码>'`
- 要 SSL 可在地址后加 `?sslmode=require`；库名不写时默认连与用户名同名的库，最好写清库名。
- 同样只能连网络可达的远端 / 局域网服务；连不上时先查主机、端口、库名、账号和网络（见第十节）。

---

## 四、能做什么（SQLite 部分在 Mac / pad 上实跑通过；MySQL / PostgreSQL 见下面的示例）

> MySQL / PostgreSQL 只带了纯 Java 驱动 jar，**没有在真机上连过**（pad 上没有这两种数据库）；下面两段命令是参数写法，不是实测记录。

```bash
# 建表 / 增删改查 / 事务（begin; … commit; / rollback; 都行；每条语句一个 -e）
sqlline -d org.sqlite.JDBC -u "jdbc:sqlite:data/app.db" \
  -e "create table if not exists items(id integer primary key, name text, price real);" \
  -e "insert into items(name, price) values ('苹果', 3.5), ('梨', 2.0);" \
  -e "begin;" -e "delete from items where price < 3;" -e "rollback;" \
  -e "select count(*) from items;"

# 看表结构：元命令和 SQL 一样写在 -e 里（!tables 会把 sqlite_schema 列成 SYSTEM TABLE）
sqlline -d org.sqlite.JDBC -u "jdbc:sqlite:data/app.db" -e "!tables" -e "!columns items"

# 换输出格式
sqlline --outputformat=json -d org.sqlite.JDBC -u "jdbc:sqlite:data/app.db" -e "select id, name from items limit 5;"

# 跑 .sql 脚本；脚本里可以写 !outputformat csv，对后面的查询生效
sqlline -d org.sqlite.JDBC -u "jdbc:sqlite:data/app.db" -f 查询.sql

# 只读打开 / 内存库 / 看版本
sqlline -d org.sqlite.JDBC -u "jdbc:sqlite:file:/…/工作区/data/app.db?mode=ro" -e "select count(*) from items;"
sqlline -d org.sqlite.JDBC -u "jdbc:sqlite::memory:" -e "select sqlite_version();"

# 连 MySQL / PostgreSQL（地址、账号、密码都按用户的给；下面的 <…> 是占位符）
sqlline -d com.mysql.cj.jdbc.Driver \
  -u "jdbc:mysql://<主机>:3306/<库名>?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=UTC" \
  -n '<用户>' -p '<密码>' -e "select count(*) from items;" --outputformat=csv
sqlline -d org.postgresql.Driver \
  -u "jdbc:postgresql://<主机>:5432/<库名>" \
  -n '<用户>' -p '<密码>' -e "!tables"
```

- **中文没问题**：中文表名、列名、数据（含 emoji）、带空格的中文路径都验过。
- **输出格式**：`--outputformat=table|csv|tsv|json|vertical|xmlattrs|xmlelements|ansiconsole`（写成 `--outputformat=csv` 这种形式）。
  - `csv` 默认单引号包裹、逗号分隔；`tsv` 双引号包裹、tab 分隔。
  - `json` 是 `{"resultset":[{…},…]}`，数字和 null 不加引号。
  - `table` 宽度受 `--maxWidth` 限制，列多了会被截（要完整数据用 csv / json）。
- **元命令**（和 SQL 一样写在 `-e` 里）：`!tables`、`!columns <表>`、`!indexes <表>`、`!primarykeys <表>`、`!exportedkeys <表>`、`!importedkeys <表>`、`!schemas`、`!dbinfo`、`!typeinfo`；`!outputformat csv` 对同一个 `-e` 序列里后面的查询生效。
- **SQLite 本身**：`select sqlite_version();` → `3.55.0`；FTS5 可用（**中文全文检索要 `tokenize='trigram'`，检索词至少 3 个字**：默认分词把连续的中文当成一个词，`match '安卓'` 查不到）；JSON 函数、RTREE、数学函数、列元数据都编进去了（`pragma compile_options;` 可看）。

---

## 五、做不到和限制（如实说）

- **没有 CSV 导入**：`!import` **不是**导入命令（它会前缀匹配到 `!importedkeys`）——要导入数据用内置 `python_run`（`sqlite3` 模块）或自己拼 `INSERT`。
- **MySQL / PostgreSQL 只用 JDBC 直连**：带的是纯 Java 驱动 jar，能连网络可达的库（要用 `-d` 指名驱动、`-u` 给地址、`-n` / `-p` 给账号密码）；手机上没有数据库服务端，账号密码要用户提供；这两个驱动的连通性本轮没在真机上验过（pad 上没有对应数据库），连不上时把 stderr 原文告诉用户，不要猜。Redis 等其它数据库仍走内置 `python_run` 的 `py-db`。
- **`--version` 不存在**：版本在 stderr 的横幅里，默认被 `--silent=true` 压掉了；不要用 `--version` 查版本。
- **`--help` 的退出码是 1**：不是出错，是它自己的行为。**`--terminal` 这个选项在 1.12.0 里不存在**，不要写。
- **不能交互**：交互提示符 `sqlline>` 用不了。
- **大结果会被截断 / 超时**：`cli_run` 最长 **600 秒**、stdout 和 stderr 各截断 **200 KB**。大结果用 `--outputformat=csv` 加 SQL 里的 `limit`，或用 `-f` 脚本分步跑。

---

## 六、内存与耗时

- **设备建议**：**建议 12 GB 内存及以上的手机使用**（同 JDK）。
- **启动前会过 45% 后台内存预算检查**：清单里预留 **256 MB**，不够直接拒（退出码 **126**，stderr 里有「内存不够，不启动」的人话提示）；**经 `cli_run` 跑还有运行期看门狗 1 GB**（超了退出码 **125**）。这两个数是按 pad 上的实测峰值定的（2026-12-18）：启动 + 小查询约 63–64 MB，5 万行聚合 64 MB，5 万行 csv 大结果集 **117.8 MB**；预留 256 MB 是常见峰值的三四倍，看门狗 1 GB 兜住堆上限 256m 之外的开销。
- **一次只跑一个大活**：SQLLine 的大查询 / 大批量 SQL，不要和内置 `python_run` / `:media` 的重活、外置 `ffmpeg` 软编、外置 Rust / JDK / Dart / C# 的大编译、外置 Python / R / Octave 的大计算、外置 ImageMagick 的批量大图处理同时跑——它们共用 45% 的后台内存预算，撞上了是被拒启（126）或被看门狗停掉（125）。
- **算得快不快**：启动 JVM 本身要一点时间——pad 上实测每次 0.50–1.10 秒（第一次 1.05 秒，后面 0.5–1.0 秒），小查询秒级；大活分步、调大 `timeoutMs`（上限 600 秒）。

---

## 七、窄权限与下载文件夹

- 外置 SQLLine 自己只能读写：**当前工作区**、**工具自己的家（`files/cli-home/sqlline`，模型连读都不许）**；只能只读：自己的程序目录、**外置 JDK 的目录**（它借 JDK 的 `bin/java` 运行，对 JDK 的目录只读、不写）、glibc 运行库（2.31）、CA 证书目录（`cli-certs`）、系统只读目录（`/system`、`/proc` 等）。它**没有专属依赖子目录**。即使「文件访问范围」开了「整个存储」，外置工具依然走窄规则。
- **下载文件夹、别的项目、App 配置和凭据、引擎目录、别的工具的家都碰不到**；**工作区外的数据库文件打不开**（会报打开失败），要先把库文件拿进工作区。
- **需要用下载文件夹里的库文件，或交付产物时**：读输入先由你用正常文件操作拷进当前工作区；交付时把 CSV/JSON 等最终成品留在当前工作区，用 `present_file` 出卡（用户可点「存到下载文件夹」）；只有用户明确要求存进下载文件夹时，再由你单独搬运。
- **家目录的写入**：`-e` 模式下它不往家里写东西；`-f` 脚本或管道模式会写 `~/.sqlline/history`（在工具自己的家里）。

---

## 八、`cc`、内置命令与转递

- **`cc sqlline` 用不上**：SQLLine 没有专属 C 头（只按通用 C 库带 glibc 头），JVM / JDBC 控制台不加载 `.so`；真要写 JNI 库用 `cli-jdk` 的 `cc jdk`（`jdk-javac -h` → `cc jdk` → `System.load`）。`cc` 也不能当工具内部编译器（窄权限读不到工具链）。
- **`builtin` 十个里** `make`、`git`、`node`、`jq`、`rg`、`tree`、`patch`、`zip`、`xz`、`7zz` 和 SQLLine 自身无直接关系（SQLLine 是纯 JDBC 控制台，不调外部命令）；包装脚本若要调它们，工具子进程里显式写 `"$ZCODE_NATIVE_DIR/libzctool.so" builtin <命令> …`（内置子进程跑整机护栏，白名单不是隔离）。
- **其余走模型转递**：第二批（`bash`、`go`、`gofmt`、`java` 系、`cc` / `tcc` / `ar` / `ranlib` / `zc-run`）和只有 shell 函数的（`zc`、`aapt2`、`d8`、`apksigner`、`gradle`、`kotlinc`、`pnpm`、`sqlite3`、`go-run`、`go-test`、`cmake`、`ctest`、`ninja`）不要直接调名字（会失败），也不要用 `builtin`（不提供）；`sqlite3` 命令行在工具里调不到，SQLite 请用 SQLLine 本身或内置 `python_run`。输入 / 中间产物 / 输出放工作区（建议 `.zcode/artifacts/`）；`$TMPDIR` 是 App 缓存、外置工具没权限，不能用于交接。工具内部自己调的（如 JDBC 驱动内部要起子进程）会失败，如实说「改成模型分步做」。
- **`serve` 不含 SQLLine**：`cli_serve` 只支持 `php` / `python`；SQLLine 只能非交互一次性执行（`-e` / `-f`）。

---

## 九、退出码

| 码 | 含义 |
|---|---|
| 0 | 成功（查询结果在 **stdout**） |
| 1 | 用法错（`--help` 的退出码也是 1） |
| 2 | SQL 出错、连不上库、驱动不对（错误原文在 stderr，形如 `Error: [SQLITE_ERROR] … no such table: xxx`，后面带一段 Java 栈） |
| 126 | 启动前被拒：JDK 没装 / 被停用 / SQLLine 自己被停用 / 内存预算不够 |
| 127 | SQLLine 没装或程序文件不在 |
| 124 / 125 | 超时 / 超出内存看门狗上限（只有 `cli_run` 这条道会报；命令行直跑没有看门狗） |
| 其它 | 程序自己的退出码，原样透传 |

---

## 十、遇到失败怎么回话

| 现象 / 报错 | 原因 | 怎么回话与处理 |
|---|---|---|
| 退出码 126，stderr 说 JDK（外置）没装 / 已停用 | SQLLine 借外置 JDK 的 `bin/java` 运行，必须先有并打开 JDK | 如实告知：请用户先到「设置 → CLI」里装好并打开「JDK（外置）」，SQLLine 是它底下的可选子项；**不要换路子绕过** |
| 退出码 126（提示已停用） | 用户把「SQLLine（外置）」自己的开关关了 | 如实告知当前不可用，请用户到「设置 → CLI」打开开关；**不要换路子绕过** |
| 退出码 126，stderr 有「内存不够，不启动」 | 45% 内存预算不够 | 把报错原文告诉用户；说明建议 12 GB 内存及以上的手机使用；等其他重任务结束再试 |
| 退出码 127 | 没装或程序文件不在 | 告知去「设置 → CLI」里看：先装好并打开「JDK（外置）」，它底下的子项里再装 SQLLine（下载约 19 MB、装好约 20 MB）；程序文件不在就请用户删掉重装；你没有安装工具 |
| 退出码 2，stderr 有 `Error: [SQLITE_ERROR]` / `no such table` / `no such column` | SQL 写错或表名、列名不对 | 先用 `-e "!tables"` / `-e "!columns <表>"` 核对名字；把 stderr 里的错误原文告诉用户，改 SQL 重试 |
| 退出码 2，stderr 有 `SQLITE_READONLY` | 用只读地址（`?mode=ro`）打开了库，却执行了写操作 | 确认用户是不是要改；要改就换不带 `mode=ro` 的地址（并且库在工作区里）；不要绕过只读 |
| 退出码 2，stderr 有 MySQL / PostgreSQL 的连接错误（如 `CommunicationsException`、`PSQLException`、`Connection refused`、`Access denied`、`password authentication failed`、`UnknownHostException`） | 连不上 MySQL / PostgreSQL：主机 / 端口 / 库名不对、网络不通、账号密码不对，或者用户还没给账号密码 | 先核对 `-u` 地址、`-n` / `-p` 是否和用户给的一致（密码不要写到回复里）；检查手机能不能访问那台主机；把 stderr 原文（脱敏后）告诉用户；**这两个驱动本轮没有真机实测**，不要谎称验证过 |
| 退出码 2，库文件打不开（`SQLITE_CANTOPEN`） | 路径写错、路径里的目录不存在，或者库在工作区之外（窄权限打不开） | 核对路径（绝对路径或相对当前工作区），目录不在先建目录；在工作区外的话先把库拷进工作区，不要绕过护栏 |
| 退出码 1，stderr 里有用法 / 选项报错 | 参数写错，或者写了 `--version` / `--terminal` | 这些选项不存在（见第五节）；对照第二节和 `sqlline --help`（它退出码本来就是 1）改参数 |
| 写 `!import` 想导入 CSV，结果没导入 | `!import` 会前缀匹配到 `!importedkeys`，SQLLine 没有 CSV 导入 | 如实说明没有 CSV 导入；改用内置 `python_run` 的 `sqlite3` 模块或拼 `INSERT` |
| 输出里表格是空的 / 列被截掉 | 自己覆盖了 `--maxWidth` 或没走入口补的默认值 | 用 `--maxWidth=120` 这类写法调宽度，或改用 `--outputformat=csv` / `json`；确认走的是 `sqlline` 入口 |
| 返回里带「超时」/ 超过 600 秒，或输出被截断 | 大查询、大结果 | 调大 `timeoutMs`（上限 600000）；用 `--outputformat=csv` 加 SQL 的 `limit`，或用 `-f` 脚本分步跑 |
| `Permission denied` / `No such file or directory`（碰了 `Download`、其他项目、工具的家或受保护目录） | 被外置工具的窄护栏拦下 | 绝不绕过；涉及下载文件夹的输入 / 产物按第七节先由你在工作区与下载文件夹之间搬运；涉及受保护目录或工具家目录照实告知不允许访问 |
