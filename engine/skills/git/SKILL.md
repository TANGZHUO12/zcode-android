---
name: git
description: 在这台手机上做版本管理、和 GitHub / Gitee 上的仓库同步时用。这里没有 git 命令，用九个 git_ 开头的工具；说明写清楚怎么开始一个仓库、怎么提交、怎么推到远端（要先保存凭据）、冲突怎么处理，以及哪些 git 功能这里没有。
---

# 版本管理

这台手机上没有 `git` 命令。**不要写 `git …` 命令**（会提示找不到），用下面的工具。它们是一套纯 JS 的 git，直接读写仓库里的 `.git` 目录，电脑上克隆下来的仓库在这里也能接着用。

| 工具 | 做什么 |
|---|---|
| `git_init` | 把目录变成仓库（默认分支 main），可以同时写上远端地址 |
| `git_status` | 当前分支和改动：哪些文件新增、修改、删除，暂存了没有 |
| `git_diff` | 文件相对最近一次提交改了什么（逐行） |
| `git_log` | 提交记录 |
| `git_commit` | 把改动放进一次提交；不给 `files` 就是全部改动 |
| `git_branch` | 分支的列出、新建、切换、删除，把另一个分支合进当前分支 |
| `git_clone` | 把远端仓库拿到本地 |
| `git_pull` | 把远端的提交拿下来：能快进就快进，分叉了就合并 |
| `git_push` | 把本地的提交推到远端。**每次都要用户确认** |

`path` 一律写仓库的绝对路径。

## 常见做法

- **手上有一个项目，想开始做版本管理**：`git_init`（`path` 写项目目录）→ 先放一个 `.gitignore`（至少写上 `node_modules/` 和构建产物）→ `git_commit`。
- **拿一个 GitHub / Gitee 上的仓库**：`git_clone`（`url`）。默认只拿最近一次提交，要全部历史把 `depth` 写成 0。
- **日常工作**：`git_status` 看有什么改动 → 不确定具体改了什么就 `git_diff` → `git_commit`（说明写清楚改了什么、为什么）→ 要发布再 `git_push`。
- **分支**：`git_branch`（`action: "create"`，`name: "功能名"`）→ 切过去在上面提交 → 要合回主分支：先切到主分支（`action: "switch"`），再 `git_branch`（`action: "merge"`，`name` 写那个分支）。能快进就快进，分叉了就合并，有冲突时和拉取一样处理。
- **一个目录当另一个目录的远端**：`url` 或 `remoteUrl` 写本地路径也行（仓库所在的目录）。

## 推到远端之前：凭据

`git_push` 到 GitHub、Gitee 要 token。凭据保存在 `~/.zcode/git-credentials.json`，按主机：

```json
{
  "github.com": { "password": "用户的 token" },
  "gitee.com": { "password": "用户的 token" }
}
```

用户名不写会按惯例补上（GitHub 是 `x-access-token`，Gitee 是 `oauth2`）。

**没有凭据时 `git_push` 会直接告诉你缺哪个主机的凭据。** 这时：告诉用户需要一个能读写这个仓库的 token（GitHub：Settings → Developer settings → Personal access tokens；Gitee：设置 → 私人令牌）→ 用户把 token 给你 → 用写文件的工具把它写进上面那个文件 → 再推送。**写完之后不要在对话里重复这个 token。**

## 署名

提交的署名默认是「涂鸦zcode <zcode@localhost>」。用户要用自己的名字和邮箱，就写进 `~/.zcode/gitconfig.json`（`{"name": "…", "email": "…"}`），之后的提交都用它。

## 合并有冲突

`git_pull` 报「合并有冲突」时，列出来的文件里已经写进了冲突标记：`<<<<<<<` 到 `=======` 是本地这边的，`=======` 到 `>>>>>>>` 是远端的。二选一：

1. 读文件，**问用户要保留哪一边**（或者怎么合），改好之后 `git_commit`——这会自动生成一次合并提交；
2. 不要这次合并：`git_pull` 的 `abort` 写 true。

没解决之前 `git_push` 会拒绝推送。拉取之前如果工作区里还有没提交的改动，`git_pull` 会先停下来——先把改动提交了。

## 这里没有的

- 没有 rebase、submodule、hooks、stash、tag、cherry-pick。
- 远端只走 HTTPS：`git@github.com:…` 这种 SSH 地址不行，换成 `https://github.com/…`。
- 仓库很大（几万个文件）时会慢。
- GitHub 的 git 端点在有些网络下连不上（实测这台手机所在的网络就是这样），Gitee 可以。连不上时工具会明说；换网络或代理再试，不要反复重试。
- `.gitignore` 是有效的：仓库里一定要有它，否则 `node_modules` 会被当成成千上万处改动。
