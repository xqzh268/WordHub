import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createModels, type Models } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxResponseFactory,
} from "@earendil-works/pi-ai/providers/faux";
import { createRunExecutor } from "../runs/executor.js";

type SeenMessage = { role?: string; content?: unknown };
type PostedMessage = Record<string, unknown>;
type ManifestItem = {
  id: string;
  kind: string;
  sourcePath?: string;
  estimatedTokens: number;
  tokenBudget?: number;
  truncated?: boolean;
  includedTurns?: number;
  omittedTurns?: number;
  excerptedTurns?: number;
  text?: unknown;
};

const writerAgentMarkdown = `---
name: context-writer
displayName: 上下文测试写手
description: 验证会话历史上下文
model: { provider: deepseek, id: deepseek-flash, reasoning: low }
tools: []
write: none
memoryScopes: { read: [bible, outline, chapters], write: [] }
maxTurns: 1
---
你只需按本轮指令回复。
`;

const reviewerAgentMarkdown = `---
name: context-reviewer
displayName: 上下文测试审阅者
description: 验证跨角色会话历史
model: { provider: deepseek, id: deepseek-flash, reasoning: low }
tools: []
write: none
memoryScopes: { read: [bible, outline], write: [] }
maxTurns: 1
---
你是审阅者，请复述并检查。
`;

const approvalAgentMarkdown = `---
name: writer-copy
displayName: 写手副本
description: 验证审批恢复不重复注入历史
model: { provider: deepseek, id: deepseek-flash, reasoning: low }
tools: [bible.read, doc.write]
write: write
writeScopes: [chapters/**]
confirmBeforeWrite: true
memoryScopes: { read: [bible], write: [] }
maxTurns: 8
---
请使用工具完成写作。
`;

function messageText(message: SeenMessage): string {
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return message.content
    .map((part) =>
      part &&
      typeof part === "object" &&
      (part as { type?: unknown }).type === "text"
        ? String((part as { text?: unknown }).text ?? "")
        : "",
    )
    .join("");
}

function userTexts(messages: readonly SeenMessage[]): string[] {
  return messages.filter((message) => message.role === "user").map(messageText);
}

function makeFauxModels(
  captures: Array<SeenMessage[]>,
  answers: string[],
): Models {
  const provider = fauxProvider({
    // 默认十几个字一块，每块写一次事件库；长答复在慢磁盘上会超时
    tokenSize: { min: 500, max: 500 },
    provider: "deepseek",
    models: [
      {
        id: "deepseek-flash",
        reasoning: true,
        input: ["text", "image"],
        contextWindow: 100_000,
      },
    ],
  });
  provider.setResponses(
    answers.map((text) => (context) => {
      captures.push(context.messages as SeenMessage[]);
      return fauxAssistantMessage(text, { stopReason: "stop" });
    }),
  );
  const models = createModels();
  models.setProvider(provider.provider);
  return models;
}

async function setupProject(
  root: string,
  options: {
    setting?: string;
    agents?: Array<{ id: string; markdown: string }>;
  } = {},
): Promise<string> {
  const project = path.join(root, "项目");
  await mkdir(path.join(project, ".wordhub", "bible"), { recursive: true });
  await writeFile(
    path.join(project, ".wordhub", "bible", "setting.md"),
    options.setting ?? "基础设定：长夜城。",
    "utf8",
  );
  for (const agent of options.agents ?? [
    { id: "context-writer", markdown: writerAgentMarkdown },
  ]) {
    await mkdir(path.join(project, ".wordhub", "agents", agent.id), {
      recursive: true,
    });
    await writeFile(
      path.join(project, ".wordhub", "agents", agent.id, "AGENT.md"),
      agent.markdown,
      "utf8",
    );
  }
  return project;
}

