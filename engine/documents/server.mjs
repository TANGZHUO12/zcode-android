#!/usr/bin/env node
// 文档服务：一个 stdio 的 MCP 服务器。十个工具：读文档（read_document），写完之后的三种自检（docx_lint / xlsx_lint / pptx_lint），
// 算 Excel 公式的两个（xlsx_calc 只算不写；xlsx_calc_write 算完把结果写回文件），只校验、不写文件的交付工具 present_file，
// 以及 1.7.8 的三个审阅工具：document_review / document_diff 只读免确认，document_edit 每次确认、只另存新文件。
//
// 为什么要单独一个服务、而不是改上游的 Read 工具：上游是另一个仓库，改它每次升级都要重放补丁；
// 走 MCP 只加几个工具，升级上游不受影响。工具少而稳：工具前缀越稳，越不容易打掉模型的缓存。
// 自检那三个是 1.5.9 加的（用户 2026-12-08 定：写完 Word / Excel / PPT 要能自己查一遍），实现在 lint.mjs。
// 算公式那两个是 1.6.8 加的（用户 2026-12-15 定）：拆成两个，是因为 xlsx_calc_write 会就地改用户的文件，每次都要用户确认；
// 实现在 calc.mjs，计算放在 worker 线程里（calc-worker.cjs）。
//
// 协议：MCP 的 stdio 传输，一行一个 JSON-RPC 2.0 消息。只实现 initialize / ping / tools/list / tools/call。
// 这个文件里不许有 console.log，也不许在 reply() 之外往 process.stdout 写东西：stdout 是协议通道，混进一行不是 JSON-RPC 的
// 内容，ZCode 那边就断了。诊断信息一律走 stderr。
import { randomBytes } from "node:crypto";
import { chmodSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Worker } from "node:worker_threads";
import { readDocument, SUPPORTED } from "./index.mjs";
import { documentEditErrorAction, readErrorText } from "./errors.mjs";
import { lintDocument } from "./lint.mjs";
import { LIMITS } from "./limits.mjs";
import { formatCalcReport } from "./calc.mjs";
import { MAX_PRESENT_FILES, validatePresentFiles } from "./present.mjs";
import { documentReview } from "./document-review.mjs";
import { documentDiff } from "./document-diff.mjs";
import { documentEdit } from "./document-edit.mjs";
import { workspaceHintFromMeta } from "./review-paths.mjs";

const READ_TOOL = {
  name: "read_document",
  description:
    "读文档正文并转成文字：docx / xlsx / pptx / pdf / rtf / odt / epub，以及 GBK/GB18030 编码的 txt、csv 等纯文本（md / markdown、json、jsonl、ini / conf、htm、srt、vtt 也行）。" +
    "读普通文本用 Read；要读这些格式、或 Read 读出来是乱码时用这个。" +
    "大文档先 mode=outline 看结构，再用 pages / sheet / slide / range 分页读。" +
    "图片文件（png / jpg / jpeg / webp / gif / bmp）：小的把图随结果一起发给你；太大的会提示改用 document_screenshot。" +
    "其它图片格式（HEIC / AVIF / TIFF / PSD / SVG / 相机 RAW / PS / EPS 等）：HEIC / AVIF 先用 media 的 image_convert 转成 JPEG / PNG；TIFF / PSD / SVG / 相机 RAW / PS / EPS 等内置做不到的，用户装了外置 ImageMagick 时按 cli-imagemagick 技能转换后再读，没装就如实说明。统一 PDF 路由：直接看 PDF 页用 document_screenshot；要工作区 PNG/JPEG/PPM 文件优先在模型 shell 里用内置 bionic pdftoppm（随 App 自带、不占 17 个外置工具名额、不在 zc-tool builtin：在工作区 mkdir -p .zcode/artifacts/poppler 后运行 pdftoppm -png -r 150 -f 页码 -l 页码 输入.pdf .zcode/artifacts/poppler/page，JPEG 用 -jpeg、PPM 不加格式开关，产物再交给本工具；单次最多 50 页，stdout 一次一页）；文字/页数用本工具（默认模式读正文、mode=outline 看页数）或 pdftotext / pdfinfo。外置 ImageMagick 只接 PS / EPS（PS / EPS 按 cli-imagemagick + Ghostscript）或已转出 PDF 页面图的复杂后处理。" +
    "文档工具不会自动调内置命令行或外置工具（没有做桥）：跨工具交接推荐把产物落成当前工作区普通文件再交给本工具。" +
    "本工具与 docx_lint / xlsx_lint / pptx_lint（以及 xlsx_calc）都没有固定四根限制，path 按进程继承的 file-guard 文件访问范围与秘密/受保护目录规则判定（如 files/cli-home 等秘密根由秘密规则拒读）；" +
    "固定四个可读根（当前工作区、Download、Android/data/<包名>/files、Android/obb/<包名>，不随整个存储放宽）只属于 document_screenshot / document_pdf，$TMPDIR、工具家、App 主目录不在那四根之内。" +
    "PDF 里没有文字层的页（扫描页、纯图片）会在第一行列出页码：那些页读不出字（这里没有 OCR），能看图的模型用 document_screenshot 的 page 参数逐页看。",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "文件的路径：工作区里的文件可以写相对路径（按当前项目目录解析），也可以写绝对路径（不设固定四根白名单；可读范围按继承的 file-guard 文件访问范围与秘密/受保护目录规则判定）" },
      pages: { type: "string", description: "页码范围，如 \"1-10\"：PDF、epub 的页/章都认；默认前 10 页" },
      sheet: { type: "string", description: "xlsx：工作表名或序号（从 1 起）。不给就读第一张，并列出所有表名" },
      slide: { type: "string", description: "pptx：幻灯片范围，如 \"1-10\"；默认前 10 页" },
      range: { type: "string", description: "txt/csv/rtf 行范围（\"100-200\"）；xlsx 单元格范围（\"A1:H50\"）" },
      maxChars: { type: "number", description: "最多返回多少字，默认 204800" },
      mode: { type: "string", enum: ["auto", "info", "outline"], description: "auto 读正文；info 只看文件信息；outline 只给结构/页数/表名" },
    },
    required: ["path"],
  },
};

