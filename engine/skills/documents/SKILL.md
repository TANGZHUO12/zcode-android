---
name: documents
description: 读 docx / xlsx / pptx / pdf / rtf / odt / epub，以及 GBK 或 GB18030 编码的 txt、csv 等纯文本（md、json、jsonl、ini、srt、vtt 也行）。用户发来这类文件、或 Read 读出来是乱码时用。
---

# 读文档

除了纯文本，别的文档都用 `read_document` 读（工具全名 `mcp__zcode_documents__read_document`）。
`Read` 只认文本、图片、视频和 PDF（PDF 在手机上不一定有渲染器），Office 文件用 Read 会读成乱码。

    read_document(path="报告.docx")                 # 工作区里的文件用相对路径
    read_document(path="/storage/emulated/0/Download/报告.docx")   # 用户放在下载文件夹里的
    read_document(path="…/预算.xlsx", sheet="汇总")
    read_document(path="…/手册.pdf", pages="1-10")
    read_document(path="…/长文档.txt", range="1-400")

## 支持的格式

| 格式 | 能读到 |
|---|---|
| docx | 标题层级、段落、列表、表格（markdown）、图片占位符 |
| xlsx | 工作表名、单元格（共享字符串/数字/布尔/公式缓存值）、日期、合并单元格 |
| pptx | 每页标题 + 正文要点，按幻灯片顺序 |
| pdf | 文本层（按页）；扫描件会明确说「需要 OCR」 |
| rtf / odt / epub | 正文；epub 按章节分页，rtf 按行分页 |
| txt / csv / tsv / md / json / jsonl / log / ini / srt / vtt / yaml / html / xml | 自动识别 UTF-8、UTF-16、GB18030（中文老文件常见）；按行分页 |

旧格式 `doc` / `xls` / `ppt` 不支持，会提示另存为新格式。

## 怎么读大文档

- 先看结构：`mode="outline"`（PDF 给页数、xlsx 给表名和行数、pptx 给页数）。
- 再分页读：`pages`（PDF/pptx）、`sheet` + `range`（xlsx）、`range`（txt/csv/rtf 这些按行的）。
- 返回的第一行是元信息（共多少页/行、本次读了多少、怎么继续）；结尾若被截断会说明。

## 注意

- 表格优先整表读，不要一列一列反复读。
- `xlsx` 里公式给的是上一次算出来的值，不会重新计算。
- `pdf` 的扫描件、纯图片页读不出文字：告诉用户需要 OCR，或让用户截图后按图片看。
- 不要用 Bash 里的 `unzip` 去拆 docx/xlsx——直接 `read_document`。
