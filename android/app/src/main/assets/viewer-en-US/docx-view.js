/*
 * Word 查看：docx-preview 0.4.0（Apache-2.0，内部用 JSZip 解压）。
 *
 * 普通模式：按文档里的分页信息（分节、显式分页符、Word 写入的 lastRenderedPageBreak）渲染成一页页，
 * 用 CSS zoom 缩到屏宽，底部可上一页/下一页。
 * 截图模式：只保留第一页，白底、无工具条、无滚动条，按视口宽度适配。
 * 纸张模式（mode=paper，document_pdf 用）：只保留 page 那一页，整页等比放进视口，并标出内容元素。
 *
 * 说明：docx-preview 不会按页面高度自动排版，分页跟随 docx 里的分页标记；
 * 连续长文如果 Word 没有写入分页标记，可能是一整页，这是库本身的限制。
 */

import { renderAsync } from "./vendor/docx-preview.js";

export async function render({ data, page, shot, paper, ui }) {
  const stage = ui.stage;

  // .docx 是 zip 包。旧版 .doc（OLE 复合文档）和损坏文件在这里就给出原因。
  const bytes = new Uint8Array(data);
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Error("This is the old .doc format, which isn't supported yet. Save it as .docx first.");
    throw new Error("The Word file is damaged or not in .docx format, so it can't be opened.");
  }

  const host = document.createElement("div");
  host.className = "docx-host";
  stage.append(host);

  // docx-preview 会把文档自带的样式塞进 styleContainer；单独放一个隐藏容器，避免清掉页面自己的样式。
  const styleHost = document.createElement("div");
  styleHost.hidden = true;
  document.head.append(styleHost);

  try {
    await renderAsync(
      new Blob([data], {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      }),
      host,
      styleHost,
      {
        className: "docx",
        inWrapper: true,
        breakPages: true,
        ignoreWidth: false,
        ignoreHeight: false,
        ignoreFonts: false,
        // 默认 true 会忽略 Word 写入的分页位置，这里打开它，分页才接近 Word 里看到的样子。
        ignoreLastRenderedPageBreak: false,
        renderHeaders: true,
        renderFooters: true,
        renderFootnotes: true,
        renderEndnotes: true,
        useBase64URL: true,
        experimental: false,
      },
    );
  } catch (error) {
    console.error(error);
    throw new Error("The Word file is damaged or in an unsupported format, so it can't be opened.");
  }

  const sections = Array.from(host.querySelectorAll(".docx-wrapper > section.docx"));
  if (sections.length === 0) throw new Error("The Word document has no content to display.");

  const wrapper = host.querySelector(".docx-wrapper");
  const pageWidth = sections[0].offsetWidth || sections[0].getBoundingClientRect().width || 794;
  const total = sections.length;
  ui.setPages(total);

  const target = Math.max(1, Math.min(Number.isFinite(page) ? page : 1, total));
  const targetSection = sections[target - 1];
  // 纸张模式：这一页的原始高度也要量（量的时候还没套 zoom），整页要装进视口高度里。
  const pageHeight = paper ? targetSection.offsetHeight || targetSection.getBoundingClientRect().height || 1123 : 0;

  /** 页面缩放到屏宽。截图模式允许略微放大，普通模式最多 1:1；纸张模式还要整页装进视口高度。 */
  const fit = () => {
    const available = paper ? stage.clientWidth || host.clientWidth : host.clientWidth || stage.clientWidth;
    if (!available || !pageWidth) return;
    const limit = shot || paper ? 1.5 : 1;
    let scale = Math.min(limit, available / pageWidth);
    if (paper && pageHeight && stage.clientHeight > 0) scale = Math.min(scale, stage.clientHeight / pageHeight);
    if (wrapper) wrapper.style.zoom = String(Math.max(0.2, Math.round(scale * 1000) / 1000));
  };

  if (shot || paper) {
    // 只显示 page 指定的那一页（不给就是第一页）：给它加个标记，样式里把别的页都藏起来、只放行带标记的。
    // 页数仍然报整份文档的页数。纸张模式还要标出内容元素（viewer.js 按它算内容矩形）。
    targetSection.classList.add("zcode-shot-page");
    if (paper) targetSection.setAttribute("data-zcode-content", "");
    fit();
    return total;
  }

  fit();
  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(() => fit());
    observer.observe(host);
  }

  if (target > 1) {
    const section = sections[target - 1];
    const top = section.getBoundingClientRect().top - stage.getBoundingClientRect().top + stage.scrollTop;
    stage.scrollTop = Math.max(0, top - 8);
  }

  if (total <= 1) return total;

  let statusFrame = 0;
  const currentPage = () => {
    const stageTop = stage.getBoundingClientRect().top + 10;
    let current = 1;
    for (let index = 0; index < sections.length; index += 1) {
      const rect = sections[index].getBoundingClientRect();
      if (rect.top <= stageTop && rect.bottom > stageTop) return index + 1;
      if (rect.top > stageTop) return Math.max(1, index);
      current = index + 1;
    }
    return current;
  };
  const updateStatus = () => {
    statusFrame = 0;
    ui.setStatus(`Page ${currentPage()} / ${total}`);
  };
  const onScroll = () => {
    if (statusFrame) return;
    statusFrame = requestAnimationFrame(updateStatus);
  };
  stage.addEventListener("scroll", onScroll, { passive: true });

  const goTo = (index) => {
    const clamped = Math.max(1, Math.min(index, total));
    const section = sections[clamped - 1];
    const top = section.getBoundingClientRect().top - stage.getBoundingClientRect().top + stage.scrollTop;
    stage.scrollTo({ top: Math.max(0, top - 8) });
    updateStatus();
  };

  ui.setToolbar([
    { status: `Page ${target} / ${total}` },
    { spacer: true },
    { button: true, label: "Previous page", onClick: () => goTo(currentPage() - 1) },
    { button: true, label: "Next page", onClick: () => goTo(currentPage() + 1) },
  ]);
  updateStatus();

  return total;
}
