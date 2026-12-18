---
name: zcode-browser
description: 用 App 内置的浏览器打开网页、读页面内容、点击、输入和滚动，把网页转成 PDF，把页面画成图给自己看（browser_screenshot）、管理自己的标签页（browser_tabs），把文档画成图或转成 PDF（document_screenshot / document_pdf）；要录一段操作过程时，可以请用户按浏览器里的「录屏」按钮，再读存下来的文件。要看网页、查资料、操作网页上的东西、检查页面或文档长什么样、存成 PDF 时用这一组工具（13 个）。
---

# 内置浏览器

这个 App 的内置浏览器是界面里的一个面板，由下面十三个工具操作（`document_screenshot`、`document_pdf` 只是借这条桥画/转文档，不碰网页和标签页）：

| 工具 | 做什么 | 参数 |
|---|---|---|
| `browser_open` | 打开一个网址，等页面加载完（最多等 15 秒，没加载完也按现状返回）。落在**你自己当前的标签**里；用户正在看自己的页面时不会被切走 | `url`（http / https 都可以，明文 http 也放行、公网优先 https；本地开发服务器 `http://127.0.0.1:<端口>`、`http://localhost:<端口>` 也行；或者本地 HTML 文件的绝对路径——只能在用户允许浏览器看的范围里：App 自己的目录、Download 文件夹，设置里选「整个存储」时不限）、`newTab`（可选：新开一个自己的标签） |
| `browser_read` | 读页面的文字和能点的元素；每个元素带一个 `ref` | `maxChars`（可选，默认 8000） |
| `browser_click` | 点一个元素 | `ref` 或 CSS `selector` |
| `browser_type` | 往输入框里填字，可以顺手回车 | `ref` 或 `selector`、`text`、`submit` |
| `browser_scroll` | 上下滚动，或者滚到顶 / 底 | `deltaY` 或 `to`（top / bottom） |
| `browser_state` | 现在页面的地址和标题；页面打不开时有 `lastError`（比如 `HTTP 404`） | 无 |
| `browser_pdf` | 把网页转成 PDF 文件 | `format`、`landscape`、`scale`、`pages`、`margins` |
| `browser_screenshot` | 把当前页面画成图：图直接随结果发给你，同时存成 PNG | `fullPage`（截整页的长图）、`width`（只在后台重新加载画的时候用，320–960）。要截哪个标签：先 `browser_tabs activate` 切过去，再截——`browser_screenshot` 没有 `tabId` 参数，截的永远是你当前用的那个标签 |
| `browser_navigate` | 在当前标签里后退、前进、刷新 | `action`（back / forward / reload） |
| `browser_wait` | 等页面上出现某个元素或某段文字；到时间没等到回 `ok: false`，不报错 | `selector`、`text`（至少给一个）、`timeoutMs`（默认 10000，最长 60000） |
| `browser_tabs` | 标签页：列出、新开、关掉、切换自己当前用的 | `action`（list / new / close / activate）、`tabId` |
| `document_pdf` | 把文档（Word / Excel / PPT / PDF）或图片（png / jpg / jpeg / webp / gif / bmp）转成一份 PDF（每一页是一张图，文字不能选中；纸型 A4/Letter、横竖、缩放、页码范围、清晰度都能给；一次最多 200 页）。产物在 `.zcode/artifacts/<本次会话ID>/` | `path`、`paper`、`landscape`、`scale`、`pages`、`quality` |
| `document_screenshot` | 把一份文档（PDF / Word / Excel / PPT）的**某一页**、或者一张图片（png / jpg / jpeg / webp / gif / bmp），画成图给模型看，和在「查看」面板里看到的一样 | `path`（文档或图片的路径：工作区里的文件写相对路径，和 `read_document` 一样；Download 里的写绝对路径）、`page`（可选：PDF 的页码、PPT 的幻灯片号、Excel 的工作表序号、Word 的第几页——按分页标记切，可能和 Word 里显示的页码不同；不给是第一页）、`width`（可选，240–960，默认 960） |

## 基本做法

1. 先 `browser_open`，再 `browser_read`。
2. 要点击或输入，用 `browser_read` 给出的 `ref`；页面变了（点了、提交了）就重新 `browser_read`。
3. 不要猜 `ref`：它每次读页面都会重新编号。
4. `browser_open` 只在不会打扰用户的时候展开面板（面板没开、或者面板上显示的本来就是你的标签）；用户正在看自己的页面时，页面在你的标签里照常加载，不会把他正在看的那一页切走。面板关上之后已打开的页面还在，可以接着操作。
5. 还没打开过任何页面时，别的工具会回 `renderer_unreachable`：先 `browser_open`。ZCode 的界面没在运行时所有工具都回 `renderer_unreachable`：告诉用户打开 ZCode 再试。
6. 点了按钮以后页面是异步更新的：用 `browser_wait` 等那个元素或文字出现，再 `browser_read`。
7. 页面打不开（地址写错、网站 500）：`browser_state` / `browser_read` 的 `lastError` 里写着原因，不要反复重开同一个地址。

