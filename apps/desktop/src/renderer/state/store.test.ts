import type { AppEvent, ChapterInfo, Event } from "@wordhub/contracts";
import { projectChat } from "@wordhub/store";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { restoreItems } from "./restore";
import type { ChatItem } from "./types";

// store 在加载时读取 window / localStorage，所以先安装桩再动态导入。
type Invoke = (command: string, payload?: unknown) => Promise<unknown>;
let invoke: ReturnType<typeof vi.fn<Invoke>>;
let useWorkbench: typeof import("./store").useWorkbench;
let initial: ReturnType<typeof useWorkbench.getState>;

class StubFileReader {
  result: string | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readAsDataURL(blob: Blob) {
    void blob.arrayBuffer().then(
      (buffer) => {
        this.result = `data:${blob.type};base64,${Buffer.from(buffer).toString("base64")}`;
        this.onload?.();
      },
      () => this.onerror?.(),
    );
  }
}

beforeAll(async () => {
  invoke = vi.fn<Invoke>();
  vi.stubGlobal("FileReader", StubFileReader);
  vi.stubGlobal("window", {
    location: { search: "" },
    matchMedia: () => ({ matches: false }),
    wordhub: { invoke: (c: string, p?: unknown) => invoke(c, p) },
  });
  vi.stubGlobal("localStorage", {
    getItem: () => null,
    setItem: () => undefined,
  });
  ({ useWorkbench } = await import("./store"));
  initial = useWorkbench.getState();
});

const state = () => useWorkbench.getState();
const items = (): ChatItem[] => state().sessions[0]?.items ?? [];
const emit = (message: Record<string, unknown>) =>
  state().handleEvent({
    type: "run.event",
    payload: message,
  } as AppEvent);
const ofKind = <K extends ChatItem["kind"]>(kind: K) =>
  items().filter(
    (item): item is Extract<ChatItem, { kind: K }> => item.kind === kind,
  );

beforeEach(() => {
  invoke.mockReset();
  useWorkbench.setState(
    {
      ...initial,
      sessions: [{ id: "s1", title: "会话", items: [] }],
      activeSessionId: "s1",
      project: { id: "p1", name: "长安夜", folder: "D:/写作/长安夜" },
      paper: null,
      chapters: [],
      activeChapter: null,
      activeRunId: null,
    },
    true,
  );
});

