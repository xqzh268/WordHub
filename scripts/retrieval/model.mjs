// 评测脚本直接调用测试渠道的最小封装（Anthropic Messages 协议）。渠道地址与密钥不写进任何输出。
import { redact, resolveTestChannel } from "../lib/test-channel.mjs";

/** 返回 { text, tools }；tools 是模型请求的工具调用。 */
export async function ask({
  system,
  prompt,
  tools,
  maxTokens = 4000,
  timeout = 40_000,
}) {
  const channel = resolveTestChannel();
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(`${channel.baseUrl}/v1/messages`, {
      method: "POST",
      signal: AbortSignal.timeout(timeout),
      headers: {
        "content-type": "application/json",
        "x-api-key": channel.key,
        authorization: `Bearer ${channel.key}`,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: channel.model,
        max_tokens: maxTokens,
        ...(system ? { system } : {}),
        ...(tools ? { tools } : {}),
        messages: [{ role: "user", content: prompt }],
      }),
    }).catch((error) => ({ ok: false, status: 0, text: () => error.message }));
    if (response.ok) {
      const { content } = await response.json();
      return {
        text: content
          .flatMap((block) => (block.type === "text" ? [block.text] : []))
          .join(""),
        tools: content.flatMap((block) =>
          block.type === "tool_use"
            ? [{ name: block.name, input: block.input }]
            : [],
        ),
      };
    }
    const detail = redact(String(await response.text())).slice(0, 200);
    // 渠道偶尔几分钟没有可用账号，多等一会儿。
    if (attempt >= 12 || (response.status >= 400 && response.status < 429))
      throw new Error(`模型请求失败 ${response.status}：${detail}`);
    console.error(`请求失败（${response.status}：${detail}），稍后重试`);
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(30_000, 5000 * (attempt + 1))),
    );
  }
}

/** 同时最多 size 个。测试渠道并发稍高就会返回 503，录制与生成都用 1。 */
export async function inBatches(items, size, work) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: size }, async () => {
      for (let item = queue.shift(); item; item = queue.shift())
        await work(item);
    }),
  );
}
