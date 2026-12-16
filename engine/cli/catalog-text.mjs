// 清单（cli/state.mjs 的 CATALOG）里给设置页看的字段：displayName / description / license / memoryNote。
//
// CATALOG 本身是给模型看的（cli_list 的清单视图、拼进工具说明的已装工具状态），那边一直是中文、不动。设置页这一份按界面语言给：
// engine/i18n 里按工具名每个字段一条（catalog.<名字>.<字段>），中文表里那几条和 CATALOG 逐字一样（tools/test-i18n.mjs 核对），
// 英文表里是英文——许可名（GPL-3.0-or-later 这些）和不带中文的名字两边一样。
//
// 只在回给设置页的路上才换（optionalText 和 t() 一样，toUser 里才按语言）。清单里没有这个工具（安装记录还在、清单里已经删了）、
// 或者表里没有这一条（测试往清单里塞的临时工具），就用调用方给的原文。
import { optionalText } from "../i18n/index.mjs";

/**
 * 清单条目 [entry] 的 [field] 给设置页看的那一份。[fallback] 是没有英文可用时用的原文，不给就是清单里现在的值。
 */
export function catalogText(entry, field, fallback = entry?.[field]) {
  return (entry && optionalText(`catalog.${entry.name}.${field}`)) || fallback;
}
