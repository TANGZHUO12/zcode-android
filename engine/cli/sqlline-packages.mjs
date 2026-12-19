// 外置 SQLLine 的包清单（engine/cli/sqlline-packages.mjs）。1.7.4。
//
// 由 tools/build-sqlline-packages.py 生成，不要手改：换版本、换文件都在那个脚本里改，然后重新生成：
//   python3 -I tools/build-sqlline-packages.py            生成（缓存里没有的文件从公开的 Maven 仓库下载）
//   python3 -I tools/build-sqlline-packages.py --check    只核对、不联网
//
// 装的是什么：SQLLine 1.12.0 的「带全部依赖」单文件 jar（含 JLine 3.21.0、jansi 2.4.0、JNA 5.9.0），
// 加上三个纯 Java 的 JDBC 驱动：SQLite（sqlite-jdbc 3.55.0.0）、MySQL（mysql-connector-j 8.4.0）、
// PostgreSQL（postgresql 42.7.15）。安装器的 files 格式：每个文件走各自的多个来源、
// 逐个核字节数和 sha256，落到工具目录下的 dest。四个公开的 Maven 仓库（阿里云、华为云、腾讯云、Maven Central）
// 2026-12-18（SQLLine、sqlite-jdbc）和 2026-12-19（MySQL、PostgreSQL 驱动）逐个核对过，每个文件的字节数和 sha256
// 都一样；国内镜像排前面（快），Central 排最后。

export const SQLLINE_VERSION = "1.12.0";
export const SQLITE_JDBC_VERSION = "3.55.0.0";
export const MYSQL_CONNECTOR_J_VERSION = "8.4.0";
export const POSTGRESQL_JDBC_VERSION = "42.7.15";

export const SQLLINE_PACKAGES = Object.freeze([
  {
    file: "sqlline/sqlline/1.12.0/sqlline-1.12.0-jar-with-dependencies.jar",
    urls: [
      "https://maven.aliyun.com/repository/central/sqlline/sqlline/1.12.0/sqlline-1.12.0-jar-with-dependencies.jar",
      "https://repo.huaweicloud.com/repository/maven/sqlline/sqlline/1.12.0/sqlline-1.12.0-jar-with-dependencies.jar",
      "https://mirrors.cloud.tencent.com/nexus/repository/maven-public/sqlline/sqlline/1.12.0/sqlline-1.12.0-jar-with-dependencies.jar",
      "https://repo1.maven.org/maven2/sqlline/sqlline/1.12.0/sqlline-1.12.0-jar-with-dependencies.jar",
    ],
    sha256: "95106610c9e859e5ba0719139878f143107c5c2ef32dd613edebe6ca20c09077",
    bytes: 3127944,
    dest: "lib/sqlline-1.12.0-jar-with-dependencies.jar",
  },
  {
    file: "org/xerial/sqlite-jdbc/3.55.0.0/sqlite-jdbc-3.55.0.0.jar",
    urls: [
      "https://maven.aliyun.com/repository/central/org/xerial/sqlite-jdbc/3.55.0.0/sqlite-jdbc-3.55.0.0.jar",
      "https://repo.huaweicloud.com/repository/maven/org/xerial/sqlite-jdbc/3.55.0.0/sqlite-jdbc-3.55.0.0.jar",
      "https://mirrors.cloud.tencent.com/nexus/repository/maven-public/org/xerial/sqlite-jdbc/3.55.0.0/sqlite-jdbc-3.55.0.0.jar",
      "https://repo1.maven.org/maven2/org/xerial/sqlite-jdbc/3.55.0.0/sqlite-jdbc-3.55.0.0.jar",
    ],
    sha256: "e3c658125a6faf6399baa84bb4418c739f4eab8266be9648c0c1a0df97ec2c0f",
    bytes: 12391510,
    dest: "lib/sqlite-jdbc-3.55.0.0.jar",
  },
  {
    file: "com/mysql/mysql-connector-j/8.4.0/mysql-connector-j-8.4.0.jar",
    urls: [
      "https://maven.aliyun.com/repository/central/com/mysql/mysql-connector-j/8.4.0/mysql-connector-j-8.4.0.jar",
      "https://repo.huaweicloud.com/repository/maven/com/mysql/mysql-connector-j/8.4.0/mysql-connector-j-8.4.0.jar",
      "https://mirrors.cloud.tencent.com/nexus/repository/maven-public/com/mysql/mysql-connector-j/8.4.0/mysql-connector-j-8.4.0.jar",
      "https://repo1.maven.org/maven2/com/mysql/mysql-connector-j/8.4.0/mysql-connector-j-8.4.0.jar",
    ],
    sha256: "d77962877d010777cff997015da90ee689f0f4bb76848340e1488f2b83332af5",
    bytes: 2533399,
    dest: "lib/mysql-connector-j-8.4.0.jar",
  },
  {
    file: "org/postgresql/postgresql/42.7.15/postgresql-42.7.15.jar",
    urls: [
      "https://maven.aliyun.com/repository/central/org/postgresql/postgresql/42.7.15/postgresql-42.7.15.jar",
      "https://repo.huaweicloud.com/repository/maven/org/postgresql/postgresql/42.7.15/postgresql-42.7.15.jar",
      "https://mirrors.cloud.tencent.com/nexus/repository/maven-public/org/postgresql/postgresql/42.7.15/postgresql-42.7.15.jar",
      "https://repo1.maven.org/maven2/org/postgresql/postgresql/42.7.15/postgresql-42.7.15.jar",
    ],
    sha256: "9776fca62dfc84f312d5c1aff9791f6f3cf56d518a8eca4a3a8dca7a95ef8881",
    bytes: 1223422,
    dest: "lib/postgresql-42.7.15.jar",
  },
]);

// sqlite-jdbc 的 Linux aarch64 原生库：安装时从这个 jar 里取出来放到 dest（安装器的 extract 字段），
// 启动参数用 -Dorg.sqlite.lib.path=<工具目录>/lib/native 直接加载它（见文件头和 cli-sqlline 技能）。
export const SQLLINE_NATIVE_EXTRACT = Object.freeze({
  jar: "lib/sqlite-jdbc-3.55.0.0.jar",
  entry: "org/sqlite/native/Linux/aarch64/libsqlitejdbc.so",
  dest: "lib/native/libsqlitejdbc.so",
  bytes: 1150224,
  sha256: "6b0c1e400353e0c917e2014523b1f1976fcd88cd2b75da91b353710f2588378d",
});

// 启动的类路径（相对工具目录，逐个列出、不用 *：shell 函数那条路拼参数时会展开通配符）。
export const SQLLINE_CLASSPATH = "lib/sqlline-1.12.0-jar-with-dependencies.jar:lib/sqlite-jdbc-3.55.0.0.jar:lib/mysql-connector-j-8.4.0.jar:lib/postgresql-42.7.15.jar";

export const SQLLINE_DOWNLOAD_BYTES = 19276275;
export const SQLLINE_INSTALLED_BYTES = 20569863;
export const SQLLINE_INSTALLED_FILES = 21;
