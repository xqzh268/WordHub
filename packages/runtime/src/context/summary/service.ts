import type { Api, Model, Models, Usage } from "@earendil-works/pi-ai";
import type {
  Actor,
  SessionSummaryMessage,
  SessionSummaryState,
  SessionTurnSource,
} from "@wordhub/contracts";
import { createId, timestamp, type WordHubStore } from "@wordhub/store";
import { MODEL_MAX_RETRIES } from "../../models/retry.js";
import { loadProjectPrefs } from "../../projects/prefs.js";
import type { ProjectService } from "../../projects/service.js";
import type { ReasoningLevel } from "../../types.js";
import { sliceHead } from "../builder.js";
import {
  mergeOperations,
  parseOperations,
  type SummaryContent,
  type SummaryOperations,
} from "./merge.js";
import { buildSummaryRequest, SUMMARY_SYSTEM_PROMPT } from "./prompt.js";
import {
  emptyContent,
  finishRebuild,
  pendingTurns,
  readSummary,
  SUMMARY_ENTRY,
  SUMMARY_FAILED,
  SUMMARY_UPDATED,
  type SummaryUsage,
  turnsAfter,
} from "./state.js";
import { type SessionTurn, sessionTurns } from "./turns.js";

/** 新一轮开始时，最多等正在进行的整理这么久。 */
export const SUMMARY_WAIT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 300_000;
const SOURCE_MAX_CHARS = 20_000;

type RunMode = "live" | "mock";
export type SummaryModel = {
  models: Pick<Models, "completeSimple">;
  model: Model<Api>;
  reasoning: ReasoningLevel;
  priceKnown: boolean;
};
type Job = {
  again: boolean;
  rebuild: boolean;
  rebuilding: boolean;
  mode: RunMode;
};

