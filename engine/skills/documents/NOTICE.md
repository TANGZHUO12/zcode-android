# 改编来源声明

本技能（`documents`）的文字内容改编自上游 **ZCode**（https://github.com/zai-org/ZCode ）的三个文档插件：

- `apps/zcode-cli/packages/documents-plugin/skills/docx/`（Word）
- `apps/zcode-cli/packages/presentations-plugin/skills/pptx/`（PPT）
- `apps/zcode-cli/packages/spreadsheets-plugin/skills/xlsx/`（Excel）

上游许可证：**Apache License 2.0**（各插件目录下的 `LICENSE.txt`）。

## 改编了哪些

- `SKILL.md`：新写的读写路由；「读」的部分沿用本仓库原有的 `documents` 技能。
- `references/common-rules.md`：合并上游 docx 的 `references/common-rules.md` 与三个插件的通用排版约定。
- `references/docx-js-core.md`、`docx-js-advanced.md`、`docx-design-system.md`、`docx-toc.md`：分别改编自上游 docx 的 `references/docx-js-core.md`、`docx-js-advanced.md`、`design-system.md`、`toc.md`，并合并了 `faq.md`、`math-formulas.md` 中仍适用的部分。
- `references/pptx-pptxgenjs.md`、`pptx-design.md`：改编自上游 pptx 的 `SKILL.md`（Part 1 设计规范、Part 2 pptxgenjs 用法）。
- `references/xlsx-design.md`、`xlsx-data.md`：改编自上游 xlsx 插件的 `engines/design.md`、`quality/pipeline.md`，以及该插件里的 `analyze-recipes.md`、`convert.md`、`edit-patterns.md`。
- `scenes/`：改编自上游三个插件的同名场景文件（`report.md`、`official-doc.md`、`contract.md`、`resume.md`、`academic.md`、`exam.md`、`copywriting.md`、`create.md`、`edit.md`、`analyze.md`、`finance_lite.md`），以及 pptx 的设计规范。

## 主要改动

1. 删除了上游对桌面环境的依赖：外部 Office 渲染器、文档格式转换工具、Python 文档处理库、包管理器、外部绘图库，以及上游自带的检查脚本、安装脚本和字体清单。（1.6.4 起可用项目级 `py-office`（python-docx / python-pptx）改已有的 Office 文件，不需要桌面环境。）
2. 上游「必须跑自检脚本」「必须渲染成图片验收」的步骤，改成这里的 `docx_lint` / `xlsx_lint` / `pptx_lint`（结构、中文排版、占位符）和 `document_screenshot`（可以用 `page` 看任意一页）。
3. 示例代码改成这台手机上可用的导入方式（`docx` 与 `pptxgenjs` 随 App 携带），Excel 示例改成 `python_run` 里的 openpyxl / pandas。
4. 删掉了用子智能体/外部视觉模型做验收、VBA 生成、模板克隆等在这台手机上做不到的能力，并补充了如实说明。文档转 PDF 后来由 `document_pdf` 补上（图片型 PDF，文字不能选中）。
5. 通用规范（中文字体、字号、页边距、占位符、兼容性）合并成一份 `references/common-rules.md`，三个格式共用。
6. Excel 公式的说法改过两轮：先是「交给 Excel 打开再算」，1.6.8 起写成「能写值就写值；写了公式用内置的 `xlsx_calc` 核对，`xlsx_calc_write` 把结果补进文件」。

上游版权归其作者所有；本目录的改编文本同样按 Apache License 2.0 提供。
