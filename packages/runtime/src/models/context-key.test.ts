import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createRunExecutor } from "../runs/executor.js";

/** 记录收到的密钥，一律拒绝。 */
async function listen() {
  const keys: Array<string | undefined> = [];
  const server = http.createServer((request, response) => {
    keys.push(request.headers.authorization);
    response.writeHead(401).end("{}");
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const { port } = server.address() as AddressInfo;
  return { keys, server, url: `http://127.0.0.1:${port}/v1` };
}

it("检测上下文时，已保存的密钥只发给已保存的站点", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-context-key-"));
  const home = await listen();
  const other = await listen();
  const messages: Array<Record<string, unknown>> = [];
  const executor = createRunExecutor({
    storageRoot: path.join(root, "store"),
    workspaceRoot: process.cwd(),
    post: (message) => messages.push(message),
  });
  const handle = (request: Record<string, unknown>) =>
    executor.handle({ requestId: "r", ...request } as Parameters<
      typeof executor.handle
    >[0]);
  const detect = (extra: Record<string, unknown>) =>
    handle({
      type: "settings.detectContextWindow",
      provider: "relay",
      model: "no-such-model",
      api: "openai-completions",
      savedApiKey: "saved-secret",
      ...extra,
    });
  try {
    await executor.ready;
    await handle({ type: "credentials.sync", keys: { relay: "saved-secret" } });
    await handle({
      type: "settings.addProvider",
      custom: {
        id: "relay",
        label: "中转",
        baseUrl: home.url,
        api: "openai-completions",
        models: [{ id: "no-such-model" }],
      },
    });
    await detect({});
    await detect({ baseUrl: `${home.url}/` });
    expect(new Set(home.keys)).toEqual(new Set(["Bearer saved-secret"]));

    await detect({ baseUrl: other.url });
    expect(other.keys.length).toBeGreaterThan(0);
    expect(new Set(other.keys)).toEqual(new Set([undefined]));

    other.keys.length = 0;
    await detect({ baseUrl: other.url, apiKey: "typed" });
    expect(new Set(other.keys)).toEqual(new Set(["Bearer typed"]));
    expect(JSON.stringify(messages)).not.toContain("saved-secret");
  } finally {
    executor.close();
    for (const { server } of [home, other]) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    await rm(root, { recursive: true, force: true });
  }
});
