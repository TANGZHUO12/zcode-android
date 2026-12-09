# 来源与许可

这一份是从上游 ZCode **原样复制**的内置技能，不是我们写的：它教模型怎么写工作流脚本（`CreateWorkflow` 那一套工具的接口、
规则、字段都在里面），并且是那些工具的「技能门」点名的技能——模型在本会话里读过它，`CreateWorkflow`、`AmendWorkflow`、
`SaveWorkflow`、`EvalWorkflowSnippet` 才肯接受脚本。手机上的引擎包以前没带它，所以模型写工作流只能自己猜（2026-12-09 补上）。

- 来源：ZCode v4.0.0（`a4b4445`，2026-11-23），`apps/zcode-cli/packages/bundled-skills/skills/dynamic-workflows/`
- 许可证：Apache-2.0（全文和上游的声明在引擎包的 `licenses/` 里）
- 复制日期：2026-12-09。**一个字都没有改，以后也不要在这里改**——手机上的规矩写在「涂鸦zcode使用引导」里。
- 它很长（三个文件共 3500 多行）：模型是用到时才通过技能工具读它，不占平时的上下文。

下面三个文件的 sha256，`tools/test-builtin-skills.cjs` 每次都核对，对不上就说明有人动过：

```
ec05f5592924a58b13979918af1fe121192e6a1607075dafe26e02a3f8ad0641  SKILL.md
368833dd1540aa089dcbdc1728adea62fd5a3d32029fbed7ab99e708ac8b2efa  examples.md
fa8decc907e2f43fc2efdb99321a0063e0812af3f1b506d4a8baf56c16c462f5  patterns.md
```