async function putAttachment(
  project: string,
  id: string,
  name: string,
  content: string,
) {
  const directory = path.join(project, ".wordhub", "attachments", id);
  await mkdir(directory, { recursive: true });
  const bytes = Buffer.from(content, "utf8");
  await writeFile(path.join(directory, name), bytes);
  return {
    id,
    kind: "file" as const,
    name,
    mime: "text/plain",
    size: bytes.length,
    path: `.wordhub/attachments/${id}/${name}`,
  };
}

function waitForOutcome(
  messages: readonly PostedMessage[],
  runId: string,
): Promise<{ type: "finished" | "error"; message: PostedMessage }> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 8000;
    const timer = setInterval(() => {
      const finished = messages.find(
        (message) => message.runId === runId && message.type === "run.finished",
      );
      if (finished) {
        clearInterval(timer);
        resolve({ type: "finished", message: finished });
        return;
      }
      const failure = messages.find(
        (message) =>
          message.runId === runId &&
          ["error", "run.error", "run.aborted"].includes(String(message.type)),
      );
      if (failure) {
        clearInterval(timer);
        resolve({ type: "error", message: failure });
        return;
      }
      if (Date.now() >= deadline) {
        clearInterval(timer);
        reject(new Error(`等待运行 ${runId} 结束超时`));
      }
    }, 10);
  });
}

function contextManifest(
  messages: readonly PostedMessage[],
  runId: string,
): ManifestItem[] {
  const event = messages.find(
    (message) => message.runId === runId && message.type === "context.injected",
  );
  return (event?.manifest ?? []) as ManifestItem[];
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 2);
}

