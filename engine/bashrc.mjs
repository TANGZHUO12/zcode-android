// ~/.bashrc 里由引擎维护的那几段。
//
// 智能体的每条命令是 `bash -c "source 快照; …"`，快照是上游用登录 shell 生成的，会带上登录 shell 里定义的函数
// （上游自己注入的 find()、grep() 就是这么进来的）。所以要让模型能直接写 `zc build`、`pnpm add`，就把函数写进
// ~/.bashrc。每一段以自己的标记行开头，说明写在这一段里；文件里别的内容原样保留。
//
// 每次启动各段都会重新生成：函数文件是整份生成的，改了版本也要让 ~/.bashrc 那一段跟着指过去。
// 这几段没有顺序要求——找自己那一段时只认自己的标记，到下一个标记（或文件末尾）为止。
const MARKER_PREFIX = "# zcode-android-";

/**
 * 把 [existing] 里的 [marker] 那一段换成 [lines]（放在文件末尾），别的内容原样保留。返回新的全文。
 * [marker] 是那一段第一行的开头，例如 "# zcode-android-build-tools"。
 */
export function withMarkedBlock(existing, marker, lines) {
  const kept = [];
  let skipping = false;
  for (const line of String(existing ?? "").split("\n")) {
    if (skipping) {
      // 跳过自己那一段：遇到下一段的标记就停下，那一段不是自己的。
      if (line.startsWith(MARKER_PREFIX)) skipping = false;
      else continue;
    }
    if (line.startsWith(marker)) {
      skipping = true;
      continue;
    }
    kept.push(line);
  }
  const head = kept.join("\n").trimEnd();
  const block = [marker, ...lines].join("\n");
  return head ? `${head}\n\n${block}\n` : `${block}\n`;
}