/** 自检的三个工具：查的东西一样，只是格式不同。 */
function lintTool(kind, label, checks) {
  return {
    name: `${kind}_lint`,
    description:
      `自检一份 ${label} 文档：写完、交给用户之前跑一遍，拿回「必须改」和「建议改」的清单。` +
      "查结构完整性（能不能正常打开、部件和关系对不对、XML 合不合法）和几类最常见的排版问题" + checks +
      "。查的是能从文件里确定的东西，不评价内容写得好不好；不做渲染（要看效果用 document_screenshot）。",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: `文档的路径：工作区里的文件可以写相对路径（按当前项目目录解析），也可以写绝对路径（不设固定四根白名单；可读范围按继承的 file-guard 与秘密/受保护目录规则判定，只认 .${kind}）` } },
      required: ["path"],
    },
  };
}

/** 算 Excel 公式的两个工具：参数一样，区别只在写不写文件。 */
function calcTool({ name, description }) {
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "xlsx 文件的路径：工作区里的文件可以写相对路径（按当前项目目录解析），也可以写绝对路径（不设固定四根白名单；可读范围按继承的 file-guard 与秘密/受保护目录规则判定；写回时还需满足写规则）。只认 .xlsx" },
        sheet: { type: "string", description: "只列这张工作表的结果（表名或从 1 起的序号）。别的表照算，因为可能被引用到" },
        maxRows: { type: "number", description: `最多列多少格的结果，默认 ${LIMITS.calcDefaultRows}，上限 ${LIMITS.calcMaxRows}` },
        timeoutMs: { type: "number", description: `最多算多久（毫秒），默认 ${LIMITS.calcTimeoutMs}，上限 ${LIMITS.calcMaxTimeoutMs}` },
      },
      required: ["path"],
    },
  };
}

const CALC_TOOL = calcTool({
  name: "xlsx_calc",
  description:
    "把一份 Excel（.xlsx）里的公式算一遍，只算、不写文件：回每格的结果、错误值（#DIV/0!、#REF!、#VALUE! 这些）、" +
    "这里没有的函数（XLOOKUP、INDIRECT、LET 等）、没算出结果的（循环引用这些）。写完带公式的 Excel 之后调它核对数字；排查 #REF! 时也用它。" +
    "只算还没有缓存值的公式：Excel / WPS 存过的文件里已有的缓存值不重算，以文件里的为准（read_document 读到的就是那些数）。" +
    "支持跨表引用、定义名称、共享公式和 450 多个函数；不支持数组常量 {…}、多格数组公式、动态数组（结果只落在第一格）、宏。" +
    "算不了的格子原样留着，Excel / WPS 打开照常能算。要让这些结果出现在文件里（read_document、截图、Python 的 data_only=True 都能看到数），用 xlsx_calc_write。",
});

const CALC_WRITE_TOOL = calcTool({
  name: "xlsx_calc_write",
  description:
    "把一份 Excel（.xlsx）里还没有缓存值的公式算一遍，把结果作为缓存值写回这个文件（就地改，每次调用都要用户确认）。" +
    "只补没有缓存值的公式格：Excel / WPS 存过的文件里原有的缓存值一律不碰、不重算、不覆盖（这一版不开放全部重算）。" +
    "文件里别的内容一个字节都不变（图表、样式、批注、列宽、条件格式都还在），只改那几个格子的值。" +
    "写回前会核对文件在计算期间没被改过（大小、修改时间），变了就放弃；先写同目录的临时文件、算完再原子替换，写不进去就整件事失败、原文件不动。" +
    "用了这里没有的函数、或者算不出的格子原样留着。只认 .xlsx（带宏的 .xlsm 不改）。" +
    "典型用法：openpyxl 这类库写出来的公式格没有缓存值，补上之后不重算就能看到数。",
});