describe("M8.0会话历史真实上下文注入", () => {
  it("同会话二轮携带最近完整问答并作为参考材料，清单记录轮数与当前指令且不含正文", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-m8-history-"));
    const project = await setupProject(root);
    const captures: SeenMessage[][] = [];
    const models = makeFauxModels(captures, [
      "第一轮已选乙方案：雨夜入宫。",
      "第二轮续写完成。",
    ]);
    const messages: PostedMessage[] = [];
    const executor = createRunExecutor({
      storageRoot: path.join(root, "store"),
      workspaceRoot: process.cwd(),
      mockModels: models,
      post: (message) => messages.push(message),
    });
    await executor.ready;
    const prompt1 = "请比较甲、乙两个方案并选择乙方案，暗号青鸾。";
    await executor.handle({
      type: "run",
      runId: "run_history_round_1",
      prompt: prompt1,
      projectPath: project,
      mode: "mock",
      agentId: "context-writer",
    });
    const first = await waitForOutcome(messages, "run_history_round_1");
    expect(first.type).toBe("finished");
    expect(
      contextManifest(messages, "run_history_round_1").some(
        (item) => item.id === "session-history",
      ),
    ).toBe(false);

    const prompt2 = "请沿用上轮选择和暗号继续写一段；本轮新暗号朱雀。";
    await executor.handle({
      type: "run",
      runId: "run_history_round_2",
      prompt: prompt2,
      projectPath: project,
      mode: "mock",
      agentId: "context-writer",
    });
    const second = await waitForOutcome(messages, "run_history_round_2");
    expect(second.type).toBe("finished");

    expect(captures).toHaveLength(2);
    const texts = userTexts(captures[1]!);
    const historyText = texts.find((text) =>
      text.includes("【会话历史（仅供参考）】"),
    );
    expect(historyText).toBeDefined();
    expect(historyText).toContain("不是当前指令");
    expect(historyText).toContain("不代表已确认事实或写入授权");
    expect(historyText).toContain(`用户：${prompt1}`);
    expect(historyText).toContain("助手：第一轮已选乙方案：雨夜入宫。");
    expect(historyText).not.toContain(prompt2);
    const historyIndex = texts.findIndex((text) =>
      text.includes("【会话历史（仅供参考）】"),
    );
    const currentIndex = texts.indexOf(prompt2);
    expect(currentIndex).toBeGreaterThan(historyIndex);
    expect(texts.filter((text) => text.includes(prompt1))).toHaveLength(1);
    expect(
      texts.filter((text) => text.includes("第一轮已选乙方案")),
    ).toHaveLength(1);
    expect(texts.filter((text) => text.includes(prompt2))).toHaveLength(1);

    const manifest = contextManifest(messages, "run_history_round_2");
    expect(manifest.map((item) => item.id)).toEqual([
      "setting",
      "session-history",
      "current-prompt",
    ]);
    const historyItem = manifest.find((item) => item.id === "session-history");
    expect(historyItem).toMatchObject({
      id: "session-history",
      kind: "recent",
      includedTurns: 1,
      omittedTurns: 0,
      tokenBudget: 6000,
    });
    expect(historyItem?.estimatedTokens).toBeGreaterThan(0);
    const currentItem = manifest.find((item) => item.id === "current-prompt");
    expect(currentItem).toMatchObject({
      id: "current-prompt",
      kind: "custom",
      estimatedTokens: estimateTokens(prompt2),
    });
    expect(currentItem?.tokenBudget).toBeUndefined();
    for (const item of manifest) expect("text" in item).toBe(false);
    expect(JSON.stringify(manifest)).not.toContain(prompt1);
    expect(JSON.stringify(manifest)).not.toContain(prompt2);
    expect(JSON.stringify(manifest)).not.toContain("第一轮已选乙方案");
    const contextEvent = messages.find(
      (message) =>
        message.runId === "run_history_round_2" &&
        message.type === "context.injected",
    );
    expect(manifest.reduce((sum, item) => sum + item.estimatedTokens, 0)).toBe(
      contextEvent?.estimatedTokens,
    );
    executor.close();
  });

  it("上一轮答复超长时节选带入，事件清单记录节选轮数", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-m8-excerpt-"));
    const project = await setupProject(root);
    const captures: SeenMessage[][] = [];
    const messages: PostedMessage[] = [];
    const executor = createRunExecutor({
      storageRoot: path.join(root, "store"),
      workspaceRoot: process.cwd(),
      mockModels: makeFauxModels(captures, [
        `第一种改法${"答".repeat(20000)}最后一种改法`,
        "已按第二种修改。",
      ]),
      post: (message) => messages.push(message),
    });
    await executor.ready;
    for (const runId of ["run_excerpt_1", "run_excerpt_2"]) {
      await executor.handle({
        type: "run",
        runId,
        prompt: "请处理改法。",
        projectPath: project,
        mode: "mock",
        agentId: "context-writer",
      });
      expect((await waitForOutcome(messages, runId)).type).toBe("finished");
    }
    const historyText = userTexts(captures[1]!).find((text) =>
      text.includes("【会话历史（仅供参考）】"),
    );
    expect(historyText).toContain("助手：第一种改法");
    expect(historyText).toContain("最后一种改法");
    expect(historyText).toContain("答复过长，中间省略约");
    expect(
      contextManifest(messages, "run_excerpt_2").find(
        (item) => item.id === "session-history",
      ),
    ).toMatchObject({
      includedTurns: 1,
      omittedTurns: 0,
      excerptedTurns: 1,
      truncated: true,
    });
    executor.close();
  });

  it("新会话不自动带入其他会话的历史问答", async () => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "wordhub-m8-new-session-"),
    );
    const project = await setupProject(root);
    const storageRoot = path.join(root, "store");
    const captures: SeenMessage[][] = [];
    const models = makeFauxModels(captures, [
      "第一会话答复白虎。",
      "第二会话答复玄武。",
    ]);
    const messages: PostedMessage[] = [];
    const executor = createRunExecutor({
      storageRoot,
      workspaceRoot: process.cwd(),
      mockModels: models,
      post: (message) => messages.push(message),
    });
    await executor.ready;
    const oldPrompt = "第一会话暗号青龙。";
    await executor.handle({
      type: "run",
      runId: "run_session_a_1",
      prompt: oldPrompt,
      projectPath: project,
      mode: "mock",
      agentId: "context-writer",
    });
    expect((await waitForOutcome(messages, "run_session_a_1")).type).toBe(
      "finished",
    );
    const [storedProject] = JSON.parse(
      await readFile(path.join(storageRoot, "projects.json"), "utf8"),
    ) as Array<{ id: string }>;
    await executor.handle({
      type: "session.create",
      projectId: storedProject!.id,
      title: "另一个会话",
      requestId: "req_new_session",
    });
    const response = messages.find(
      (message) =>
        message.type === "response" && message.requestId === "req_new_session",
    ) as { ok?: boolean; result?: { session?: { id?: string } } } | undefined;
    expect(response?.ok).toBe(true);
    const newSessionId = response?.result?.session?.id;
    expect(newSessionId).toBeDefined();

    const freshPrompt = "全新会话提问，暗号朱雀。";
    await executor.handle({
      type: "run",
      runId: "run_session_b_1",
      prompt: freshPrompt,
      projectPath: project,
      projectId: storedProject!.id,
      sessionId: newSessionId!,
      mode: "mock",
      agentId: "context-writer",
    });
    expect((await waitForOutcome(messages, "run_session_b_1")).type).toBe(
      "finished",
    );
    expect(captures).toHaveLength(2);
    const texts = userTexts(captures[1]!);
    const joined = texts.join("\n");
    expect(joined).not.toContain(oldPrompt);
    expect(joined).not.toContain("第一会话答复白虎");
    expect(joined).toContain(freshPrompt);
    const manifest = contextManifest(messages, "run_session_b_1");
    expect(manifest.some((item) => item.id === "session-history")).toBe(false);
    expect(manifest.some((item) => item.id === "current-prompt")).toBe(true);
    executor.close();
  });

  it("重启并切换角色后仍可追溯同一会话的问答", async () => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "wordhub-m8-restart-role-"),
    );
    const project = await setupProject(root, {
      agents: [
        { id: "context-writer", markdown: writerAgentMarkdown },
        { id: "context-reviewer", markdown: reviewerAgentMarkdown },
      ],
    });
    const storageRoot = path.join(root, "store");
    const firstCaptures: SeenMessage[][] = [];
    const firstModels = makeFauxModels(firstCaptures, ["重启前的旧答复庚金。"]);
    const firstMessages: PostedMessage[] = [];
    const first = createRunExecutor({
      storageRoot,
      workspaceRoot: process.cwd(),
      mockModels: firstModels,
      post: (message) => firstMessages.push(message),
    });
    await first.ready;
    const oldPrompt = "重启前的旧提问甲木。";
    await first.handle({
      type: "run",
      runId: "run_restart_before",
      prompt: oldPrompt,
      projectPath: project,
      mode: "mock",
      agentId: "context-writer",
    });
    expect(
      (await waitForOutcome(firstMessages, "run_restart_before")).type,
    ).toBe("finished");
    first.close();
    await new Promise((resolve) => setTimeout(resolve, 50));

    const secondCaptures: SeenMessage[][] = [];
    const secondModels = makeFauxModels(secondCaptures, [
      "换角色后的新答复壬水。",
    ]);
    const secondMessages: PostedMessage[] = [];
    const second = createRunExecutor({
      storageRoot,
      workspaceRoot: process.cwd(),
      mockModels: secondModels,
      post: (message) => secondMessages.push(message),
    });
    await second.ready;
    const newPrompt = "换角色后的新提问乙木。";
    await second.handle({
      type: "run",
      runId: "run_restart_after",
      prompt: newPrompt,
      projectPath: project,
      mode: "mock",
      agentId: "context-reviewer",
    });
    expect(
      (await waitForOutcome(secondMessages, "run_restart_after")).type,
    ).toBe("finished");
    expect(
      secondMessages.some(
        (message) =>
          message.runId === "run_restart_after" &&
          message.type === "run.started" &&
          message.agentId === "context-reviewer",
      ),
    ).toBe(true);
    expect(secondCaptures).toHaveLength(1);
    const texts = userTexts(secondCaptures[0]!);
    const historyText = texts.find((text) =>
      text.includes("【会话历史（仅供参考）】"),
    );
    expect(historyText).toContain(`用户：${oldPrompt}`);
    expect(historyText).toContain("助手：重启前的旧答复庚金。");
    expect(historyText).not.toContain(newPrompt);
    const manifest = contextManifest(secondMessages, "run_restart_after");
    expect(
      manifest.find((item) => item.id === "session-history"),
    ).toMatchObject({
      kind: "recent",
      includedTurns: 1,
      omittedTurns: 0,
    });
    second.close();
  });

  it("预算紧张时保留完整当前指令与附件，截断项目层且附件只计一次", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-m8-budget-"));
    const project = await setupProject(root, {
      setting: "设定开头：" + "设".repeat(20000) + "设定结尾标记",
    });
    const attachment = await putAttachment(
      project,
      "att_budget_1",
      "notes.txt",
      `附件正文标记：${"附".repeat(400)}附件结尾标记UVW`,
    );
    const prompt = `当前指令全文：${"甲".repeat(22000)}当前指令结尾标志XYZ`;
    const captures: SeenMessage[][] = [];
    const models = makeFauxModels(captures, ["预算边界完成。"]);
    const messages: PostedMessage[] = [];
    const executor = createRunExecutor({
      storageRoot: path.join(root, "store"),
      workspaceRoot: process.cwd(),
      mockModels: models,
      post: (message) => messages.push(message),
    });
    await executor.ready;
    await executor.handle({
      type: "run",
      runId: "run_budget_protected",
      prompt,
      projectPath: project,
      mode: "mock",
      agentId: "context-writer",
      attachments: [attachment],
    });
    expect((await waitForOutcome(messages, "run_budget_protected")).type).toBe(
      "finished",
    );
    expect(captures).toHaveLength(1);
    const texts = userTexts(captures[0]!);
    const last = texts.at(-1);
    expect(last).toContain(prompt);
    expect(last).toContain("当前指令结尾标志XYZ");
    expect(last).toContain("附件正文标记");
    expect(last).toContain("附件结尾标记UVW");

    const manifest = contextManifest(messages, "run_budget_protected");
    const setting = manifest.find((item) => item.id === "setting");
    expect(setting?.truncated).toBe(true);
    expect(setting!.estimatedTokens).toBeLessThan(1800);
    const attachmentItem = manifest.find(
      (item) => item.id === "user-attachments",
    );
    expect(attachmentItem).toBeDefined();
    expect(attachmentItem?.estimatedTokens).toBeGreaterThan(0);
    expect(
      manifest.filter((item) => item.id === "user-attachments"),
    ).toHaveLength(1);
    const promptItem = manifest.find((item) => item.id === "current-prompt");
    expect(promptItem?.estimatedTokens).toBe(estimateTokens(prompt));
    for (const item of manifest) expect("text" in item).toBe(false);
    const total = manifest.reduce((sum, item) => sum + item.estimatedTokens, 0);
    const contextEvent = messages.find(
      (message) =>
        message.runId === "run_budget_protected" &&
        message.type === "context.injected",
    );
    expect(total).toBe(contextEvent?.estimatedTokens);
    expect(total).toBeLessThanOrEqual(12000);
    executor.close();
  });

  it("超长文本附件保留完整可用正文并标记来源截断", async () => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "wordhub-m8-long-attachment-"),
    );
    const project = await setupProject(root);
    const body = `附件开头ABC${"附".repeat(13000)}附件原始尾部DEF`;
    const attachment = await putAttachment(
      project,
      "att_long_1",
      "long.txt",
      body,
    );
    const prompt = "请阅读长附件并确认开头标记。";
    const captures: SeenMessage[][] = [];
    const models = makeFauxModels(captures, ["已阅读长附件。"]);
    const messages: PostedMessage[] = [];
    const executor = createRunExecutor({
      storageRoot: path.join(root, "store"),
      workspaceRoot: process.cwd(),
      mockModels: models,
      post: (message) => messages.push(message),
    });
    await executor.ready;
    await executor.handle({
      type: "run",
      runId: "run_long_attachment",
      prompt,
      projectPath: project,
      mode: "mock",
      agentId: "context-writer",
      attachments: [attachment],
    });
    expect((await waitForOutcome(messages, "run_long_attachment")).type).toBe(
      "finished",
    );
    expect(captures).toHaveLength(1);
    const last = userTexts(captures[0]!).at(-1) ?? "";
    expect(last).toContain(prompt);
    expect(last).toContain("附件开头ABC");
    expect(last).toContain("已截断");
    expect(last).not.toContain("附件原始尾部DEF");
    const manifest = contextManifest(messages, "run_long_attachment");
    const attachmentItem = manifest.find(
      (item) => item.id === "user-attachments",
    );
    expect(attachmentItem?.truncated).toBe(true);
    expect(attachmentItem?.estimatedTokens).toBeGreaterThan(1000);
    expect(
      manifest.reduce((sum, item) => sum + item.estimatedTokens, 0),
    ).toBeLessThanOrEqual(12000);
    executor.close();
  });

  it("当前指令与附件超过预算时返回可操作错误且不调用模型", async () => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "wordhub-m8-over-budget-"),
    );
    const project = await setupProject(root);
    const attachment = await putAttachment(
      project,
      "att_over_1",
      "notes.txt",
      "附".repeat(5000),
    );
    const prompt = "甲".repeat(20000);
    const provider = fauxProvider({
      provider: "deepseek",
      models: [
        {
          id: "deepseek-flash",
          reasoning: true,
          input: ["text", "image"],
          contextWindow: 100_000,
        },
      ],
    });
    let calls = 0;
    provider.setResponses([
      () => {
        calls += 1;
        return fauxAssistantMessage("不应被调用", { stopReason: "stop" });
      },
    ]);
    const models = createModels();
    models.setProvider(provider.provider);
    const messages: PostedMessage[] = [];
    const executor = createRunExecutor({
      storageRoot: path.join(root, "store"),
      workspaceRoot: process.cwd(),
      mockModels: models,
      post: (message) => messages.push(message),
    });
    await executor.ready;
    await executor.handle({
      type: "run",
      runId: "run_over_budget",
      prompt,
      projectPath: project,
      mode: "mock",
      agentId: "context-writer",
      attachments: [attachment],
    });
    const outcome = await waitForOutcome(messages, "run_over_budget");
    expect(outcome.type).toBe("error");
    expect(String(outcome.message.error)).toContain("超过单次上下文可用预算");
    expect(String(outcome.message.error)).toContain("固定上限");
    expect(String(outcome.message.error)).toContain("缩短当前指令");
    expect(String(outcome.message.error)).toContain("附件");
    expect(String(outcome.message.error)).not.toContain("模型");
    expect(String(outcome.message.error)).not.toContain("换用");
    expect(String(outcome.message.error)).not.toContain("更大");
    expect(calls).toBe(0);
    expect(
      messages.some(
        (message) =>
          message.runId === "run_over_budget" &&
          message.type === "context.injected",
      ),
    ).toBe(false);
    executor.close();
  });

  it("审批等待后恢复复用快照，会话历史不重复注入", async () => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "wordhub-m8-approval-history-"),
    );
    const project = await setupProject(root, {
      agents: [{ id: "writer-copy", markdown: approvalAgentMarkdown }],
    });
    await writeFile(
      path.join(project, ".wordhub", "bible", "bible.md"),
      "设定资料",
      "utf8",
    );
    const captures: SeenMessage[][] = [];
    const provider = fauxProvider({
      provider: "deepseek",
      models: [{ id: "deepseek-flash", reasoning: true }],
    });
    const responses: FauxResponseFactory[] = [
      (context) => {
        captures.push(context.messages as SeenMessage[]);
        return fauxAssistantMessage("此前已确认乙方案，暗号辛金。", {
          stopReason: "stop",
        });
      },
      (context) => {
        captures.push(context.messages as SeenMessage[]);
        return fauxAssistantMessage(
          fauxToolCall("bible_read", { path: "bible.md" }),
          { stopReason: "toolUse" },
        );
      },
      (context) => {
        captures.push(context.messages as SeenMessage[]);
        return fauxAssistantMessage(
          fauxToolCall("doc_write", {
            path: "chapters/第一章.md",
            content: "审批恢复后的正文。",
          }),
          { stopReason: "toolUse" },
        );
      },
      (context) => {
        captures.push(context.messages as SeenMessage[]);
        return fauxAssistantMessage("审批恢复完成。", { stopReason: "stop" });
      },
    ];
    provider.setResponses(responses);
    const models = createModels();
    models.setProvider(provider.provider);
    const storageRoot = path.join(root, "store");
    const firstMessages: PostedMessage[] = [];
    const first = createRunExecutor({
      storageRoot,
      workspaceRoot: process.cwd(),
      mockModels: models,
      post: (message) => firstMessages.push(message),
    });
    await first.ready;
    await first.handle({
      type: "run",
      runId: "run_approval_seed",
      prompt: "请记住乙方案与暗号辛金。",
      projectPath: project,
      mode: "mock",
      agentId: "writer-copy",
    });
    expect(
      (await waitForOutcome(firstMessages, "run_approval_seed")).type,
    ).toBe("finished");
    await first.handle({
      type: "run",
      runId: "run_approval_history",
      prompt: "现在写第一章。",
      projectPath: project,
      mode: "mock",
      agentId: "writer-copy",
    });
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 8000;
      const timer = setInterval(() => {
        if (
          firstMessages.some(
            (message) =>
              message.type === "approval.requested" &&
              message.runId === "run_approval_history",
          )
        ) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() >= deadline) {
          clearInterval(timer);
          reject(new Error("等待审批请求超时"));
        }
      }, 10);
    });
    const approvalCaptureIndex = captures.length - 1;
    const approvalTexts = userTexts(captures[approvalCaptureIndex]!);
    const historyText = approvalTexts.find((text) =>
      text.includes("【会话历史（仅供参考）】"),
    );
    expect(historyText).toContain("用户：请记住乙方案与暗号辛金。");
    expect(historyText).toContain("助手：此前已确认乙方案，暗号辛金。");
    first.close();
    await new Promise((resolve) => setTimeout(resolve, 50));

    const secondMessages: PostedMessage[] = [];
    const second = createRunExecutor({
      storageRoot,
      workspaceRoot: process.cwd(),
      mockModels: models,
      post: (message) => secondMessages.push(message),
    });
    await second.ready;
    await second.handle({
      type: "run.approve",
      runId: "run_approval_history",
      approved: true,
      requestId: "approval-m8-history-response",
    });
    expect(
      (await waitForOutcome(secondMessages, "run_approval_history")).type,
    ).toBe("finished");
    expect(
      firstMessages.filter(
        (message) =>
          message.type === "context.injected" &&
          message.runId === "run_approval_history",
      ),
    ).toHaveLength(1);
    expect(
      secondMessages.filter(
        (message) =>
          message.type === "context.injected" &&
          message.runId === "run_approval_history",
      ),
    ).toHaveLength(0);
    const resumedMessages = captures.at(-1)!;
    const resumedTexts = userTexts(resumedMessages);
    expect(
      resumedTexts.filter((text) => text.includes("【会话历史（仅供参考）】")),
    ).toHaveLength(1);
    expect(
      resumedTexts.filter((text) =>
        text.includes("此前已确认乙方案，暗号辛金。"),
      ),
    ).toHaveLength(1);
    expect(
      await readFile(path.join(project, "chapters", "第一章.md"), "utf8"),
    ).toContain("审批恢复后的正文");
    second.close();
  });
});
