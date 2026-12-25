import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { countWords } from "@wordhub/novel";
import { projectChat, WordHubStore } from "@wordhub/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SUMMARY_UPDATED } from "../context/summary/state.js";
import { presetModels } from "../models/providers.js";
import { saveProjectPrefs } from "../projects/prefs.js";
import type { RunRequest } from "../runs/run-types.js";
import { chapterLengthFor } from "./length.js";
import { fixture, waitFor } from "./test-helpers.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const remove = (root: string) =>
  rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(
    () => undefined,
  );

describe("字数目标的来源", () => {
  let store: WordHubStore;
  let projectPath: string;
  let projectId: string;
  const append = (type: string, payload: Record<string, unknown>) =>
    store.appendEvent({
      schemaVersion: 1,
      projectId,
      sessionId: "s",
      runId: "r",
      type,
      actor: { type: "user", id: "user" },
      occurredAt: new Date().toISOString(),
      visibility: "room",
      payload,
    });
  const decide = (id: string, text: string) =>
    append("decision.added", { id, kind: "constraint", text });
  const summarize = (
    ...entries: { text: string; status?: string; kind?: string }[]
  ) =>
    append(SUMMARY_UPDATED, {
      coveredTurns: 1,
      throughSeq: 1,
      progress: "",
      entries: entries.map((entry, index) => ({
        id: `K${index + 1}`,
        kind: "constraint",
        quote: entry.text,
        runId: "r",
        turn: 1,
        status: "active",
        ...entry,
      })),
    });
  const target = async (prompt = "写第三章") =>
    (
      await chapterLengthFor({
        store,
        request: {
          type: "run",
          runId: "flow",
          prompt,
          projectId,
          projectPath,
          sessionId: "s",
        },
      })
    )?.target;

  beforeEach(async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-length-"));
    projectPath = path.join(root, "长安夜");
    await mkdir(projectPath, { recursive: true });
    store = new WordHubStore(path.join(root, "store"));
    projectId = store.createProject({
      name: "长安夜",
      folderPath: projectPath,
    }).id;
    cleanups.push(async () => {
      store.close();
      await remove(root);
    });
  });

  it("本轮指令先于项目决定，项目决定先于会话摘要", async () => {
    expect(await target()).toBeUndefined();
    summarize({ text: "每章两千字" });
    expect(await target()).toBe(2000);
    decide("D1", "每章五千字左右");
    expect(await target()).toBe(5000);
    expect(await target("写第三章，三千字")).toBe(3000);
    expect(await target("写第三章，开头八百字要抓人")).toBe(5000);
  });

  it("项目决定取最新的有效一条，且要说明是对每章的要求", async () => {
    decide("D9", "每章四千字");
    decide("D10", "单章三千字");
    decide("D11", "第一章写六千字");
    decide("D12", "番外写八千字");
    expect(await target()).toBe(3000);
    append("decision.updated", { id: "D10", status: "retired" });
    expect(await target()).toBe(4000);
  });

  it("会话摘要只取有效的约定，新的优先，关闭自动整理后不看", async () => {
    summarize(
      { text: "每章三千字" },
      { text: "一章四千字" },
      { text: "每章六千字", status: "dismissed" },
      { text: "每章七千字", kind: "open" },
      { text: "番外写八千字" },
    );
    expect(await target()).toBe(4000);
    await saveProjectPrefs(projectPath, { autoSessionSummary: false });
    expect(await target()).toBeUndefined();
  });
});

const FILE = "chapters/第三章.md";
const TITLE = "# 第三章 雨夜";
const PARTS = 11;
/** 每段都以编号开头，用来核对次序。 */
const paragraph = (index: number, words: number) =>
  `${String(index).padStart(3, "0")}${"雨".repeat(words - 3)}。`;
/** 正文 PARTS 段、不计标题共 words 字的一章。 */
const chapter = (words: number) =>
  `${TITLE}\n\n${Array.from({ length: PARTS }, (_, i) => paragraph(i, words / PARTS)).join("\n\n")}\n`;
const DRAFT = chapter(2200);
const DRAFT_WORDS = countWords(DRAFT);
const PROMPT = "写第三章，五千字左右";

type Reply = ReturnType<typeof fauxAssistantMessage>;
type PartCall = {
  /** 第几段，从 1 开始。 */
  part: number;
  current: string;
  task: string;
  project: string;
  signal?: AbortSignal;
};
const say = (text: string) =>
  fauxAssistantMessage(text, { stopReason: "stop" });
