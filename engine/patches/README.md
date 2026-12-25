# 对上游源码的补丁

`upstream/`（ZCode 源码）不进仓库，构建前要自己 clone。我们对它的改动放这里，**构建时自动打上**：

- `engine/build-engine.mjs` 开头的 `applyUpstreamPatches()`：按文件名顺序逐个 `git apply`；
  已经打过的（`git apply --reverse --check` 能过）跳过；两边都对不上就报错，不带着半套改动去构建。
- 补丁只改少量、集中的文件。现在有六个（不含已经退役的 0002）：
  - `0001-toolset-order-and-probe.patch`：工具清单稳定排序、指纹探针、可选会话冻结（见 `docs/02` 的「工具清单与缓存」）。
  - （`0002-git-snapshot-isomorphic-git.patch` 在 1.6.2 退役：手机上有了真的 git 命令，上游本来就会用 git 取快照，不需要退路。
    从上游源码里撤掉的办法：`git apply --reverse` 那份补丁；已经撤过了。）
  - `0003-agent-and-session-idle-reclaim.patch`（1.6.1）：照官方那套空闲回收改，数值比官方收紧——会话常驻池
    8/16/10 分钟 → 2/4/5 分钟；智能体进程本身 30 分钟没请求整棵回收（官方永不回收）；插件管理那个进程 10 分钟。
    判定条件一个没改（没在跑、没有待确认、没有排队、没有界面在订阅才算空闲），所以正在用的不会被收。
    三个数各有环境变量可调：`ZCODE_SESSION_RESIDENT_TARGET` / `_HIGH_WATER` / `_IDLE_MS`、
    `ZCODE_AGENT_IDLE_TIMEOUT_MS`、`ZCODE_PLUGIN_AGENT_IDLE_TIMEOUT_MS`（见 `docs/1.6.1-方案与进度.md` 2.7）。
  - `0004-watch-idle-reclaim.patch`（1.6.5）：「有人在看」的工作区不按空闲回收。1.6.1 那条 30 分钟回收只数在飞的请求，
    界面一直开着看一个任务并不产生请求，所以停久了照样被收掉，之后界面拿旧订阅发消息就被拒（`proto.sessionNotFound`，
    2026-12-11 用户反馈「页面停久了就不动了」）。这里给进程管理器加一个「谁在被看着」的集合：界面进前台且开着某个任务时
    通过 `setWorkspaceWatch` 报上来，到点就不收、重新计时；退到后台或换任务就去掉，照常回收。
    判定条件别的没动；没有客户端来报（老客户端、命令行）时行为和以前一样。
  - `0005-disable-offpeak-tools.patch`（1.7.4）：让 `zcodeAgentService.ts` 里的 `isOffPeakToolSupported()` 恒返回 `false`，
    模型看不到 `OffPeakCreate` / `OffPeakList` 两个闲时任务工具（安卓没有这个功能的界面和调度）。
    只改判定函数一处，不动动态工作流工具（`Workflow` / `CreateWorkflow` / `AmendWorkflow` / `ResumeWorkflowRun` / `EvalWorkflowSnippet`）。
    改的是上游源码，构建后要**全量重编引擎**（`node engine/build-engine.mjs`，不能 `--skip-build`）才生效。
  - `0006-document-edit-single-approval.patch`（1.7.8）：把 `document_edit` 标成 `alwaysAsk` 且不允许记忆放行；
    权限服务在 `allowAlways=false` 时不再采用会话免确认规则，build / guarded / yolo / plan 都逐次确认。
  - `0007-notification-existing-only.patch`（1.7.8）：为被动通知观察补齐 `existing-only` 的 Host、wire capability 与 CLI 原子守卫；
    runtime 不存在或会话不在 live 状态只返回 unavailable，不启动进程、不 cold resume 历史 session，普通订阅默认行为不变。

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
