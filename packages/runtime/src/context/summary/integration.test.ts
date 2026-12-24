import { mkdir, mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  fauxAssistantMessage,
  type FauxResponseFactory,
} from "@earendil-works/pi-ai/providers/faux";
import type { SummaryEntry } from "@wordhub/contracts";
import { WordHubStore } from "@wordhub/store";
import { describe, expect, it } from "vitest";
import {
  fixture,
  waitFor,
  writerDraft,
} from "../../coordinator/test-helpers.js";
import { saveProjectPrefs } from "../../projects/prefs.js";
import type { RuntimeRequest } from "../../runs/executor-types.js";
import type { AgentDefinition } from "../../types.js";
import { projectContext } from "../project.js";
import { SUMMARY_UPDATED } from "./state.js";
import { entry } from "./test-events.js";

const agent: AgentDefinition = {
  name: "planner",
  displayName: "纲领",
  description: "测试",
  model: { provider: "deepseek", id: "deepseek-flash", reasoning: "low" },
  tools: [],
  write: "none",
  memoryScopes: { read: [], write: [] },
  maxTurns: 1,
  source: "builtin",
  sourcePath: "planner",
  systemPrompt: "",
  version: "test",
};

describe("摘要带入上下文", () => {
  async function setup() {
    const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-summary-ctx-"));
    const folder = path.join(root, "项目");
    await mkdir(folder, { recursive: true });
    const store = new WordHubStore(path.join(root, "store"));
    store.createProject({ id: "p1", name: "项目", folderPath: folder });
    store.createSession({ projectId: "p1", id: "s1", title: "会话" });
    const append = (
      runId: string,
      type: string,
      payload: Record<string, unknown>,
      visibility: "room" | "internal" = "room",
    ) =>
      store.appendEvent({
        schemaVersion: 1,
        projectId: "p1",
        sessionId: "s1",
        runId,
        type,
        actor: { type: "system", id: "test" },
        occurredAt: new Date().toISOString(),
        visibility,
        payload,
      });
    const seqs: number[] = [];
    for (let index = 1; index <= 10; index += 1) {
      append(`run_${index}`, "chat.user_message", { text: `问${index}` });
      seqs.push(
        append(`run_${index}`, "run.finished", { ok: true, text: `答${index}` })
          .seq,
      );
    }
    const build = async (
      options: Partial<Parameters<typeof projectContext>[0]> = {},
    ) => {
      const built = await projectContext({
        store,
        projectId: "p1",
        sessionId: "s1",
        projectPath: folder,
        runId: "run_now",
        prompt: "继续",
        agent,
        ...options,
      });
      return {
        ...built,
        text: built.messages.map((message) => {
          const { content } = message as { content: unknown };
          return String(content);
        }),
      };
    };
    const summarize = (covered: number, entries: SummaryEntry[]) =>
      append(
        "summary_1",
        SUMMARY_UPDATED,
        {
          entries,
          progress: "写到第三章",
          coveredTurns: covered,
          throughSeq: seqs[covered - 1],
        },
        "internal",
      );
    return { store, folder, build, summarize };
  }

  it("放在问答之前，清单记录条数；省略轮数只算没被覆盖的", async () => {
    const f = await setup();
    const plain = await f.build();
    expect(plain.text[0]).toContain("（较早的 4 轮历史问答已省略）");
    expect(plain.manifest.map((item) => item.id)).toEqual(["session-history"]);

    f.summarize(3, [entry("K1", "不用感叹号")]);
    const built = await f.build();
    expect(built.manifest.map((item) => item.id)).toEqual([
      "session-summary",
      "session-history",
    ]);
    expect(built.manifest[0]).toMatchObject({
      kind: "memory",
      coveredTurns: 3,
      entries: 1,
      omittedEntries: 0,
      tokenBudget: 2000,
    });
    expect(built.manifest[0]).not.toHaveProperty("truncated");
    expect(built.manifest[1]).toMatchObject({
      includedTurns: 6,
      omittedTurns: 1,
    });
    expect(built.text[0]).toContain("（较早的 1 轮历史问答已省略）");
    expect(built.text[0]!.indexOf("不用感叹号")).toBeLessThan(
      built.text[0]!.indexOf("【会话历史"),
    );
    f.summarize(8, [entry("K1", "不用感叹号")]);
    const covered = await f.build();
    expect(covered.text[0]).not.toContain("已省略");
    expect(covered.manifest[1]).not.toHaveProperty("truncated");
    f.store.close();
  });

  it("设置关闭但已有摘要时，消息与清单和没有摘要时逐字一致", async () => {
    const f = await setup();
    const plain = await f.build();
    f.summarize(8, [entry("K1", "不用感叹号")]);
    await saveProjectPrefs(f.folder, { autoSessionSummary: false });
    const off = await f.build();
    expect(off.text).toEqual(plain.text);
    expect(off.manifest).toEqual(plain.manifest);
    f.store.close();
  });

  it("32K 窗口下本轮指令完整，摘要不超预算且约定全部保留", async () => {
    const f = await setup();
    f.summarize(8, [
      ...Array.from({ length: 12 }, (_, index) =>
        entry(`K${index + 1}`, `约定${index + 1}号${"约".repeat(60)}`, {
          quote: "原话".repeat(100),
        }),
      ),
      ...Array.from({ length: 40 }, (_, index) =>
        entry(`K${index + 13}`, `决定${"决".repeat(80)}`, {
          kind: "decision",
          turn: 2,
        }),
      ),
    ]);
    const window = { contextWindow: 32_000, maxOutputTokens: 8192 };
    const prompt = `请改写：${"更鼓三声。".repeat(500)}结尾标记`;
    const built = await f.build({ window, prompt });
    expect(built.text.at(-1)).toBe(prompt);
    const [item] = built.manifest;
    expect(item!.estimatedTokens).toBeLessThanOrEqual(item!.tokenBudget!);
    expect(item!.tokenBudget).toBeLessThan(2000);
    expect(item!.truncated).toBe(true);
    for (let index = 1; index <= 12; index += 1)
      expect(built.text[0]).toContain(`约定${index}号`);

    // 指令占满预算时摘要让位，覆盖到的轮次照实写成省略。
    const full = await f.build({ window, prompt: "甲".repeat(19_000) });
    expect(full.text.at(-1)).toHaveLength(19_000);
    expect(full.manifest[0]).toMatchObject({ entries: 0, omittedEntries: 52 });
    expect(full.manifest[1]).toMatchObject({ omittedTurns: 10 });
    f.store.close();
  });
});

