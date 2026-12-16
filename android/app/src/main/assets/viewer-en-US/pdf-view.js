/*
 * PDF 查看：pdf.js 5.4.296（Apache-2.0）。
 *
 * 普通模式：按屏宽把每一页画到 canvas，页面懒渲染，底部有上一页/下一页和缩放。
 * 截图模式（mode=shot）：只画第一页，白底、无工具条、无滚动条，按视口宽度适配。
 * 纸张模式（mode=paper，document_pdf 用）：只画 page 指定的那一页，整页等比放进视口（纸张窗口），并标出内容元素；
 * 视口大小、清晰度由界面侧的离屏渲染给定（见 DocumentPdfExport）。
 *
 * pdf.js 的 worker、中文字体映射（cmaps）和标准字体都用相对本模块的绝对地址，
 * 这样在 WebViewAssetLoader 的虚拟源下也能取到，且不会碰外部网络。
 */

import * as pdfjs from "./pdfjs/build/pdf.min.js";

const MAX_DPR = 3;

/** 把一页画进 holder。holder 的宽高由 scale/zoom 决定。 */
async function renderPageInto(doc, holder, pageNumber, widthCss, dpr) {
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const ratio = base.height / base.width;
  const viewport = page.getViewport({ scale: (widthCss / base.width) * dpr });

  let canvas = holder.querySelector("canvas");
  if (!canvas) {
    canvas = document.createElement("canvas");
    holder.replaceChildren(canvas);
  }
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  holder.style.width = `${widthCss}px`;
  holder.style.height = `${Math.floor(widthCss * ratio)}px`;
  holder.dataset.ratio = String(ratio);

  const context = canvas.getContext("2d", { alpha: false });
  await page.render({
    canvasContext: context,
    canvas,
    viewport,
    intent: "display",
    background: "#ffffff",
    annotationMode: 0,
  }).promise;
  holder.dataset.rendered = "1";
  holder.querySelector(".pdf-page-error")?.remove();
}