const PRESENT_FILE_TOOL = {
  name: "present_file",
  description:
    "把已经写好的最终成品交付成对话里的文件卡片；用户主动要文件卡片时也用这个。" +
    "只核对文件并回传真实路径：不读正文，不创建、修改、复制、移动或删除任何文件，也不自动分享。" +
    `paths 一次最多 ${MAX_PRESENT_FILES} 个；只收当前工作区内的普通文件，工作区外（含 Download）、越界符号链接、秘密目录和半成品都拒绝。一个路径不合规则整批不交付，修正后再调。` +
    "文件彻底写完后再调用；中间截图、脚本、日志、.part、.tex 等中间文件不要交付，除非用户明确要的就是它们。成功后照常写一句简短交付说明；失败就修正路径或先把成品放到当前工作区，不要伪造结果。",
  inputSchema: {
    type: "object",
    properties: {
      paths: {
        type: "array",
        minItems: 1,
        maxItems: MAX_PRESENT_FILES,
        items: { type: "string" },
        description: "要交付的文件路径数组：可写当前工作区相对路径或工作区内绝对路径；真实路径必须仍在当前工作区内，且后缀受卡片格式白名单限制",
      },
    },
    required: ["paths"],
    additionalProperties: false,
  },
  // 只读、幂等、无外部副作用；allowedTools 之外，这些标记也让 Plan 模式不会误弹确认。
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  _meta: { "anthropic/alwaysLoad": true },
};

// ── 1.7.8 审阅 / diff / 审阅编辑三个新工具（旧 read_document、三种 lint、xlsx_calc* 默认行为不变）────────

const READ_ANNOTATIONS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const EDIT_ANNOTATIONS = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };

const PATH_DESC_READ = "文档路径：工作区里的相对路径按工作区解析，也可写展开后的绝对路径（不设固定四根白名单；按继承 file-guard 文件访问范围与秘密/受保护目录规则判定）";

const REVIEW_TOOL = {
  name: "document_review",
  description:
    "只读结构化审阅读取（免确认，不写文件）：一次返回单个 JSON（version / sourceSha256 / format / summary / items[每项带 locator] / unsupportedFeatures / 分页 nextCursor、truncated）。" +
    "DOCX：批注、回复（w15:paraId / paraIdParent，对应批注末段 paraId）、done（commentEx），以及文本与移动修订的 original / final / markup 三视图（views）与逐条修订 locator。" +
    "XLSX：传统批注 kind=traditionalComment 与线程批注 kind=threadedComment（含 persons 作者、parentId、done）严格分开。" +
    "PPTX：经典批注 kind=classicComment 与备注 kind=note 分开；2018 现代批注等未展开特性写进 unsupportedFeatures，不静默当 0。" +
    "ODT：office:annotation（tail 独立返回，dc:creator/dc:date 不混进正文 text）与 text:tracked-changes（change-info 与正文分开，change-start/end/change 对应）。" +
    "PDF：各页 Annots 的 Subtype/Rect/Contents/IRT/NM/T(date/author)/color 等字段与页号/locator；IRT 解析到 replyTo；非可编辑子类型标注进 unsupportedFeatures。" +
    "只支持 .docx / .xlsx / .pptx / .odt / .pdf（不支持加密、ZIP64、分卷、DTD/XXE 包；read_document 默认输出不变）。",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: `${PATH_DESC_READ}；只认 docx/xlsx/pptx/odt/pdf` },
      cursor: { type: "string", description: "上一页返回的 nextCursor（绑定 sourceSha256 与 kind/section；文件或过滤条件变了须从第一页重读）" },
      limit: { type: "number", minimum: 1, maximum: 500, description: "每页最多返回 items 条数，默认 100，上限 500" },
      maxChars: { type: "number", minimum: 1024, maximum: 204800, description: "字符与 UTF-8 字节双重预算，默认 122880；实际 maxBytes=min(maxChars,45000)，每块 JSON 不超过 45KB，超长预览明确标 clipped/truncated" },
      kind: { type: "string", description: "可选过滤：按 item.kind / category / channel / commentType 过滤（如 traditionalComment、threadedComment、classicComment、note、insert）" },
      section: { type: "string", description: "可选分区过滤：comments / revisions / annotations / notes / 具体 channel 名" },
    },
    required: ["path"],
    additionalProperties: false,
  },
  annotations: READ_ANNOTATIONS,
};

