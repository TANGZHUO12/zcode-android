# 内置 YQ 安全入口

本目录是 `local.zcode/yq-safe` 的 Go module，使用官方 `github.com/mikefarah/yq/v4 v4.55.1` 的 `cmd.New()`，不复制或改写官方表达式解析器。

## 文件

- `main.go`：官方 CLI 入口适配；固定安全参数，拒绝调用方修改 `--security-*`、额外文件入口和内部 shell 补全。
- `policy.go`：解析后的实际安全值复核、Android cwd 范围、普通文件/canonical path 门禁。
- `main_test.go`：安全参数和 cwd 纯逻辑回归。
- `go.mod` / `go.sum`：固定官方模块及依赖校验。

## 构建与检查

在应用根目录：

```bash
"$ZCODE_BUILD_PYTHON" -I tools/build-yq.py          # 先 source tools/env.sh；下载/校验固定输入，跑 Go 测试，构建两次并核对，写许可和 SOURCES
python3 -I tools/build-yq.py --check                # 不联网、不重编；核对当前源码、二进制、许可和 JNI 清单
```

构建目标为 `GOOS=android GOARCH=arm64 CGO_ENABLED=0`，使用 PIE、`-trimpath`、`-buildvcs=false`、`-ldflags "-s -w"` 和 `yq_nolua,yq_noshell,yq_nosh`。Go 工具链、模块和编译缓存只放 `.build/yq/` 或读取已有的官方校验缓存，不安装到系统。完整构建还会把 `LICENSES/` 与 `SOURCES.txt` 同步到 `android/app/src/main/assets/licenses/yq/`，确保许可实际随 APK 分发；`--check` 会核对两边文件集合和内容一致。

## 依赖管理

所有 Go 库在 Mac 构建时进入 `libyq.so`，手机上没有运行期下载、工具家缓存或全局 Go 依赖。未来若新增运行期组件或缓存，必须归入当前项目的「项目管理 → 项目依赖」，不得借内置名义写到其它位置。

## 安全边界

- env/file 操作固定关闭；system、write-any-path、unsafe shell 不得开启。
- 解析后的实际 flag 值必须满足安全条件，防止参数排列或 `--` 吞值绕过。
- Lua、shell、sh 输出在编译时移除。
- 不支持 from-file、split-exp-file、front-matter、自动 `.yq` 表达式文件和内部 `__complete`。
- Android 文件处理的 cwd 只能是具体项目工作区或 Download；文件是当前目录内普通非符号链接文件，canonical path 不得越界。
- 特殊文件、目录符号链接逃逸、`link/..`、伪造逻辑 PWD 均有回归。
- 这层用于防模型误用，不宣称解决本机其它进程的 TOCTOU 或预先存在的硬链接问题。

完整方案与 Mac 测试记录在本模块的桌面 `YQ/docs/` 中。