export async function render({ data, page, shot, paper, ui }) {
  const stage = ui.stage;

  // 先看文件头。不是 PDF 的直接给出原因，不要等 pdf.js 抛它自己那句 Invalid PDF structure。
  const bytes = new Uint8Array(data);
  const header = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.length, 1024)));
  if (!header.includes("%PDF-")) throw new Error("The PDF file is damaged or in an unsupported format, so it can't be opened.");

  const workerUrl = new URL("./pdfjs/build/pdf.worker.min.js", import.meta.url).href;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

  let passwordRequested = false;
  const loadingTask = pdfjs.getDocument({
    data: bytes,
    cMapUrl: new URL("./pdfjs/cmaps/", import.meta.url).href,
    cMapPacked: true,
    standardFontDataUrl: new URL("./pdfjs/standard_fonts/", import.meta.url).href,
    wasmUrl: new URL("./pdfjs/wasm/", import.meta.url).href,
    isEvalSupported: false,
    verbosity: 0,
  });
  loadingTask.onPassword = () => {
    // 手机上没有输入密码的入口，带着密码的 PDF 直接给出原因。
    passwordRequested = true;
    loadingTask.destroy();
  };

  let doc;
  try {
    doc = await loadingTask.promise;
  } catch (error) {
    console.error(error);
    if (passwordRequested) throw new Error("This PDF is password-protected, so it can't be opened.");
    throw new Error("The PDF file is damaged or in an unsupported format, so it can't be opened.");
  }

  const total = doc.numPages;
  ui.setPages(total);

  const pagesElement = document.createElement("div");
  pagesElement.className = "pdf-pages";
  stage.append(pagesElement);

  const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
  const firstPage = await doc.getPage(1);
  const firstViewport = firstPage.getViewport({ scale: 1 });
  const fallbackRatio = firstViewport.height / firstViewport.width;

  const holders = new Map();
  const makeHolder = (index) => {
    const holder = document.createElement("div");
    holder.className = "pdf-page";
    holder.dataset.page = String(index);
    holder.dataset.ratio = String(fallbackRatio);
    pagesElement.append(holder);
    holders.set(index, holder);
    return holder;
  };

  const baseWidth = () => Math.max(120, pagesElement.clientWidth || stage.clientWidth);
  let zoom = 1;

  const layoutHolder = (holder) => {
    const ratio = Number(holder.dataset.ratio) || fallbackRatio;
    const width = baseWidth() * zoom;
    holder.style.width = `${width}px`;
    holder.style.height = `${Math.floor(width * ratio)}px`;
  };

  const target = Math.max(1, Math.min(Number.isFinite(page) ? page : 1, total));
  if (!shot && page > total) ui.setNotice(`This document has only ${total} pages; jumped to the last page.`);
  else if (!shot && target > 1) ui.setNotice(`Jumping to page ${target}.`);

  // 纸张模式（document_pdf）：只画 page 指定的这一页，整页等比放进离屏视口，并标出内容元素。
  // 视口就是纸张窗口（见 DocumentPdfPlan），所以整页都落在画面里、不会被裁掉；页面自己画多大由这里算。
  if (paper) {
    const paperPage = await doc.getPage(target);
    const paperViewport = paperPage.getViewport({ scale: 1 });
    const aspect = paperViewport.height / paperViewport.width;
    const holder = document.createElement("div");
    holder.className = "pdf-page";
    holder.dataset.page = String(target);
    holder.dataset.ratio = String(aspect);
    holder.setAttribute("data-zcode-content", "");
    pagesElement.append(holder);
    const availableWidth = Math.max(120, stage.clientWidth || pagesElement.clientWidth);
    const availableHeight = Math.max(120, stage.clientHeight);
    // 整页装下（contain）：宽和高都不能超，缩放交给纸张那一侧（DocumentPdfPlan.placement）再去适配。
    const width = Math.max(1, Math.min(availableWidth, availableHeight / aspect));
    await renderPageInto(doc, holder, target, width, dpr);
    return total;
  }

  // 截图模式只建要画的那一页（page 指定的，不给就是第一页；1.6.0 起可以看任意一页），页数仍然是整份文档的页数；
  // 普通模式按 1..N 的顺序建占位，但先渲染 page 参数指定的那一页（不能把目标页插到最前面，否则滚动顺序就乱了）。
  if (shot) {
    makeHolder(target);
    layoutHolder(holders.get(target));
  } else {
    for (let index = 1; index <= total; index += 1) makeHolder(index);
    // 先按 A4 比例把占位高度铺好，滚动条才是对的；具体页渲染时再按实际比例修正。
    for (const holder of holders.values()) layoutHolder(holder);
  }

  // 第一屏：必须等它画完，viewer.js 才会置 __zcodeViewerReady。
  await renderPageInto(doc, holders.get(target), target, baseWidth() * zoom, dpr);

  if (!shot && total > 1) {
    // 其余页按需渲染，最多两页并发；同一页同一时间只排一次队。
    const queue = [];
    const pending = new Set();
    let active = 0;
    const enqueue = (index) => {
      const holder = holders.get(index);
      if (!holder || pending.has(index) || holder.dataset.rendered === "1") return;
      pending.add(index);
      queue.push(index);
    };
    const pump = () => {
      while (active < 2 && queue.length > 0) {
        const index = queue.shift();
        const holder = holders.get(index);
        if (!holder) {
          pending.delete(index);
          continue;
        }
        if (holder.dataset.rendered === "1") {
          pending.delete(index);
          continue;
        }
        active += 1;
        renderPageInto(doc, holder, index, baseWidth() * zoom, dpr)
          .catch((error) => {
            holder.dataset.rendered = "0";
            if (!holder.querySelector(".pdf-page-error")) {
              const message = document.createElement("div");
              message.className = "pdf-page-error";
              message.style.cssText =
                "position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:16px;color:#82071e;background:#fff5f5;font-size:13px;text-align:center;";
              message.textContent = `Page ${index} failed to render: ${error && error.message ? error.message : error}`;
              holder.append(message);
            }
          })
          .finally(() => {
            active -= 1;
            pending.delete(index);
            pump();
          });
      }
    };
    for (let index = 1; index <= total; index += 1) enqueue(index);

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          enqueue(Number(entry.target.dataset.page));
        }
        pump();
      },
      { root: stage, rootMargin: "700px 0px" },
    );
    for (const holder of holders.values()) observer.observe(holder);

    // 缩放之后每一页都要按新尺寸重画：清掉旧 canvas，重新排队。
    const rerenderVisible = () => {
      const stageRect = stage.getBoundingClientRect();
      for (const [index, holder] of holders) {
        layoutHolder(holder);
        holder.dataset.rendered = "0";
        const rect = holder.getBoundingClientRect();
        const visible = rect.bottom > stageRect.top - 700 && rect.top < stageRect.bottom + 700;
        if (visible) enqueue(index);
      }
      pump();
    };

    let statusFrame = 0;
    const updateStatus = () => {
      statusFrame = 0;
      const stageTop = stage.getBoundingClientRect().top + 8;
      let current = target;
      let nearest = Infinity;
      for (const [index, holder] of holders) {
        const rect = holder.getBoundingClientRect();
        if (rect.top <= stageTop && rect.bottom > stageTop) {
          current = index;
          nearest = -1;
          break;
        }
        const distance = Math.abs(rect.top - stageTop);
        if (distance < nearest) {
          nearest = distance;
          current = index;
        }
      }
      ui.setStatus(`Page ${current} / ${total}`);
    };
    const onScroll = () => {
      if (statusFrame) return;
      statusFrame = requestAnimationFrame(updateStatus);
    };
    stage.addEventListener("scroll", onScroll, { passive: true });

    const goTo = (index) => {
      const clamped = Math.max(1, Math.min(index, total));
      const holder = holders.get(clamped);
      const top = holder.getBoundingClientRect().top - stage.getBoundingClientRect().top + stage.scrollTop;
      stage.scrollTo({ top: Math.max(0, top - 6) });
      updateStatus();
    };

    ui.setToolbar([
      { status: `Page ${target} / ${total}` },
      { spacer: true },
      { button: true, label: "Previous page", onClick: () => goTo(currentPage() - 1) },
      { button: true, label: "Next page", onClick: () => goTo(currentPage() + 1) },
      { button: true, label: "−", title: "Zoom out", onClick: () => setZoom(zoom - 0.25) },
      { button: true, label: "+", title: "Zoom in", onClick: () => setZoom(zoom + 0.25) },
    ]);

    const currentPage = () => {
      const stageTop = stage.getBoundingClientRect().top + 8;
      let current = target;
      for (const [index, holder] of holders) {
        const rect = holder.getBoundingClientRect();
        if (rect.top <= stageTop && rect.bottom > stageTop) return index;
        if (rect.top > stageTop) break;
        current = index;
      }
      return current;
    };

    const setZoom = (value) => {
      const next = Math.max(0.5, Math.min(3, Math.round(value * 100) / 100));
      if (next === zoom) return;
      zoom = next;
      rerenderVisible();
    };

    // 定位到 page 参数指定的页（第一页已经在上面画过）。
    if (target > 1) {
      const holder = holders.get(target);
      const top = holder.getBoundingClientRect().top - stage.getBoundingClientRect().top + stage.scrollTop;
      stage.scrollTop = Math.max(0, top - 6);
    }
    updateStatus();
    if (target > 1) setTimeout(() => ui.clearNotice(), 2000);
  }

  return total;
}
