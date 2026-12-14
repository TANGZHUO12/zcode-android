# 桌面图标与常驻通知图标（1.6.7）

- 源图：`ZCode图标-涂鸦配色-五色.png`（用户 2026-12-14 给的，1024×1024，透明底）。
- 脚本：`make-icons.mjs`。用法（先 `source tools/env.sh`）：
  `node 素材/launcher/make-icons.mjs 素材/launcher/ZCode图标-涂鸦配色-五色.png /tmp/图标产物`
- 产物（都在输出目录里）：
  - `B/ic_launcher_foreground-<密度>.png` → `android/app/src/main/res/mipmap-<密度>/ic_launcher_foreground.png`（满铺版，用户选的）
  - `mono/ic_launcher_monochrome-<密度>.png` → `mipmap-<密度>/ic_launcher_monochrome.png`（主题图标层）
  - `notif/ic_stat_zcode-<密度>.png` → `drawable-<密度>/ic_stat_zcode.png`（常驻通知和任务通知的小图标）
  - `A/` 是没采用的「贴纸放深色底」版，`preview.png` 是三种桌面遮罩的预览。
- 桌面只看得到 108dp 画布中间 72dp；满铺版把彩色区正好铺到 72dp，贴纸的米白边和描边在可见范围之外。
- 状态栏的小图标安卓只认单色剪影，所以是白色的 Z。
- 依赖：`pngjs`（用 `upstream/ZCode/node_modules` 里那一份）。
