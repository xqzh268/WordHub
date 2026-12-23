import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
} from "@earendil-works/pi-ai/providers/faux";
import { createRunExecutor } from "../runs/executor.js";

const agentMarkdown = `---
name: context-writer
displayName: 上下文测试写手
description: 验证完整上下文注入
model: { provider: deepseek, id: deepseek-flash, reasoning: low }
tools: []
write: none
memoryScopes: { read: [bible, outline, chapters], write: [] }
maxTurns: 1
---
只需回复完成。
`;

async function waitForRun(
  messages: Array<Record<string, unknown>>,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const deadline = Date.now() + 5000;
    const timer = setInterval(() => {
      if (messages.some((message) => message.type === "run.finished")) {
        clearInterval(timer);
        resolve();
      } else if (messages.some((message) => message.type === "run.error")) {
        clearInterval(timer);
        const failure = messages.find(
          (message) => message.type === "run.error",
        );
        reject(new Error(`运行失败：${String(failure?.error ?? "未知错误")}`));
      } else if (Date.now() >= deadline) {
        clearInterval(timer);
        reject(new Error("等待上下文注入运行结束超时"));
      }
    }, 10);
  });
}

describe("M4.2真实请求上下文注入", () => {
  it("faux模型实际收到筛选人物、完整大纲和完整句尾窗口", async () => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "wordhub-context-injection-"),
    );
    const project = path.join(root, "项目");
    await mkdir(path.join(project, ".wordhub", "agents", "context-writer"), {
      recursive: true,
    });
    await mkdir(path.join(project, ".wordhub", "bible"), { recursive: true });
    await mkdir(path.join(project, "chapters"), { recursive: true });
    await writeFile(
      path.join(project, ".wordhub", "agents", "context-writer", "AGENT.md"),
      agentMarkdown,
      "utf8",
    );
    await writeFile(
      path.join(project, ".wordhub", "bible", "outline.md"),
      "## 逐章大纲\n1. **第3章 宫门影子**\n   - 目标：找出内侍线索。\n   - 事件：韩敬突然现身。\n2. **第4章 旧案回响**\n   - 目标：取回账册。\n## 伏笔计划\n- 第3章留下的香囊在第5章回收。",
      "utf8",
    );
    await writeFile(
      path.join(project, ".wordhub", "bible", "setting.md"),
      "唐代长安，夜禁森严。",
      "utf8",
    );
    await writeFile(
      path.join(project, ".wordhub", "bible", "characters.md"),
      "# 人物档案\n\n**裴照**\n\n身份：不良人。\n\n**性格**\n\n办事谨慎。\n\n**韩敬**（主要配角）\n\n身份：不良帅。\n\n**崔七娘**\n\n身份：香料铺掌柜。",
      "utf8",
    );
    await writeFile(
      path.join(project, ".wordhub", "bible", "style.md"),
      "冷峻克制，少用解释性旁白。",
      "utf8",
    );
    await writeFile(
      path.join(project, "chapters", "第二章.md"),
      Array.from(
        { length: 70 },
        (_, index) => `第${index + 1}句：上一章线索继续向前推进。`,
      ).join(""),
      "utf8",
    );

    let seen: Array<{ role?: string; content?: unknown }> = [];
    const provider = fauxProvider({
      provider: "deepseek",
      models: [{ id: "deepseek-flash", reasoning: true }],
    });
    provider.setResponses([
      (context) => {
        seen = context.messages as Array<{
          role?: string;
          content?: unknown;
        }>;
        return fauxAssistantMessage("完成", { stopReason: "stop" });
      },
    ]);
    const models = createModels();
    models.setProvider(provider.provider);
    const messages: Array<Record<string, unknown>> = [];
    const executor = createRunExecutor({
      storageRoot: path.join(root, "store"),
      workspaceRoot: process.cwd(),
      mockModels: models,
      post: (message) => messages.push(message),
    });
    await executor.ready;
    await executor.handle({
      type: "run",
      runId: "run_context_injection",
      prompt: "请写第三章",
      projectPath: project,
      mode: "mock",
      agentId: "context-writer",
    });
    await waitForRun(messages);
    const content = seen
      .filter((message) => message.role === "user")
      .map((message) => String(message.content ?? ""))
      .join("\n");
    expect(content).toContain("第3章 宫门影子");
    expect(content).toContain("韩敬突然现身");
    expect(content).toContain("**裴照**");
    expect(content).toContain("办事谨慎");
    expect(content).toContain("**韩敬**（主要配角）");
    expect(content).not.toContain("崔七娘");
    expect(content).toContain("第70句：上一章线索继续向前推进。");
    expect(content).toContain("冷峻克制");
    expect(content).not.toContain("伏笔计划");
    executor.close();
  });

  it("多模态模型实际收到图片 ImageContent 与文本附件正文", async () => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "wordhub-attachment-injection-"),
    );
    const project = path.join(root, "项目");
    const attachmentRoot = path.join(project, ".wordhub", "attachments");
    await mkdir(path.join(project, ".wordhub", "agents", "context-writer"), {
      recursive: true,
    });
    await writeFile(
      path.join(project, ".wordhub", "agents", "context-writer", "AGENT.md"),
      agentMarkdown,
      "utf8",
    );
    await mkdir(path.join(attachmentRoot, "att_img_1"), { recursive: true });
    await mkdir(path.join(attachmentRoot, "att_txt_1"), { recursive: true });
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZbQAAAABJRU5ErkJggg==",
      "base64",
    );
    await writeFile(path.join(attachmentRoot, "att_img_1", "chart.png"), png);
    await writeFile(
      path.join(attachmentRoot, "att_txt_1", "notes.md"),
      "# 实验记录\n\n对照组准确率 91.2%。",
      "utf8",
    );
    let seen: Array<{ role?: string; content?: unknown }> = [];
    const provider = fauxProvider({
      provider: "deepseek",
      models: [
        { id: "deepseek-flash", reasoning: true, input: ["text", "image"] },
      ],
    });
    provider.setResponses([
      (context) => {
        seen = context.messages as Array<{
          role?: string;
          content?: unknown;
        }>;
        return fauxAssistantMessage("已查看附件", { stopReason: "stop" });
      },
    ]);
    const models = createModels();
    models.setProvider(provider.provider);
    const messages: Array<Record<string, unknown>> = [];
    const executor = createRunExecutor({
      storageRoot: path.join(root, "store"),
      workspaceRoot: process.cwd(),
      mockModels: models,
      post: (message) => messages.push(message),
    });
    await executor.ready;
    await executor.handle({
      type: "run",
      runId: "run_attachment_injection",
      prompt: "请结合附件说明实验结论。",
      rawPrompt: "请结合附件说明实验结论。",
      projectPath: project,
      mode: "mock",
      agentId: "context-writer",
      attachments: [
        {
          id: "att_img_1",
          kind: "image",
          name: "chart.png",
          mime: "image/png",
          size: png.length,
          path: ".wordhub/attachments/att_img_1/chart.png",
        },
        {
          id: "att_txt_1",
          kind: "file",
          name: "notes.md",
          mime: "text/markdown",
          size: 40,
          path: ".wordhub/attachments/att_txt_1/notes.md",
        },
      ],
    });
    await waitForRun(messages);
    const userMessages = seen.filter((message) => message.role === "user");
    const last = userMessages.at(-1);
    expect(Array.isArray(last?.content)).toBe(true);
    const parts = last?.content as Array<Record<string, unknown>>;
    expect(parts).toContainEqual({
      type: "image",
      data: png.toString("base64"),
      mimeType: "image/png",
    });
    const text = parts
      .filter((part) => part.type === "text")
      .map((part) => String(part.text))
      .join("\n");
    expect(text).toContain("请结合附件说明实验结论。");
    expect(text).toContain("【本条消息的用户附件】");
    expect(text).toContain("对照组准确率 91.2%。");
    expect(text).toContain("已作为图像输入附在本条消息中");
    const contextEvent = messages.find(
      (message) => message.type === "context.injected",
    );
    expect(JSON.stringify(contextEvent?.manifest)).toContain(
      "user-attachments",
    );
    executor.close();
  });
});