const DIFF_TOOL = {
  name: "document_diff",
  description:
    "只读语义差异比较（免确认，不写文件）：比较 basePath 与 targetPath，返回单个 JSON。" +
    "同格式 docx/xlsx/pptx/odt/pdf：modeUsed=structured、structureScope=supported-semantic-model、exactStructure=false（真实语义模型 diff，不是全包/版式精确证明）；正文在 body.hunks，批注/备注/PDF Annots 在 comments.hunks，绝不混在一起；XLSX 用 fieldChanges + formulaChanged/cachedValueChanged 区分公式与缓存值；PDF body 是 pdf.js 抽出的页文字层，comments 是 Annots。" +
    "跨格式（或纯文本/rtf/epub 等）：退化为真实抽取文本的行 diff，明确标 modeUsed=text、exactStructure=false，并在 comments.note 说明未对批注做结构化对比。" +
    "硬预算：maxEditLength（默认 2000，传给 Myers diff；超限走确定性前后缀粗块降级 degraded:true）、maxHunks（单页最多 hunk 数，默认 100）、maxChars（字符与 UTF-8 字节双重预算，实际 maxBytes=min(maxChars,45000)）、cursor（绑定双方 SHA 与 mode/maxEditLength；续页须原样传这些条件，不丢 hunk）；超限标 degraded:true 与 degradeReasons，不输出 undefined 或孤立代理。",
  inputSchema: {
    type: "object",
    properties: {
      basePath: { type: "string", description: "基准文件路径：工作区相对路径按工作区解析，也可写绝对路径（按继承 file-guard 与秘密/受保护规则判定，不设固定四根）" },
      targetPath: { type: "string", description: "目标文件路径：工作区相对路径按工作区解析，也可写绝对路径（按继承 file-guard 与秘密/受保护规则判定，不设固定四根）" },
      maxEditLength: { type: "number", minimum: 1, maximum: 100000, description: "Myers diff 最大编辑距离预算，默认 2000；超限时确定性降级 coarse replacement 并标 degraded:true" },
      maxHunks: { type: "number", minimum: 1, maximum: 1000, description: "单次返回最多多少 hunk（body + comments 合计），默认 100，上限 1000" },
      maxChars: { type: "number", minimum: 1024, maximum: 204800, description: "字符与 UTF-8 字节双重预算，默认 122880；实际 maxBytes=min(maxChars,45000)，超长 hunk 预览标 budgetDegraded，完整游标可续" },
      cursor: { type: "string", description: "上一页返回的 nextCursor（绑定 base/target 双方 SHA-256 与 mode/maxEditLength；续页须原样传这些条件）" },
      mode: { type: "string", enum: ["auto", "structured", "text"], description: "auto 默认（同格式五格式结构化、跨格式文本）；text 强制文本 diff；structured 强制结构化（跨格式会拒绝）" },
    },
    required: ["basePath", "targetPath"],
    additionalProperties: false,
  },
  annotations: READ_ANNOTATIONS,
};

function opSchema(opName, extraProps, required = []) {
  const out = {
    type: "object",
    properties: {
      op: { type: "string", enum: [opName] },
      type: { type: "string", enum: [opName], description: "与 op 等价的判别字段（op 与 type 都写时必须一致）" },
      ...extraProps,
    },
    anyOf: [{ required: ["op"] }, { required: ["type"] }],
    additionalProperties: false,
  };
  if (required.length > 0) out.required = [...required];
  return out;
}

const COMMON_COMMENT_PROPS = {
  commentId: { type: ["string", "number"] },
  id: { type: ["string", "number"] },
  locator: { type: "object", description: "document_review 返回的 item.locator（优先用其中的稳定 id 字段定位）" },
  text: { type: "string", maxLength: 32768 },
  author: { type: "string", maxLength: 32768 },
  date: { type: "string", maxLength: 80 },
};

const LOCATOR_REVISION_PROPS = {
  revisionId: { type: ["string", "number"] },
  changeId: { type: "string" },
  revisionIds: { type: "array", items: { type: ["string", "number"] }, maxItems: 100 },
  changeIds: { type: "array", items: { type: "string" }, maxItems: 100 },
  ids: { type: "array", items: { type: ["string", "number"] }, maxItems: 100 },
  groupId: { type: "string" },
  locator: { type: "object" },
};

const OPERATION_ONE_OF = [
  opSchema("add_comment", {
    ...COMMON_COMMENT_PROPS,
    text: { type: "string", minLength: 1, maxLength: 32768 },
    initials: { type: "string" },
    parentId: { type: ["string", "number"], description: "DOCX 回复父批注 commentId" },
    replyTo: { type: ["string", "number"] },
    anchor: { description: "DOCX 锚点：文本字符串或 {paraId / text, occurrence}；也可给 anchorText / paraId" },
    anchorText: { type: "string" },
    anchorPart: { type: "string" },
    part: { type: "string" },
    paraId: { type: "string" },
    occurrence: { type: "number", minimum: 1 },
    sheet: { description: "XLSX 工作表名或从 1 起的序号" },
    sheetIndex: { type: "number", minimum: 1 },
    cell: { type: "string", description: "XLSX 单元格引用如 A1" },
    ref: { type: "string" },
    slide: { type: "number", description: "PPTX 幻灯片序号（从 1 起）" },
    pos: { type: "object" },
    x: { type: "number" },
    y: { type: "number" },
    name: { type: "string", description: "ODT office:name（可选，省略自动生成）" },
    position: { type: "string", enum: ["before", "after"] },
    charOffset: { type: "number", minimum: 0 },
    xmlId: { type: "string" },
    subtype: { type: "string", enum: ["Text", "Highlight", "StrikeOut", "Underline", "Squiggly", "FreeText"] },
    page: { type: "number" },
  }, []),
  opSchema("edit_comment", {
    ...COMMON_COMMENT_PROPS,
    text: { type: "string", maxLength: 32768 },
    initials: { type: "string" },
    part: { type: "string" },
    sheet: {},
    cell: { type: "string" },
    ref: { type: "string" },
    authorId: { type: ["string", "number"] },
    idx: { type: "number" },
    idxRaw: {},
    slide: { type: "number" },
    name: { type: "string" },
  }),
  opSchema("delete_comment", {
    commentId: { type: ["string", "number"] },
    id: { type: ["string", "number"] },
    locator: { type: "object" },
    part: { type: "string" },
    sheet: {},
    cell: { type: "string" },
    ref: { type: "string" },
    authorId: { type: ["string", "number"] },
    idx: { type: "number" },
    slide: { type: "number" },
    name: { type: "string" },
    annotationId: { type: "string" },
    cascade: { type: "boolean", description: "默认 false：DOCX/PDF 有回复时拒绝删除；只有显式 true 才连同回复删除" },
    deleteReplies: { type: "boolean" },
  }),
  opSchema("set_done", {
    commentId: { type: ["string", "number"] },
    id: { type: ["string", "number"] },
    locator: { type: "object" },
    done: { type: "boolean" },
  }, ["done"]),
  opSchema("accept_revision", { ...LOCATOR_REVISION_PROPS }),
  opSchema("reject_revision", { ...LOCATOR_REVISION_PROPS }),
];

