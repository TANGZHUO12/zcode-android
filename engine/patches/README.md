# 对上游源码的补丁

`upstream/`（ZCode 源码）不进仓库，构建前要自己 clone。我们对它的改动放这里，**构建时自动打上**：

- `engine/build-engine.mjs` 开头的 `applyUpstreamPatches()`：按文件名顺序逐个 `git apply`；
  已经打过的（`git apply --reverse --check` 能过）跳过；两边都对不上就报错，不带着半套改动去构建。
- 补丁只改少量、集中的文件。现在有两个：
  - `0001-toolset-order-and-probe.patch`：工具清单稳定排序、指纹探针、可选会话冻结（见 `docs/02` 的「工具清单与缓存」）。
  - `0002-git-snapshot-isomorphic-git.patch`：智能体写进模型环境信息的 git 快照，在没有 git 程序的机器上用引擎带的
    isomorphic-git 来答（环境变量 `ZCODE_GIT_BUNDLE` 指着单文件时才生效；`tools/test-git-snapshot.mjs`）。

## 加/改补丁的步骤

1. 在 `upstream/ZCode` 里改源码；
2. 从仓库根目录生成：
   ```bash
   cd upstream/ZCode
   git add -N <新文件…>          # 新增的文件要先登记意图，diff 里才有
   git diff -- <文件…> > ../../engine/patches/0002-xxx.patch
   git reset -q -- <新文件…>
   ```
3. 验证正反向都能应用（改完补丁后跑一次）：
   ```bash
   cd upstream/ZCode
   git apply --reverse --check ../../engine/patches/0002-xxx.patch && git apply --reverse ../../engine/patches/0002-xxx.patch
   git apply --check ../../engine/patches/0002-xxx.patch && git apply ../../engine/patches/0002-xxx.patch
   ```
4. 升级上游后先跑一次构建：补丁打不上会明确报错，按提示重做补丁。
