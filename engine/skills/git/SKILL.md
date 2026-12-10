---
name: git
description: 在这台手机上用真正的 git 命令做版本管理、和 GitHub / Gitee 上的仓库同步时用。讲清 clone、commit、push、pull、branch、merge、rebase、stash、submodule、tag 怎么用，https 仓库和令牌怎么配，提交者身份、钩子默认不跑、没有 ssh / git-lfs 这些边界，以及推送前要让用户确认。用户提到 git、GitHub、Gitee、提交、推送、分支、合并、克隆时看这一份。
---

# 版本管理（真 git）

这台手机上有**真的 `git` 命令**（2.56.1，随安装包带）。1.6.1 及之前的九个 `git_*` 工具已经退役，不要再用它们。
命令直接写 `git …`；脚本、Makefile 里也能用。

## 常用命令

    git init -b main                 # 新仓库，默认分支 main（~/.gitconfig 里已经设好）
    git status                       # 有什么改动（中文文件名原样显示，不会转义成 \344…）
    git diff                         # 逐行看改了什么
    git add -A                       # 全部放进暂存区（也可以只写路径）
    git commit -m "说明"              # 提交；不加 -m 会打开编辑器（默认 vi，手机上不好用，尽量带 -m）
    git log --oneline --graph        # 历史
    git branch / git switch -c 名字   # 看分支 / 新建并切过去
    git merge 名字                    # 合并到当前分支
    git rebase main                  # 变基
    git stash / git stash pop        # 暂存修改 / 取回来
    git tag -a v1 -m "说明"           # 打标签
    git submodule add <地址> <目录>    # 子模块（git-submodule 脚本随包带了）
    git worktree add ../别的目录 分支   # 工作树
    git restore --staged 文件         # 撤销暂存
    git reset --hard HEAD            # 丢掉所有未提交的改动（危险，先确认用户要这样）

提交者身份：默认是「涂鸦zcode <zcode@localhost>」（`~/.gitconfig` 里，安卓上没有系统用户信息，必须有这个）。
要换成用户自己的：

    git config --global user.name "名字"
    git config --global user.email "邮箱"

## 远端：只支持 https

    git clone https://github.com/用户名/仓库.git
    git clone --depth 1 https://…              # 只要最近一次提交（大仓库用它，快、省内存）
    git clone --filter=blob:none https://…     # 不要历史文件内容（更快）
    git remote add origin https://…
    git fetch origin
    git pull --rebase origin main
    git push origin main

**没有 ssh**：`ssh://`、`git@github.com:…` 用不了（报 `unable to find remote helper for 'ssh'`），只能 https。
**没有 git-lfs**：遇到 LFS 仓库会得到指针文件，如实告诉用户不支持。

### 令牌（推送要写权限）

两种写法，都能用：

1. **存一次，之后一直用**（推荐）：`~/.git-credentials`，一行一个主机：

       https://x-access-token:<token>@github.com
       https://oauth2:<token>@gitee.com

   或者让 git 自己记：`git credential approve`，按提示填 `protocol=https`、`host=github.com`、
   `username=x-access-token`、`password=<token>`。
   GitHub 的 username 用 `x-access-token`，Gitee 用 `oauth2`。
2. **只给这一次**：`git push https://x-access-token:<token>@github.com/…`。令牌会留在命令历史里，用完提醒用户换一个。

**令牌不要写进仓库**（不要 commit 到任何文件里）。`~/.git-credentials` 是明文，能读工作区文件的模型也读得到——这一点
用户要知道；不想留明文就让用户每次手输。报错里的地址会自动去掉账号，令牌不会出现在输出里。

### 推送前让用户确认

`git push` 是对外动作：**先把要推的分支和提交说给用户，得到同意再推**。不要自己顺手推上去。

## 钩子：默认不跑

仓库里的 `.git/hooks/*`（提交前检查、格式化这些）**默认不会执行**：全局 `core.hooksPath` 指在安装包里的一个空目录上。
这是有意的——项目里的钩子要用户信任之后才跑，和 App 自己的钩子规则一致。
用户要用某个仓库的钩子，在那个仓库里打开：

    git config core.hooksPath .git/hooks

之后这个仓库的钩子就会跑（注意：husky 这类工具会自己在仓库配置里设 `core.hooksPath`，那种仓库本来就会跑钩子）。
钩子和别的命令一样受护栏管：它起的进程在原生护栏下（按真实路径判文件访问、按动作过命令底线），
但**它的脚本内容不过命令文本检查**（git 直接 execve 脚本，不经过 `bash -c`）。

## 护栏和边界（如实说）

- 文件访问范围照旧：仓库只能建在工作区（和 `Download`）里；`git clone` 到范围外会被拒（命令文本里有越界路径）。
- 能编译、能联网（https 走 App 自带的 Node，用系统的证书）。
- **没有**：ssh、git-lfs、git-svn / git-p4、`git grep -P`（perl 正则，不编 pcre）、
  `git daemon` 那套服务端、unix socket 传输。
- 大仓库会吃内存和磁盘：优先 `--depth 1` 或 `--filter=blob:none`；`git gc` 在手机上慢，别频繁跑。
- 换行：`core.autocrlf` 没设（交给仓库自己的配置）；中文文件名默认不转义。

## 出错了怎么看

| 现象 | 多半是什么 | 怎么做 |
|---|---|---|
| `unable to find remote helper for 'ssh'` | 没有 ssh | 换 https 地址 |
| `Authentication failed` / `could not read Username` | 没有令牌，或者令牌没权限 | 按上面「令牌」配一次；推送要写权限 |
| `fatal: could not read Password … terminal prompts disabled` | 同上（这里没有终端可以输密码） | 同上 |
| `repository not found` | 地址错、私有仓库没权限 | 让用户核对地址和令牌范围 |
| `! [rejected] … (fetch first)` | 远端有你没有的提交 | `git pull --rebase` 之后再推；不要直接强推 |
| `early EOF` / `index-pack failed` | 网络断了或者包被截断 | 重新来一次；大仓库用 `--depth 1` |
| `You are on a branch yet to be born` | 仓库还没有第一个提交（子模块常见） | 先在源仓库提交 |
| `detected dubious ownership` | 一般不会出现（安卓上属主一致） | 属实再处理，不要随手加 `safe.directory=*` |
| `fatal: not a git repository` | 当前目录不是仓库 | `cd` 到仓库里，或者 `git init` |

## 和其它工具配合

- 写完文档要版本管理：`git add` + `commit` 就行；产物在 `.zcode/artifacts/<会话ID>/` 的别提交（写进 `.gitignore`）。
- 用 `pnpm` 装 `git+https://` 依赖现在能工作了（要靠这个 git）；子模块同理。
- 这个仓库里的 `.git` 和普通电脑上的一模一样，用户在电脑上接着用没有问题。