describe("M8 会话接续", () => {
  const manifest = [
    { id: "current-prompt", kind: "custom", estimatedTokens: 15 },
    {
      id: "session-history",
      kind: "recent",
      estimatedTokens: 860,
      includedTurns: 4,
      omittedTurns: 2,
      tokenBudget: 3000,
    },
    { id: "outline", kind: "outline", estimatedTokens: 150, truncated: true },
  ];
  const other = () => ({
    id: "s2",
    title: "第二章",
    items: [],
    history: { status: "unloaded" as const },
  });

  it("切换后接收任务、审批和上下文事件，消息仍属于原会话", async () => {
    useWorkbench.setState({
      sessions: [...state().sessions, { ...other(), history: undefined }],
    });
    emit({ type: "run.started", runId: "origin" });
    await state().selectSession("s2");
    emit({ type: "run.started", runId: "origin" });
    emit({ type: "task.started", taskId: "t1", sessionId: "s1" });
    emit({ type: "approval.requested", runId: "origin", sessionId: "s1" });
    emit({ type: "context.injected", runId: "origin", manifest });
    expect(state().sessions[1]?.items).toEqual([]);
    expect(ofKind("task")).toHaveLength(1);
    expect(ofKind("approval")).toHaveLength(1);
    expect(ofKind("agent")).toHaveLength(1);
    expect(ofKind("agent")[0]?.context).toEqual(manifest);
  });

  it("迟到的回放只填充目标会话，重复点击不会重复读取或覆盖新消息", async () => {
    useWorkbench.setState({ sessions: [...state().sessions, other()] });
    let resolve!: (value: unknown) => void;
    invoke.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const pending = state().selectSession("s2");
    await state().selectSession("s2");
    await state().send("尚未就绪");
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("chat.list", {
      projectId: "p1",
      sessionId: "s2",
    });
    await state().selectSession("s1");
    emit({ type: "run.started", runId: "current" });
    resolve({
      items: [
        {
          id: "a",
          kind: "agent",
          runId: "previous",
          status: "done",
          at: 10,
          agentId: "writer",
          context: manifest,
        },
      ],
    });
    await pending;
    expect(state().activeSessionId).toBe("s1");
    expect(ofKind("agent")[0]?.runId).toBe("current");
    expect(state().sessions[1]?.items[0]).toMatchObject({ context: manifest });
    await state().selectSession("s2");
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("加载失败可重试，项目切换后忽略上一次的回放", async () => {
    useWorkbench.setState({ sessions: [...state().sessions, other()] });
    invoke.mockRejectedValueOnce(new Error("worker stopped"));
    await state().selectSession("s2");
    expect(state().sessions[1]?.history?.status).toBe("failed");
    invoke.mockResolvedValueOnce({ items: [] });
    await state().selectSession("s2");
    expect(state().sessions[1]?.history).toBeUndefined();
    useWorkbench.setState({ sessions: [other()] });
    invoke.mockResolvedValueOnce({
      items: [{ id: "a", kind: "user", text: "旧项目" }],
    });
    const pending = state().selectSession("s2");
    useWorkbench.setState({
      sessions: [other()],
      project: { id: "p2", name: "另一本", folder: null },
    });
    await pending;
    expect(state().sessions[0]).toEqual(other());
  });
});

describe("会话摘要", () => {
  const ready = { enabled: true, updating: false };
  const reads = () =>
    invoke.mock.calls.filter(([command]) => command === "session.summary");

  it("收到整理消息后读取对应会话，不新建气泡，也不改动会话列表", async () => {
    invoke.mockResolvedValue(ready);
    const { sessions } = state();
    emit({
      type: "session.summary",
      projectId: "p1",
      sessionId: "s2",
      status: "ready",
    });
    await vi.waitFor(() =>
      expect(state().sessionSummaries).toEqual({ "p1/s2": ready }),
    );
    expect(reads()).toEqual([
      ["session.summary", { projectId: "p1", sessionId: "s2" }],
    ]);
    expect(state().sessions).toBe(sessions);
    expect(state().activeRunId).toBeNull();
  });

  it("其他项目的整理消息不触发读取", () => {
    emit({
      type: "session.summary",
      projectId: "p2",
      sessionId: "s1",
      status: "ready",
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("读取期间切换了项目，迟到的结果不会写到新项目", async () => {
    let resolve!: (value: unknown) => void;
    invoke.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const pending = state().refreshSessionSummary("s1");
    useWorkbench.setState({
      project: { id: "p2", name: "乙", folder: "D:/乙" },
    });
    resolve(ready);
    await pending;
    expect(state().sessionSummaries["p2/s1"]).toBeUndefined();
  });

  it("命令不可用时保持空状态，不加提示", async () => {
    invoke.mockRejectedValue(new Error("未知命令"));
    await state().refreshSessionSummary("s1");
    expect(state().sessionSummaries).toEqual({});
    expect(items()).toEqual([]);
  });

  it("作废条目后采用返回的状态，失败时抛出原因", async () => {
    invoke.mockResolvedValueOnce(ready);
    await state().setSummaryEntry("s1", "K1", false);
    expect(invoke).toHaveBeenCalledWith("session.summary.setEntry", {
      projectId: "p1",
      sessionId: "s1",
      entryId: "K1",
      active: false,
    });
    expect(state().sessionSummaries["p1/s1"]).toEqual(ready);
    invoke.mockRejectedValueOnce(new Error("条目不存在"));
    await expect(state().setSummaryEntry("s1", "K9", false)).rejects.toThrow(
      "条目不存在",
    );
  });

  it("重新整理后返回是否开始，并重新读取", async () => {
    invoke.mockResolvedValueOnce({ started: true });
    invoke.mockResolvedValueOnce({ enabled: true, updating: true });
    await expect(state().rebuildSessionSummary("s1")).resolves.toBe(true);
    await vi.waitFor(() =>
      expect(state().sessionSummaries["p1/s1"]?.updating).toBe(true),
    );
  });
});

describe("项目决定", () => {
  const list = (id: string) => ({ decisions: [{ id }] });
  const ids = (projectId: string) =>
    state().decisions[projectId]?.map((item) => item.id);
  const deferred = () => {
    let resolve!: (value: unknown) => void;
    invoke.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    return (value: unknown) => resolve(value);
  };

  it("收到变化消息后重新读取，不改动会话；其他项目的不理会", async () => {
    invoke.mockResolvedValue(list("D1"));
    const { sessions } = state();
    emit({ type: "decisions.changed", projectId: "p2" });
    expect(invoke).not.toHaveBeenCalled();
    emit({ type: "decisions.changed", projectId: "p1" });
    await vi.waitFor(() => expect(ids("p1")).toEqual(["D1"]));
    expect(invoke.mock.calls).toEqual([["decision.list", { projectId: "p1" }]]);
    expect(state().sessions).toBe(sessions);
  });

  it("读取期间切换了项目，迟到的结果只写回原项目", async () => {
    const resolve = deferred();
    const pending = state().refreshDecisions();
    useWorkbench.setState({
      project: { id: "p2", name: "乙", folder: "D:/乙" },
    });
    invoke.mockResolvedValueOnce({ decisions: [] });
    await state().refreshDecisions();
    resolve(list("D1"));
    await pending;
    expect(ids("p2")).toEqual([]);
    expect(ids("p1")).toEqual(["D1"]);
  });

  it("操作返回的列表不会被更早发出的读取覆盖", async () => {
    const resolve = deferred();
    const pending = state().refreshDecisions();
    invoke.mockResolvedValueOnce({ ...list("D2"), id: "D2" });
    await expect(
      state().addDecision({
        kind: "decision",
        text: "凶手是裴照",
        source: { runId: "r1", entryId: "K1" },
      }),
    ).resolves.toBe("D2");
    expect(invoke).toHaveBeenLastCalledWith("decision.add", {
      projectId: "p1",
      sessionId: "s1",
      kind: "decision",
      text: "凶手是裴照",
      source: { runId: "r1", entryId: "K1" },
    });
    invoke.mockRejectedValueOnce(new Error("后台重启"));
    resolve(list("D1"));
    await pending;
    expect(ids("p1")).toEqual(["D2"]);
  });

  it("命令不可用时保持为空；操作失败时抛出原因，列表不变", async () => {
    invoke.mockRejectedValue(new Error("未知命令"));
    await state().refreshDecisions();
    expect(state().decisions).toEqual({});
    expect(items()).toEqual([]);
    await expect(
      state().updateDecision("D1", { status: "retired" }),
    ).rejects.toThrow("未知命令");
    expect(state().decisions).toEqual({});
  });

  it("作者消息带着自己的 runId：发送时就有，重启回放后一致", async () => {
    invoke.mockResolvedValue(undefined);
    await state().send("@写手 每章五千字");
    const sent = ofKind("user")[0]!;
    expect(sent.runId).toBe(ofKind("agent")[0]?.runId);
    const events = [
      {
        id: "e1",
        seq: 1,
        type: "chat.user_message",
        runId: sent.runId,
        actor: { type: "user", id: "user" },
        payload: { text: sent.text },
        occurredAt: "2026-12-24T08:00:00.000Z",
      },
    ] as unknown as Event[];
    useWorkbench.setState({
      sessions: [
        { id: "s1", title: "会话", items: [], history: { status: "unloaded" } },
      ],
    });
    invoke.mockResolvedValueOnce({ events, items: projectChat(events) });
    await state().selectSession("s1");
    expect(ofKind("user")[0]).toMatchObject({
      text: sent.text,
      runId: sent.runId,
    });
  });
});

describe("运行生命周期", () => {
  it("run.started 新建气泡并记为当前运行", () => {
    emit({ type: "run.started", runId: "r1", agentId: "writer", model: "m" });
    expect(ofKind("agent")).toHaveLength(1);
    expect(ofKind("agent")[0]).toMatchObject({
      runId: "r1",
      status: "thinking",
      model: "m",
    });
    expect(state().activeRunId).toBe("r1");
  });

  it("发送时已建好的气泡不会因为 run.started 重复出现", () => {
    emit({ type: "run.started", runId: "r1", agentId: "writer" });
    emit({ type: "run.started", runId: "r1", agentId: "writer" });
    expect(ofKind("agent")).toHaveLength(1);
  });

  it("run.text 逐段追加并进入 streaming", () => {
    emit({ type: "run.started", runId: "r1" });
    emit({ type: "run.text", runId: "r1", delta: "暮鼓" });
    emit({ type: "run.text", runId: "r1", delta: "三百声。" });
    expect(ofKind("agent")[0]).toMatchObject({
      status: "streaming",
      text: "暮鼓三百声。",
    });
  });

  it("多次请求的用量累加，收尾事件不覆盖累计值", () => {
    const usage = {
      input: 2,
      output: 10,
      cacheRead: 88,
      cacheWrite: 10,
      totalTokens: 110,
      cost: { total: 0.25 },
    };
    emit({ type: "run.started", runId: "r1" });
    emit({ type: "run.usage", runId: "r1", usage });
    emit({ type: "run.usage", runId: "r1", usage });
    emit({ type: "run.finished", runId: "r1", text: "完成", usage });
    expect(ofKind("agent")[0]?.usage).toEqual({
      input: 200,
      output: 20,
      total: 220,
      cost: 0.5,
    });
  });

  it("断流重发会撤回半截正文，与事件回放一致", () => {
    emit({ type: "run.started", runId: "r1" });
    emit({ type: "run.text", runId: "r1", delta: "先查。" });
    emit({ type: "run.text", runId: "r1", delta: "半截" });
    emit({ type: "run.stream_retry", runId: "r1", discardedText: 2 });
    emit({ type: "run.text", runId: "r1", delta: "完成。" });
    expect(ofKind("agent")[0]?.text).toBe("先查。完成。");
  });

  it.each(["summary", "fallback"])(
    "压缩说明（%s）实时显示与重启回放一致",
    (method) => {
      const payload = {
        reason: "threshold",
        method,
        beforeTokens: 96_000,
        afterTokens: 18_000,
        summary: "## 任务进展\n<b>按原样显示</b>",
      };
      emit({ type: "run.started", runId: "r1" });
      emit({ type: "run.context_compacted", runId: "r1", ...payload });
      const replayed = restoreItems(
        projectChat([
          {
            id: "e1",
            seq: 1,
            schemaVersion: 1,
            projectId: "p1",
            sessionId: "s1",
            runId: "r1",
            type: "run.context_compacted",
            actor: { type: "system", id: "worker" },
            occurredAt: new Date().toISOString(),
            visibility: "room",
            payload,
          } satisfies Event,
        ]),
      );
      const shown = (item?: ChatItem) =>
        item?.kind === "notice" && {
          text: item.text,
          tone: item.tone,
          detail: item.detail,
        };
      expect(shown(ofKind("notice")[0])).toEqual({
        text: expect.stringContaining("（约 9.6 万 → 1.8 万 token）"),
        tone: undefined,
        detail: payload.summary,
      });
      expect(shown(replayed[0])).toEqual(shown(ofKind("notice")[0]));
    },
  );

  it("编译检查与台账说明实时显示与重启回放一致", () => {
    const chapter = "chapters/5-implementation.tex";
    const results = [
      {
        type: "latex.checked",
        payload: {
          chapter,
          status: "issues",
          round: 2,
          issues: [{ file: chapter, line: 3, kind: "error", message: "错" }],
          otherIssues: [],
        },
      },
      {
        type: "ledger.checked",
        payload: { chapter, status: "partial", missing: ["C-28", "C-29"] },
      },
    ];
    for (const { type, payload } of results)
      emit({ type, runId: "flow", ...payload });
    const replayed = restoreItems(
      projectChat(
        results.map(
          ({ type, payload }, index) =>
            ({
              id: `e${index}`,
              seq: index + 1,
              schemaVersion: 1,
              projectId: "p1",
              sessionId: "s1",
              runId: "flow",
              type,
              actor: { type: "system", id: "coordinator" },
              occurredAt: new Date().toISOString(),
              visibility: "room",
              payload,
            }) satisfies Event,
        ),
      ),
    );
    const shown = (items: ChatItem[]) =>
      items.map(
        (item) => item.kind === "notice" && [item.text, item.tone, item.detail],
      );
    expect(shown(ofKind("notice"))).toEqual([
      ["第 5 章修正两轮后仍有 1 处问题", "warn", `${chapter}:3 错`],
      ["台账仍缺 2 个编号", "warn", `章节：${chapter}\n仍缺：C-28、C-29`],
    ]);
    expect(shown(replayed)).toEqual(shown(ofKind("notice")));
  });

  it("章节补写进度只占一行，费用计入写手，实时显示与重启回放一致", () => {
    const path = "chapters/第十三章.md";
    const usage = (input: number, total: number) => ({
      type: "run.usage",
      runId: "writer-run",
      payload: {
        usage: { input, output: 10, totalTokens: input + 10, cost: { total } },
      },
    });
    const length = (payload: Record<string, unknown>, runId = "flow") => ({
      type: "chapter.length_checked",
      runId,
      payload: { path, target: 5000, ...payload },
    });
    const part = (part: number) =>
      length({ words: 2205, status: "expanding", part, parts: 2 });
    const events = [
      {
        type: "run.started",
        runId: "writer-run",
        payload: { agentId: "writer" },
      },
      usage(100, 0.01),
      { type: "run.finished", runId: "writer-run", payload: { text: "写好" } },
      part(1),
      usage(200, 0.02),
      {
        type: "task.created",
        runId: "flow",
        payload: { taskId: "t1", kind: "edit", assignedAgent: "editor" },
      },
      part(2),
      usage(300, 0.03),
      length({ words: 3900, status: "short", reason: "已补写一遍" }),
      length({ words: 4686, status: "met" }, "flow2"),
    ];
    const snapshots = events.map(({ type, runId, payload }) => {
      emit({ type, runId, ...payload });
      return state().sessions.flatMap((session) =>
        session.items.flatMap((item) =>
          item.kind === "notice" ? [item.text] : [],
        ),
      );
    });
    expect(snapshots[3]).toEqual([
      "第十三章现有 2,205 字，目标约 5,000 字，正在补写第 1 段，共 2 段",
    ]);
    expect(snapshots[6]).toEqual([
      "第十三章现有 2,205 字，目标约 5,000 字，正在补写第 2 段，共 2 段",
    ]);
    const replayed = restoreItems(
      projectChat(
        events.map(
          ({ type, runId, payload }, index) =>
            ({
              id: `e${index}`,
              seq: index + 1,
              schemaVersion: 1,
              projectId: "p1",
              sessionId: "s1",
              runId,
              type,
              actor: { type: "system", id: "coordinator" },
              occurredAt: new Date().toISOString(),
              visibility: "room",
              payload,
            }) satisfies Event,
        ),
      ),
    );
    const shown = (items: ChatItem[]) =>
      items.map((item) =>
        item.kind === "notice"
          ? [item.id, item.text, item.tone]
          : item.kind === "task"
            ? [item.label, item.status]
            : item.kind === "agent" && [item.text, item.status, item.usage],
      );
    const live = state().sessions.flatMap((session) => session.items);
    expect(shown(live)).toEqual([
      [
        "写好",
        "done",
        { input: 600, output: 30, total: 630, cost: expect.closeTo(0.06) },
      ],
      [
        `length_flow_${path}`,
        "第十三章共 3,900 字，仍少于约定的约 5,000 字（已补写一遍）",
        "warn",
      ],
      ["编辑 · 润色", "ready"],
      [
        `length_flow2_${path}`,
        "第十三章共 4,686 字，达到约定（约 5,000 字）",
        undefined,
      ],
    ]);
    expect(shown(replayed)).toEqual(shown(live));
  });

  it("停止工作流后清除当前运行并说明", () => {
    emit({ type: "workflow.started", runId: "flow", label: "写一节" });
    expect(state().activeRunId).toBe("flow");
    emit({ type: "workflow.cancelled", runId: "flow" });
    expect(state().activeRunId).toBeNull();
    expect(ofKind("notice").at(-1)?.text).toBe("工作流已停止");
  });

  it("工具开始与结束：同名工具并行时按最后一个运行中的收尾", () => {
    emit({ type: "run.started", runId: "r1" });
    emit({ type: "run.tool_execution_start", runId: "r1", tool: "bible.read" });
    emit({ type: "run.tool_execution_start", runId: "r1", tool: "bible.read" });
    emit({ type: "run.tool_execution_end", runId: "r1", tool: "bible.read" });
    expect(ofKind("agent")[0]?.tools.map((t) => t.status)).toEqual([
      "running",
      "done",
    ]);
  });

  it("工具按调用编号收尾，记下对象与失败；恢复后同一次调用不重复列出", () => {
    emit({ type: "run.started", runId: "r1" });
    const start = (toolCallId: string, path: string) =>
      emit({
        type: "run.tool_execution_start",
        runId: "r1",
        tool: "doc.read",
        toolCallId,
        args: { path },
      });
    start("c1", "chapters/第一章.md");
    start("c2", "chapters/第二章.md");
    emit({
      type: "run.tool_execution_end",
      runId: "r1",
      tool: "doc.read",
      toolCallId: "c1",
      ok: false,
    });
    start("c2", "chapters/第二章.md");
    expect(
      ofKind("agent")[0]?.tools.map(({ target, status }) => [target, status]),
    ).toEqual([
      ["chapters/第一章.md", "error"],
      ["chapters/第二章.md", "running"],
    ]);
  });

  it("run.finished 收尾并清除当前运行，空正文用事件里的文本补上", () => {
    emit({ type: "run.started", runId: "r1" });
    emit({
      type: "run.finished",
      runId: "r1",
      text: "完成",
      usage: { input: 1, output: 2, totalTokens: 3, cost: { total: 0.5 } },
    });
    expect(ofKind("agent")[0]).toMatchObject({
      status: "done",
      text: "完成",
      usage: { input: 1, output: 2, total: 3, cost: 0.5 },
    });
    expect(state().activeRunId).toBeNull();
  });

  it("已有正文时 run.finished 不覆盖", () => {
    emit({ type: "run.started", runId: "r1" });
    emit({ type: "run.text", runId: "r1", delta: "已有" });
    emit({ type: "run.finished", runId: "r1", text: "别的" });
    expect(ofKind("agent")[0]?.text).toBe("已有");
  });

  it("中止与中断都会清除当前运行", () => {
    emit({ type: "run.started", runId: "r1" });
    emit({ type: "run.aborted", runId: "r1" });
    expect(ofKind("agent")[0]?.status).toBe("aborted");
    expect(state().activeRunId).toBeNull();
    emit({ type: "run.started", runId: "r2" });
    emit({ type: "run.interrupted", runId: "r2" });
    expect(ofKind("agent")[1]?.status).toBe("interrupted");
    expect(state().activeRunId).toBeNull();
  });

  it("error 事件把气泡标为出错并释放发送按钮", () => {
    emit({ type: "run.started", runId: "r1" });
    emit({ type: "error", runId: "r1", error: "401" });
    expect(ofKind("agent")[0]).toMatchObject({ status: "error", error: "401" });
    expect(state().activeRunId).toBeNull();
  });

  it("后台进程崩溃：进行中的运行被标为出错", () => {
    emit({ type: "run.started", runId: "r1" });
    state().handleEvent({
      type: "worker.state",
      payload: { state: "crashed" },
    } as never);
    expect(state().worker).toBe("crashed");
    expect(ofKind("agent")[0]?.status).toBe("error");
    expect(state().activeRunId).toBeNull();
  });

  it("权限被拒给出带原因的警告提示", () => {
    emit({ type: "permission.denied", reason: "路径不在授权范围" });
    expect(ofKind("notice")[0]).toMatchObject({ tone: "warn" });
    expect(ofKind("notice")[0]?.text).toContain("路径不在授权范围");
  });
});

describe("审批与质询", () => {
  it("approval.requested 生成带预览与差异的审批卡", () => {
    emit({
      type: "approval.requested",
      runId: "r1",
      tool: "doc.write",
      path: "chapters/第一章.md",
      contentLength: 800,
      contentPreview: "暮鼓三百声",
      diff: { addedLines: 4, removedLines: 1 },
    });
    expect(ofKind("approval")[0]).toMatchObject({
      path: "chapters/第一章.md",
      preview: "暮鼓三百声",
      contentLength: 800,
      diff: { addedLines: 4, removedLines: 1 },
      options: ["批准", "拒绝"],
    });
  });

  it("局部修改的审批卡：实时显示与事件回放一致，旧事件不带 edits", () => {
    const payload = {
      tool: "latex.edit",
      path: "chapters/a.tex",
      edits: [
        { old: "二", new: "" },
        { old: "长".repeat(2001), new: "短" },
        { old: 1, new: "格式不对" },
      ],
      diff: { addedLines: 0, removedLines: 1 },
    };
    emit({ type: "approval.requested", runId: "r1", ...payload });
    const live = ofKind("approval")[0];
    const [restored] = restoreItems(
      JSON.parse(
        JSON.stringify(
          projectChat([
            {
              id: "e1",
              seq: 1,
              schemaVersion: 1,
              projectId: "p",
              sessionId: "s1",
              runId: "r1",
              type: "approval.requested",
              actor: { type: "agent", id: "writer" },
              occurredAt: new Date().toISOString(),
              visibility: "room",
              payload,
            },
          ]),
        ),
      ),
    );
    expect(live?.edits).toEqual([
      { old: "二", new: "" },
      { old: "长".repeat(2000), new: "短", oldOmitted: 1 },
    ]);
    expect(restored).toEqual({ ...live, id: "e1", at: expect.any(Number) });

    emit({ type: "approval.requested", runId: "r2", tool: "doc.write" });
    expect(ofKind("approval")[1]?.edits).toBeUndefined();
  });

  it("批准 / 拒绝 / 过期分别标记同一运行的审批卡", () => {
    for (const [type, text] of [
      ["approval.granted", "批准"],
      ["approval.rejected", "拒绝"],
      ["approval.expired", "已过期，可重新发起"],
    ] as const) {
      useWorkbench.setState({ sessions: [{ id: "s1", title: "", items: [] }] });
      emit({ type: "approval.requested", runId: "r1", tool: "doc.write" });
      emit({ type, runId: "r1" });
      expect(ofKind("approval")[0]?.resolved).toBe(text);
    }
  });

  it("两条升级卡互不影响：裁决一条不会把另一条标为已处理", () => {
    emit({
      type: "escalation.created",
      runId: "w1",
      workflowId: "w1",
      threadId: "th1",
    });
    emit({
      type: "escalation.created",
      runId: "w1",
      workflowId: "w1",
      threadId: "th2",
    });
    emit({
      type: "escalation.resolved",
      runId: "w1",
      threadId: "th1",
      decision: "accept",
    });
    const cards = ofKind("approval");
    expect(cards.map((c) => c.resolved)).toEqual(["接受修改", undefined]);
  });

  it("escalation.resolved 的“保留原文”决定", () => {
    emit({ type: "escalation.created", runId: "w1", threadId: "th1" });
    emit({
      type: "escalation.resolved",
      runId: "w1",
      threadId: "th1",
      decision: "keep",
    });
    expect(ofKind("approval")[0]?.resolved).toBe("保留原文");
  });

  it("challenge.raise 创建质询线程，再次提出只更新轮次与主张", () => {
    emit({
      type: "challenge.raise",
      threadId: "th1",
      actorId: "reviewer",
      claim: "右手持刀",
      round: 1,
    });
    emit({
      type: "challenge.raise",
      threadId: "th1",
      claim: "仍是右手",
      round: 2,
    });
    expect(ofKind("thread")).toHaveLength(1);
    expect(ofKind("thread")[0]).toMatchObject({
      round: 2,
      claim: "仍是右手",
      from: "reviewer",
    });
  });

  it("challenge.reply 追加回复", () => {
    emit({ type: "challenge.raise", threadId: "th1", claim: "x" });
    emit({
      type: "challenge.reply",
      threadId: "th1",
      actorId: "writer",
      text: "改为左手",
    });
    expect(ofKind("thread")[0]?.replies).toEqual([
      { agentId: "writer", text: "改为左手" },
    ]);
  });
});

describe("工作流与任务", () => {
  it("workflow.started 去掉父运行的空“构思中”占位，并加一条启动提示", () => {
    emit({ type: "run.started", runId: "w1" });
    emit({
      type: "workflow.started",
      runId: "w1",
      label: "全流程写作",
      estimate: { costUsd: 0.12 },
    });
    expect(ofKind("agent")).toHaveLength(0);
    expect(ofKind("notice")[0]?.text).toContain("全流程写作");
    expect(state().activeRunId).toBe("w1");
  });

  it("workflow.finished / failed 释放当前运行并给出提示", () => {
    emit({ type: "workflow.started", runId: "w1" });
    emit({ type: "workflow.finished", runId: "w1" });
    expect(state().activeRunId).toBeNull();
    emit({ type: "workflow.started", runId: "w2" });
    emit({ type: "workflow.failed", runId: "w2" });
    expect(state().activeRunId).toBeNull();
    expect(ofKind("notice").at(-1)).toMatchObject({ tone: "warn" });
  });

  it("task.* 事件按 taskId 合并成一张卡并更新状态", () => {
    emit({
      type: "task.created",
      taskId: "t1",
      assignedAgent: "writer",
      kind: "write",
    });
    emit({ type: "task.started", taskId: "t1" });
    expect(ofKind("task")).toHaveLength(1);
    expect(ofKind("task")[0]?.status).toBe("running");
    emit({ type: "task.succeeded", taskId: "t1" });
    expect(ofKind("task")[0]?.status).toBe("succeeded");
    emit({ type: "task.failed", taskId: "t2" });
    emit({ type: "task.blocked", taskId: "t3" });
    expect(ofKind("task").map((t) => t.status)).toEqual([
      "succeeded",
      "failed",
      "blocked",
    ]);
  });

  it("没有 taskId 的任务事件被忽略", () => {
    emit({ type: "task.started" });
    expect(ofKind("task")).toHaveLength(0);
  });
});

describe("纲领问询", () => {
  const question = (extra: Record<string, unknown> = {}) => ({
    type: "intake.question",
    intakeId: "i1",
    questionId: "q1",
    key: "protagonist",
    prompt: "主角是谁？",
    ...extra,
  });

  it("同一问题重复出现时更新而不是重复添加，并保留已填答案", () => {
    emit(question());
    emit({ type: "intake.answer", questionId: "q1", value: "裴照" });
    emit(question({ prompt: "主角是谁？（改）" }));
    expect(ofKind("question")).toHaveLength(1);
    expect(ofKind("question")[0]).toMatchObject({
      prompt: "主角是谁？（改）",
      value: "裴照",
      resolved: true,
    });
  });

  it("intake.answer 标记问题已回答", () => {
    emit(question());
    emit({ type: "intake.answer", questionId: "q1", value: "裴照" });
    expect(ofKind("question")[0]).toMatchObject({
      value: "裴照",
      resolved: true,
    });
  });
});

describe("纲领草稿", () => {
  it("开始→就绪：同一张草稿卡先显示生成中，再填入文档", () => {
    emit({ type: "intake.draft.started", intakeId: "i1" });
    expect(ofKind("draft")[0]).toMatchObject({ status: "generating" });
    emit({
      type: "intake.draft.ready",
      intakeId: "i1",
      source: "model",
      model: "deepseek-v4-pro",
      documents: { "outline.md": "第一章", "setting.md": "崇仁坊" },
    });
    expect(ofKind("draft")).toHaveLength(1);
    expect(ofKind("draft")[0]).toMatchObject({
      status: "ready",
      source: "model",
      documents: [
        { file: "outline.md", title: "大纲", content: "第一章" },
        { file: "setting.md", title: "设定词典", content: "崇仁坊" },
      ],
    });
  });

  it("失败后回退为模板：保留失败原因并标记来源", () => {
    emit({ type: "intake.draft.started", intakeId: "i1" });
    emit({ type: "intake.draft.failed", intakeId: "i1", error: "超时" });
    emit({
      type: "intake.draft.ready",
      intakeId: "i1",
      source: "template",
      documents: { "outline.md": "x" },
    });
    expect(ofKind("draft")[0]).toMatchObject({
      source: "template",
      error: "超时",
    });
  });

  it("重新生成：旧文档被清空并回到生成中", () => {
    emit({
      type: "intake.draft.ready",
      intakeId: "i1",
      source: "model",
      documents: { "outline.md": "旧" },
    });
    emit({ type: "intake.draft.started", intakeId: "i1" });
    expect(ofKind("draft")[0]).toMatchObject({
      status: "generating",
      documents: [],
    });
  });
});

describe("质询分类", () => {
  it("challenge.raise 把分类与引文带到质询卡，再次提出时保留", () => {
    emit({
      type: "challenge.raise",
      threadId: "t1",
      actorId: "reviewer",
      claim: "右手与左撇子冲突",
      category: "character",
      citations: [{ source: "chapters/第三章.md", quote: "右手按住刀柄" }],
      round: 1,
    });
    emit({
      type: "challenge.raise",
      threadId: "t1",
      claim: "仍冲突",
      round: 2,
    });
    expect(ofKind("thread")[0]).toMatchObject({
      category: "character",
      citations: [{ source: "chapters/第三章.md", quote: "右手按住刀柄" }],
      round: 2,
    });
  });
});

describe("事实", () => {
  const fact = (id: string, status: string) => ({
    id,
    kind: "character_state",
    subject: "老周",
    statement: "老周死亡",
    chapter: "chapters/第五章.md",
    quote: "老周倒在质库后墙下",
    status,
    proposedAt: "2026-10-22T00:00:00.000Z",
  });

  it("refreshFacts 载入事实、摘要与定稿章节", async () => {
    invoke.mockResolvedValue({
      facts: [fact("f1", "proposed")],
      summaries: [{ chapter: "chapters/第五章.md", text: "老周死了", at: "x" }],
      finalized: ["chapters/第五章.md"],
    });
    await state().refreshFacts();
    expect(state().facts).toHaveLength(1);
    expect(state().summaries[0]?.text).toBe("老周死了");
    expect(state().finalized).toEqual(["chapters/第五章.md"]);
  });

  it("decideFacts 先乐观更新，再通知后台", async () => {
    useWorkbench.setState({ facts: [fact("f1", "proposed")] as never });
    invoke.mockResolvedValue({ status: "confirmed" });
    const pending = state().decideFacts(["f1"], "confirm");
    expect(state().facts[0]?.status).toBe("confirmed");
    await pending;
    expect(invoke).toHaveBeenCalledWith("fact.decide", {
      projectId: "p1",
      factIds: ["f1"],
      decision: "confirm",
    });
  });

  it("决定失败时以事件日志为准刷新回来", async () => {
    useWorkbench.setState({ facts: [fact("f1", "proposed")] as never });
    invoke.mockImplementation(async (command) => {
      if (command === "fact.decide") throw new Error("busy");
      return { facts: [fact("f1", "proposed")], summaries: [], finalized: [] };
    });
    await state().decideFacts(["f1"], "reject");
    expect(state().facts[0]?.status).toBe("proposed");
  });

  it("事实 / 摘要 / 定稿事件触发刷新", async () => {
    invoke.mockResolvedValue({ facts: [], summaries: [], finalized: [] });
    for (const type of [
      "fact.proposed",
      "fact.confirmed",
      "fact.rejected",
      "chapter.summary",
      "chapter.finalized",
    ]) {
      invoke.mockClear();
      emit({ type });
      await vi.waitFor(() =>
        expect(invoke).toHaveBeenCalledWith("fact.list", { projectId: "p1" }),
      );
    }
  });

  it("整理进度推送后更新进度并刷新事实；别的项目的不理会", async () => {
    invoke.mockResolvedValue({ facts: [], summaries: [], finalized: [] });
    const collection = {
      pending: ["chapters/第二章.md"],
      running: { chapter: "chapters/第二章.md", done: 1, total: 2 },
    };
    emit({ type: "facts.collection", projectId: "p2", collection });
    expect(state().factCollection).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
    emit({ type: "facts.collection", projectId: "p1", collection });
    expect(state().factCollection).toEqual(collection);
    expect(invoke).toHaveBeenCalledWith("fact.list", { projectId: "p1" });
  });

  it("读过整理进度后，章节改动与定稿会重新读取", async () => {
    invoke.mockResolvedValue({ facts: [], chapters: [] });
    const read = () =>
      invoke.mock.calls.filter(([command]) => command === "facts.collection");
    useWorkbench.setState({ factCollection: null });
    emit({ type: "chapters.changed", projectId: "p1" });
    expect(read()).toHaveLength(0);
    useWorkbench.setState({ factCollection: { pending: [] } });
    emit({ type: "chapters.changed", projectId: "p1" });
    emit({ type: "chapter.finalized" });
    expect(read()).toHaveLength(2);
  });

  it("没有项目时不请求", async () => {
    useWorkbench.setState({ project: { name: "未命名项目", folder: null } });
    await state().refreshFacts();
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("纸面与章节", () => {
  const info = (
    name: string,
    number: number,
    mtimeMs: number,
  ): ChapterInfo => ({
    path: `chapters/${name}`,
    name,
    number,
    size: 10,
    mtimeMs,
  });
  const freshDisk = () => ({
    chapters: [info("第一章.md", 1, 1000), info("第二章.md", 2, 3000)],
    files: {
      "chapters/第一章.md": "# 第一章 暮鼓\n\n暮鼓三百声。",
      "chapters/第二章.md": "# 第二章 残月\n\n残月悬在天边。",
    } as Record<string, string>,
  });
  let disk = freshDisk();
  beforeEach(() => {
    disk = freshDisk(); // 每个用例都从干净的磁盘开始，避免互相污染
  });
  const mountDisk = () =>
    invoke.mockImplementation(async (command, payload) => {
      if (command === "chapter.list") return { chapters: disk.chapters };
      if (command === "chapter.read") {
        const path = (payload as { path: string }).path;
        const mtimeMs =
          disk.chapters.find((c) => c.path === path)?.mtimeMs ?? 0;
        return {
          path,
          content: disk.files[path] ?? "",
          contentHash: "h",
          mtimeMs,
        };
      }
      return { watching: true };
    });

  it("Agent 写章节：纸面立即显示并切到该章", () => {
    emit({
      type: "file.updated",
      path: "chapters/第一章.md",
      content: "# 第一章 暮鼓\n\n暮鼓三百声。",
    });
    expect(state().activeChapter).toBe("chapters/第一章.md");
    expect(state().paper?.paragraphs[0]?.text).toBe("暮鼓三百声。");
  });

  it("写到 chapters/ 之外的文件不改变纸面", () => {
    emit({ type: "file.updated", path: "notes/备忘.md", content: "杂记" });
    expect(state().paper).toBeNull();
  });

  it("首次同步：显示最近修改的章节，并记录磁盘修改时间", async () => {
    mountDisk();
    await state().syncChapters();
    expect(state().activeChapter).toBe("chapters/第二章.md");
    expect(state().paper).toMatchObject({
      no: "第二章",
      title: "残月",
      mtimeMs: 3000,
    });
  });

  it("selectChapter 切换并读取所选章节", async () => {
    mountDisk();
    await state().syncChapters();
    await state().selectChapter("chapters/第一章.md");
    expect(state().paper?.title).toBe("暮鼓");
  });

  it("磁盘内容被外部改动（修改时间变化）后重读", async () => {
    mountDisk();
    await state().syncChapters();
    disk.files["chapters/第二章.md"] = "# 第二章 残月\n\n我在别处改了这一段。";
    disk.chapters = [info("第一章.md", 1, 1000), info("第二章.md", 2, 4000)];
    await state().syncChapters();
    expect(state().paper?.paragraphs[0]?.text).toBe("我在别处改了这一段。");
  });

  it("修改时间没变时不重复读取", async () => {
    mountDisk();
    await state().syncChapters();
    const reads = () =>
      invoke.mock.calls.filter(([c]) => c === "chapter.read").length;
    const before = reads();
    await state().syncChapters();
    expect(reads()).toBe(before);
  });

  it("chapters.changed 只处理当前项目的通知", async () => {
    mountDisk();
    emit({ type: "chapters.changed", projectId: "other" });
    expect(invoke).not.toHaveBeenCalled();
    emit({ type: "chapters.changed", projectId: "p1" });
    await vi.waitFor(() => expect(state().paper).not.toBeNull());
  });

  it("所有章节文件被删除后，来自磁盘的纸面被清空", async () => {
    mountDisk();
    await state().syncChapters();
    disk.chapters = [];
    await state().syncChapters();
    expect(state().paper).toBeNull();
    expect(state().activeChapter).toBeNull();
  });

  it("读取期间又切换了章节：先发出的慢请求不会覆盖后选的章节", async () => {
    let releaseFirst: () => void = () => undefined;
    invoke.mockImplementation(async (command, payload) => {
      if (command === "chapter.list") return { chapters: disk.chapters };
      const path = (payload as { path: string }).path;
      if (path.endsWith("第一章.md"))
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      return {
        path,
        content: disk.files[path],
        contentHash: "h",
        mtimeMs: disk.chapters.find((c) => c.path === path)?.mtimeMs,
      };
    });
    const slow = state().selectChapter("chapters/第一章.md");
    await vi.waitFor(() =>
      expect(state().activeChapter).toBe("chapters/第一章.md"),
    );
    await state().selectChapter("chapters/第二章.md");
    releaseFirst();
    await slow;
    expect(state().activeChapter).toBe("chapters/第二章.md");
    expect(state().paper?.title).toBe("残月");
  });

  it("读取失败时保留当前纸面", async () => {
    mountDisk();
    await state().syncChapters();
    invoke.mockRejectedValue(new Error("busy"));
    await state().syncChapters();
    expect(state().paper?.title).toBe("残月");
  });

  it("没有项目 ID 时不请求磁盘", async () => {
    useWorkbench.setState({ project: { name: "未命名项目", folder: null } });
    await state().syncChapters();
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("对话附件与模型能力", () => {
  const PNG_1X1 = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZbQAAAABJRU5ErkJggg==",
    "base64",
  );

  it("添加附件按类型落盘并带回显地址，移除时同步清理", async () => {
    useWorkbench.setState({
      composerAttachments: [],
      composerError: undefined,
      composerUploading: false,
    });
    const saved: Array<Record<string, unknown>> = [];
    invoke.mockImplementation(async (command, payload) => {
      if (command === "chat.saveAttachment") {
        const input = payload as {
          projectId: string;
          name: string;
          mime: string;
          dataBase64: string;
        };
        saved.push(input);
        const isImage = input.mime.startsWith("image/");
        return {
          id: `att_t_${saved.length}`,
          kind: isImage ? "image" : "file",
          name: input.name,
          mime: input.mime,
          size: 10,
          path: `.wordhub/attachments/att_t_${saved.length}/${input.name}`,
        };
      }
      if (command === "chat.removeAttachment") return { removed: true };
      return undefined;
    });

    const note = new File(["hello"], "notes.md", { type: "text/markdown" });
    const image = new File([PNG_1X1], "tiny.png", { type: "image/png" });
    await state().addComposerAttachments([note, image]);

    expect(saved).toHaveLength(2);
    expect(saved[0]).toMatchObject({
      projectId: "p1",
      name: "notes.md",
      mime: "text/markdown",
      dataBase64: Buffer.from("hello").toString("base64"),
    });
    expect(saved[1]).toMatchObject({
      projectId: "p1",
      name: "tiny.png",
      mime: "image/png",
      dataBase64: PNG_1X1.toString("base64"),
    });
    expect(state().composerUploading).toBe(false);
    expect(state().composerAttachments).toHaveLength(2);
    expect(state().composerAttachments[0]).toMatchObject({
      kind: "file",
      name: "notes.md",
    });
    expect(state().composerAttachments[0]?.dataUrl).toBeUndefined();
    expect(state().composerAttachments[1]).toMatchObject({
      kind: "image",
      name: "tiny.png",
      dataUrl: `data:image/png;base64,${PNG_1X1.toString("base64")}`,
    });

    await state().removeComposerAttachment("att_t_1");
    expect(invoke).toHaveBeenCalledWith("chat.removeAttachment", {
      projectId: "p1",
      path: ".wordhub/attachments/att_t_1/notes.md",
    });
    expect(state().composerAttachments.map((item) => item.id)).toEqual([
      "att_t_2",
    ]);
  });

  it("附件上传失败给出错误提示且不留在输入区", async () => {
    useWorkbench.setState({
      composerAttachments: [],
      composerError: undefined,
      composerUploading: false,
    });
    invoke.mockRejectedValue(new Error("磁盘已满"));
    const note = new File(["x"], "x.txt", { type: "text/plain" });
    await state().addComposerAttachments([note]);
    expect(state().composerAttachments).toEqual([]);
    expect(state().composerUploading).toBe(false);
    expect(state().composerError).toContain("磁盘已满");
  });

  it("仅附件消息会发送规范附件字段并清空输入区", async () => {
    const attachment = {
      id: "att_send_1",
      kind: "image" as const,
      name: "图.png",
      mime: "image/png",
      size: 4,
      path: ".wordhub/attachments/att_send_1/图.png",
      dataUrl: "data:image/png;base64,AAAA",
    };
    useWorkbench.setState({
      sessions: [{ id: "s1", title: "会话", items: [] }],
      activeSessionId: "s1",
      composer: "",
      composerAttachments: [attachment],
      composerError: undefined,
      composerUploading: false,
      activeRunId: null,
    });
    let started: Record<string, unknown> | undefined;
    invoke.mockImplementation(async (command, payload) => {
      if (command === "run.start") {
        started = payload as Record<string, unknown>;
        return { started: true };
      }
      return undefined;
    });

    await state().send("");

    expect(ofKind("user")[0]).toMatchObject({
      text: "",
      attachments: [attachment],
    });
    expect(ofKind("agent")[0]).toMatchObject({ status: "thinking" });
    expect(state().composerAttachments).toEqual([]);
    expect(state().activeRunId).toBe(started?.runId);
    expect(started).toMatchObject({
      prompt: "请查看并处理这条消息中的附件。",
      rawPrompt: "",
      attachments: [
        {
          id: "att_send_1",
          kind: "image",
          name: "图.png",
          mime: "image/png",
          size: 4,
          path: ".wordhub/attachments/att_send_1/图.png",
        },
      ],
    });
    const sentAttachments = started?.attachments as
      | Array<Record<string, unknown>>
      | undefined;
    expect(sentAttachments?.[0]).not.toHaveProperty("dataUrl");
  });

  it("发送失败时把附件退回输入区并标记运行出错", async () => {
    const attachment = {
      id: "att_fail_1",
      kind: "file" as const,
      name: "资料.md",
      mime: "text/markdown",
      size: 4,
      path: ".wordhub/attachments/att_fail_1/资料.md",
    };
    useWorkbench.setState({
      sessions: [{ id: "s1", title: "会话", items: [] }],
      activeSessionId: "s1",
      composer: "",
      composerAttachments: [attachment],
      composerError: undefined,
      composerUploading: false,
      activeRunId: null,
    });
    invoke.mockImplementation(async (command) => {
      if (command === "run.start") throw new Error("worker offline");
      return undefined;
    });

    await state().send("");

    expect(state().composerAttachments).toEqual([attachment]);
    expect(state().activeRunId).toBeNull();
    expect(ofKind("agent")[0]).toMatchObject({
      status: "error",
      error: "worker offline",
    });
  });

  it("刷新 Agent 时记录模型键与图片输入能力", async () => {
    invoke.mockImplementation(async (command) => {
      if (command === "settings.models") {
        return {
          agents: [
            {
              id: "writer",
              displayName: "写手",
              model: {
                provider: "deepseek",
                id: "deepseek-flash",
                reasoning: "low",
              },
              source: "builtin",
            },
          ],
          providers: [
            {
              id: "deepseek",
              label: "DeepSeek",
              models: [
                {
                  id: "deepseek-flash",
                  label: "DeepSeek Flash",
                  supportsImages: true,
                },
                {
                  id: "deepseek-chat",
                  label: "DeepSeek Chat",
                  supportsImages: false,
                },
                { id: "auto-only", label: "Auto" },
              ],
            },
          ],
        };
      }
      return undefined;
    });

    await state().refreshAgents();

    expect(state().agentModelKeys).toEqual({
      writer: "deepseek/deepseek-flash",
    });
    expect(state().modelImageSupport).toEqual({
      "deepseek/deepseek-flash": true,
      "deepseek/deepseek-chat": false,
    });
  });
});