/** 在这一段的现稿后面接着写。 */
const longer = ({ current }: PartCall) =>
  say(`${current}${"风".repeat(250)}。`);
/** 模型一直不返回，直到请求被中止。 */
const untilAborted = ({ signal }: PartCall) =>
  new Promise<Reply>((_, reject) =>
    signal?.addEventListener("abort", () => reject(new Error("已中止"))),
  );

async function setup({
  draft = DRAFT,
  onPart = longer,
  root,
}: {
  draft?: string;
  onPart?: (call: PartCall) => Reply | Promise<Reply>;
  root?: string;
} = {}) {
  const prompts: { role: string; text: string }[] = [];
  const calls: (PartCall & { model: string; system: string })[] = [];
  const textOf = (content: unknown): string =>
    typeof content === "string"
      ? content
      : (content as { text?: string }[]).map(({ text }) => text ?? "").join("");
  const f = await fixture(
    (async (
      context: {
        systemPrompt?: string;
        messages: { role: string; content: unknown }[];
      },
      options: { signal?: AbortSignal } | undefined,
      _state: unknown,
      model: { id: string },
    ) => {
      const task = textOf(context.messages.at(-1)!.content);
      const part = /现在扩写第 (\d+) 段[^：]*：\n\n([\s\S]*?)\n\n要求：/u.exec(
        task,
      );
      if (part) {
        const call = {
          part: Number(part[1]),
          current: part[2]!,
          task,
          project: context.messages
            .slice(0, -1)
            .map(({ content }) => textOf(content))
            .join("\n"),
          signal: options?.signal,
        };
        calls.push({
          ...call,
          model: model.id,
          system: JSON.stringify(context),
        });
        return onPart(call);
      }
      const all = JSON.stringify(context.messages);
      const role = /任务角色：(\w+)/u.exec(all)?.[1] ?? "";
      const called = context.messages.some((m) => m.role === "toolResult");
      const use = (name: string, args: Record<string, unknown>) =>
        fauxAssistantMessage(fauxToolCall(name, args as never), {
          stopReason: "toolUse",
        });
      prompts.push({ role, text: all });
      if (role === "write" && !called)
        return use("doc_write", { path: FILE, content: draft });
      if (role === "edit" && !called) return use("doc_read", { path: FILE });
      return say(`${role}完成。`);
    }) as never,
    { root },
  );
  cleanups.push(async () => {
    f.executor.close();
    await remove(f.root);
  });
  const of = (type: string) => f.messages.filter((m) => m.type === type);
  return {
    ...f,
    of,
    prompts,
    calls,
    nodes: () => of("run.started").flatMap((m) => m.nodeId ?? []),
    last: () => of("chapter.length_checked").at(-1),
    text: () => readFile(path.join(f.project, FILE), "utf8"),
    start: (prompt = PROMPT, options: Partial<RunRequest> = {}) =>
      f.executor.handle({
        type: "run",
        runId: "flow",
        prompt,
        projectPath: f.project,
        mode: "mock",
        ...options,
      }),
    ended: () =>
      waitFor(() =>
        f.messages.some((m) =>
          /^workflow\.(finished|failed|cancelled)$/u.test(String(m.type)),
        ),
      ),
    /** 关闭后直接读库里的事件、任务与修订。 */
    stored: async () => {
      f.executor.close();
      const [project] = JSON.parse(
        await readFile(path.join(f.root, "store", "projects.json"), "utf8"),
      ) as { id: string }[];
      const store = new WordHubStore(
        path.join(f.root, "store", "projects", project!.id),
      );
      const events = store.listEvents(project!.id);
      const tasks = store.listTasks("flow");
      const revisions = store.listRevisions(project!.id, `file:${FILE}`);
      store.close();
      return { events, tasks, revisions };
    },
  };
}

