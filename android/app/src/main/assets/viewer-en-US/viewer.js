/*
 * 文档查看页的入口：解析界面侧传进来的查询参数、取文件字节、按类型加载对应渲染模块。
 *
 * 约定（界面侧靠这几个全局变量判断结果）：
 *   index.html?type=pdf|docx|xlsx|pptx&src=<同源虚拟地址>&page=<从 1 开始>&mode=shot
 *   index.html?type=…&src=…&page=<从 1 开始>&mode=paper&sx=<CSS 像素>&sy=<CSS 像素>   （document_pdf 用）
 *   window.__zcodeViewerReady    第一屏画完为 true
 *   window.__zcodeViewerPages    页数 / 工作表数 / 幻灯片数
 *   window.__zcodeViewerError    失败原因（英文）
 *   window.__zcodeViewerContent  纸张模式的内容矩形，见 applyPaperState
 *
 * 所有资源都用相对路径，页面不发起任何外部网络请求；文件本身走同源 fetch。
 * 每个类型的渲染模块导出 render({ data, page, shot, paper, sx, sy, ui })，返回页数。
 * 纸张模式下渲染模块用 data-zcode-content 标出「要画的内容」，viewer.js 按它算内容矩形、滚到 sx/sy。
 */

const stage = document.getElementById("stage");
const toolbar = document.getElementById("toolbar");
const notice = document.getElementById("notice");
const loading = document.getElementById("loading");

/** 参数错误用这个类型，避免再套一层「打开文档失败」前缀（英文页里是 Failed to open the document）。 */
class ViewerError extends Error {
  constructor(message) {
    super(message);
    this.name = "ViewerError";
  }
}

const TYPE_MODULES = {
  pdf: () => import("./pdf-view.js"),
  docx: () => import("./docx-view.js"),
  xlsx: () => import("./xlsx-view.js"),
  pptx: () => import("./pptx-view.js"),
};

/** 工具条、状态文字、非致命提示。截图模式下全部不显示。 */
function createUi(shot) {
  let statusElement = null;

  function buildToolbar(parts) {
    if (shot) {
      toolbar.hidden = true;
      return;
    }
    toolbar.replaceChildren();
    statusElement = null;
    for (const part of parts) {
      if (!part) continue;
      if (part.spacer) {
        const spacer = document.createElement("span");
        spacer.className = "spacer";
        toolbar.append(spacer);
      } else if (part.status !== undefined) {
        const label = document.createElement("span");
        label.className = "status";
        label.dataset.role = "status";
        label.textContent = part.status;
        statusElement = label;
        toolbar.append(label);
      } else if (part.select) {
        const select = document.createElement("select");
        select.setAttribute("aria-label", part.ariaLabel || "Select");
        for (const option of part.options) {
          const item = document.createElement("option");
          item.value = String(option.value);
          item.textContent = option.label;
          select.append(item);
        }
        select.value = String(part.value);
        select.addEventListener("change", () => part.onChange(select.value));
        toolbar.append(select);
      } else if (part.button) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = part.label;
        if (part.title) button.title = part.title;
        if (part.disabled) button.disabled = true;
        button.addEventListener("click", part.onClick);
        toolbar.append(button);
      }
    }
    toolbar.hidden = toolbar.childElementCount === 0;
  }

  return {
    shot,
    stage,
    setPages(count) {
      const value = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
      window.__zcodeViewerPages = value;
    },
    setToolbar: buildToolbar,
    setStatus(text) {
      if (statusElement) statusElement.textContent = text;
    },
    setNotice(text) {
      if (shot) return;
      notice.textContent = text;
      notice.hidden = !text;
    },
    clearNotice() {
      notice.textContent = "";
      notice.hidden = true;
    },
    fail(message) {
      window.__zcodeShowError(message);
    },
  };
}

/** 从异常里取一句能直接给用户看的英文原因。 */
function describeError(error) {
  if (!error) return "Unknown error.";
  if (error.name === "PasswordException") return "This PDF is password-protected, so it can't be opened.";
  if (error.name === "InvalidPDFException") return "The PDF file is damaged or not a valid PDF.";
  if (error.name === "MissingPDFException") return "The PDF file doesn't exist.";
  const message = error.message ? String(error.message) : String(error);
  return message || "Unknown error.";
}

/**
 * 纸张模式（mode=paper，给 document_pdf 用）：算出「要画的内容」有多大、在哪，按 sx/sy 滚过去，
 * 把结果写进 window.__zcodeViewerContent（CSS 像素）。必须在 __zcodeViewerReady 之前写完：
 * 界面侧一看到 ready 就来取这一帧、按这个矩形裁图。
 *
 * 内容矩形是渲染模块用 data-zcode-content 标出来的元素（PDF 的页、Word 的分节、PPT 的幻灯片、Excel 的表格）的并集；
 * 坐标换算成「滚动内容里的坐标」，scrollX/scrollY 是实际滚到的位置（滚到头了会比 sx/sy 小，界面按实际值裁）。
 * 没标出来（旧模块、空页面）就退回整个滚动区的尺寸，至少不报错。
 */
