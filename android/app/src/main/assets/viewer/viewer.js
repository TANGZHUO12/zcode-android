/*
 * 文档查看页的入口：解析界面侧传进来的查询参数、取文件字节、按类型加载对应渲染模块。
 *
 * 约定（界面侧靠这三个全局变量判断结果）：
 *   index.html?type=pdf|docx|xlsx|pptx&src=<同源虚拟地址>&page=<从 1 开始>&mode=shot
 *   window.__zcodeViewerReady  第一屏画完为 true
 *   window.__zcodeViewerPages  页数 / 工作表数 / 幻灯片数
 *   window.__zcodeViewerError  失败原因（中文）
 *
 * 所有资源都用相对路径，页面不发起任何外部网络请求；文件本身走同源 fetch。
 * 每个类型的渲染模块只导出 render({ data, page, shot, ui })，返回页数。
 */

const stage = document.getElementById("stage");
const toolbar = document.getElementById("toolbar");
const notice = document.getElementById("notice");
const loading = document.getElementById("loading");

/** 参数错误用这个类型，避免再套一层「打开文档失败」。 */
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
        select.setAttribute("aria-label", part.ariaLabel || "选择");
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

/** 从异常里取一句能直接给用户看的中文原因。 */
function describeError(error) {
  if (!error) return "未知错误。";
  if (error.name === "PasswordException") return "PDF 设置了密码，无法打开。";
  if (error.name === "InvalidPDFException") return "PDF 文件损坏或格式不正确。";
  if (error.name === "MissingPDFException") return "PDF 文件不存在。";
  const message = error.message ? String(error.message) : String(error);
  return message || "未知错误。";
}

async function main() {
  const params = new URLSearchParams(location.search);
  const type = (params.get("type") || "").trim().toLowerCase();
  const src = (params.get("src") || "").trim();
  const shot = params.get("mode") === "shot";
  const requestedPage = Number.parseInt(params.get("page") || "1", 10);
  const page = Number.isFinite(requestedPage) && requestedPage > 0 ? requestedPage : 1;

  if (!src) throw new ViewerError("没有给出文档地址（src 参数）。");
  if (type === "doc" || type === "xls" || type === "ppt") {
    throw new ViewerError(`旧版 .${type} 格式暂不支持，请先另存为 .${type}x。`);
  }
  if (!TYPE_MODULES[type]) {
    throw new ViewerError(`不支持的文档类型：${type || "(空)"}（支持 pdf、docx、xlsx、pptx）。`);
  }

  let url;
  try {
    url = new URL(src, location.href);
  } catch (error) {
    throw new ViewerError("文档地址格式不正确。");
  }
  // 只允许同源：界面侧用 WebViewAssetLoader 提供 /file?path=... 的虚拟地址。
  if (url.origin !== location.origin) {
    throw new ViewerError("文档地址必须是同源地址，不能从外部网络读取。");
  }

  let response;
  try {
    response = await fetch(url.href, { cache: "no-store", credentials: "omit" });
  } catch (error) {
    throw new ViewerError(`读取文件失败：${describeError(error)}`);
  }
  if (!response.ok) throw new ViewerError(`读取文件失败：HTTP ${response.status}。`);
  const data = await response.arrayBuffer();
  if (!data || data.byteLength === 0) throw new ViewerError("文件是空的，没有可显示的内容。");

  let module;
  try {
    module = await TYPE_MODULES[type]();
  } catch (error) {
    throw new ViewerError(`查看器组件加载失败：${describeError(error)}`);
  }

  const ui = createUi(shot);
  const pages = await module.render({ data, page, shot, ui });
  ui.setPages(pages);

  // 等两帧，让 canvas / 表格 / 幻灯片真正画到屏幕上，再告诉界面侧可以截图了。
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  loading.hidden = true;
  window.__zcodeViewerReady = true;
}

main().catch((error) => {
  // 各渲染模块抛出的都是中文原因，直接显示；fetch / 脚本异常才加「打开文档失败」前缀。
  const ownMessage =
    error && error.name === "ViewerError"
      ? error.message
      : error && error.message && /[\u4e00-\u9fff]/.test(error.message)
        ? error.message
        : "";
  const message = ownMessage || `打开文档失败：${describeError(error)}`;
  if (!ownMessage) console.error(error);
  window.__zcodeShowError(message);
});