OPERATION_ONE_OF.push(opSchema("add_annotation", {
  subtype: { type: "string", enum: ["Text", "Highlight", "StrikeOut", "Underline", "Squiggly", "FreeText"], description: "PDF 批注子类型（默认 Text）；ODT 批注可省略" },
  annotationType: { type: "string", enum: ["Text", "Highlight", "StrikeOut", "Underline", "Squiggly", "FreeText"] },
  kind: { type: "string", enum: ["Text", "Highlight", "StrikeOut", "Underline", "Squiggly", "FreeText"] },
  page: { type: "number", minimum: 1 },
  rect: { description: "PDF [x0,y0,x1,y1] 或 {x,y,width,height}" },
  quadPoints: { type: "array", items: { type: "number" } },
  contents: { type: "string", maxLength: 32768, description: "PDF /Contents（Text/Highlight 等支持中文 UTF-16；FreeText 须纯 ASCII）" },
  text: { type: "string", maxLength: 32768 },
  author: { type: "string", maxLength: 32768 },
  color: { type: "array", items: { type: "number" } },
  opacity: { type: "number", minimum: 0, maximum: 1 },
  inReplyTo: { description: "PDF 回复目标（已有批注 NM / ref / annotationId / locator）" },
  nm: { type: "string" },
  flags: { type: "number" },
  name: { type: "string", description: "ODT 批注 office:name" },
  anchorText: { type: "string" },
  anchor: {},
  position: { type: "string", enum: ["before", "after"] },
  charOffset: { type: "number", minimum: 0 },
}));

OPERATION_ONE_OF.push(
  opSchema("edit_annotation", {
    nm: { type: "string" },
    annotationId: { type: "string" },
    commentId: { type: ["string", "number"] },
    locator: { type: "object" },
    ref: { type: "string" },
    page: { type: "number" },
    annotIndex: { type: "number" },
    contents: { type: "string", maxLength: 32768 },
    text: { type: "string", maxLength: 32768 },
    author: { type: "string", maxLength: 32768 },
    rect: {},
    quadPoints: { type: "array", items: { type: "number" } },
    color: { type: "array", items: { type: "number" } },
    opacity: { type: "number", minimum: 0, maximum: 1 },
  }),
  opSchema("delete_annotation", {
    nm: { type: "string" },
    annotationId: { type: "string" },
    commentId: { type: ["string", "number"] },
    locator: { type: "object" },
    ref: { type: "string" },
    page: { type: "number" },
    annotIndex: { type: "number" },
    cascade: { type: "boolean" },
    name: { type: "string" },
  }),
);

