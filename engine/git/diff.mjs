// 行级差异：把新旧两段文字比成 git diff 那种「统一的差异」（带 @@ 行号和上下文），给模型看改了什么。
// 不引第三方库——差异算法不长，而且这样 git 这一块只多 isomorphic-git 一个外部文件。

/** 按行切开；结尾的换行不算一行。 */
export function splitLines(text) {
  const lines = text.split("\n");
  if (lines.length > 0 && lines.at(-1) === "") lines.pop();
  return lines;
}

/**
 * 新旧两边的行各一个数组，返回操作序列 [{ type: "same" | "del" | "add", a?, b? }]（a、b 是行号，从 0 起）。
 * 差异多到算不动（中间那段差异超过 maxD 步）时返回 null，调用方当成「整段替换」。
 */
export function diffLines(a, b, maxD = 600) {
  // 先去掉两边完全一样的前后缀，只比中间（绝大多数改动只在一两处，这样快很多）。
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const middle = myers(a.slice(start, endA), b.slice(start, endB), maxD);
  if (middle === null) return null;
  const ops = [];
  for (let index = 0; index < start; index += 1) ops.push({ type: "same", a: index, b: index });
  for (const op of middle) ops.push({ type: op.type, a: op.a === undefined ? undefined : op.a + start, b: op.b === undefined ? undefined : op.b + start });
  for (let index = 0; index < a.length - endA; index += 1) ops.push({ type: "same", a: endA + index, b: endB + index });
  return ops;
}

/**
 * Myers 的差异算法：每一步 d 记一行（宽 2d+1），走到终点再顺着痕迹回溯出操作序列。
 * 行号是相对传进来的那两段的。
 */
function myers(a, b, maxD) {
  const n = a.length;
  const m = b.length;
  const trace = [];
  let previous = new Int32Array(1);
  for (let d = 0; d <= maxD; d += 1) {
    const row = new Int32Array(2 * d + 1);
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (k === -d || (k !== d && previous[k - 1 + (d - 1)] < previous[k + 1 + (d - 1)])) x = previous[k + 1 + (d - 1)];
      else x = previous[k - 1 + (d - 1)] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      row[k + d] = x;
      if (x >= n && y >= m) {
        trace.push(row);
        return backtrack(trace, a, b);
      }
    }
    trace.push(row);
    previous = row;
  }
  return null;
}

function backtrack(trace, a, b) {
  let x = a.length;
  let y = b.length;
  const ops = [];
  for (let d = trace.length - 1; d >= 0; d -= 1) {
    const k = x - y;
    let previousK;
    // 往回找这一步是从哪来的：用的规矩和往前走时一样，比的是上一步（d-1）那两行的值。
    if (d === 0) previousK = 0;
    else {
      const previous = trace[d - 1];
      if (k === -d || (k !== d && previous[k - 1 + (d - 1)] < previous[k + 1 + (d - 1)])) previousK = k + 1;
      else previousK = k - 1;
    }
    const previousX = d === 0 ? 0 : trace[d - 1][previousK + (d - 1)];
    const previousY = previousX - previousK;
    while (x > previousX && y > previousY && a[x - 1] === b[y - 1]) {
      x -= 1;
      y -= 1;
      ops.push({ type: "same", a: x, b: y });
    }
    if (d === 0) break;
    if (x === previousX) {
      y -= 1;
      ops.push({ type: "add", b: y });
    } else {
      x -= 1;
      ops.push({ type: "del", a: x });
    }
  }
  return ops.reverse();
}

/**
 * 把差异写成和 git diff 一样的文字：`--- a/<文件>`、`+++ b/<文件>`、若干段 @@ … @@（每段带 [context] 行上下文）。
 * [aEndsWithNewline]、[bEndsWithNewline]：结尾有没有换行（没有的话按 git 的规矩标一行「\ No newline at end of file」）。
 * 新增的文件传 aLines = []，删除的文件传 bLines = []。
 */
export function unifiedDiff(aLines, bLines, { file, context = 3, aEndsWithNewline = true, bEndsWithNewline = true } = {}) {
  const header = [`--- ${aLines.length === 0 ? "/dev/null" : `a/${file}`}`, `+++ ${bLines.length === 0 ? "/dev/null" : `b/${file}`}`];
  // 结尾有没有换行也要算进比较里（git 就是这样：只给最后一行补上换行，也算改了它）。
  // 所以每一行都带上它结尾的换行；没换行的最后一行就不带——它和「带换行的同一行」不是同一行。
  const oldLines = terminated(aLines, aEndsWithNewline);
  const newLines = terminated(bLines, bEndsWithNewline);
  const ops = diffLines(oldLines, newLines);
  const emit = (out, prefix, line) => {
    out.push(`${prefix}${line.replace(/\n$/, "")}`);
    if (!line.endsWith("\n")) out.push("\\ No newline at end of file");
  };
  if (ops === null) {
    // 差异太多算不动：整段当成「全删全加」。
    const out = [...header, `@@ -1,${aLines.length} +1,${bLines.length} @@`];
    for (const line of oldLines) emit(out, "-", line);
    for (const line of newLines) emit(out, "+", line);
    return out;
  }

  // 先找出每一段的范围：一段从第一个改动往前 context 行开始，到最后一个改动往后 context 行结束；
  // 两段的改动之间隔着的相同行不超过 2 × context 时并成一段。
  const changes = [];
  for (let index = 0; index < ops.length; index += 1) if (ops[index].type !== "same") changes.push(index);
  if (changes.length === 0) return [];
  const hunks = [];
  let current = null;
  for (const index of changes) {
    if (current === null || index > current.last + 2 * context) {
      current = { first: index, last: index };
      hunks.push(current);
    } else {
      current.last = index;
    }
  }
  const out = [...header];
  for (const hunk of hunks) {
    const from = Math.max(0, hunk.first - context);
    const to = Math.min(ops.length - 1, hunk.last + context);
    const body = ops.slice(from, to + 1);
    // 行号从 1 起，所以各数一下这一段之前有几行。
    const oldStart = ops.slice(0, from).filter((op) => op.type !== "add").length + 1;
    const newStart = ops.slice(0, from).filter((op) => op.type !== "del").length + 1;
    const oldCount = body.filter((op) => op.type !== "add").length;
    const newCount = body.filter((op) => op.type !== "del").length;
    out.push(`@@ -${range(oldStart, oldCount)} +${range(newStart, newCount)} @@`);
    for (const op of body) emit(out, op.type === "same" ? " " : op.type === "del" ? "-" : "+", op.type === "add" ? newLines[op.b] : oldLines[op.a]);
  }
  return out;
}

/** 每一行带上它结尾的换行；没换行的结尾那一行不带。 */
function terminated(lines, ends) {
  if (lines.length === 0) return [];
  const out = lines.map((line) => `${line}\n`);
  if (!ends) out[out.length - 1] = String(lines.at(-1));
  return out;
}

/** git 的写法：只有一行是「起,1」→ 省成「起」；一行都没有是「起,0」（起要比实际大 1）。 */
function range(start, count) {
  if (count === 0) return `${start - 1},0`;
  return count === 1 ? String(start) : `${start},${count}`;
}
