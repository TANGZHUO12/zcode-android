#!/usr/bin/env node
// 测试用的模拟模型服务（OpenAI Chat Completions 兼容，支持流式和工具调用）。
// 不需要任何真实的 Key，按用户消息里的标记决定剧本，用来在真机上把对话流程完整测通：
//   没有标记        → 先输出一段思考，再回复「收到」
//   消息含 [tool]   → 调用一次 Bash 工具（echo + pwd），拿到结果后回复「命令执行完成」
//   消息含 CALLTOOL:后缀,后缀… → 按顺序各调一次名字以该后缀结尾的工具（比如 CALLTOOL:__open_editor），入参 {}
//   消息含 RUNCMD:<一段 base64> → 让模型调一次 Bash 工具跑这段 base64 解出来的命令；工具的输出回到这里时打印到本服务
//                                   的控制台（[mock-llm] tool result）。用来在 App 自己的进程里（而不是 adb 的身份）试命令。
//   消息含 [long]   → 分很多段流式输出一段长文字（看打字机效果）
//   消息含 [huge]   → 同上，但输出十几秒（看长时间的流式滚动、停止、排队）
//   消息含 [error]  → 返回 HTTP 500
//   消息含 [code]   → 回答里带两个代码块（Python、Shell，其中一行很长），用来看代码块的语法高亮、换行和复制
//
//   node tools/mock-llm.mjs            默认监听 127.0.0.1:8787
//   tools/p26.sh reverse tcp:8787 tcp:8787   让手机访问到它
import http from "node:http";

const port = Number(process.env.MOCK_LLM_PORT || 8787);
let requestCount = 0;

function pickScenario(messages) {
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const text = typeof lastUser?.content === "string" ? lastUser.content : JSON.stringify(lastUser?.content ?? "");
  //   消息含 [call:名字后缀,名字后缀…] → 按顺序各调一次 MCP 工具（名字以该后缀结尾的那个），入参是 {}；
  //   都返回后在对话里回一条每个工具的结果（测插件的界面：[call:__open_editor]）。
  // 不用方括号：方括号在 adb 的 input text 里不好打，真机上测的时候麻烦。
  const callWithArgs = /CALLTOOL:([A-Za-z0-9_:.-]+)=([A-Za-z0-9+/=]+)/.exec(text);
  if (callWithArgs) return "calljson:" + callWithArgs[1] + ":" + callWithArgs[2];
  const call = /CALLTOOL:([A-Za-z0-9_:.-]+)((?:,[A-Za-z0-9_:.-]+)*)/.exec(text);
  if (call) return "call:" + [call[1], ...call[2].split(",").filter(Boolean)].join(",");
  const run = /RUNCMD:([A-Za-z0-9+/=]+)/.exec(text);
  if (run) return "run:" + run[1];
  if (text.includes("[error]")) return "error";
  if (text.includes("[code]")) return "code";
  if (text.includes("[tool]")) return "tool";
  if (text.includes("[huge]")) return "huge";
  if (text.includes("[long]")) return "long";
  return "echo";
}

