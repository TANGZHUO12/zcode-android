/*
 * PPT 查看：@aiden0z/pptx-renderer 1.2.4（Apache-2.0，浏览器版里已经带了 JSZip 和 ECharts）。
 *
 * 它是上游桌面界面渲染 PPT 用的同一个库，输出 HTML/SVG DOM，不依赖 React。
 * 普通模式：一屏一张，按 16:9 / 4:3 的原始比例缩放到屏宽，底部上一张/下一张，左右滑动也能翻。
 * 截图模式：只画第一张幻灯片，白底、无工具条、无滚动条。
 * 纸张模式（mode=paper，document_pdf 用）：只画 page 指定的那一张，标出内容元素（尺寸由渲染器按容器宽度算）。
 * pdfjs: false —— 不启用 EMF 里嵌 PDF 的兜底预览，避免任何额外的文件请求。
 */

import { PptxViewer, RECOMMENDED_ZIP_LIMITS } from "./vendor/pptx-renderer.js";

export async function render({ data, page, shot, paper, ui }) {
  const stage = ui.stage;

  // .pptx 是 zip 包。旧版 .ppt（OLE 复合文档）和损坏文件先在这里给出原因。
  const bytes = new Uint8Array(data);
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Error("This is the old .ppt format, which isn't supported yet. Save it as .pptx first.");
    throw new Error("The PowerPoint file is damaged or not in .pptx format, so it can't be opened.");
  }

  const host = document.createElement("div");
  host.className = "pptx-host";
  stage.append(host);

  let slideError = null;
  let viewer;
  try {
    viewer = await PptxViewer.open(data, host, {
      fitMode: "contain",
      pdfjs: false,
      zipLimits: RECOMMENDED_ZIP_LIMITS,
      lazyMedia: false,
      lazySlides: false,
      renderMode: "slide",
      onSlideError: (index, error) => {
        slideError = { index, error };
      },
    });
  } catch (error) {
    console.error(error);
    throw new Error("The PowerPoint file is damaged or in an unsupported format, so it can't be opened.");
  }

  const total = viewer.slideCount;
  if (total === 0) throw new Error("The PowerPoint file has no slides.");
  ui.setPages(total);

  const reasonOf = () => {
    if (!slideError) return "";
    console.error(slideError.error);
    return `Slide ${slideError.index + 1} failed to render and can't be displayed.`;
  };

  // 打开时已经渲染了第一张；这张失败要直接报错，不能把红框当成正常页面。
  if (slideError) throw new Error(reasonOf());

  let current = 1;

  const show = async (index) => {
    const clamped = Math.max(1, Math.min(index, total));
    slideError = null;
    await viewer.goToSlide(clamped - 1);
    current = clamped;
    if (slideError) throw new Error(reasonOf());
    ui.setStatus(`Slide ${current} / ${total}`);
  };

  if (shot || paper) {
    // 截图 / 纸张模式画 page 指定的那一张（不给就是已经画好的第一张）；页数仍然报整份 PPT 的幻灯片数。
    const wanted = Math.max(1, Math.min(Number.isFinite(page) ? page : 1, total));
    if (wanted > 1) await show(wanted);
    // 纸张模式还要标出内容元素：这一张幻灯片就是纸上的一页（尺寸由渲染器按容器宽度算，见 viewer.css 的 html.paper）。
    if (paper) host.setAttribute("data-zcode-content", "");
    return total;
  }

  const target = Math.max(1, Math.min(Number.isFinite(page) ? page : 1, total));
  if (target > 1) {
    try {
      await show(target);
    } catch (error) {
      throw new Error(error && error.message ? error.message : error);
    }
  } else {
    ui.setStatus(`Slide 1 / ${total}`);
  }

  if (total > 1) {
    ui.setToolbar([
      { status: `Slide ${current} / ${total}` },
      { spacer: true },
      { button: true, label: "Previous slide", onClick: () => show(current - 1).catch((error) => ui.fail(error.message)) },
      { button: true, label: "Next slide", onClick: () => show(current + 1).catch((error) => ui.fail(error.message)) },
    ]);

    // 左右滑动翻页。只认单指、横向位移明显大于纵向的滑动，避免和页面缩放冲突。
    let startX = 0;
    let startY = 0;
    let tracking = false;
    stage.addEventListener(
      "touchstart",
      (event) => {
        if (event.touches.length !== 1) {
          tracking = false;
          return;
        }
        tracking = true;
        startX = event.touches[0].clientX;
        startY = event.touches[0].clientY;
      },
      { passive: true },
    );
    stage.addEventListener(
      "touchend",
      (event) => {
        if (!tracking) return;
        tracking = false;
        const touch = event.changedTouches[0];
        if (!touch) return;
        const dx = touch.clientX - startX;
        const dy = touch.clientY - startY;
        if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
        show(dx < 0 ? current + 1 : current - 1).catch((error) => ui.fail(error.message));
      },
      { passive: true },
    );
    // 桌面浏览器里没有手指，方向键也能翻。
    window.addEventListener("keydown", (event) => {
      if (event.key === "ArrowLeft") show(current - 1).catch((error) => ui.fail(error.message));
      if (event.key === "ArrowRight") show(current + 1).catch((error) => ui.fail(error.message));
    });
  }

  return total;
}