const DOCUMENT_EDIT_TOOL = {
  name: "document_edit",
  description:
    "文档审阅写工具（写、每次用户确认，绝不进免确认清单；绝不原地覆盖，只另存新文件）。" +
    "path 是源文档（docx/xlsx/pptx/odt/pdf）；outputPath 可省略（默认当前工作区内 原名_reviewed.ext），已存在任何文件/软链一律拒绝覆盖；" +
    "写路径复用 path-judge 写规则并叠加写根限制（当前工作区优先及既有文档根；秘密/受保护/App 配置缓存/软链逃逸/源硬链接异常/非普通文件全拒绝）。" +
    "expectedSourceSha256 必填（源文件 64 位 hex SHA-256）；operations 1..50 个有界判别联合（判别字段 op 或 type），任一操作失败整次不发布。" +
    "格式支持：① DOCX：add_comment（text、author、anchorText/paraId 锚点，parentId 回复）、edit_comment、delete_comment（有回复默认拒删，显式 cascade:true 才级联）、set_done(done)、显式 accept_revision / reject_revision（revisionId，文本与移动修订；移动联动源与目标两侧与 range markers，不做任意正文 tracked replace_text）。" +
    "② XLSX：仅传统批注 add_comment / edit_comment / delete_comment（sheet + cell/ref + text/author）；线程批注、persons、sharedStrings、公式绝不触碰。" +
    "③ PPTX：仅经典批注 add_comment / edit_comment / delete_comment（slide + text，或 authorId+idx 定位）；author.lastIdx 只增不减、idx 不复用已删值、既有作者 clrIdx 不变；不改备注与幻灯片 XML。" +
    "④ ODT：批注 add_comment / edit_comment / delete_comment（保留 annotation.tail，dc:creator/dc:date 与正文分开）及 accept_revision / reject_revision（changeId；change-start/end/change 与 changed-region、office:change-info 分开同步处理）。" +
    "⑤ PDF：add_annotation / edit_annotation / delete_annotation，支持 Text / Highlight / StrikeOut / Underline / Squiggly / FreeText（page、rect、contents、author、inReplyTo）。中文 Contents 可用于 Text/Highlight 等（UTF-16）；FreeText 仅纯 ASCII 外观，不做 CJK FreeText。原页内容流与原文字层逐字节/逐页核验不变。" +
    "整次拒绝边界：加密、宏（含包内 vbaProject/ODT Basic）、数字签名、ZIP64、分卷、旧格式 .doc/.xls/.ppt、Strict OOXML、重复名/假 EOCD/Zip 炸弹/XXE、复杂表格修订、段落标记修订、嵌套/跨块或交叉修订、未支持 format-change 等——预检到即整次拒绝，绝不半处理。" +
    "安全底座：严格 ZIP 预检 + xml-safe（禁 DTD/XXE、单根、命名空间与预算、局部 span 拼接未改 span 原字节不动）+ 精确 OPC Type/Content Types/主 part/防逃逸；先写同目录 O_EXCL/O_NOFOLLOW 临时文件并 fsync，从临时文件回读做 ZIP/XML/OPC/ID/悬空引用与审阅语义校验、核对未改条目本地记录字节一致与源 dev/ino/size/mtime/SHA 未变，再原子发布新路径；返回不超过 45KB UTF-8 的 JSON 回执（完整 outputPath/outputSha256/sourceSha256/changedParts/verification，长文本只给显式省略预览，resultsTotal/resultsReturned/resultsOmitted/resultsTruncated 计数齐全）。",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "源文档路径：工作区相对路径按工作区解析，也可写绝对路径（受 file-guard 秘密/受保护规则约束；拒绝软链源、硬链接数>1 与非普通文件）" },
      outputPath: { type: "string", description: "另存新文件路径（默认工作区内 原名_reviewed.ext；相对路径按工作区解析，也接受绝对路径，但必须落在允许的写根内且当前不存在）" },
      expectedSourceSha256: { type: "string", pattern: "^[0-9a-fA-F]{64}$", description: "必填：源文件当前内容的 SHA-256（64 位十六进制），防止按过期内容编辑" },
      operations: { type: "array", minItems: 1, maxItems: 50, items: { oneOf: OPERATION_ONE_OF }, description: "审阅编辑操作列表（有界判别联合；不支持对 DOCX 正文做任意 tracked replace_text）" },
      author: { type: "string", description: "默认作者（operation 未写 author 时的兜底）" },
      initials: { type: "string", description: "默认作者缩写" },
    },
    required: ["path", "expectedSourceSha256", "operations"],
    additionalProperties: false,
  },
  annotations: EDIT_ANNOTATIONS,
};

const TOOLS = [
  READ_TOOL,
  lintTool("docx", "Word", "（表格和图片超出页宽、空段落、目录、中文字体、占位符）"),
  lintTool("xlsx", "Excel", "（错误值、合并单元格重叠、列宽、冻结表头、字体、占位符、公式）"),
  lintTool("pptx", "PPT", "（占位符没替换、文字溢出文本框、页面比例、中文字体、空页）"),
  CALC_TOOL,
  CALC_WRITE_TOOL,
  PRESENT_FILE_TOOL,
  REVIEW_TOOL,
  DIFF_TOOL,
  DOCUMENT_EDIT_TOOL,
];

/** 出错时回给模型的半句话，按工具分。 */
const ERROR_ACTION = {
  read_document: "读不了这个文档",
  xlsx_calc: "没法计算这份 Excel",
  xlsx_calc_write: "没法计算并写回这份 Excel",
  present_file: "不能交付这些文件",
  document_review: "读不了这个文档的审阅信息",
  document_diff: "比较不了这两份文档",
  document_edit: "审阅编辑失败（未发布半成品，原文件未改动）",
};

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

function replyError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);
}

async function call(args) {
  const target = String(args?.path ?? "").trim();
  if (target === "") throw new Error("缺少 path 参数");
  const file = resolve(target);
  const options = {
    pages: typeof args?.pages === "string" ? args.pages : undefined,
    sheet: args?.sheet === undefined ? undefined : String(args.sheet),
    slide: typeof args?.slide === "string" ? args.slide : undefined,
    range: typeof args?.range === "string" ? args.range : undefined,
    maxChars: typeof args?.maxChars === "number" ? args.maxChars : undefined,
    mode: typeof args?.mode === "string" ? args.mode : "auto",
  };
  const result = await readDocument(file, options);
  return result;
}

// ── 算公式：起 worker、等结果、（要写回的话）rename ───────────────────────────

const WORKER = join(import.meta.dirname, "calc-worker.cjs");

/** 同一时刻只算一个：计算吃内存（几千行的表峰值 300 MB 上下），两个一起算容易把设备顶爆。 */
let calcBusy = false;

/**
 * 在 worker 里算。到点 terminate，worker 的内存当场还回去。
 * stdout: true / stderr: true：worker 的 stdout、stderr 都不自动接到父进程上（不给的话默认 stdout 是接着的）。
 * 协议走父进程的 stdout，worker 里不管是引擎还是别的代码往 stdout 写了什么，都只会出现在 worker.stdout 这条管子里，
 * 到不了协议通道。这里只数它写了几行（记进报告，正常应该一直是 0），stderr 留最后一段，出错时附在报错里。
 */