function chunk(delta, finish = null) {
  return { id: "chatcmpl-mock", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: "mock-model", choices: [{ index: 0, delta, finish_reason: finish }] };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function stream(res, pieces) {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  for (const piece of pieces) {
    if (typeof piece === "number") { await sleep(piece); continue; }
    res.write(`data: ${JSON.stringify(piece)}\n\n`);
    await sleep(40);
  }
  res.write("data: [DONE]\n\n");
  res.end();
}

const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && /\/models$/.test(req.url ?? "")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: "mock-model", object: "model", owned_by: "mock" }] }));
    return;
  }
  if (req.method !== "POST" || !/\/chat\/completions$/.test(req.url ?? "")) {
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: `mock-llm: no route for ${req.method} ${req.url}` } }));
    return;
  }
  let body = "";
  for await (const part of req) body += part;
  const request = JSON.parse(body || "{}");
  requestCount += 1;
  const scenario = pickScenario(request.messages ?? []);
  const toolResults = (request.messages ?? []).filter((m) => m.role === "tool");
  const toolResultSeen = toolResults.length > 0;
  console.log(`[mock-llm] #${requestCount} model=${request.model ?? "?"} stream=${Boolean(request.stream)} tools=${(request.tools ?? []).length} scenario=${scenario} toolResultSeen=${toolResultSeen}`);
  if (scenario === "error") {
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "mock failure (requested by [error])", type: "server_error" } }));
    return;
  }
  const first = chunk({ role: "assistant", content: "" });
  const usage = { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 };

  if (toolResultSeen) {
    // 工具的输出打出来：RUNCMD 剧本就靠这个看结果。
    for (const result of toolResults) {
      const content = typeof result.content === "string" ? result.content : JSON.stringify(result.content);
      console.log(`[mock-llm] tool result:\n${String(content).slice(0, 6000)}\n[mock-llm] end of tool result`);
    }
  }
  if (scenario.startsWith("run:") && !toolResultSeen) {
    const tool = (request.tools ?? []).find((t) => /bash/i.test(t.function?.name ?? ""));
    if (!tool) {
      await stream(res, [first, chunk({ content: "（模拟服务）请求里没有 Bash 工具可用。" }), chunk({}, "stop")]);
      return;
    }
    const command = Buffer.from(scenario.slice("run:".length), "base64").toString("utf8");
    console.log(`[mock-llm] run: ${command}`);
    const args = JSON.stringify({ command });
    await stream(res, [
      first,
      200,
      chunk({ tool_calls: [{ index: 0, id: "call_mock_bash_1", type: "function", function: { name: tool.function.name, arguments: args } }] }),
      chunk({}, "tool_calls"),
      { ...chunk({}), choices: [], usage },
    ]);
    return;
  }
  if (scenario === "tool" && !toolResultSeen) {
    const tool = (request.tools ?? []).find((t) => /bash/i.test(t.function?.name ?? ""));
    if (!tool) {
      await stream(res, [first, chunk({ content: "（模拟服务）请求里没有 Bash 工具可用。" }), chunk({}, "stop")]);
      return;
    }
    const args = JSON.stringify({ command: "echo hello-from-android && pwd && uname -m" });
    await stream(res, [
      first,
      300,
      chunk({ reasoning_content: "用户要运行一个命令，我来调用 Bash 工具。" }),
      chunk({ tool_calls: [{ index: 0, id: "call_mock_bash_1", type: "function", function: { name: tool.function.name, arguments: args } }] }),
      chunk({}, "tool_calls"),
      { ...chunk({}), choices: [], usage },
    ]);
    return;
  }

  if (scenario.startsWith("calljson:")) {
    // 带参数地调一个工具（1.4.2 起有：browser_open / browser_pdf 这种要参数的工具）。
    const [, suffix, encoded] = scenario.split(":");
    const args = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
    console.log(`[mock-llm] calljson args: ${JSON.stringify(args)}`);
    if (!toolResultSeen) {
      const tool = (request.tools ?? []).find((t) => (t.function?.name ?? "").endsWith(suffix));
      if (!tool) {
        await stream(res, [first, chunk({ content: `（模拟服务）请求里没有名字以 ${suffix} 结尾的工具。` }), chunk({}, "stop")]);
        return;
      }
      await stream(res, [
        first,
        200,
        chunk({ tool_calls: [{ index: 0, id: "call_mock_args_1", type: "function", function: { name: tool.function.name, arguments: JSON.stringify(args) } }] }),
        chunk({}, "tool_calls"),
        { ...chunk({}), choices: [], usage },
      ]);
      return;
    }
    const summary = toolResults.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)).slice(0, 4000)).join("\n\n---\n\n");
    await stream(res, [first, 300, chunk({ content: `调用完成，结果：\n\n${summary}` }), chunk({}, "stop")]);
    return;
  }
  if (scenario.startsWith("call:")) {
    const names = scenario.slice("call:".length).split(",");
    const index = toolResults.length;
    if (index < names.length) {
      const suffix = names[index];
      const tool = (request.tools ?? []).find((t) => (t.function?.name ?? "").endsWith(suffix));
      if (!tool) {
        await stream(res, [first, chunk({ content: `（模拟服务）请求里没有名字以 ${suffix} 结尾的工具。可用的：${(request.tools ?? []).map((t) => t.function?.name).join(", ")}` }), chunk({}, "stop")]);
        return;
      }
      await stream(res, [
        first,
        300,
        chunk({ tool_calls: [{ index: 0, id: `call_mock_${index}`, type: "function", function: { name: tool.function.name, arguments: JSON.stringify({}) } }] }),
        chunk({}, "tool_calls"),
        { ...chunk({}), choices: [], usage },
      ]);
      return;
    }
    const summary = toolResults.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)).slice(0, 1500)).join("\n\n---\n\n");
    await stream(res, [first, 300, chunk({ content: `调用完成，结果：\n\n${summary}` }), chunk({}, "stop")]);
    return;
  }

  if (scenario === "long" || scenario === "huge") {
    const paragraph = "这是一段用来观察流式输出效果的长文字。ZCode 的原生界面需要把模型逐字返回的内容平滑地显示出来，并且在工具调用、思考过程和正文之间保持清晰的层次。";
    // 思考文字给一段比较长的多行内容：最后一行要超过一行的宽度，才看得出标题上「一行横向刷新」的效果。
    const reasoning = [
      "用户想看长文本的流式效果。",
      "我先确认一下输出要求：分成很多段、每段几个字、慢慢输出，同时保证内容通顺、层次清楚，并且在工具调用、思考过程和正文之间保持清晰的层次。",
      "我打算把同一段话重复若干遍，中间用空行隔开，这样既能看到打字机效果，也不会让内容显得杂乱。",
    ];
    const pieces = [first, 200];
    reasoning.forEach((line, index) => {
      pieces.push(600, chunk({ reasoning_content: line + (index < reasoning.length - 1 ? "\n" : "") }));
    });
    pieces.push(800);
    const repeats = scenario === "huge" ? 24 : 1;
    for (let i = 0; i < repeats; i += 1) {
      for (const piece of paragraph.match(/.{1,6}/gu) ?? []) pieces.push(chunk({ content: piece }));
      if (i < repeats - 1) pieces.push(chunk({ content: "\n\n" }));
    }
    pieces.push(chunk({}, "stop"), { ...chunk({}), choices: [], usage });
    await stream(res, pieces);
    return;
  }

  if (scenario === "code") {
    // 第二个代码块里故意放一行很长的：关着自动换行时要能左右滑，开着时折成多行。
    const codeAnswer = [
      "冒泡排序的写法：",
      "",
      "```python",
      "def bubble_sort(items):",
      "    # 每一轮把最大的数冒到最后面",
      "    for end in range(len(items) - 1, 0, -1):",
      "        for i in range(end):",
      "            if items[i] > items[i + 1]:",
      "                items[i], items[i + 1] = items[i + 1], items[i]",
      "    return items",
      "",
      "print(bubble_sort([5, 3, 8, 1]))  # [1, 3, 5, 8]",
      "```",
      "",
      "再附一段 shell：",
      "",
      "```bash",
      "echo \"hello\" && ls -la | head -n 20 && cat /proc/version && uname -a",
      "```",
    ].join("\n");
    const pieces = [first, 300, chunk({ reasoning_content: "用户想看代码块的显示效果，我直接给两个例子。" }), 600];
    for (const piece of codeAnswer.match(/.{1,8}/gu) ?? []) pieces.push(chunk({ content: piece }));
    pieces.push(chunk({}, "stop"), { ...chunk({}), choices: [], usage });
    await stream(res, pieces);
    return;
  }

  const answer = scenario === "tool" ? "命令执行完成，输出里可以看到安卓的机器架构。" : "收到";
  await stream(res, [
    first,
    300,
    chunk({ reasoning_content: "用户要求简短回复，我直接回答。" }),
    500,
    chunk({ content: answer }),
    chunk({}, "stop"),
    { ...chunk({}), choices: [], usage },
  ]);
});

server.listen(port, "127.0.0.1", () => console.log(`mock-llm listening on http://127.0.0.1:${port}/v1`));