## 标签页：你用的是你自己的页面

- 浏览器里最多同时开 **2 个**标签。用户在面板上开的标签是用户的；你开的（`browser_open` 的 `newTab`、`browser_tabs new`）是你的。
- **你只能动自己开的标签**：关不掉、也切不了用户的页面（会回 `not_owned`）。读、点、输、截图这些工具都落在「你当前用的那个标签」上，每个结果里带着 `tabId`。
- 同一个网站要开好几个页面、或者两个任务都在用浏览器时：先 `browser_tabs list` 看一眼，自己已经有的标签就接着用（`browser_tabs activate`），不要每次都新开。开到上限会回 `too_many_tabs`：先关一个自己的；两个标签都被用户占着时你开不了，只能请用户关一个。
- 用完可以 `browser_tabs close` 把自己开的标签关掉，给用户腾地方。

## 看本地开发服务器（做网页、Vite 项目时）

- 先在命令里把开发服务器起在回环地址上（`node node_modules/vite/bin/vite.js --host 127.0.0.1`），再 `browser_open` 打开
  `http://127.0.0.1:<端口>`。装了外置 Python 的话，`python -m http.server` / Flask 绑 `127.0.0.1` 也起得来（见 `cli-python`）；装了外置 PHP 的话，PHP 写的网页 / 接口在本地跑也按 `cli-php` 走；装了「C#（外置）」的话，ASP.NET Core 项目的本地服务也按 `cli-dotnet` 走（本机监听 `127.0.0.1`；不要用 `cli_run` 跑常驻服务）。这台手机的网络配置**对明文 http 整体放行**（家里 NAS 的工具站只有 http），
  所以 `http://` 的地址技术上也能开；但公网上的网站优先用 https，明文不加密。
- 开发服务器是前台进程：用 `nohup … > 日志 2>&1 &` 放到后台，从日志里读出端口。
- 直接用 `file://` 打开带 `import` 的本地 HTML 会被浏览器按跨域拦掉，所以要走开发服务器。
- 改了代码页面会自动刷新；要确认效果就 `browser_read`，要看画面就 `browser_screenshot`。

## 看画面：自己截，用 `browser_screenshot`

- **要看看页面长什么样，自己截**：`browser_screenshot`。图会**直接随结果发给你**，不用再去读文件；同时存成一张 PNG（结果里有 `path`）。
- 什么时候用：看版面、图片、图表、样式，确认自己做的网页效果。`browser_read` 读得到的内容（文字、链接）不用截图。
- 默认只截看得见的一屏。`fullPage: true` 截整页的长图：长图会切成几片发给你，只发前 3 片（结果里 `slices` 是总片数）；要看后面的，就 `browser_scroll` 翻过去再截一屏，或者读那张 PNG。
- 你的标签正显示在面板上时，截的就是你现在操作的这个页面：点过、填过的都在。
- 你的标签没有显示出来时（用户在看自己的页面、面板关着、**App 在后台**）：不会去抢屏幕，而是把当前地址在后台重新加载画一遍，结果里 `mode` 是 `offscreen`——页面里操作过的状态（点了什么、填了什么）不会保留，登录状态是共用的。想指定宽度用 `width`（CSS 像素，默认 393）。
- **3D（WebGL）页面、或者要带着操作过的状态看的页面，要在面板显示着的时候截**：离屏那条路是把这个地址重新加载画出来的，截到的是页面刚加载、才跑了几帧的样子——你转过的视角、加载好的模型、点过的状态都不在，还在慢慢加载的模型多半是空的。先请用户打开浏览器面板（显示着你的标签），再截；不要为了让图里有内容去页面里手写 `toDataURL()`。
- 结果里的 `captureMethod` 写明图是怎么取到的：`pixelCopy` 是面板上现在的画面（WebGL、视频都在）；`capturePicture` 是面板显示着、但没拷到窗口，退到了软件绘制——WebGL 和视频的区域是空白的，把 App 留在前台、面板展开着再截一次；`offscreen` 是后台重新加载画的（就是上一条说的那种）。
- 只有「还没打开过任何页面」才回 `renderer_unreachable`：先 `browser_open`。后台截图走的是离屏渲染（`mode` 是 `offscreen`），不用请用户切回前台，也不要反复重试。
- 存下来的图在**工作区里的 `.zcode/artifacts/<本次会话ID>/`**（结果里的 `path` 是完整路径），名字是 `预览-页面标题-年月日-时分秒.png`。那里在 App 私有目录里，不会进手机相册。没有会话时（浏览器面板在没有任务的页面上用）退到 App 专属外部目录 `Android/data/…/files/Download/涂鸦zcode浏览器/`，媒体库同样不扫。

