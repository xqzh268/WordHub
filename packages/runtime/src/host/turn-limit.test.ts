import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { PiAgentHost } from "./pi-agent-host.js";

/** 模型一直调用工具，直到收到收尾提醒；返回每次请求看到的提醒条数。 */
async function run(maxTurns: number, obeys: boolean) {
  const faux = fauxProvider({
    provider: "faux",
    models: [{ id: "m" }],
  });
  const seen: number[] = [];
  faux.setResponses(
    Array.from({ length: maxTurns + 2 }, () => (context) => {
      const notices = context.messages.filter(
        (message) =>
          message.role === "user" &&
          JSON.stringify(message.content).includes("还剩"),
      ).length;
      seen.push(notices);
      return obeys && notices
        ? fauxAssistantMessage("已收尾", { stopReason: "stop" })
        : fauxAssistantMessage(fauxToolCall("look", {}), {
            stopReason: "toolUse",
          });
    }),
  );
  const models = createModels();
  models.setProvider(faux.provider);
  const host = new PiAgentHost({
    models,
    model: models.getModel("faux", "m")!,
    reasoning: "off",
    systemPrompt: "",
    maxTurns,
    tools: [
      {
        name: "look",
        label: "查阅",
        description: "查阅",
        parameters: Type.Object({}),
        execute: async () => ({
          content: [{ type: "text", text: "资料" }],
          details: {},
        }),
      },
    ],
    emit: () => {},
  });
  const error = await host.prompt("写大纲").then(
    () => undefined,
    (cause: Error) => cause.message,
  );
  return { seen, error };
}

describe("工具轮数上限", () => {
  it("剩 5 轮时提醒一次，模型据此收尾就不会被中止", async () => {
    const { seen, error } = await run(12, true);
    expect(error).toBeUndefined();
    expect(seen).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
  });

  it("不理会提醒仍按上限中止，提醒不重复", async () => {
    const { seen, error } = await run(12, false);
    expect(error).toContain("最大工具轮数");
    expect(seen).toHaveLength(12);
    expect(seen.at(-1)).toBe(1);
  });
});
