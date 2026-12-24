import {
  type CommandPayloads,
  type CommandResults,
  DECISION_ADDED,
  DECISION_KINDS,
  DECISION_TEXT_MAX_CHARS,
  DECISION_UPDATED,
  type DecisionKind,
  type DecisionSource,
  type ProjectDecision,
  type ProjectDecisionsMessage,
} from "@wordhub/contracts";
import { createId, timestamp, type WordHubStore } from "@wordhub/store";
import { sliceHead } from "../context/builder.js";
import {
  ENTRY_QUOTE_MAX_CHARS,
  entryNumber,
  normalizeText,
} from "../context/summary/merge.js";
import { readSummary } from "../context/summary/state.js";
import type { ProjectService } from "../projects/service.js";
import { readDecisions } from "./state.js";

type Changes = Partial<Pick<ProjectDecision, "text" | "kind" | "status">>;

function checkText(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new Error("决定的内容不能为空");
  if (text.length > DECISION_TEXT_MAX_CHARS)
    throw new Error(
      `决定最多 ${DECISION_TEXT_MAX_CHARS} 字，现在有 ${text.length} 字，请精简后再保存`,
    );
  return text;
}

function checkKind(kind: DecisionKind): DecisionKind {
  if (!DECISION_KINDS.includes(kind)) throw new Error("决定的类别无效");
  return kind;
}

function assertUnique(
  decisions: readonly ProjectDecision[],
  text: string,
  except?: string,
): void {
  const same = decisions.find(
    (item) =>
      item.status === "active" &&
      item.id !== except &&
      normalizeText(item.text) === normalizeText(text),
  );
  if (same) throw new Error(`已经有同样的决定：${same.id}`);
}

/** 由后台取作者原话，不接受界面传来的引文。 */
function resolveSource(
  store: WordHubStore,
  projectId: string,
  sessionId: string,
  { runId, entryId }: { runId: string; entryId?: string },
): DecisionSource {
  const events = store.listEvents(projectId, sessionId);
  if (entryId !== undefined) {
    const entry = readSummary(events, sessionId).content?.entries.find(
      ({ id }) => id === entryId,
    );
    if (!entry) throw new Error(`摘要里没有这一条：${entryId}`);
    if (entry.status !== "active" || entry.kind === "open")
      throw new Error("只能把摘要里仍然有效的约定或决定记为项目决定");
    return {
      sessionId,
      runId: entry.runId,
      quote: entry.quote,
      summaryText: entry.text,
    };
  }
  // 直接查作者消息，不经 sessionTurns：刚发出、还在运行或失败的轮次也可以记。
  // 工作流子任务的指令由程序写成，不是作者的话。
  const text = events.find(
    (event) =>
      event.type === "chat.user_message" &&
      event.runId === runId &&
      !event.payload.workflowId,
  )?.payload.text;
  if (typeof text !== "string" || !text.trim())
    throw new Error("找不到这条作者消息");
  return {
    sessionId,
    runId,
    quote: sliceHead(text.trim(), ENTRY_QUOTE_MAX_CHARS),
  };
}

export function createDecisionService(deps: {
  projects: Pick<ProjectService, "recent" | "store">;
  post: (message: ProjectDecisionsMessage) => void;
}) {
  async function open(
    projectId: string,
    sessionId?: string,
  ): Promise<WordHubStore> {
    if (!deps.projects.recent().some(({ id }) => id === projectId))
      throw new Error("项目不存在");
    const store = await deps.projects.store(projectId);
    if (
      sessionId !== undefined &&
      !store.listSessions(projectId).some(({ id }) => id === sessionId)
    )
      throw new Error("会话不存在或不属于该项目");
    return store;
  }

  function append(
    store: WordHubStore,
    ids: { projectId: string; sessionId: string },
    type: string,
    payload: Record<string, unknown>,
  ): void {
    store.appendEvent({
      schemaVersion: 1,
      projectId: ids.projectId,
      sessionId: ids.sessionId,
      runId: createId("decision"),
      type,
      actor: { type: "user", id: "user" },
      occurredAt: timestamp(),
      visibility: "internal",
      payload,
    });
    deps.post({ type: "decisions.changed", projectId: ids.projectId });
  }

  async function list({
    projectId,
  }: CommandPayloads["decision.list"]): Promise<
    CommandResults["decision.list"]
  > {
    return { decisions: readDecisions(await open(projectId), projectId) };
  }

  // 打开数据库之后，从读取现有决定到写入都是同步的，数据库也只由本进程使用，
  // 并发请求不会取到相同编号，也不会绕过查重。
  async function add(
    input: CommandPayloads["decision.add"],
  ): Promise<CommandResults["decision.add"]> {
    const { projectId, sessionId } = input;
    const kind = checkKind(input.kind);
    const text = checkText(input.text);
    const store = await open(projectId, sessionId);
    const decisions = readDecisions(store, projectId);
    assertUnique(decisions, text);
    const source =
      input.source && resolveSource(store, projectId, sessionId, input.source);
    const id = `D${Math.max(0, ...decisions.map((item) => entryNumber(item.id))) + 1}`;
    append(store, input, DECISION_ADDED, {
      id,
      kind,
      text,
      ...(source ? { source } : {}),
    });
    return { decisions: readDecisions(store, projectId), id };
  }

  async function update(
    input: CommandPayloads["decision.update"],
  ): Promise<CommandResults["decision.update"]> {
    const { projectId, sessionId, id, status } = input;
    if (status !== undefined && status !== "active" && status !== "retired")
      throw new Error("决定的状态无效");
    const text = input.text === undefined ? undefined : checkText(input.text);
    const kind = input.kind === undefined ? undefined : checkKind(input.kind);
    const store = await open(projectId, sessionId);
    const decisions = readDecisions(store, projectId);
    const current = decisions.find((item) => item.id === id);
    if (!current) throw new Error(`没有这条项目决定：${id}`);
    const changes: Changes = {
      ...(text !== undefined && text !== current.text ? { text } : {}),
      ...(kind !== undefined && kind !== current.kind ? { kind } : {}),
      ...(status !== undefined && status !== current.status ? { status } : {}),
    };
    if (!Object.keys(changes).length) return { decisions };
    if (changes.text !== undefined || changes.status === "active")
      assertUnique(decisions, changes.text ?? current.text, id);
    append(store, input, DECISION_UPDATED, { id, ...changes });
    return { decisions: readDecisions(store, projectId) };
  }

  return { list, add, update };
}

export type DecisionService = ReturnType<typeof createDecisionService>;
