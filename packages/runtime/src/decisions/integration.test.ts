import {
  fauxAssistantMessage,
  type FauxResponseFactory,
} from "@earendil-works/pi-ai/providers/faux";
import type { ProjectDecision } from "@wordhub/contracts";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fixture, waitFor, writerDraft } from "../coordinator/test-helpers.js";
import type { RuntimeRequest } from "../runs/executor-types.js";

const RULE = "正文不用感叹号";

async function app(existingRoot?: string) {
  const seen: string[] = [];
  const respond: FauxResponseFactory = async (context) => {
    seen.push(JSON.stringify(context));
    return (
      writerDraft(context) ??
      fauxAssistantMessage("完成。", { stopReason: "stop" })
    );
  };
  const f = await fixture(respond, { root: existingRoot });
  let requests = 0;
  const request = async <T>(message: Record<string, unknown>) => {
    const requestId = `req_${++requests}`;
    await f.executor.handle({ ...message, requestId } as RuntimeRequest);
    return f.messages.find((item) => item.requestId === requestId) as {
      ok: boolean;
      result: T;
      error?: string;
    };
  };
  const create = async (folderPath: string) => {
    const { result } = await request<{ id: string; sessionId: string }>({
      type: "project.create",
      name: path.basename(folderPath),
      folderPath,
    });
    return { projectId: result.id, sessionId: result.sessionId };
  };
  const run = (
    ids: { projectId: string; sessionId: string },
    projectPath: string,
    runId: string,
    prompt: string,
    extra = {},
  ) =>
    f.executor.handle({
      type: "run",
      runId,
      prompt,
      projectPath,
      ...ids,
      mode: "mock",
      agentId: "planner",
      ...extra,
    });
  const ended = (runId: string, ...types: string[]) =>
    waitFor(() =>
      f.messages.some(
        (item) => types.includes(String(item.type)) && item.runId === runId,
      ),
    );
  const list = async (projectId: string) =>
    (
      await request<{ decisions: ProjectDecision[] }>({
        type: "decision.list",
        projectId,
      })
    ).result.decisions;
  return { ...f, seen, request, create, run, ended, list };
}

describe("运行接入项目决定", () => {
  it("新会话与工作流各角色都收到，其他项目看不到，重启后一致", async () => {
    const f = await app();
    const ids = await f.create(f.project);
    const added = await f.request<{ id: string }>({
      type: "decision.add",
      ...ids,
      kind: "constraint",
      text: RULE,
    });
    expect(added.result.id).toBe("D1");
    expect(f.messages).toContainEqual({
      type: "decisions.changed",
      projectId: ids.projectId,
    });

    await f.request({
      type: "session.create",
      projectId: ids.projectId,
      sessionId: "session_new",
      title: "新会话",
    });
    await f.run(
      { ...ids, sessionId: "session_new" },
      f.project,
      "flow_1",
      "写第一章",
      { workflow: "write-chapter" },
    );
    await f.ended("flow_1", "workflow.finished", "workflow.failed");
    const roles = f.seen.filter((text) => text.includes("任务角色："));
    expect(roles.length).toBeGreaterThan(1);
    for (const text of roles) expect(text).toContain(`- D1 ${RULE}`);

    const elsewhere = path.join(f.root, "另一部");
    await mkdir(elsewhere, { recursive: true });
    const other = await f.create(elsewhere);
    expect(await f.list(other.projectId)).toEqual([]);
    const from = f.seen.length;
    await f.run(other, elsewhere, "run_other", "你好");
    await f.ended("run_other", "run.finished");
    expect(f.seen.length).toBeGreaterThan(from);
    expect(f.seen.slice(from).join()).not.toContain(RULE);

    const before = await f.list(ids.projectId);
    f.executor.close();
    const again = await app(f.root);
    expect(await again.list(ids.projectId)).toEqual(before);
    again.executor.close();
  });

  it("可从刚发出的消息记下；命令校验参数，决定不进入聊天", async () => {
    const f = await app();
    const ids = await f.create(f.project);
    await f.run(ids, f.project, "run_1", `以后${RULE}`);
    await f.ended("run_1", "run.finished");
    const chat = async () =>
      (await f.request<{ items: unknown[] }>({ type: "chat.list", ...ids }))
        .result.items;
    const items = await chat();
    const add = {
      type: "decision.add",
      ...ids,
      kind: "constraint",
      text: RULE,
    };
    const pinned = await f.request<{ decisions: ProjectDecision[] }>({
      ...add,
      source: { runId: "run_1" },
    });
    expect(pinned.result.decisions[0]!.source?.quote).toBe(`以后${RULE}`);
    expect(await chat()).toEqual(items);

    const update = { type: "decision.update", ...ids, id: "D1" };
    const bad = [
      { type: "decision.list" },
      { type: "decision.list", projectId: "nope" },
      { ...add, text: "甲", sessionId: "" },
      { ...add, text: "甲", sessionId: "session_other" },
      { ...add, text: 3 },
      { ...add, text: "甲", kind: "open" },
      { ...add, text: "甲", source: null },
      { ...add, text: "甲", source: {} },
      { ...add, text: "甲", source: { runId: "run_1", entryId: 1 } },
      { ...update, id: "" },
      { ...update, id: "D9", text: "甲" },
      { ...update, text: null },
      { ...update, status: "gone" },
      { ...update, kind: 1 },
    ];
    for (const message of bad)
      expect((await f.request(message)).ok, JSON.stringify(message)).toBe(
        false,
      );
    expect(await f.list(ids.projectId)).toHaveLength(1);
    f.executor.close();
  });
});
