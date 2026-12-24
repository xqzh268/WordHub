// 本地假服务商（Anthropic Messages 流式协议）：记录每次请求全文，按 answer 给出文字答复。
import http from "node:http";

export async function startFakeRelay(answer) {
  const requests = [];
  const server = http.createServer(async (request, response) => {
    let raw = "";
    request.setEncoding("utf8"); // 否则汉字跨块时会被拆成乱码
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const text = JSON.stringify([body.system, body.messages]);
    requests.push(text);
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (data) =>
      response.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
    send({
      type: "message_start",
      message: {
        id: "m",
        type: "message",
        role: "assistant",
        model: "small",
        content: [],
        usage: { input_tokens: 100, output_tokens: 1 },
      },
    });
    send({
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    });
    send({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: answer(text) },
    });
    send({ type: "content_block_stop", index: 0 });
    send({
      type: "message_delta",
      delta: { stop_reason: "end_turn" },
      usage: { output_tokens: 20 },
    });
    send({ type: "message_stop" });
    response.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    requests,
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