export function createSessionSummaries(deps: {
  projects: Pick<ProjectService, "recent" | "store">;
  /** 解析记录员的模型；没有密钥或服务商停用时抛出原因。 */
  resolveModel: (projectPath: string, mode: RunMode) => Promise<SummaryModel>;
  redactError: (text: string) => string;
  post: (message: SessionSummaryMessage) => void;
  /** 模拟运行默认不整理，仅供测试开启。 */
  summarizeMock?: boolean;
}) {
  const closing = new AbortController();
  const jobs = new Map<string, Job>();
  const updating = new Set<string>();
  const listeners = new Set<() => void>();
  const keyOf = (projectId: string, sessionId: string) =>
    `${projectId}\n${sessionId}`;
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  async function open(projectId: string, sessionId: string) {
    const project = deps.projects
      .recent()
      .find((item) => item.id === projectId);
    if (!project) throw new Error("项目不存在");
    const store = await deps.projects.store(projectId);
    if (!store.listSessions(projectId).some(({ id }) => id === sessionId))
      throw new Error("会话不存在或不属于该项目");
    return {
      store,
      folder: project.folderPath,
      events: () => store.listEvents(projectId, sessionId),
    };
  }
  type Opened = Awaited<ReturnType<typeof open>>;

  function append(
    store: WordHubStore,
    ids: { projectId: string; sessionId: string; runId: string },
    type: string,
    actor: Actor,
    payload: Record<string, unknown>,
  ): void {
    store.appendEvent({
      schemaVersion: 1,
      ...ids,
      type,
      actor,
      occurredAt: timestamp(),
      visibility: "internal",
      payload,
    });
  }

  async function requestOperations(
    resolved: SummaryModel,
    prompt: string,
    onUsage: (usage: Usage) => void,
  ): Promise<SummaryOperations> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      const reply = await resolved.models.completeSimple(
        resolved.model,
        {
          systemPrompt: SUMMARY_SYSTEM_PROMPT,
          messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
        },
        {
          reasoning:
            resolved.reasoning === "off" ? undefined : resolved.reasoning,
          signal: AbortSignal.any([closing.signal, timeout]),
          maxRetries: MODEL_MAX_RETRIES,
        },
      );
      closing.signal.throwIfAborted();
      onUsage(reply.usage);
      if (reply.stopReason === "error" || reply.stopReason === "aborted")
        throw new Error(
          timeout.aborted
            ? "整理请求超时"
            : reply.errorMessage || "模型请求失败",
        );
      const operations = parseOperations(
        reply.content
          .flatMap((block) => (block.type === "text" ? [block.text] : []))
          .join(""),
      );
      if (operations) return operations;
    }
    throw new Error("模型没有按要求的格式返回整理结果");
  }

  async function summarize(
    projectId: string,
    sessionId: string,
    opened: Opened,
    turns: SessionTurn[],
    options: { rebuild: boolean; mode: RunMode },
  ): Promise<void> {
    const { store, events, folder } = opened;
    const { rebuild } = options;
    const key = keyOf(projectId, sessionId);
    const ids = { projectId, sessionId, runId: createId("summary") };
    const actor: Actor = { type: "system", id: "session-summary" };
    const post = (status: SessionSummaryMessage["status"], reason?: string) =>
      deps.post({
        type: "session.summary",
        projectId,
        sessionId,
        status,
        ...(reason ? { reason } : {}),
      });

    let resolved: SummaryModel | undefined;
    let usage: SummaryUsage | undefined;
    const addUsage = ({ input, output, cost }: Usage) => {
      const costUsd = resolved?.priceKnown ? cost.total : undefined;
      store.recordUsage({
        runId: ids.runId,
        model: resolved?.model.id,
        inputTokens: input,
        outputTokens: output,
        costUsd,
        createdAt: timestamp(),
      });
      usage = {
        inputTokens: (usage?.inputTokens ?? 0) + input,
        outputTokens: (usage?.outputTokens ?? 0) + output,
        ...(costUsd === undefined
          ? {}
          : { costUsd: (usage?.costUsd ?? 0) + costUsd }),
      };
    };
    const commit = (content: SummaryContent) => {
      append(store, ids, SUMMARY_UPDATED, actor, {
        ...content,
        model: resolved?.model.id,
        usage,
        rebuilt: rebuild,
      });
      usage = undefined;
      notify();
    };

    updating.add(key);
    post("updating");
    try {
      resolved = await deps.resolveModel(folder, options.mode);
      closing.signal.throwIfAborted();
      const before = readSummary(events(), sessionId);
      const dismissed = (before.content?.entries ?? []).filter(
        (entry) => entry.status === "dismissed",
      );
      let content = rebuild
        ? { ...emptyContent(), entries: dismissed }
        : (before.content ?? emptyContent());
      let nextNumber = before.nextNumber;
      for (let rest = turns; rest.length; ) {
        const request = buildSummaryRequest(content, rest);
        const operations = await requestOperations(
          resolved,
          request.prompt,
          addUsage,
        );
        // 请求期间作者可能作废或恢复了条目，以落盘的最新状态为准合并。
        if (!rebuild)
          content = readSummary(events(), sessionId).content ?? content;
        ({ content, nextNumber } = mergeOperations(
          content,
          operations,
          request.turns,
          nextNumber,
        ));
        rest = rest.slice(request.turns.length);
        if (rebuild) continue;
        commit(content);
        if (rest.length) post("updating");
      }
      if (rebuild)
        commit(
          finishRebuild(
            content,
            readSummary(events(), sessionId).content,
            new Set(dismissed.map((entry) => entry.id)),
          ),
        );
      updating.delete(key);
      post("ready");
    } catch (error) {
      updating.delete(key);
      // 应用正在退出，数据库随后关闭，不再写入。
      if (closing.signal.aborted) return;
      const reason = deps.redactError(
        error instanceof Error ? error.message : String(error),
      );
      append(store, ids, SUMMARY_FAILED, actor, {
        reason,
        model: resolved?.model.id,
        usage,
      });
      post("failed", reason);
    }
  }

  async function work(
    projectId: string,
    sessionId: string,
    job: Job,
  ): Promise<void> {
    try {
      const opened = await open(projectId, sessionId);
      do {
        const { rebuild, mode } = job;
        job.again = false;
        job.rebuild = false;
        job.rebuilding = rebuild;
        if (
          !rebuild &&
          !(await loadProjectPrefs(opened.folder)).autoSessionSummary
        )
          continue;
        if (closing.signal.aborted) return;
        const events = opened.events();
        const turns = rebuild
          ? turnsAfter(sessionTurns(events, sessionId), 0)
          : pendingTurns(events, sessionId);
        if (turns.length)
          await summarize(projectId, sessionId, opened, turns, {
            rebuild,
            mode,
          });
      } while (!closing.signal.aborted && (job.again || job.rebuild));
    } catch (error) {
      if (!closing.signal.aborted)
        console.error("[wordhub-worker] 会话摘要整理失败", error);
    } finally {
      jobs.delete(keyOf(projectId, sessionId));
      notify();
    }
  }

  const accepts = (mode: RunMode) =>
    !closing.signal.aborted && (mode !== "mock" || deps.summarizeMock === true);

  /** 每个会话同时只有一个任务；进行中再次触发时，结束后重新判断。 */
  function schedule(
    projectId: string,
    sessionId: string,
    request: { rebuild: boolean; mode: RunMode },
  ): void {
    const key = keyOf(projectId, sessionId);
    const running = jobs.get(key);
    if (running) {
      if (request.rebuild) running.rebuild = true;
      else running.again = true;
      running.mode = request.mode;
      return;
    }
    const job: Job = { again: false, rebuilding: false, ...request };
    jobs.set(key, job);
    void work(projectId, sessionId, job);
  }

  function afterTurn(
    projectId: string,
    sessionId: string,
    mode: RunMode = "live",
  ): void {
    if (accepts(mode)) schedule(projectId, sessionId, { rebuild: false, mode });
  }

  /** 等到下一次状态变化；超时或取消时返回 false。 */
  const nextChange = (ms: number, signal?: AbortSignal): Promise<boolean> =>
    new Promise((resolve) => {
      const finish = (changed: boolean) => {
        clearTimeout(timer);
        listeners.delete(onChange);
        signal?.removeEventListener("abort", onAbort);
        resolve(changed);
      };
      const onChange = () => finish(true);
      const onAbort = () => finish(false);
      const timer = setTimeout(onAbort, ms);
      listeners.add(onChange);
      signal?.addEventListener("abort", onAbort, { once: true });
    });

  /** 新一轮开始时调用：有缺口且正在整理时等它补上，最多 ms 毫秒；从不抛错。 */
  async function waitForGap(
    projectId: string,
    sessionId: string,
    ms: number,
    signal?: AbortSignal,
  ): Promise<void> {
    const key = keyOf(projectId, sessionId);
    const deadline = Date.now() + ms;
    try {
      if (!jobs.has(key)) return;
      const { folder, events } = await open(projectId, sessionId);
      if (!(await loadProjectPrefs(folder)).autoSessionSummary) return;
      while (
        jobs.has(key) &&
        !closing.signal.aborted &&
        !signal?.aborted &&
        Date.now() < deadline &&
        pendingTurns(events(), sessionId).length
      )
        if (!(await nextChange(deadline - Date.now(), signal))) return;
    } catch (error) {
      if (!closing.signal.aborted)
        console.error("[wordhub-worker] 等待会话摘要失败", error);
    }
  }

  async function view(
    projectId: string,
    sessionId: string,
  ): Promise<SessionSummaryState> {
    const { folder, events } = await open(projectId, sessionId);
    const enabled = (await loadProjectPrefs(folder)).autoSessionSummary;
    const list = events();
    const { content, updatedAt, model, costUsd, error } = readSummary(
      list,
      sessionId,
    );
    return {
      enabled,
      updating: updating.has(keyOf(projectId, sessionId)),
      ...(error ? { error } : {}),
      ...(content && updatedAt
        ? {
            summary: {
              ...content,
              totalTurns: sessionTurns(list, sessionId).length,
              updatedAt,
              ...(model ? { model } : {}),
              ...(costUsd === undefined ? {} : { costUsd }),
            },
          }
        : {}),
    };
  }

  /** 从头整理；没有可整理的轮次，或已经在重建时返回 false。 */
  async function rebuild(
    projectId: string,
    sessionId: string,
    mode: RunMode = "live",
  ): Promise<{ started: boolean }> {
    const { events } = await open(projectId, sessionId);
    const running = jobs.get(keyOf(projectId, sessionId));
    if (
      !accepts(mode) ||
      running?.rebuild ||
      running?.rebuilding ||
      !turnsAfter(sessionTurns(events(), sessionId), 0).length
    )
      return { started: false };
    schedule(projectId, sessionId, { rebuild: true, mode });
    return { started: true };
  }

  async function setEntry(
    projectId: string,
    sessionId: string,
    entryId: string,
    active: boolean,
  ): Promise<SessionSummaryState> {
    const { store, events } = await open(projectId, sessionId);
    const entry = readSummary(events(), sessionId).content?.entries.find(
      ({ id }) => id === entryId,
    );
    if (!entry) throw new Error(`摘要里没有这一条：${entryId}`);
    if (entry.status !== (active ? "dismissed" : "active"))
      throw new Error(
        active ? "只能恢复由作者作废的条目" : "只能作废仍然有效的条目",
      );
    append(
      store,
      { projectId, sessionId, runId: createId("summary") },
      SUMMARY_ENTRY,
      { type: "user", id: "user" },
      { entryId, active },
    );
    deps.post({
      type: "session.summary",
      projectId,
      sessionId,
      status: updating.has(keyOf(projectId, sessionId)) ? "updating" : "ready",
    });
    return view(projectId, sessionId);
  }

  async function source(
    projectId: string,
    sessionId: string,
    runId: string,
  ): Promise<SessionTurnSource> {
    const { events } = await open(projectId, sessionId);
    const found = sessionTurns(events(), sessionId).find(
      (turn) => turn.runId === runId,
    );
    if (!found) throw new Error("找不到这一轮对话");
    const clip = (text: string) => sliceHead(text, SOURCE_MAX_CHARS);
    return {
      runId,
      turn: found.turn,
      user: clip(found.user),
      ...(found.assistant === undefined
        ? {}
        : { assistant: clip(found.assistant) }),
      ...(found.outcome === undefined ? {} : { outcome: clip(found.outcome) }),
    };
  }

  /** 放弃进行中的请求与等待；之后不再写入数据库。 */
  function close(): void {
    closing.abort();
    notify();
  }

  return { afterTurn, waitForGap, view, rebuild, setEntry, source, close };
}

export type SessionSummaries = ReturnType<typeof createSessionSummaries>;