function calculateInWorker(input, timeoutMs) {
  return new Promise((resolvePromise, rejectPromise) => {
    const started = performance.now();
    let worker;
    try {
      worker = new Worker(WORKER, {
        workerData: input,
        stdout: true,
        stderr: true,
        resourceLimits: { maxOldGenerationSizeMb: LIMITS.calcMemoryMb, maxYoungGenerationSizeMb: 32, stackSizeMb: LIMITS.calcStackMb },
      });
    } catch (error) {
      rejectPromise(new Error(`起不了计算线程：${error.message}`));
      return;
    }
    let settled = false;
    let noise = 0;
    let stderr = "";
    // 管子里没人读的话 worker 写多了会卡住，所以照常消费，只是不往别处转。
    worker.stdout.on("data", (chunk) => {
      noise += chunk.toString("utf8").split("\n").filter((line) => line.trim() !== "").length;
    });
    worker.stderr.on("data", (chunk) => {
      stderr = `${stderr}${chunk.toString("utf8")}`.slice(-2000);
    });
    const finish = (action) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate().finally(action);
    };
    const timer = setTimeout(() => {
      finish(() => {
        rejectPromise(
          new Error(
            `算到 ${Math.round(timeoutMs / 1000)} 秒还没完，已停止。公式太重（很多格都引用很大的范围，整列的 AVERAGE / MAX / COUNT 尤其慢）或者表太大：` +
              "让用户在 Excel / WPS 里打开让它算，或者把表拆小一点再试",
          ),
        );
      });
    }, timeoutMs);
    worker.on("message", (message) => {
      finish(() => {
        if (!message || typeof message !== "object" || !message.ok) {
          rejectPromise(new Error(message && message.error ? String(message.error) : "计算线程没有给出结果"));
          return;
        }
        resolvePromise({ ...message.report, wallMs: performance.now() - started, workerNoise: noise, workerStderr: stderr });
      });
    });
    worker.on("error", (error) => {
      finish(() => {
        const outOfMemory = error && error.code === "ERR_WORKER_OUT_OF_MEMORY";
        const detail = stderr.trim() ? `\n${stderr.trim().split("\n").slice(-4).join("\n").slice(-600)}` : "";
        rejectPromise(
          new Error(
            outOfMemory
              ? `内存超过上限（${LIMITS.calcMemoryMb} MB）：表太大，这里算不了。让用户在 Excel / WPS 里打开让它算${detail}`
              : `计算线程出错：${error && error.message ? error.message : error}${detail}`,
          ),
        );
      });
    });
    worker.on("exit", (code) => {
      // 正常路径是先收到 message、这里 finish 已经做过；走到下面的只有 worker 自己退了、又没回结果的情形。
      finish(() => rejectPromise(new Error(`计算线程退出了（码 ${code}），没有给出结果${stderr.trim() ? `：${stderr.trim().split("\n").slice(-2).join(" ").slice(-300)}` : ""}`)));
    });
  });
}

function statInfo(file) {
  let info;
  try {
    info = statSync(file);
  } catch {
    throw new Error(`找不到文件：${file}`);
  }
  if (!info.isFile()) throw new Error(`不是一个文件：${file}`);
  return info;
}

/** xlsx_calc / xlsx_calc_write：校验参数 → 在 worker 里算 →（写回的话）核对文件没被改过再 rename。返回给模型看的那段话。 */
async function runCalc(write, args) {
  if (calcBusy) throw new Error("正在算另一份 Excel，等它算完再调这一个");
  const target = String(args?.path ?? "").trim();
  if (target === "") throw new Error("缺少 path 参数");
  const file = resolve(target);
  if (!/\.xlsx$/i.test(file)) throw new Error("只支持 .xlsx（.xls 请另存为 .xlsx；带宏的 .xlsm 这里不改）");
  const info = statInfo(file);
  if (info.size === 0) throw new Error(`这个文件是空的：${file}`);
  if (info.size > LIMITS.maxFileBytes) {
    throw new Error(`文件有 ${(info.size / 1048576).toFixed(0)} MB，超过能处理的上限（${LIMITS.maxFileBytes / 1048576} MB）`);
  }
  const sheet = ["string", "number"].includes(typeof args?.sheet) ? String(args.sheet) : null;
  const maxRows = Math.min(LIMITS.calcMaxRows, Math.max(1, Math.floor(Number(args?.maxRows)) || LIMITS.calcDefaultRows));
  const timeoutMs = Math.min(LIMITS.calcMaxTimeoutMs, Math.max(1000, Math.floor(Number(args?.timeoutMs)) || LIMITS.calcTimeoutMs));

  calcBusy = true;
  // 写回只认「原文件旁边的临时文件」，算完由这里 rename 过去：不接收调用方给的输出路径，写不到别处。
  // 名字以点开头：放在下载文件夹里时，临时文件不会被相册和文件索引收进去。
  let tempOut = write ? join(dirname(file), `.${basename(file)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`) : null;
  try {
    const report = await calculateInWorker({ file, tempOut, sheet, maxRows }, timeoutMs);
    report.note = "";
    if (write && report.wrote) {
      // 算的这一会儿文件要是被别的程序改过（大小或修改时间变了），就放弃：免得把人家刚存的内容盖掉。
      const now = statInfo(file);
      if (now.size !== info.size || now.mtimeMs !== info.mtimeMs) {
        report.note = "计算期间这个文件被别的程序改过（大小或修改时间变了），这次没有写回，免得盖掉刚存的内容。重新调一次就是按新文件算";
      } else {
        try {
          chmodSync(tempOut, info.mode & 0o777); // 尽量沿用原来的权限；有的存储上改不了，不影响
        } catch {}
        // 同一个目录里的 rename 是原子的：要么整个换上，要么还是原来的文件。
        renameSync(tempOut, file);
        tempOut = null;
      }
    }
    const text = formatCalcReport(report, { write });
    const clipped = clipCalc(text);
    return clipped === text ? text : `${clipped}\n\n（结果太长，已经截断：把 maxRows 调小，或者用 sheet 只看一张表）`;
  } finally {
    calcBusy = false;
    if (tempOut) rmSync(tempOut, { force: true });
  }
}