## 看文档：`document_screenshot`

- **写完 Word / Excel / PPT，或者要确认一份 PDF 长什么样**：用 `document_screenshot`，`path` 写文档的路径——工作区里的文件写相对路径（和 `read_document` 一样），Download 里的写绝对路径。它用「文件」标签里「查看」面板同一套库离屏渲染，把一页画成图，图直接随结果给你，同时存成一张 PNG。
- **`page` 指定看哪一页**（不给就是第一页）：PDF 的页码、Excel 的工作表序号、PPT 的幻灯片号、Word 的第几页（按分页标记切，可能和 Word 里显示的页码不同）。**一次只画一页**，要看几页就多调几次；超过总页数会画最后一页。
  `read_document` 说哪几页「没有文字层」（扫描页、纯图片）时，就用它逐页看那些页——这里没有 OCR，这是唯一的办法。
- **图片文件**（png / jpg / jpeg / webp / gif / bmp）也能看：`path` 写图片的路径（不用给 `page`）。`read_document` 说图片太大、没法直接发给你时，就用它。
- 文档只认 PDF、docx、xlsx、pptx；旧的 `.doc` / `.xls` / `.ppt` 画不出来，要让用户先另存为新格式。文件只能在**工作区或 Download** 里（和文件护栏同一套范围；设置里选「整个存储」时不限）。
- `width` 可选（240–960，默认 960），是画布宽度，不影响文件本身。
- 它不碰网页和标签页：不用先 `browser_open`，也不占你的标签、不依赖面板显示。画不出来时会告诉你原因（文件不存在、格式不支持、路径不对），照它说的改。

## 录屏——要一段操作过程时请用户按按钮

- **你没有录屏的工具**：安卓的网页控件只有 App 在前台、面板显示着时才录得到，你没法保证这一点，所以这件事交给用户做。
- 浏览器面板的工具条上有「录屏」按钮：按一下开始、再按一下结束，存成一个 MP4。只录网页本身，不含浏览器外面的东西。
- 需要时这样请用户：说清楚要他做什么，例如「请点一下网页里的播放按钮，再点「录屏」，看几秒后再点一下结束，好了告诉我」。
- 用户说好了之后，在**工作区里的 `.zcode/artifacts/<本次会话ID>/`** 里按时间找最新的文件（和截图、转 PDF 在同一个会话文件夹；没有会话时是上面说的 App 专属外部目录）：

  ```bash
  ls -t .zcode/artifacts/*/*.mp4 | head -3
  ```

- 录屏是 MP4。要看里面录到了什么，用 `media` 技能的 `video_frames` 抽几帧——带时间标注的网格图直接回到你这里，你的模型不支持视频输入也能看；只是想看页面的话，在不同时刻各截一张（`browser_screenshot`）更省事。要剪辑、压缩、变速、换音轨、加字幕，也用 `media`（它做不了 GIF；用户装了外置 `ffmpeg` 的话见 `cli-ffmpeg` 技能）。
- 面板上还有一个「截图」按钮，那是给用户自己存的，也落在同一个会话文件夹里；你要看画面用它不如直接 `browser_screenshot`。

## 转 PDF

- 把当前页面整页转成 PDF：自动滚一遍整页，按纸张分页。网页很长、用户要保存或分享、要打印时用。
- **每一页是一张画面**：版面和屏幕上一样，但文字不能选中、不能搜索。用户要的是文字版 PDF 时，说明这个限制，建议用电脑浏览器的「打印 → 另存为 PDF」。
- 结果里有 `path`、`pages`（写了几页）、`totalPages`。`truncated: true` 表示页面太长，只转了前面一段。
- `scale` 大于 1 字更大、页数更多；小于 1 一页装更多内容。要拿去打印就开 `margins`（留 0.4 英寸页边距）。`pages` 挑页，写法同 Chrome：「1-3」「2」「1,3,5-7」。
- 转 PDF 要先把页面滚一遍截下来，所以 **你的标签必须正显示在面板上**。面板关着时会自动展开；但用户正在看自己的页面时不会去抢，这时它失败并回「页面没在显示」——需要看画面就改用 `browser_screenshot`（后台也能做），或者请用户打开浏览器面板。不要反复重试。读文字、点击、输入在后台照常。

## 这台手机上的限制

- 这个浏览器只有主框架：读不到跨域 iframe 里的内容；不能下载文件、不能上传文件。
