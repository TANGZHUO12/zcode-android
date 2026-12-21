# 来源与许可

这一份是从上游 ZCode **原样复制**的内置技能，不是我们写的：它教模型怎么写工作流脚本（`CreateWorkflow` 那一套工具的接口、
规则、字段都在里面），并且是那些工具的「技能门」点名的技能——模型在本会话里读过它，`CreateWorkflow`、`AmendWorkflow`、
`SaveWorkflow`、`EvalWorkflowSnippet` 才肯接受脚本。手机上的引擎包以前没带它，所以模型写工作流只能自己猜（2026-12-09 补上）。

- 来源：ZCode v4.0.0（`a4b4445`，2026-11-23），`apps/zcode-cli/packages/bundled-skills/skills/dynamic-workflows/`
- 许可证：Apache-2.0（全文和上游的声明在引擎包的 `licenses/` 里）
- 复制日期：2026-12-09。**正文（文件头以下的全部内容）一个字都没有改，以后也不要在这里改**——手机上的规矩写在「涂鸦zcode使用引导」里。
- **只有 `SKILL.md` 文件头的两行说明译成了中文**（2026-12-10，用户要求）：`description` 就是「设置 → 技能」里显示的那段话，
  `when_to_use` 会进给模型的技能清单；其余十四份内置技能的说明都是中文，只有这份是英文。`name` 不动（技能门按名字认），
  两个值仍然是单行的双引号串（上游按「每行一个键」读文件头）。
- 它很长（三个文件共 3500 多行）：模型是用到时才通过技能工具读它，不占平时的上下文。

升级上游时：`examples.md`、`patterns.md` 直接换成新的；`SKILL.md` 的正文换成新的，再把新的 `description` / `when_to_use`
重译一遍，然后更新下面两组哈希。

下面三个文件（现在这一份）的 sha256，`tools/test-builtin-skills.cjs` 每次都核对，对不上就说明有人动过：

```
af06a1dc219c65ac1baf8e38f2eaf49c5c52ad4775050323976b7f9359ccfd7f  SKILL.md
368833dd1540aa089dcbdc1728adea62fd5a3d32029fbed7ab99e708ac8b2efa  examples.md
fa8decc907e2f43fc2efdb99321a0063e0812af3f1b506d4a8baf56c16c462f5  patterns.md
```

`SKILL.md` 文件头以下的部分（正文）单独再钉一个哈希，它和上游原件按同一种切法算出来的一样——说明改了不要紧，正文不行：

正文（文件头以下）的 sha256：`8ecce76bec2b67848ccc0338a01a43ba01e847c813155386aae67fe6e74f5737`

上游原件（说明还是英文的那一份）的 sha256：`ec05f5592924a58b13979918af1fe121192e6a1607075dafe26e02a3f8ad0641`