function applyPaperState(sx, sy) {
  const stageRect = stage.getBoundingClientRect();
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const element of stage.querySelectorAll("[data-zcode-content]")) {
    const rect = element.getBoundingClientRect();
    const width = Math.max(rect.width, element.scrollWidth || 0);
    const height = Math.max(rect.height, element.scrollHeight || 0);
    if (!(width > 0) || !(height > 0)) continue;
    left = Math.min(left, rect.left);
    top = Math.min(top, rect.top);
    right = Math.max(right, rect.left + width);
    bottom = Math.max(bottom, rect.top + height);
  }
  const content =
    right > left && bottom > top
      ? {
          x: left - stageRect.left + stage.scrollLeft,
          y: top - stageRect.top + stage.scrollTop,
          width: right - left,
          height: bottom - top,
        }
      : { x: 0, y: 0, width: Math.max(1, stage.scrollWidth), height: Math.max(1, stage.scrollHeight) };
  const wantedX = Number.isFinite(sx) ? sx : 0;
  const wantedY = Number.isFinite(sy) ? sy : 0;
  const maxX = Math.max(0, stage.scrollWidth - stage.clientWidth);
  const maxY = Math.max(0, stage.scrollHeight - stage.clientHeight);
  stage.scrollTo({ left: Math.max(0, Math.min(wantedX, maxX)), top: Math.max(0, Math.min(wantedY, maxY)), behavior: "instant" });
  content.scrollX = stage.scrollLeft;
  content.scrollY = stage.scrollTop;
  window.__zcodeViewerContent = content;
  return content;
}

async function main() {
  const params = new URLSearchParams(location.search);
  const type = (params.get("type") || "").trim().toLowerCase();
  const src = (params.get("src") || "").trim();
  const mode = params.get("mode") || "";
  // 截图模式（mode=shot）和纸张模式（mode=paper）都不要工具条、提示遮罩；纸张模式另外按纸张窗口排版。
  const shot = mode === "shot";
  const paper = mode === "paper";
  const requestedPage = Number.parseInt(params.get("page") || "1", 10);
  const page = Number.isFinite(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const sx = Number.parseInt(params.get("sx") || "0", 10);
  const sy = Number.parseInt(params.get("sy") || "0", 10);

  if (!src) throw new ViewerError("No document address was given (the src parameter).");
  if (type === "doc" || type === "xls" || type === "ppt") {
    throw new ViewerError(`The old .${type} format isn't supported yet. Save it as .${type}x first.`);
  }
  if (!TYPE_MODULES[type]) {
    throw new ViewerError(`Unsupported document type: ${type || "(empty)"} (supported: pdf, docx, xlsx, pptx).`);
  }

  let url;
  try {
    url = new URL(src, location.href);
  } catch (error) {
    throw new ViewerError("The document address is malformed.");
  }
  // 只允许同源：界面侧用 WebViewAssetLoader 提供 /file?path=... 的虚拟地址。
  if (url.origin !== location.origin) {
    throw new ViewerError("The document address must be same-origin; it can't be loaded from an external network.");
  }

  let response;
  try {
    response = await fetch(url.href, { cache: "no-store", credentials: "omit" });
  } catch (error) {
    throw new ViewerError(`Failed to read the file: ${describeError(error)}`);
  }
  if (!response.ok) throw new ViewerError(`Failed to read the file: HTTP ${response.status}.`);
  const data = await response.arrayBuffer();
  if (!data || data.byteLength === 0) throw new ViewerError("The file is empty and has nothing to display.");

  let module;
  try {
    module = await TYPE_MODULES[type]();
  } catch (error) {
    throw new ViewerError(`Failed to load the viewer component: ${describeError(error)}`);
  }

  const ui = createUi(shot || paper);
  const pages = await module.render({ data, page, shot: shot || paper, paper, sx, sy, ui });
  ui.setPages(pages);
  // 纸张模式：滚到要取的那一块，把内容矩形写好（必须在 ready 之前——界面侧一看到 ready 就截图）。
  if (paper) applyPaperState(sx, sy);

  // 等两帧，让 canvas / 表格 / 幻灯片真正画到屏幕上，再告诉界面侧可以截图了。
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  loading.hidden = true;
  window.__zcodeViewerReady = true;
}

main().catch((error) => {
  // 各渲染模块抛出的都是英文原因，但下面这条判断只认汉字、认不出它们，所以一律会加「打开文档失败」前缀；代码和中文页保持一致。
  const ownMessage =
    error && error.name === "ViewerError"
      ? error.message
      : error && error.message && /[\u4e00-\u9fff]/.test(error.message)
        ? error.message
        : "";
  const message = ownMessage || `Failed to open the document: ${describeError(error)}`;
  if (!ownMessage) console.error(error);
  window.__zcodeShowError(message);
});
