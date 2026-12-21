---
name: yq
description: 用内置 yq（官方 v4.55.1，Android/arm64）查询、转换和受控修改 YAML / JSON / XML / TOML / CSV / Properties；讲清固定安全限制、文件路径门禁、与 jq / PyYAML / Node / read_document 的分工和工作区交接。内置命令，不是外置 CLI，不在 zc-tool builtin。
---

# YQ（内置命令）

`yq` 是随 App 安装包带的内置命令（官方 `mikefarah/yq` v4.55.1 源码按 Android/arm64 重建，放在
`files/bin/yq`，真身是安装库里受限入口版本 `libyq.so`）。**它不是外置 CLI 工具**：不在「设置 → CLI」里，
不占外置工具名额，也没有 `cli-yq` 随行技能；**不在 `zc-tool builtin` 白名单里**（`zc-tool builtin yq` 会返回 126）。
模型命令里直接写 `yq`，脚本里也直接写 `yq`（它是真程序，不是 shell 函数）。

它适合查 YAML / JSON / XML / TOML / CSV / Properties 等结构化数据、做格式互转、多文档处理和在当前项目里受控改写
YAML 配置（例如 CI、Compose 这类文本）。它的表达式像 jq 但不是完整 jq，不要假定 jq 语法都能用。

所有 Go 依赖已在 Mac 构建时编进 `libyq.so`，手机上没有运行期下载、工具家缓存或全局 Go 依赖。若以后增加运行期组件或缓存，
也必须归入当前项目的「项目管理 → 项目依赖」，不能因为 YQ 是内置命令就放到其它目录。

## 常用写法

    yq --version
    yq '.name' 配置.yaml
    yq '.services.web.image' compose.yaml
    yq -p=json -o=yaml '.service' 数据.json > 配置.yaml
    yq -p=yaml -o=json --no-colors '.' 配置.yaml
    yq -i '.replicas = 3' deploy.yaml
    yq -p=json -o=json --no-colors '.items[] | select(.enabled)' data.json
    cat 数据.json | yq -p=json -o=json --no-colors '.'

默认命令是 `eval`（多文档逐个处理）；只有确实要跨文件、把多份文档一起合并且能承受整份载入内存时，才用
`eval-all` / `ea`。大文件或多文档不要默认走 `eval-all`。

## 固定的安全限制（不要尝试绕过）

调用 `yq` 时，包装入口**每次固定加上**：

    --security-disable-env-ops=true
    --security-disable-file-ops=true

所以表达式里的 `env` / `strenv` 读不到环境变量，`load` / `loadstr` 也不能额外读取没有明确作为输入文件交给它的文件。
这两项由 App 固定管理，**用户和模型不能传任何 `--security-*` 参数**：无论是分离写法还是 `=...` 写法，
也不管想设 `true` 还是 `false`，都会被入口以 `[YQ 安全限制] … 由 App 固定管理，不能由调用方修改` 拒绝（退出码 1）。
具体禁止：

- 不得打开 system 操作（`--security-enable-system-operator`），表达式里不要用 `system` 执行外部命令；
- 不得放宽写路径（`--security-allow-write-any-path`）；
- 不得使用 unsafe shell 输出（`--security-force-never-escape-shell-output` 之类），也不要设计“把 `-o=shell` 结果
  `source` / `eval` 执行”的用法；
- **Lua / shell / sh 输入输出已经在编译时移除**（构建使用 `yq_nolua,yq_noshell,yq_nosh`），`-o=shell`、`-o=sh`、
  `-p=lua` / `-o=lua` 都不可用，不要尝试；
- 第一版**不支持** `--from-file`、`--split-exp-file`、`--front-matter`（含短参数 `-f...`），也不支持 .yq 表达式文件；
  写了会直接被拒绝（`第一版不支持 …`），请把表达式直接写在命令行参数里；
- 不要试图用 `--` 把安全开关当位置参数夹带进去；`--` 之后按 YQ 位置参数语义处理，不会重新打开安全开关。

### 文件路径门禁

- **普通输入文件和 `-i` 目标**：必须在当前项目目录（`…/files/home/.zcode/workspace/<项目>/…`）或
  `/storage/emulated/0/Download` 的当前工作目录范围内；当前 cwd 本身不能是工作区总根、引擎目录、秘密目录或其它系统目录。
  文件必须是**该 cwd 内的普通非符号链接文件**，解析后的 **canonical path 不得越界**（不得越出 cwd）；符号链接文件、目录、设备等
  会被拒绝，目录符号链接也会按 canonical path 判断越界。不存在的绝对路径同样拒绝；以 `.yq` 结尾的输入文件也会被拒绝。
