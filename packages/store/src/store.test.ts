import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Event } from "@wordhub/contracts";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyChatEvent,
  ControlledFileWriter,
  contentHash,
  createChatProjectionState,
  ExternalFileWatcher,
  FileConflictError,
  projectChat,
  WordHubStore,
} from "./index.js";

const roots: string[] = [];
const openStores: WordHubStore[] = [];
const makeProject = async () => {
  const root = await mkdtemp(path.join(tmpdir(), "wordhub-m1-"));
  roots.push(root);
  const folder = path.join(root, "中文项目");
  await mkdir(folder);
  const storageDir = path.join(root, "appdata", "projects", "p1");
  const store = new WordHubStore(storageDir);
  openStores.push(store);
  const project = store.createProject({
    id: "p1",
    name: "测试项目",
    folderPath: folder,
  });
  const session = store.createSession({
    projectId: project.id,
    title: "新会话",
  });
  return { root, folder, storageDir, store, project, session };
};

afterEach(async () => {
  for (const store of openStores.splice(0)) store.close();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

function event(
  projectId: string,
  sessionId: string,
  seq: number,
  type: string,
  payload: Record<string, unknown>,
  runId = "run_1",
): Event {
  return {
    schemaVersion: 1,
    id: `event_${seq}`,
    projectId,
    sessionId,
    runId,
    seq,
    type,
    actor: { type: type.startsWith("chat") ? "user" : "agent", id: "test" },
    occurredAt: new Date(1700000000000 + seq).toISOString(),
    payload,
  };
}

describe("WordHub M1 store", () => {
  it("批量写入事件要么全部成功，要么一条都不留", async () => {
    const { store, project, session } = await makeProject();
    const next = (id: string) => {
      const { seq: _seq, ...rest } = event(project.id, session.id, 0, "x", {});
      return { ...rest, id };
    };
    expect(() => store.appendEvents([next("a"), next("a")])).toThrow();
    expect(store.listEvents(project.id)).toEqual([]);
    store.appendEvents([next("a"), next("b")]);
    expect(
      store.listEvents(project.id).map(({ id, seq }) => [id, seq]),
    ).toEqual([
      ["a", 1],
      ["b", 2],
    ]);
  });

  it("写盘三个故障点恢复后只保留旧版或新版", async () => {
    for (const phase of [
      "before_replace",
      "after_replace",
      "before_commit",
    ] as const) {
      const { store, project, session, folder } = await makeProject();
      const stable = new ControlledFileWriter(store, project.id, folder);
      await stable.writeText({
        relativePath: "章节.md",
        content: "旧版",
        sessionId: session.id,
      });
      const faulting = new ControlledFileWriter(store, project.id, folder, {
        fault: (current) => {
          if (current === phase) throw new Error(`fault:${phase}`);
        },
      });
      await expect(
        faulting.writeText({
          relativePath: "章节.md",
          content: "新版",
          sessionId: session.id,
        }),
      ).rejects.toThrow(`fault:${phase}`);
      const beforeRecovery = await readFile(
        path.join(folder, "章节.md"),
        "utf8",
      );
      expect(beforeRecovery === "旧版" || beforeRecovery === "新版").toBe(true);
      await faulting.recover();
      const afterRecovery = await readFile(
        path.join(folder, "章节.md"),
        "utf8",
      );
      expect(afterRecovery).toBe(phase === "before_replace" ? "旧版" : "新版");
      const revisions = store.listRevisions(project.id, "file:章节.md");
      expect(
        revisions.some(
          (revision) =>
            revision.status === "current" &&
            revision.contentHash ===
              (phase === "before_replace"
                ? revisions[0]?.contentHash
                : revisions.at(-1)?.contentHash),
        ),
      ).toBe(true);
    }
  });

  it("重开存储时清扫遗留running并追加中断事件", async () => {
    const { store, project, session, storageDir } = await makeProject();
    store.startRun({
      projectId: project.id,
      sessionId: session.id,
      runId: "crashed_run",
      prompt: "中途被杀",
    });
    store.close();
    openStores.splice(openStores.indexOf(store), 1);
    const reopened = new WordHubStore(storageDir);
    openStores.push(reopened);
    const recovered = reopened.recoverInterruptedRuns();
    expect(recovered).toHaveLength(1);
    expect(reopened.getRun("crashed_run")?.status).toBe("interrupted");
    expect(
      reopened
        .listEvents(project.id, session.id)
        .some((item) => item.type === "run.interrupted"),
    ).toBe(true);
  });

  it("重开存储时让遗留waiting_approval审批过期并中断运行", async () => {
    const { store, project, session, storageDir } = await makeProject();
    store.startRun({
      projectId: project.id,
      sessionId: session.id,
      runId: "approval_crashed",
      prompt: "等待批准",
    });
    store.finishRun("approval_crashed", "waiting_approval");
    store.close();
    openStores.splice(openStores.indexOf(store), 1);
    const reopened = new WordHubStore(storageDir);
    openStores.push(reopened);
    const recovered = reopened.recoverInterruptedRuns();
    expect(recovered.map((event) => event.type)).toEqual([
      "approval.expired",
      "run.interrupted",
    ]);
    expect(reopened.getRun("approval_crashed")?.status).toBe("interrupted");
    expect(
      reopened.listEvents(project.id, session.id).map((event) => event.type),
    ).toContain("run.interrupted");
  });

  it("工具步骤带对象与失败状态，同一次调用重新开始时不重复", () => {
    const step = (seq: number, type: string, payload: object) => ({
      id: `e${seq}`,
      seq,
      schemaVersion: 1 as const,
      projectId: "p",
      sessionId: "s",
      runId: "r",
      type,
      actor: { type: "agent" as const, id: "editor" },
      occurredAt: new Date().toISOString(),
      visibility: "room" as const,
      payload: payload as Record<string, unknown>,
    });
    const items = projectChat([
      step(1, "run.started", {}),
      step(2, "run.tool_started", {
        tool: "history.search",
        toolCallId: "c1",
        args: { query: "木匣" },
      }),
      step(3, "run.tool_finished", { toolCallId: "c1", ok: false }),
      step(4, "run.tool_started", {
        tool: "doc.write",
        toolCallId: "c2",
        args: { path: "chapters/第一章.md" },
      }),
      step(5, "run.tool_started", {
        tool: "doc.write",
        toolCallId: "c2",
        args: { path: "chapters/第一章.md" },
      }),
      step(6, "run.tool_finished", { toolCallId: "c2", ok: true }),
    ]);
    const agent = items.find((item) => item.kind === "agent");
    expect(agent?.kind === "agent" && agent.tools).toEqual([
      { id: "c1", name: "history.search", status: "error", target: "“木匣”" },
      {
        id: "c2",
        name: "doc.write",
        status: "done",
        target: "chapters/第一章.md",
      },
    ]);
  });

  it("将审批过期和运行中断投影为可见恢复消息", () => {
    const events = [
      {
        id: "a",
        seq: 1,
        schemaVersion: 1 as const,
        projectId: "p",
        sessionId: "s",
        runId: "r",
        type: "approval.requested",
        actor: { type: "agent" as const, id: "writer" },
        occurredAt: new Date().toISOString(),
        visibility: "room" as const,
        payload: { tool: "doc.write", contentPreview: "正文" },
      },
      {
        id: "b",
        seq: 2,
        schemaVersion: 1 as const,
        projectId: "p",
        sessionId: "s",
        runId: "r",
        type: "approval.expired",
        actor: { type: "system" as const, id: "store" },
        occurredAt: new Date().toISOString(),
        visibility: "room" as const,
        payload: {},
      },
      {
        id: "c",
        seq: 3,
        schemaVersion: 1 as const,
        projectId: "p",
        sessionId: "s",
        runId: "r",
        type: "run.interrupted",
        actor: { type: "system" as const, id: "store" },
        occurredAt: new Date().toISOString(),
        visibility: "audit" as const,
        payload: {},
      },
    ];
    const items = projectChat(events);
    expect(
      items.some(
        (item) => item.kind === "approval" && item.resolved?.includes("过期"),
      ),
    ).toBe(true);
    expect(
      items.some(
        (item) => item.kind === "agent" && item.status === "interrupted",
      ),
    ).toBe(true);
  });

  it("按项目递增seq并按幂等键去重", async () => {
    const { store, project, session } = await makeProject();
    const base = {
      schemaVersion: 1 as const,
      projectId: project.id,
      sessionId: session.id,
      runId: "run_1",
      actor: { type: "user" as const, id: "user" },
      occurredAt: new Date().toISOString(),
      type: "chat.user_message",
      payload: { text: "门槛" },
    };
    const first = store.appendEvent({
      ...base,
      idempotencyKey: "same-message",
    });
    const duplicate = store.appendEvent({
      ...base,
      id: "different",
      idempotencyKey: "same-message",
    });
    const second = store.appendEvent({
      ...base,
      id: "second",
      payload: { text: "第二条" },
    });
    expect(first.id).toBe(duplicate.id);
    expect([first.seq, second.seq]).toEqual([1, 2]);
  });

  it("关闭后重开仍能从SQLite重放事件", async () => {
    const { store, project, session, storageDir } = await makeProject();
    store.appendEvent({
      schemaVersion: 1,
      projectId: project.id,
      sessionId: session.id,
      runId: "run_1",
      type: "chat.user_message",
      actor: { type: "user", id: "user" },
      occurredAt: new Date().toISOString(),
      payload: { text: "重启后仍在" },
    });
    store.close();
    openStores.splice(openStores.indexOf(store), 1);
    const reopened = new WordHubStore(storageDir);
    openStores.push(reopened);
    expect(reopened.listEvents(project.id, session.id)).toHaveLength(1);
  });

  it("用逐字空格化短语支持二字中文全文检索，并保持顺序", async () => {
    const { store, project, session } = await makeProject();
    const base = {
      schemaVersion: 1 as const,
      projectId: project.id,
      sessionId: session.id,
      runId: "run_1",
      actor: { type: "user" as const, id: "user" },
      occurredAt: new Date().toISOString(),
      type: "chat.user_message",
    };
    store.appendEvent({ ...base, id: "e1", payload: { text: "门槛在这里" } });
    store.appendEvent({ ...base, id: "e2", payload: { text: "槛门倒序" } });
    expect(
      store.searchEvents(project.id, "门槛").map((item) => item.id),
    ).toEqual(["e1"]);
  });

  it("增量投影、全量重放与乱序落库一致", async () => {
    const { project, session } = await makeProject();
    fc.assert(
      fc.property(
        fc.array(fc.string({ unit: "grapheme", minLength: 1, maxLength: 8 }), {
          minLength: 1,
          maxLength: 30,
        }),
        (deltas) => {
          const events = [
            event(project.id, session.id, 1, "chat.user_message", {
              text: "开始",
            }),
            ...deltas.map((delta, index) =>
              event(project.id, session.id, index + 2, "run.text_delta", {
                delta,
              }),
            ),
            event(project.id, session.id, deltas.length + 2, "run.finished", {
              text: deltas.join(""),
            }),
          ];
          const incremental = createChatProjectionState();
          for (const current of events) applyChatEvent(incremental, current);
          expect(projectChat([...events].reverse())).toEqual(incremental.items);
        },
      ),
      { numRuns: 1000 },
    );
  });

  it("附件消息投影保留合法附件，支持仅附件消息并过滤非法项", () => {
    const attachment = {
      id: "att_x_1",
      kind: "image" as const,
      name: "图.png",
      mime: "image/png",
      size: 120,
      path: ".wordhub/attachments/att_x_1/图.png",
    };
    const items = projectChat([
      event("p1", "s1", 1, "chat.user_message", {
        text: "",
        attachments: [
          attachment,
          { ...attachment, path: "../escape.png" },
          { ...attachment },
        ],
      }),
      event("p1", "s1", 2, "chat.user_message", {
        text: "带说明",
        attachments: "bad",
      }),
      event("p1", "s1", 3, "chat.user_message", {
        text: "",
        attachments: [{ ...attachment, path: "../escape.png" }],
      }),
    ]);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      kind: "user",
      text: "",
      attachments: [attachment],
    });
    expect(items[1]).toMatchObject({ kind: "user", text: "带说明" });
    const second = items[1];
    expect(second?.kind === "user" ? second.attachments : null).toBeUndefined();
  });

  it("编辑检查事件投影为可见提示", () => {
    const state = createChatProjectionState();
    applyChatEvent(
      state,
      event("p1", "s1", 1, "editor.check", {
        ok: false,
        metrics: { wordCount: 12, dialogueRatio: 0.8 },
        violations: [{ message: "对话占比超过上限。" }],
      }),
    );

    expect(state.items).toEqual([
      expect.objectContaining({
        kind: "notice",
        tone: "warn",
        text: "编辑检查发现1项：对话占比超过上限。",
      }),
    ]);
  });

  it("压缩事件投影为可展开的提示，不改动答复", () => {
    const items = projectChat([
      event("p1", "s1", 1, "run.started", {}),
      event("p1", "s1", 2, "run.text_delta", { delta: "先查。" }),
      event("p1", "s1", 3, "run.context_compacted", {
        reason: "threshold",
        method: "summary",
        beforeTokens: 96_000,
        afterTokens: 18_000,
        summary: "## 任务进展",
      }),
      event("p1", "s1", 4, "run.text_delta", { delta: "写完。" }),
    ]);
    expect(items).toMatchObject([
      { kind: "agent", text: "先查。写完。" },
      {
        kind: "notice",
        text: "上下文较长，已把前面的查阅整理成要点继续（约 9.6 万 → 1.8 万 token）",
        detail: "## 任务进展",
      },
    ]);
  });

  it("受控写盘使用原子替换，撤销会产生新的修订", async () => {
    const { store, project, session, folder } = await makeProject();
    const writer = new ControlledFileWriter(store, project.id, folder);
    await writer.writeText({
      relativePath: "chapters/第一章.md",
      content: "第一版",
      sessionId: session.id,
    });
    await writer.writeText({
      relativePath: "chapters/第一章.md",
      content: "第二版",
      sessionId: session.id,
    });
    const undone = await writer.undo({
      artifactId: "file:chapters/第一章.md",
      relativePath: "chapters/第一章.md",
      sessionId: session.id,
    });
    expect(
      await readFile(path.join(folder, "chapters", "第一章.md"), "utf8"),
    ).toBe("第一版");
    expect(undone.revision.revisionNo).toBe(3);
    expect(
      store.listRevisions(project.id, "file:chapters/第一章.md"),
    ).toHaveLength(3);
    await expect(
      writer.writeText({ relativePath: "../outside.md", content: "拒绝" }),
    ).rejects.toThrow();
  });

  it("两个Agent并发写同一章时保留双方内容", async () => {
    const { store, project, session, folder } = await makeProject();
    const writer = new ControlledFileWriter(store, project.id, folder);
    const results = await Promise.all([
      writer.writeText({
        relativePath: "chapters/并发.md",
        content: "写手版本",
        sessionId: session.id,
      }),
      writer.writeText({
        relativePath: "chapters/并发.md",
        content: "编辑版本",
        sessionId: session.id,
      }),
    ]);
    const paths = results.map((result) =>
      path.join(folder, result.relativePath),
    );
    const contents = await Promise.all(
      paths.map((file) => readFile(file, "utf8")),
    );
    expect(contents).toContain("写手版本");
    expect(contents).toContain("编辑版本");
  });

  it("显式拒绝并发冲突时不生成副本", async () => {
    const { store, project, folder } = await makeProject();
    const writer = new ControlledFileWriter(store, project.id, folder);
    const relativePath = "main.tex";
    const { contentHash: expectedHash } = await writer.writeText({
      relativePath,
      content: "基线",
    });
    const input = {
      relativePath,
      expectedHash,
      conflictPolicy: "reject",
    } as const;
    const first = writer.writeText({ ...input, content: "首份稿件" });
    const second = writer.writeText({ ...input, content: "第二份稿件" });
    await Promise.all([
      expect(first).resolves.toMatchObject({ relativePath }),
      expect(second).rejects.toBeInstanceOf(FileConflictError),
    ]);
    expect(store.listAllRevisions(project.id)).toHaveLength(2);
    expect(await readFile(path.join(folder, relativePath), "utf8")).toBe(
      "首份稿件",
    );
  });

  it("拒绝通过符号链接写入项目外部", async () => {
    const { store, project, folder, root } = await makeProject();
    const outside = path.join(root, "outside");
    await mkdir(outside);
    await symlink(outside, path.join(folder, "link"), "junction");
    const writer = new ControlledFileWriter(store, project.id, folder);
    await expect(
      writer.writeText({ relativePath: "link/escape.md", content: "拒绝" }),
    ).rejects.toThrow();
  });

  it("报告链接文件夹里的外部修改", async () => {
    const { folder } = await makeProject();
    const file = path.join(folder, "章节.md");
    await writeFile(file, "应用写入", "utf8");
    const changes: string[] = [];
    const watcher = new ExternalFileWatcher(folder, 10);
    const stop = watcher.watch("章节.md", null, (change) =>
      changes.push(change.relativePath),
    );
    await writeFile(file, "用户外部修改", "utf8");
    await new Promise((resolve) => setTimeout(resolve, 40));
    stop();
    expect(changes).toContain("章节.md");
  });

  it("磁盘上尚无修订记录的既有文件：基于当前磁盘内容的第一次写入成功，原文留作修订可撤销", async () => {
    const { store, project, session, folder } = await makeProject();
    const writer = new ControlledFileWriter(store, project.id, folder);
    const file = path.join(folder, "chapters", "第一章.md");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "作者事先放进来的原文", "utf8");
    const result = await writer.writeText({
      relativePath: "chapters/第一章.md",
      content: "作者改后的版本",
      expectedHash: contentHash("作者事先放进来的原文"),
      sessionId: session.id,
      author: { type: "user", id: "user" },
    });
    expect(await readFile(file, "utf8")).toBe("作者改后的版本");
    expect(result.revision.author).toEqual({ type: "user", id: "user" });
    // 原文被保存成修订，撤销能回到它
    await writer.undo({
      artifactId: "file:chapters/第一章.md",
      relativePath: "chapters/第一章.md",
      sessionId: session.id,
    });
    expect(await readFile(file, "utf8")).toBe("作者事先放进来的原文");
  });
  it("既有文件上带过期、为空或缺失的expectedHash仍被拒绝，磁盘不被改动", async () => {
    const { store, project, session, folder } = await makeProject();
    const writer = new ControlledFileWriter(store, project.id, folder);
    const cases: Array<[string, `sha256:${string}` | null | undefined]> = [
      ["过期", contentHash("别的内容")],
      ["为空", null],
      ["缺失", undefined],
    ];
    // 每种情况用独立文件：被拒绝时外部版本会被存成修订，同一文件的后续写入就不再算“未见过”。
    for (const [name, expectedHash] of cases) {
      const relativePath = `chapters/${name}.md`;
      const file = path.join(folder, relativePath);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, "磁盘原文", "utf8");
      await expect(
        writer.writeText({
          relativePath,
          content: "不该写入",
          expectedHash,
          sessionId: session.id,
        }),
        name,
      ).rejects.toThrow();
      expect(await readFile(file, "utf8"), name).toBe("磁盘原文");
    }
  });
  it("外部修改后，受控写入不得静默覆盖用户的改动", async () => {
    const { store, project, session, folder } = await makeProject();
    const writer = new ControlledFileWriter(store, project.id, folder);
    await writer.writeText({
      relativePath: "第一章.md",
      content: "应用写入",
      sessionId: session.id,
    });
    await writeFile(path.join(folder, "第一章.md"), "用户手改", "utf8");
    const outcome = await writer
      .writeText({
        relativePath: "第一章.md",
        content: "Agent写入",
        sessionId: session.id,
      })
      .then(
        () => "written",
        () => "rejected",
      );
    const kept = await Promise.all(
      store
        .listRevisions(project.id, "file:第一章.md")
        .map((revision) => readFile(revision.snapshotPath, "utf8")),
    );
    // 期望：要么拒绝写入，要么先把用户的版本保留下来，二者必居其一。
    expect(outcome === "rejected" || kept.includes("用户手改")).toBe(true);
    expect(
      store
        .listEvents(project.id, session.id)
        .some((item) => item.type === "file.changed_externally"),
    ).toBe(true);
  });

  it("运行中途被终止后，重开时不应一直显示为streaming", async () => {
    const { project, session } = await makeProject();
    const interrupted = [
      event(project.id, session.id, 1, "chat.user_message", {
        text: "写第三章",
      }),
      event(project.id, session.id, 2, "run.started", {}),
      event(project.id, session.id, 3, "run.text_delta", {
        delta: "暮鼓三百声，",
      }),
      event(project.id, session.id, 4, "run.interrupted", {
        reason: "worker_exit",
      }),
    ];
    const agent = projectChat(interrupted).find(
      (item) => item.kind === "agent",
    );
    expect(agent?.status).not.toBe("streaming");
  });

  it("一次运行的多次请求用量累加，输入含缓存部分", async () => {
    const { project, session } = await makeProject();
    const request = (seq: number, cacheRead: number) =>
      event(project.id, session.id, seq, "run.usage", {
        usage: {
          input: 2,
          output: 10,
          cacheRead,
          cacheWrite: 100,
          totalTokens: 112 + cacheRead,
          cost: { total: 0.25 },
        },
      });
    const agent = projectChat([
      event(project.id, session.id, 1, "run.started", {}),
      request(2, 0),
      request(3, 1000),
    ]).find((item) => item.kind === "agent");
    expect(agent).toMatchObject({
      usage: { input: 1204, output: 20, total: 1224, cost: 0.5 },
    });
  });

  it("子任务发出的裁决请求，重开后按工作流的裁决结果显示为已裁决", async () => {
    const { project, session } = await makeProject();
    const make = (
      seq: number,
      runId: string,
      type: string,
      payload: Record<string, unknown>,
    ) => ({ ...event(project.id, session.id, seq, type, payload), runId });
    const card = (events: ReturnType<typeof make>[]) =>
      projectChat(events).find((item) => item.kind === "approval");
    const created = make(1, "run_child", "escalation.created", {
      threadId: "t1",
      workflowId: "run_workflow",
    });
    expect(card([created])).not.toHaveProperty("resolved");
    expect(
      card([
        created,
        make(2, "run_workflow", "escalation.resolved", {
          threadId: "t1",
          decision: "accept",
        }),
      ]),
    ).toMatchObject({ resolved: "接受修改" });
  });

  it("断流重发会撤回半截正文，保留之前几轮的正文", async () => {
    const { project, session } = await makeProject();
    const agent = projectChat([
      event(project.id, session.id, 1, "run.started", {}),
      event(project.id, session.id, 2, "run.text_delta", { delta: "先查。" }),
      event(project.id, session.id, 3, "run.text_delta", { delta: "半截" }),
      event(project.id, session.id, 4, "run.stream_retry", {
        attempt: 1,
        reason: "terminated",
        discardedText: 2,
      }),
      event(project.id, session.id, 5, "run.text_delta", { delta: "完成。" }),
    ]).find((item) => item.kind === "agent");
    expect(agent).toMatchObject({ text: "先查。完成。" });
  });

  it("纲领草稿：开始→失败→就绪合并成同一张草稿卡，重新生成会清空旧文档", () => {
    const make = (
      seq: number,
      type: string,
      payload: Record<string, unknown>,
    ) => ({
      id: `e${seq}`,
      seq,
      schemaVersion: 1 as const,
      projectId: "p",
      sessionId: "s",
      runId: "r",
      type,
      actor: { type: "system" as const, id: "planner-intake" },
      occurredAt: new Date().toISOString(),
      visibility: "room" as const,
      payload,
    });
    const docs = { "outline.md": "# 大纲\n第一章", "style.md": "# 文风" };
    const items = projectChat([
      make(1, "intake.draft.started", { intakeId: "i1" }),
      make(2, "intake.draft.failed", { intakeId: "i1", error: "超时" }),
      make(3, "intake.draft.ready", {
        intakeId: "i1",
        source: "template",
        error: "超时",
        documents: docs,
      }),
    ]);
    const drafts = items.filter((item) => item.kind === "draft");
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      status: "ready",
      source: "template",
      error: "超时",
    });
    expect(
      drafts[0]?.kind === "draft" && drafts[0].documents.map((d) => d.title),
    ).toEqual(["大纲", "文风基准"]);

    const again = projectChat([
      make(1, "intake.draft.ready", {
        intakeId: "i1",
        source: "model",
        documents: docs,
      }),
      make(2, "intake.draft.started", { intakeId: "i1" }),
    ]);
    expect(again[0]).toMatchObject({
      kind: "draft",
      status: "generating",
      documents: [],
    });
  });

  it("质询线程带上分类与逐字引文", () => {
    const items = projectChat([
      {
        id: "e1",
        seq: 1,
        schemaVersion: 1 as const,
        projectId: "p",
        sessionId: "s",
        runId: "r",
        type: "challenge.raise",
        actor: { type: "agent" as const, id: "reviewer" },
        occurredAt: new Date().toISOString(),
        visibility: "room" as const,
        payload: {
          threadId: "t1",
          target: "writer",
          claim: "右手与左撇子冲突",
          severity: "blocking",
          category: "character",
          citations: [
            { source: "chapters/第三章.md", quote: "右手按住刀柄" },
            { source: 3 },
            null,
          ],
        },
      },
    ]);
    expect(items[0]).toMatchObject({
      kind: "thread",
      category: "character",
      citations: [{ source: "chapters/第三章.md", quote: "右手按住刀柄" }],
    });
  });

  it("学术纲领草稿映射术语表与 resetKeys 重设", () => {
    const make = (
      seq: number,
      type: string,
      payload: Record<string, unknown>,
    ) => ({
      id: `acad_${seq}`,
      seq,
      schemaVersion: 1 as const,
      projectId: "p",
      sessionId: "s",
      runId: "r",
      type,
      actor: { type: "system" as const, id: "planner-intake" },
      occurredAt: new Date().toISOString(),
      visibility: "room" as const,
      payload,
    });
    const items = projectChat([
      make(1, "intake.question", {
        intakeId: "acad_intake_1",
        questionId: "acad_intake_1:topic",
        key: "topic",
        level: 1,
        prompt: "请写明题目",
      }),
      make(2, "intake.answer", {
        intakeId: "acad_intake_1",
        questionId: "acad_intake_1:topic",
        key: "topic",
        value: "旧题目",
      }),
      make(3, "intake.reset", {
        intakeId: "acad_intake_1",
        fromKey: "topic",
        resetKeys: ["topic", "problem", "confirm"],
      }),
      make(4, "intake.draft.ready", {
        intakeId: "acad_intake_1",
        source: "template",
        documents: {
          "outline.md": "# 大纲",
          "setting.md": "# 研究设定",
          "terminology.md": "# 术语",
          "style.md": "# 规范",
        },
      }),
    ]);
    const question = items.find((item) => item.kind === "question");
    expect(question?.kind === "question" && question.resolved).toBe(false);
    const draft = items.find((item) => item.kind === "draft");
    expect(
      draft?.kind === "draft" && draft.documents.map((doc) => doc.title),
    ).toEqual(["大纲", "研究设定", "术语与符号表", "写作规范"]);
  });

  it("上下文清单投影保留可选元数据，忽略非法轮次并兼容旧事件", () => {
    const modern = projectChat([
      event("p1", "s1", 1, "context.injected", {
        manifest: [
          {
            id: "setting",
            kind: "bible",
            sourcePath: ".wordhub/bible/setting.md",
            estimatedTokens: 120,
            tokenBudget: 400,
            truncated: true,
          },
          {
            id: "session-history",
            kind: "recent",
            estimatedTokens: 260,
            tokenBudget: 3000,
            includedTurns: 2,
            omittedTurns: 1,
            excerptedTurns: 1,
            truncated: true,
          },
          {
            id: "session-summary",
            kind: "memory",
            estimatedTokens: 90,
            coveredTurns: 8,
            entries: 3,
            omittedEntries: 0,
          },
          {
            id: "bad-summary",
            kind: "memory",
            estimatedTokens: 1,
            coveredTurns: -1,
            entries: 0.5,
            omittedEntries: "2",
          },
          {
            id: "current-prompt",
            kind: "custom",
            estimatedTokens: 18,
          },
          {
            id: "user-attachments",
            kind: "custom",
            estimatedTokens: 0,
            includedTurns: -1,
            omittedTurns: 1.5,
            excerptedTurns: -1,
            truncated: "yes",
            text: "不应进入投影",
          },
          {
            id: "bad",
            kind: "bible",
            estimatedTokens: 4,
            includedTurns: 0,
            omittedTurns: 0,
          },
          { kind: "bible", estimatedTokens: 1 },
        ],
        estimatedTokens: 398,
      }),
    ]);
    const agent = modern.find((item) => item.kind === "agent");
    expect(agent?.kind === "agent" && agent.context).toEqual([
      {
        id: "setting",
        kind: "bible",
        sourcePath: ".wordhub/bible/setting.md",
        estimatedTokens: 120,
        tokenBudget: 400,
        truncated: true,
      },
      {
        id: "session-history",
        kind: "recent",
        sourcePath: undefined,
        estimatedTokens: 260,
        tokenBudget: 3000,
        truncated: true,
        includedTurns: 2,
        omittedTurns: 1,
        excerptedTurns: 1,
      },
      {
        id: "session-summary",
        kind: "memory",
        sourcePath: undefined,
        estimatedTokens: 90,
        tokenBudget: undefined,
        coveredTurns: 8,
        entries: 3,
        omittedEntries: 0,
      },
      {
        id: "bad-summary",
        kind: "memory",
        sourcePath: undefined,
        estimatedTokens: 1,
        tokenBudget: undefined,
      },
      {
        id: "current-prompt",
        kind: "custom",
        sourcePath: undefined,
        estimatedTokens: 18,
        tokenBudget: undefined,
      },
      {
        id: "user-attachments",
        kind: "custom",
        sourcePath: undefined,
        estimatedTokens: 0,
        tokenBudget: undefined,
      },
      {
        id: "bad",
        kind: "bible",
        sourcePath: undefined,
        estimatedTokens: 4,
        tokenBudget: undefined,
        includedTurns: 0,
        omittedTurns: 0,
      },
    ]);
    expect(
      agent?.kind === "agent" && agent.context?.some((item) => "text" in item),
    ).toBe(false);
    expect(agent?.kind === "agent" && agent.context?.[5]).not.toHaveProperty(
      "truncated",
    );
    expect(agent?.kind === "agent" && agent.context?.[5]).not.toHaveProperty(
      "includedTurns",
    );
    expect(agent?.kind === "agent" && agent.context?.[5]).not.toHaveProperty(
      "omittedTurns",
    );
    expect(agent?.kind === "agent" && agent.context?.[5]).not.toHaveProperty(
      "excerptedTurns",
    );

    const legacy = projectChat([
      event("p1", "s1", 1, "context.injected", {
        manifest: [{ id: "setting", kind: "bible", estimatedTokens: 42 }],
      }),
    ]).find((item) => item.kind === "agent");
    expect(legacy?.kind === "agent" && legacy.context).toEqual([
      {
        id: "setting",
        kind: "bible",
        sourcePath: undefined,
        estimatedTokens: 42,
        tokenBudget: undefined,
      },
    ]);
    const legacyItem =
      legacy?.kind === "agent" ? legacy.context?.[0] : undefined;
    expect(legacyItem).not.toHaveProperty("truncated");
    expect(legacyItem).not.toHaveProperty("includedTurns");
    expect(legacyItem).not.toHaveProperty("omittedTurns");
    expect(legacyItem).not.toHaveProperty("excerptedTurns");
  });
});
