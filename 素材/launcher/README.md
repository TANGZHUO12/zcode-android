# 桌面图标与常驻通知图标说明（当前入口已迁至 `素材/brand/`）

## 当前生成入口（使用这个）

当前「涂鸦打工人」品牌图标（桌面前景、主题图标单色层、通知小图标）由 LibTV 生成的品牌源图后处理脚本生成：

```bash
python3 -I 素材/brand/process_brand.py
```

- 源图与源文件 SHA-256 记录在 `素材/brand/manifest/sources.json`（脚本只读源图，不改源文件字节）。
- 当前产物（写入 `android/app/src/main/res/` 对应位置）：
  - `mipmap-<密度>/ic_launcher_foreground.png` → 自适应图标前景（`ic_launcher.xml` 引用）
  - `mipmap-<密度>/ic_launcher_monochrome.png` → 主题图标单色层（`ic_launcher.xml` 引用）
  - `drawable-<密度>/ic_stat_zcode.png` → 常驻通知与任务通知小图标（资源 ID 不变）
  - `drawable-nodpi/brand_mark.png`、`brand_variant_doodle.png`、`brand_variant_watercolor.png` → App 内品牌标
- 生成后校验清单写入 `素材/brand/manifest/processed.json`、`hashes.sha256`、`validation.json`，预览图在 `素材/brand/out/brand-preview.png`。
- `android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml` 只组合上述资源与底色 `icon_bg`（`#1B2A3A`，与 `process_brand.py` 的 `NAVY` 一致），不要手改文件引用，也无需随 `process_brand.py` 改 XML。

## 历史归档（不要再运行来覆盖现行图标）

下面两项属于 **1.6.7「时尚涂鸦 Z」旧图标**的历史资料，只作回溯保留：

- 历史源图：`ZCode图标-涂鸦配色-五色.png`（2026-12-14 的 Z 贴纸原图）。
- 历史脚本：`make-icons.mjs`（把 Z 贴纸做成旧桌面 Z 图标与白色 Z 通知小图标）。**已加默认拒绝运行的防误触守卫**；
  若误运行它而不加专用开关，会直接退出，不会把当前「涂鸦打工人」图标盖回 Z。
- 仅在明确需要复现 1.6.7 历史产物时，显式传 `--allow-legacy-z-icon` 并输出到**临时目录**（如 `/tmp/legacy-icons`）查看，**不要写回 `android/app/src/main/res`**：
  `node 素材/launcher/make-icons.mjs --allow-legacy-z-icon 素材/launcher/ZCode图标-涂鸦配色-五色.png /tmp/legacy-icons`
- 历史脚本曾依赖 `upstream/ZCode/node_modules` 里的 `pngjs`，该依赖仅在旧源码 checkout 中存在。

如改了品牌源图或图标视觉，请更新 `素材/brand/` 下的源图 manifest 并重新运行 `process_brand.py`，不要回退用本目录的历史脚本。