/** 报告太长时截到上限，尽量切在行尾。 */
function clipCalc(text) {
  if (text.length <= LIMITS.maxChars) return text;
  const cut = text.slice(0, LIMITS.maxChars);
  const lastBreak = cut.lastIndexOf("\n");
  return lastBreak > LIMITS.maxChars * 0.8 ? cut.slice(0, lastBreak) : cut;
}

async function onMessage(message) {
  if (message.id === undefined || message.id === null) return; // 通知：不用回
  const { id, method, params } = message;
  if (method === "initialize") {
    reply(id, {
      protocolVersion: (params && params.protocolVersion) || "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "zcode-documents", version: "1.0.0" },
    });
    return;
  }
  if (method === "ping") {
    reply(id, {});
    return;
  }
  if (method === "tools/list") {
    reply(id, { tools: TOOLS });
    return;
  }
  if (method === "tools/call") {
    const name = params?.name;
    if (!TOOLS.some((item) => item.name === name)) {
      replyError(id, -32602, `unknown tool: ${name}（只有 ${TOOLS.map((item) => item.name).join(" / ")}）`);
      return;
    }
    try {
      if (name === "read_document") {
        const result = await call(params?.arguments ?? {});
        // 图片排在文字前面（和浏览器截图那条路一样）：有的服务商要求工具结果里的图片不能排在文字后面。
        const content = [];
        if (result.image) content.push({ type: "image", data: result.image.data, mimeType: result.image.mimeType });
        content.push({ type: "text", text: result.text });
        reply(id, { content, isError: false });
      } else if (name === "document_review" || name === "document_diff" || name === "document_edit") {
        const args = params?.arguments ?? {};
        if (typeof args !== "object" || args === null || Array.isArray(args)) throw new Error("参数必须是 JSON 对象");
        const meta = params?._meta;
        const workspaceHint = workspaceHintFromMeta(meta);
        const toolCtx = { workspaceHint, cwd: process.cwd(), env: process.env, meta };
        const result = name === "document_review"
          ? await documentReview(args, toolCtx)
          : name === "document_diff"
            ? await documentDiff(args, toolCtx)
            : await documentEdit(args, toolCtx);
        reply(id, { content: [{ type: "text", text: JSON.stringify(result) }], isError: false });
      } else if (name === "xlsx_calc" || name === "xlsx_calc_write") {
        reply(id, { content: [{ type: "text", text: await runCalc(name === "xlsx_calc_write", params?.arguments ?? {}) }], isError: false });
      } else if (name === "present_file") {
        const args = params?.arguments ?? {};
        if (typeof args !== "object" || args === null || Array.isArray(args) || Object.keys(args).some((key) => key !== "paths")) {
          throw new Error("只接受 paths 参数；工作区由宿主提供，不能由调用方改写");
        }
        const meta = params?._meta;
        const workspaceHint = meta?.["com.zcode/request-context"]?.workspace_path ?? meta?.workspace_path;
        const files = validatePresentFiles({ paths: args.paths, workspaceHint });
        // 只回一个纯 JSON 文本块：Android 只信这个成功载荷里的服务端 realpath，不拿模型原始入参出卡。
        reply(id, { content: [{ type: "text", text: JSON.stringify({ ok: true, count: files.length, paths: files.map((file) => file.path) }) }], isError: false });
      } else {
        const target = String(params?.arguments?.path ?? "").trim();
        if (target === "") throw new Error("缺少 path 参数");
        const report = lintDocument(resolve(target));
        reply(id, { content: [{ type: "text", text: report.text }], isError: false });
      }
    } catch (error) {
      const action = name === "document_edit" ? documentEditErrorAction(error) : (ERROR_ACTION[name] ?? "没法自检这个文档");
      reply(id, { content: [{ type: "text", text: `${action}：${readErrorText(error, name === "xlsx_calc_write" || name === "document_edit" ? "改" : "读")}` }], isError: true });
    }
    return;
  }
  replyError(id, -32601, `method not found: ${method}`);
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  const text = line.trim();
  if (text === "") return;
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return;
  }
  onMessage(message).catch((error) => {
    process.stderr.write(`documents-mcp: ${error && error.stack ? error.stack : error}\n`);
  });
});
process.stderr.write(`documents-mcp: ready (${SUPPORTED.length} formats, ${TOOLS.length} tools)\n`);
