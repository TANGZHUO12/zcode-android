---
name: zcode-browser
description: 用 App 内置的浏览器打开网页、读页面内容、点击、输入和滚动。要看网页、查资料、操作网页上的东西时用这一组工具。
---

# 内置浏览器

这个 App 的内置浏览器是界面里的一个面板（在对话的下半部分），由下面六个工具操作：

| 工具 | 做什么 | 参数 |
|---|---|---|
| `browser_open` | 打开一个网址，等页面加载完 | `url`（https；或者本地 HTML 文件的绝对路径——只能在用户允许浏览器看的范围里：App 自己的目录、Download 文件夹） |
| `browser_read` | 读页面的文字和能点的元素；每个元素带一个 `ref` | `maxChars`（可选，默认 8000） |
| `browser_click` | 点一个元素 | `ref` 或 CSS `selector` |
| `browser_type` | 往输入框里填字，可以顺手回车 | `ref` 或 `selector`、`text`、`submit` |
| `browser_scroll` | 上下滚动，或者滚到顶 / 底 | `deltaY` 或 `to`（top / bottom） |
| `browser_state` | 现在页面的地址和标题 | 无 |

做法：

1. 先 `browser_open`，再 `browser_read`。
2. 要点击或输入，用 `browser_read` 给出的 `ref`；页面变了（点了、提交了）就重新 `browser_read`。
3. 不要猜 `ref`：它每次读页面都会重新编号。
4. `browser_open` 会自动把界面里的浏览器面板打开，用户可以再关上；关上之后已打开的页面还在，可以接着操作。
5. 还没打开过任何页面时，别的工具会回 `renderer_unreachable`：先 `browser_open`。ZCode 的界面没在运行时所有工具都回 `renderer_unreachable`：告诉用户打开 ZCode 再试。
6. 这个浏览器只有主框架：读不到跨域 iframe 里的内容；不能下载文件、不能上传文件、不能截图。
