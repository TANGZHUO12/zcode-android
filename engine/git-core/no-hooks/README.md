# 这个目录是空的，故意的

真 git 默认会跑仓库里的 `.git/hooks/*`（提交前检查、格式化这些）。这一版**默认不让它跑**：

- 后端自己的做法是「项目里的钩子要用户逐条信任之后才执行」（`workspace-hook-trust-evaluation.ts`：没信任的是
  `pending_trust`，不放行）。钩子是会自动执行的脚本，和用户亲手敲一条命令不是一回事。
- git 的钩子是 git 自己 `execve` 出去的，不经过 `bash -c`，所以护栏的「命令文本检查」看不到它的内容；
  能管到它的是原生护栏（按真实路径判文件访问、起进程时按动作过命令底线）。

所以启动时会把全局的 `core.hooksPath` 指到这个空目录（`engine/git-tools.mjs`，用户自己设过就不动）。
要用某个仓库的钩子，由用户同意之后在那个仓库里打开：

    git config core.hooksPath .git/hooks

注意：有些前端项目（husky 之类）会自己在仓库的 `.git/config` 里写好 `core.hooksPath`，那种仓库的钩子仍然会跑——
这是 git 自己的行为，技能里会写明。
