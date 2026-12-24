// 跟随系统代理的 Electron 回归：用 Chromium 的 --proxy-server 开关代替改动本机设置，走的是同一套代理解析。
// 服务商域名只有本地代理认识，请求成功即证明经过了代理；另查本机地址不走代理、断流重发、代理关闭后的提示。
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { _electron } from "playwright";
import { closeApp } from "./lib/close-app.mjs";
import { electronBinary, mainArgs } from "./lib/electron-target.mjs";
import { cleanAppEnv } from "./lib/test-channel.mjs";

const root = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-proxy-"));
const project = path.join(temp, "project");
fs.mkdirSync(project, { recursive: true });
const KEY = "sk-fake-proxy-000000";
const HOST = "relay.wordhub.test";

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? `  —  ${detail}` : ""}`,
  );
};

// ── 服务商：第一次写作请求答到一半就断线 ─────────────────────
let breakNext = false;
const relay = http.createServer(async (request, response) => {
  let raw = "";
  request.setEncoding("utf8"); // 否则汉字跨块时会被拆成乱码
  for await (const chunk of request) raw += chunk;
  const { pathname } = new URL(request.url, "http://relay");
  if (request.method === "GET" && pathname === "/v1/models") {
    response.writeHead(200, {
      "content-type": "application/json",
      "set-cookie": "session=1",
    });
    response.end(JSON.stringify({ data: [{ id: "proxy-model" }] }));
    return;
  }
  if (pathname !== "/v1/messages") {
    response.writeHead(404).end("{}");
    return;
  }
  const send = (data) =>
    response.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
  const reply = (text) =>
    send({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text },
    });
  response.writeHead(200, { "content-type": "text/event-stream" });
  send({
    type: "message_start",
    message: {
      id: "m",
      type: "message",
      role: "assistant",
      model: JSON.parse(raw).model,
      content: [],
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  });
  send({
    type: "content_block_start",
    index: 0,
    content_block: { type: "text", text: "" },
  });
  if (breakNext) {
    breakNext = false;
    reply("半截回答");
    setTimeout(() => response.destroy(), 100);
    return;
  }
  reply("完整回答");
  send({ type: "content_block_stop", index: 0 });
  send({
    type: "message_delta",
    delta: { stop_reason: "end_turn" },
    usage: { output_tokens: 2 },
  });
  send({ type: "message_stop" });
  response.end();
});
await new Promise((resolve) => relay.listen(0, "127.0.0.1", resolve));
const relayPort = relay.address().port;

// ── 代理：把假域名转到上面的服务商 ───────────────────────────
const proxied = [];
const proxy = http.createServer((request, response) => {
  const url = new URL(request.url);
  proxied.push({ url: request.url, cookie: request.headers.cookie });
  const upstream = http.request(
    {
      host: "127.0.0.1",
      port: relayPort,
      method: request.method,
      path: url.pathname + url.search,
      headers: request.headers,
    },
    (reply) => {
      response.writeHead(reply.statusCode, reply.headers);
      reply.pipe(response);
      reply.on("error", () => response.destroy());
      reply.on("aborted", () => response.destroy());
    },
  );
  upstream.on("error", () => response.destroy());
  request.pipe(upstream);
});
await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));

const env = cleanAppEnv();
for (const name of Object.keys(env))
  if (/^(https?|all|no)_proxy$|^NODE_USE_ENV_PROXY$/iu.test(name))
    delete env[name];
const app = await _electron.launch({
  executablePath: electronBinary,
  args: [
    ...mainArgs(root),
    `--user-data-dir=${path.join(temp, "appdata")}`,
    `--proxy-server=127.0.0.1:${proxy.address().port}`,
  ],
  cwd: root,
  env: { ...env, WORDHUB_WORKSPACE_ROOT: root },
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  await page
    .getByTestId("worker-status")
    .filter({ hasText: "待命" })
    .waitFor({ timeout: 30_000 });
  const invoke = (command, payload) =>
    page.evaluate(
      ([name, body]) =>
        window.wordhub.invoke(name, body).then(
          (value) => ({ value }),
          (error) => ({ error: String(error) }),
        ),
      [command, payload],
    );
  const addProvider = async (id, baseUrl) => {
    await invoke("settings.addProvider", {
      custom: {
        id,
        label: id,
        baseUrl,
        api: "anthropic-messages",
        models: [{ id: "proxy-model" }],
      },
    });
    await invoke("settings.setCredential", { provider: id, secret: KEY });
  };
  await addProvider("via-proxy", `http://${HOST}/v1`);
  await addProvider("local", `http://127.0.0.1:${relayPort}/v1`);

  for (let round = 0; round < 2; round += 1) {
    const { value, error } = await invoke("settings.fetchModels", {
      baseUrl: `http://${HOST}/v1`,
      api: "anthropic-messages",
      provider: "via-proxy",
    });
    if (round === 0)
      check(
        "拉取模型列表经过系统代理",
        value?.models?.[0]?.id === "proxy-model" && proxied.length > 0,
        error,
      );
  }
  check(
    "不保存、不回传服务商的 Cookie",
    proxied.every((item) => !item.cookie),
  );

  const viaProxy = await invoke("settings.testConnection", {
    provider: "via-proxy",
  });
  check(
    "模型调用经过系统代理",
    viaProxy.value?.ok && proxied.some((i) => i.url.includes("/v1/messages")),
    JSON.stringify(viaProxy),
  );

  const before = proxied.length;
  const local = await invoke("settings.testConnection", { provider: "local" });
  check(
    "本机地址的服务商不走代理",
    local.value?.ok && proxied.length === before,
    JSON.stringify(local),
  );

  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [folder],
    });
  }, project);
  await page.getByTestId("new-project").click();
  await page.getByTestId("new-project-choose-folder").click();
  await page.waitForFunction(
    async () =>
      (await window.wordhub.invoke("workspace.getSnapshot")).projectId,
  );
  const saved = await invoke("settings.setAgentModel", {
    agentId: "planner",
    model: { provider: "via-proxy", id: "proxy-model", reasoning: "off" },
  });
  if (saved.error) throw new Error(saved.error);
  breakNext = true;
  await page.getByTestId("composer-input").fill("@纲领 你好");
  await page.getByTestId("send").click();
  await page.getByText("完整回答").first().waitFor({ timeout: 20_000 });
  check(
    "经代理的回答中途断线后自动重发，半截文字已撤回",
    !breakNext && (await page.getByText("半截回答").count()) === 0,
  );

  proxy.closeAllConnections();
  await new Promise((resolve) => proxy.close(resolve));
  const down = await invoke("settings.fetchModels", {
    baseUrl: `http://${HOST}/v1`,
    api: "anthropic-messages",
    provider: "via-proxy",
  });
  check(
    "代理关闭后提示检查代理软件",
    Boolean(down.error?.includes("请检查代理软件")),
    JSON.stringify(down),
  );
  check("错误信息不含密钥", !JSON.stringify([viaProxy, down]).includes(KEY));
} catch (error) {
  check("脚本异常", false, String(error?.stack ?? error));
} finally {
  await closeApp(app);
  proxy.close();
  relay.closeAllConnections();
  relay.close();
  await fs.promises.rm(temp, { recursive: true, force: true }).catch(() => {});
}
process.exit(failed ? 1 : 0);
