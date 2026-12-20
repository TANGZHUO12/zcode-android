# OCR 载荷说明（engine/cli/ocr-support/PAYLOAD.md）

本文件由 `tools/build-ocr-packages.py` 生成，随 `ocr-support` 安装到工具目录 `files/cli/ocr/`。

- 载荷版本：`ocr-5.0.0a18-v3.10.0-1`
- 依赖子目录（清单 `depsSubdir`）：`ocr-site`
- 首次解压目标：`$ZCODE_CLI_DEPS/site-packages`（即 `~/.zcode/projects/<工作区哈希前16位>/ocr-site/site-packages`）
- 模型落点：`site-packages/rapidocr/models/ppocrv6_small/`
- 下载 / 载荷：96993731 字节（14 个 wheel + 4 个模型）
- 项目依赖解压：175173704 字节 / 1717 个文件（不含工具目录里的载荷与许可）

## 目录

```
files/cli/ocr/
  bin/ocr_main.py             入口脚本（纯标准库引导）
  payload.json                载荷清单（版本 / 文件 / bytes / sha256 / 排除前缀 / 上限 / 完整性引用）
  integrity.json              完整性清单（解压后全部文件路径+尺寸；关键文件抽样 sha256）
  payload/wheels/*.whl        只读安装载荷（原字节）
  payload/models/*.onnx/*.txt 只读模型载荷
  PAYLOAD.md                  本文件
  SOURCES.txt                 来源与许可说明
  LICENSES/                   许可全文
```

## 首次运行与换项目

1. 启动器把项目依赖目录设成 `ZCODE_CLI_DEPS`（`.../ocr-site`），窄权限把它放进可写范围。
2. `ocr_main.py` 检查 `$ZCODE_CLI_DEPS/.ocr-ready.json`、`site-packages`、完整性清单（全部文件路径+尺寸、关键文件抽样 sha256）和 4 个模型 sha256；都匹配就跳过解压。
3. 否则在 `$ZCODE_CLI_DEPS` 下建临时目录，逐个校验 `payload/wheels/*.whl` 的 bytes/sha256 后用标准库
   `zipfile` 安全解压（拒绝绝对路径、`..`、软链、非普通文件、超条目数/超字节），再把 `payload/models/*`
   复制到 `rapidocr/models/ppocrv6_small/`，校验每个模型 sha256。
4. 全部通过后把旧 `site-packages` 改名为备份、临时目录 rename 成 `site-packages`（原子切换）、写版本标记，最后删备份；
   任一步失败清理临时目录并恢复旧目录；恢复也失败时保留 `.old-*` 备份，不删。
5. 换项目或用「设置 → 项目管理 → 项目依赖」清理后，只影响当前项目；下一次运行离线重新解压（不联网），不删除旧项目数据。
6. 启动时会清理本工具命名规则的陈旧 `.site-packages.tmp-*` / `.site-packages.old-*` / `.ocr-ready.json.tmp-*`，不碰其他名字。
7. 完整性校验的取舍：每次不哈希 175 MB，只做全量路径/尺寸（stat）+ 关键文件抽样 sha256 + 模型完整 sha256；
   发现缺失/尺寸不符，或 import/引擎创建失败时，自动做一次受控重解再重试，仍失败才报错。

## 排除与限制

- `rapidocrlite` wheel 里的 `rapidocr/models/lite/`（OpenRAIL-M 权重）不会解压，也不会加载。
- 模型必须全部是本地文件；det/rec/字典是 PP-OCRv6 small，方向分类是 PP-OCRv4 mobile（不是同一个模型代际）；脚本显式传 4 个模型路径，禁止运行时访问 modelscope / 网络下载。
- 输入图片必须在当前工作区（`ZCODE_PROJECT_DIR`）内；默认最长边限制 1600；PDF 请先转成图片。
- 解压上限：条目数 ≤ 20000、总字节 ≤ 268435456、单条 ≤ 134217728。