describe("运行接入摘要", () => {
  const isSummary = (text: string) => text.includes("【文枢·会话摘要】");
  const RULE = "以后每章都用第三人称";
  async function app(options: { holdSummary?: Promise<void> } = {}) {
    const seen: string[] = [];
    let summaries = 0;
    const respond: FauxResponseFactory = async (context) => {
      const text = JSON.stringify(context);
      if (!isSummary(text)) {
        seen.push(text);
        return (
          writerDraft(context) ??
          fauxAssistantMessage("完成。", { stopReason: "stop" })
        );
      }
      summaries += 1;
      await options.holdSummary;
      return fauxAssistantMessage(
        JSON.stringify({
          add: [
            { kind: "constraint", text: "全书第三人称", quote: RULE, turn: 1 },
          ],
        }),
        { stopReason: "stop" },
      );
    };
    const f = await fixture(respond, { summarizeMock: true });
    let requests = 0;
    const request = async <T>(
      message: Record<string, unknown>,
    ): Promise<{ ok: boolean; result: T; error?: string }> => {
      const requestId = `req_${++requests}`;
      await f.executor.handle({ ...message, requestId } as RuntimeRequest);
      return f.messages.find((item) => item.requestId === requestId) as never;
    };
    const { result: project } = await request<{
      id: string;
      sessionId: string;
    }>({ type: "project.create", name: "长安夜", folderPath: f.project });
    const ids = { projectId: project.id, sessionId: project.sessionId };
    const run = (runId: string, prompt: string, extra = {}) =>
      f.executor.handle({
        type: "run",
        runId,
        prompt,
        projectPath: f.project,
        ...ids,
        mode: "mock",
        agentId: "planner",
        ...extra,
      });
    const has = (type: string, runId: string) =>
      f.messages.some((item) => item.type === type && item.runId === runId);
    const summaryReady = () =>
      f.messages.some(
        (item) => item.type === "session.summary" && item.status === "ready",
      );
    return {
      ...f,
      seen,
      ids,
      request,
      run,
      has,
      summaryReady,
      summaryCalls: () => summaries,
    };
  }

  it("工作流结束即整理，下一个工作流的各角色都收到，结果可查出处", async () => {
    const f = await app();
    await f.run("flow_1", `写第一章。${RULE}`, { workflow: "write-chapter" });
    await waitFor(() => f.summaryReady());
    const from = f.seen.length;
    await f.run("flow_2", "写第二章", { workflow: "write-chapter" });
    await waitFor(
      () =>
        f.has("workflow.finished", "flow_2") ||
        f.has("workflow.failed", "flow_2"),
    );
    const roles = f.seen
      .slice(from)
      .filter((text) => text.includes("任务角色："));
    expect(roles.length).toBeGreaterThan(1);
    for (const text of roles) expect(text).toContain("全书第三人称");

    const source = await f.request<{ outcome?: string; user: string }>({
      type: "session.summary.source",
      ...f.ids,
      runId: "flow_1",
    });
    expect(source.result.user).toContain(RULE);
    expect(source.result.outcome).toContain("工作流已完成");
    f.executor.close();
  });

  it("命令校验参数与归属，偏好可关闭", async () => {
    const f = await app();
    const bad = [
      { type: "session.summary", projectId: f.ids.projectId },
      { type: "session.summary", ...f.ids, sessionId: "session_other" },
      { type: "session.summary.rebuild", ...f.ids, projectId: "nope" },
      { type: "session.summary.setEntry", ...f.ids, entryId: "K1", active: 1 },
      { type: "session.summary.setEntry", ...f.ids, entryId: "", active: true },
      { type: "session.summary.source", ...f.ids, runId: 3 },
      {
        type: "project.prefs.set",
        projectId: f.ids.projectId,
        autoSessionSummary: "yes",
      },
    ];
    for (const message of bad)
      expect((await f.request(message)).ok, JSON.stringify(message)).toBe(
        false,
      );
    expect(
      (await f.request({ type: "session.summary.rebuild", ...f.ids })).result,
    ).toEqual({ started: false });
    await f.request({
      type: "project.prefs.set",
      projectId: f.ids.projectId,
      autoSessionSummary: false,
    });
    expect(
      (await f.request({ type: "session.summary", ...f.ids })).result,
    ).toEqual({ enabled: false, updating: false });
    f.executor.close();
  });

  it("等待整理期间取消运行立即结束，不调用模型；退出时不写库", async () => {
    let release!: () => void;
    const f = await app({
      holdSummary: new Promise((resolve) => {
        release = resolve;
      }),
    });
    await f.run("flow_1", `写第一章。${RULE}`, { workflow: "write-chapter" });
    await waitFor(() => f.summaryCalls() === 1);
    const from = f.seen.length;
    await f.run("run_wait", "接着聊");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(f.seen).toHaveLength(from);
    await f.executor.handle({ type: "abort", runId: "run_wait" });
    expect(f.has("run.aborted", "run_wait")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(f.seen).toHaveLength(from);

    await f.run("run_next", "再来一次");
    await new Promise((resolve) => setTimeout(resolve, 100));
    f.executor.close();
    release();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(f.seen).toHaveLength(from);
    expect(f.summaryReady()).toBe(false);
  });
});
