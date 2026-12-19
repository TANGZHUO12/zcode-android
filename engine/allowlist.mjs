// 免确认清单：引擎自带的 MCP 工具里，哪些不用每次让用户点「允许」。
//
// 清单写在 ZCode 配置（~/.zcode/cli/config.json）的 permission.allowedTools 里。上游只读这一层：
// adapters/src/config/schema.ts 把文件里的 permission 原样交给运行时，adapters/src/config/index.ts 的 merge()
// 只认 config.permission.allowedTools，bootstrap/src/app/create-app.ts 建审批服务时取的也是它；
// core/src/permission/service.ts 里「工具在清单里 → 明确允许」是唯一的放行入口（通用的 MCP 工具默认都要审批）。
//
// 1.5.8 及之前，浏览器、文档、git 三个登记模块把清单写在了顶层的 allowedTools：那是 schema 放行的未知字段，
// 上游从来不读。结果是这些工具在「变更前确认」模式下第一次调用都要用户点确认（2026-12-08 查明并改正）。
// 旧版本留在顶层的那份不搬：界面从不让用户改它，里面只可能是这三个模块自己写进去的名字，而它们每次启动都会重新登记。
//
// 浏览器（browser-bridge.mjs）、文档（documents/register.mjs）、媒体（media-bridge.mjs）、CLI（cli/server.mjs）、
// 无线调试（adbwifi/register.mjs）共用这里。git 那套工具 1.6.2 起退役了，不再登记。
// python_run 不进清单：它执行的是任意代码，交给 ZCode 自己的审批。
// 密码箱（vault/register.mjs）三个工具 vault_save / vault_list / vault_delete 全部走 disallowTools：
// 没有免确认的，每次调用都要用户确认，之后界面还会自己弹密码箱密码输入窗。

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function strings(list) {
  return Array.isArray(list) ? list.filter((item) => typeof item === "string") : [];
}

/** 把 [names] 并进免确认清单。配置里其它内容原样保留；旧版本留在顶层的 allowedTools 删掉。 */
export function allowTools(config, names) {
  const permission = object(config.permission) ?? {};
  const allowed = new Set(strings(permission.allowedTools));
  for (const name of names) allowed.add(name);
  config.permission = { ...permission, allowedTools: [...allowed] };
  delete config.allowedTools;
}

/** 把 [names] 从免确认清单里拿掉（回到「要确认」）。配置里其它内容原样保留。 */
export function disallowTools(config, names) {
  const permission = object(config.permission) ?? {};
  const allowed = new Set(strings(permission.allowedTools));
  for (const name of names) allowed.delete(name);
  config.permission = { ...permission, allowedTools: [...allowed] };
  delete config.allowedTools;
}