describe("写章后补写", () => {
  // 失败原因会写进后台日志
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    cleanups.push(() => vi.restoreAllMocks());
  });

  it("没有字数约定时流程与事件不变", async () => {
    const f = await setup();
    await f.start("写第三章");
    await f.ended();
    expect(f.nodes()).toEqual(["writer", "editor", "reviewer"]);
    expect(f.calls).toEqual([]);
    const { events } = await f.stored();
    expect(events.some((e) => e.type === "chapter.length_checked")).toBe(false);
  });

  it("学术项目不触发", async () => {
    const f = await setup();
    await f.executor.handle({
      type: "project.create",
      folderPath: f.project,
      name: "论文",
      kind: "academic",
      requestId: "create",
    } as never);
    await f.start("写第三章，五千字左右", { workflow: "write-section" });
    await f.ended();
    expect(f.nodes()).toContain("writer");
    expect(f.calls).toEqual([]);
    expect(f.of("chapter.length_checked")).toEqual([]);
  });

  it("第一次就写够时只记一条说明", async () => {
    const f = await setup({ draft: chapter(2750) });
    await f.start("写第三章，三千字左右");
    await f.ended();
    expect(f.calls).toEqual([]);
    expect(f.of("chapter.length_checked")).toHaveLength(1);
    expect(f.last()).toMatchObject({ status: "met", target: 3000 });
    expect(f.last()).not.toHaveProperty("from");
  });

  it("英文章节按单词核对，不按字母", async () => {
    const body = Array.from({ length: PARTS }, () => "word ".repeat(80).trim());
    const f = await setup({
      draft: `# Chapter 3\n\n${body.join("\n\n")}\n`,
      onPart: ({ current }) => say(`${current} ${"more ".repeat(110)}`),
    });
    await f.start("Write Chapter 3, about 2,000 words");
    await f.ended();
    expect(f.calls.length).toBeGreaterThan(0);
    expect(f.last()).toMatchObject({
      status: "short",
      target: 2000,
      from: 882,
    });
  });

  it.each([
    [880, "met"],
    [2200, "over"],
  ])("只写了上限时不补写：%s 字", async (words, status) => {
    const f = await setup({ draft: chapter(words) });
    await f.start("写第三章，两千字以内");
    await f.ended();
    expect(f.calls).toEqual([]);
    expect(f.of("chapter.length_checked").map((m) => m.status)).toEqual([
      status,
    ]);
  });

  it("逐段扩写后一次写入，编辑读到新稿，聊天里只占一行", async () => {
    const recorded = vi.spyOn(WordHubStore.prototype, "recordUsage");
    const f = await setup();
    await f.start();
    await f.ended();
    expect(f.of("workflow.finished")).toHaveLength(1);
    expect(f.nodes()).toEqual(["writer", "editor", "reviewer"]);
    expect(f.calls.map(({ part }) => part)).toEqual(
      Array.from({ length: PARTS }, (_, i) => i + 1),
    );

    // 标题保留，情节次序不变，每段都写长了
    const text = await f.text();
    const [title, ...paragraphs] = text.trimEnd().split("\n\n");
    expect(title).toBe(TITLE);
    expect(paragraphs.map((p) => Number(p.slice(0, 3)))).toEqual(
      Array.from({ length: PARTS }, (_, i) => i),
    );
    const words = countWords(text);
    expect(words).toBe(DRAFT_WORDS + 250 * PARTS);

    // 请求带写手指令、项目资料、全章现稿与已扩写的部分
    const third = f.calls[2]!;
    expect(third.system).toContain("你是文枢的写手");
    expect(third.system).toContain("本次没有工具可用");
    expect(third.project).toContain(`作者对这一章的指令：${PROMPT}`);
    expect(third.project).not.toContain("任务角色");
    expect(third.task).toContain(DRAFT.trim());
    expect(third.task).toContain(paragraphs.slice(0, 2).join("\n\n"));

    // 进度与结果
    const checks = f.of("chapter.length_checked");
    expect(checks.slice(0, -1).map((m) => [m.status, m.part, m.parts])).toEqual(
      Array.from({ length: PARTS }, (_, i) => ["expanding", i + 1, PARTS]),
    );
    expect(checks[0]).toMatchObject({ runId: "flow", words: DRAFT_WORDS });
    expect(f.last()).toMatchObject({ status: "met", words, from: DRAFT_WORDS });

    // 编辑拿到的引用与读到的正文都是新稿
    const { events, tasks, revisions } = await f.stored();
    expect(revisions).toHaveLength(2);
    expect(revisions[1]).toMatchObject({
      status: "current",
      parentRevisionId: revisions[0]!.id,
      author: { type: "agent", id: "writer" },
    });
    const edits = f.prompts.filter(({ role }) => role === "edit");
    expect(edits[0]!.text).toContain(revisions[1]!.id);
    expect(edits[1]!.text).toContain("风".repeat(250));

    // 写入事件与写手自己的写入一致
    const [first, second] = events.filter((e) => e.type === "file.updated");
    for (const key of ["runId", "taskId", "sessionId"] as const)
      expect(second![key]).toBe(first![key]);
    expect(second!.taskId).toBeTruthy();
    expect(second!.actor).toMatchObject({ type: "agent", id: "writer" });
    expect(Object.keys(second!.payload).sort()).toEqual(
      Object.keys(first!.payload).sort(),
    );
    expect(tasks.map((task) => task.kind)).toEqual(["write", "edit", "review"]);

    // 写手只有一条资料记录；每段用量都累加到写手这次运行上
    const own = events.filter((e) => e.runId === first!.runId);
    expect(own.filter((e) => e.type === "context.injected")).toHaveLength(1);
    const usage = own.filter((e) => e.type === "run.usage");
    expect(usage).toHaveLength(2 + PARTS);
    expect(
      recorded.mock.calls.filter(([{ runId }]) => runId === first!.runId),
    ).toHaveLength(2 + PARTS);
    const items = projectChat(events);
    expect(
      items.find((i) => i.kind === "agent" && i.runId === first!.runId),
    ).toMatchObject({
      status: "done",
      usage: {
        output: usage.reduce(
          (sum, e) => sum + Number(e.payload.outputTokens),
          0,
        ),
      },
    });
    expect(
      items.flatMap((i) =>
        i.kind === "notice" && i.id.startsWith("length_") ? [i.text] : [],
      ),
    ).toEqual([
      `第三章共 ${words.toLocaleString("en-US")} 字，达到约定（约 5,000 字），由 ${DRAFT_WORDS.toLocaleString("en-US")} 字补写而来`,
    ]);
  });

  it("沿用工作流里选定的模型", async () => {
    const f = await setup();
    await f.start(PROMPT, { model: "deepseek-flash" });
    await f.ended();
    expect(new Set(f.calls.map(({ model }) => model))).toEqual(
      new Set(["deepseek-flash"]),
    );
  });

  it("只扩写一遍；写明下限时按下限核对", async () => {
    const f = await setup({
      onPart: ({ current }) => say(`${current}${"风".repeat(50)}。`),
    });
    await f.start("写第三章，不少于四千九百字");
    await f.ended();
    expect(f.calls).toHaveLength(PARTS);
    expect(f.last()).toMatchObject({
      status: "short",
      min: 4900,
      words: DRAFT_WORDS + 50 * PARTS,
      reason: "已补写一遍",
    });
    expect(f.of("workflow.finished")).toHaveLength(1);
  });

  it("各段都没有写长时不写入", async () => {
    const f = await setup({ onPart: () => say("雨停。") });
    await f.start();
    await f.ended();
    expect(f.last()).toMatchObject({
      status: "short",
      words: DRAFT_WORDS,
      reason: "补写后没有变长",
    });
    expect(await f.text()).toBe(DRAFT);
    expect((await f.stored()).revisions).toHaveLength(1);
  });

  it.each<[string, () => Reply]>([
    [
      "出错",
      () => {
        throw new Error("模型不可用");
      },
    ],
    [
      "被截断",
      () => fauxAssistantMessage("风".repeat(900), { stopReason: "length" }),
    ],
    ["为空", () => say("# 第三章")],
  ])("某一段%s时整体放弃，保留原稿，工作流仍成功", async (_, fail) => {
    const f = await setup({
      onPart: (call) => (call.part === 3 ? fail() : longer(call)),
    });
    await f.start();
    await f.ended();
    expect(f.calls).toHaveLength(3);
    expect(f.last()).toMatchObject({
      status: "short",
      words: DRAFT_WORDS,
      reason: "补写没有完成",
    });
    expect(f.last()).not.toHaveProperty("from");
    expect(await f.text()).toBe(DRAFT);
    expect(f.nodes()).toEqual(["writer", "editor", "reviewer"]);
    expect(f.of("workflow.finished")).toHaveLength(1);
    expect((await f.stored()).revisions).toHaveLength(1);
  });

  it("某一段超过 180 秒时放弃，保留原稿", async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const limits: number[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      if (ms !== 180_000) return timeout(ms);
      limits.push(ms);
      return limits.length === 2 ? timeout(20) : timeout(ms);
    });
    const f = await setup({
      onPart: (call) => (call.part === 2 ? untilAborted(call) : longer(call)),
    });
    await f.start();
    await f.ended();
    expect(limits).toHaveLength(2);
    expect(f.last()).toMatchObject({ reason: "补写没有完成" });
    expect(await f.text()).toBe(DRAFT);
    expect(f.of("workflow.finished")).toHaveLength(1);
  });

  it("补写途中停止工作流，立即停下并保留稿子", async () => {
    const f = await setup({
      onPart: (call) => (call.part === 2 ? untilAborted(call) : longer(call)),
    });
    void f.start();
    await waitFor(() => f.calls.length === 2);
    await f.executor.handle({ type: "abort", runId: "flow" });
    await f.ended();
    expect(f.of("workflow.cancelled")).toHaveLength(1);
    expect(f.calls).toHaveLength(2);
    expect(f.nodes()).toEqual(["writer"]);
    expect(f.last()).toMatchObject({
      status: "short",
      reason: "补写没有完成",
    });
    expect(await f.text()).toBe(DRAFT);
    const { tasks, revisions } = await f.stored();
    expect(revisions).toHaveLength(1);
    expect(tasks.map((t) => [t.kind, t.status])).toEqual([
      ["write", "succeeded"],
      ["edit", "cancelled"],
      ["review", "cancelled"],
    ]);
  });

  it("预算用完时放弃补写，保留原稿", async () => {
    const { pricing, contextWindow } = presetModels("deepseek").find(
      ({ id }) => id === "deepseek-v4-pro",
    )!;
    const f = await setup({
      onPart: ({ current }) => say(`${current}${"风".repeat(6000)}。`),
    });
    // 每次请求都按整个窗口预留输入，余下的只够输出约 6,000 token
    await f.start(PROMPT, {
      maxCostUsd:
        (contextWindow * pricing.inputUsdPerMillion +
          6000 * pricing.outputUsdPerMillion) /
        1_000_000,
    });
    await f.ended();
    expect(f.calls.length).toBeGreaterThan(0);
    expect(f.calls.length).toBeLessThan(PARTS);
    expect(f.last()).toMatchObject({ reason: "补写没有完成" });
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("章节补写失败"),
      expect.objectContaining({
        message: expect.stringContaining("运行预算"),
      }),
    );
    expect(await f.text()).toBe(DRAFT);
    const { events } = await f.stored();
    expect(events.filter((e) => e.type === "file.updated")).toHaveLength(1);
  });

  it("补写期间作者改了文稿，保留作者的版本", async () => {
    const mine = `${DRAFT}\n作者补的一句。\n`;
    const f = await setup({
      onPart: async (call) => {
        if (call.part === 2)
          await writeFile(path.join(f.project, FILE), mine, "utf8");
        return longer(call);
      },
    });
    await f.start();
    await f.ended();
    expect(await f.text()).toBe(mine);
    expect(f.last()).toMatchObject({
      status: "short",
      words: countWords(mine),
      reason: "扩写期间文稿被改动",
    });
    expect(f.of("workflow.finished")).toHaveLength(1);
  });

  it("补写途中退出，恢复后了结说明，从已写好的稿子继续", async () => {
    const first = await setup({ onPart: untilAborted });
    void first.start();
    await waitFor(() => first.calls.length > 0);
    await first.stored();

    const second = await setup({ root: first.root });
    await second.executor.handle({
      type: "challenge.decide",
      workflowId: "flow",
      threadId: "none",
      decision: "accept",
      requestId: "resume",
    });
    await second.ended();
    expect(second.of("workflow.finished")).toHaveLength(1);
    expect(second.calls).toEqual([]);
    expect(second.nodes()).toEqual(["editor", "reviewer"]);
    expect(await second.text()).toBe(DRAFT);
    const { events } = await second.stored();
    expect(
      projectChat(events).flatMap((i) =>
        i.kind === "notice" && i.id.startsWith("length_") ? [i.text] : [],
      ),
    ).toEqual([
      `第三章共 ${DRAFT_WORDS.toLocaleString("en-US")} 字，仍少于约定的约 5,000 字（补写没有完成）`,
    ]);
  });
});