- `-i` 仍由 YQ 通过同目录临时文件 + rename 修改目标；目标同样先过上面的文件检查。写之前想清楚，改完用 `git diff`、
  重新读取或其它方式核对；错误输入不要拿原文件试。
- `split-exp` 只能在当前目录内按表达式生成文件（官方 `IsLocal` 限制），当前 cwd 也必须通过上面的范围检查；
  不要用 `..`、绝对路径或符号链接试图写到目录外。
- stdin / 管道 / stdout（例如 `cat a.json | yq …`、重定向到当前项目里的文件）可用；重定向的写入仍受 App 文件护栏约束，
  产物放当前工作区（需要中间产物时放 `.zcode/artifacts/`），不要写 `Download`，除非用户明确要求。
- `ZCODE_YQ_TEST_ROOT` 只在非 Android 的宿主自测构建里存在，在 Android 上无效；手机上不要依赖它。

看到 `[YQ 安全限制]` 的报错时，如实向用户说明限制，不要换写法硬绕。

## 机器调用约定

- **显式写输入、输出格式**：用 `-p=...` 和 `-o=...`（如 `-p=json -o=json`、`-p=yaml -o=json`、`-p=xml -o=json`），
  不要依赖扩展名自动推断；stdin 和未知扩展名默认按 YAML 解析。
- **JSON 给机器读时关闭颜色**：加 `--no-colors`（或 `-M`）；不要把颜色控制符带进 JSON / 文件。
- **不要随意加 `-e`**：`-e` 会在结果为空、`null` 或 `false` 时返回非 0；普通查询 / 转换不要加，只有在确实要把
  “无匹配”当失败时才用。
- `--unwrapScalar=true`（`-r`）会把 JSON 标量输出成裸文本，机器读取 JSON 时不要开；需要裸文本时单独确认。
- stdout 放数据，stderr 放错误和 verbose 日志；成功和 `--help` / `--version` 返回 0，普通执行错误返回 1。
- 它不提供网络能力（没有 HTTP 库）；下载和联网交给 Node 的 `fetch` 或已有外置工具。

## 与其它工具的分工

- **纯 JSON 查询 / 管道**：优先用内置 `jq`；YQ 的表达式不是完整 jq 实现。
- **简单 YAML 读取，或已经在 Python 数据处理流程里**：用内置 `python_run` + PyYAML。
- **Node 项目里要复用 JS 库或 AST**：用项目里的 Node 和项目级 `yaml` / `js-yaml`（需要时按 npm-packages 技能装纯 JS 包）。
- **只把 YAML 当文本读、只看内容不处理结构**：用 `read_document`（或直接读文本）。
- **命令行管道、原地编辑、多文档、多格式互转、复杂表达式**：用内置 `yq`。
- **文档 / Office**：YQ 不直接改 Office 内部文件；先把内容转成工作区里的 JSON / CSV，再交给 `python_run` 或文档工具读写、自检。
- **Git**：在工作区改 YAML 后，用内置 `git diff` / `git status` 查看改动；推送前先征得用户同意。

### 工作区交接（含外置 CLI）

YQ 是内置命令，但外置工具**不能**直接调用它，也没有 `zc-tool builtin yq` 这条通道。外置工具和内置 YQ 协作一律走模型转递：

1. 外置工具读取 / 生成**当前工作区**里的文件（不要在工具自己的家或 `$TMPDIR` 里交接；`$TMPDIR` 是 App 缓存，外置工具没权限）；
2. 模型在自己的命令里对工作区文件运行受限的 `yq`（显式 `-p` / `-o`）；
3. 结果仍写回当前工作区（建议 `.zcode/artifacts/`）；
4. 模型再把工作区里的路径交给外置工具读取。

例如：`jq` 产出的 JSON 文件放在工作区 → 模型运行 `yq -p=json -o=yaml` 转成 YAML → 模型再交给 Git 或外置工具。
不要为了让外置工具“直接调 yq”去要求改 `builtin` 名单、放宽权限或换用 `Download` 当默认交接位置。
