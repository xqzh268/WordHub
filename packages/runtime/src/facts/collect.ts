import type { Usage } from "@earendil-works/pi-ai";
import {
  type Actor,
  type Event,
  type FactCollection,
  type FactCollectionMessage,
  type NovelFact,
  projectAliases,
  projectFacts,
} from "@wordhub/contracts";
import {
  CHAPTER_DIRECTORY,
  CHAPTER_PATH_PREFIX,
  chapterNumberFromName,
  compareChapters,
  normalizeChapterPath,
} from "@wordhub/novel";
import {
  createId,
  type NewEvent,
  type ProjectRecord,
  timestamp,
} from "@wordhub/store";
import { loadAcademicConfig } from "../academic/config.js";
import { listChapters, readChapter } from "../chapters/service.js";
import { listLatexFiles, readLatexFile } from "../latex/files.js";
import { type RequestModel, requestText } from "../models/request.js";
import type { ProjectService } from "../projects/service.js";
import { missingQuotePart, originalQuote } from "../tools/citations.js";
import { proposeFact } from "../tools/facts.js";
import {
  buildCollectRequest,
  type FactDraft,
  hasBody,
  knownNames,
  knownRelations,
  parseFacts,
} from "./extract.js";

export const FACTS_COLLECTED = "facts.collected";
/**
 * 整理写下的事件不属于任何真实会话：不登记会话与运行，
 * 聊天、会话历史、会话摘要和“中断的运行”就都看不到它们。
 */
export const COLLECT_SESSION_ID = "fact-collection";

const OBSERVER: Actor = { type: "agent", id: "observer" };

type RunMode = "live" | "mock";
type Document = { path: string; content: string; contentHash: string };
type Job = {
  controller: AbortController;
  running?: FactCollection["running"];
};

/** 每章最近一次被整理时的内容哈希；定稿时史官已经整理过，同样算数。 */
function collectedHashes(events: readonly Event[]): Map<string, unknown> {
  return new Map(
    events
      .filter(
        ({ type }) => type === FACTS_COLLECTED || type === "chapter.finalized",
      )
      .map(({ payload }) => [String(payload.chapter), payload.contentHash]),
  );
}

export function createFactCollector(deps: {
  projects: Pick<ProjectService, "recent" | "store">;
  /** 解析史官的模型；没有密钥或服务商停用时抛出原因。 */
  resolveModel: (projectPath: string, mode: RunMode) => Promise<RequestModel>;
  redactError: (text: string) => string;
  post: (message: FactCollectionMessage) => void;
}) {
  let closed = false;
  const jobs = new Map<string, Job>();
  const failures = new Map<string, NonNullable<FactCollection["failed"]>>();

  async function open(projectId: string) {
    const project = deps.projects
      .recent()
      .find((item) => item.id === projectId);
    if (!project) throw new Error("项目不存在");
    const store = await deps.projects.store(projectId);
    const documentDir =
      project.kind === "academic"
        ? normalizeChapterPath(
            (await loadAcademicConfig(project.folderPath)).manuscriptDir,
          ).replace(/^\/+|\/+$/gu, "")
        : CHAPTER_DIRECTORY;
    return {
      project,
      store,
      documentDir,
      events: () => {
        if (closed) throw new Error("应用正在退出");
        return store.listEvents(projectId);
      },
    };
  }
  type Opened = Awaited<ReturnType<typeof open>>;

  const readDocument = (
    project: ProjectRecord,
    documentDir: string,
    path: string,
  ): Promise<Document> =>
    /\.tex$/iu.test(path)
      ? readLatexFile(project.folderPath, path)
      : readChapter(project.folderPath, path, documentDir);

  /** 有正文的章节，按先后排列；学术项目还包括 chapters/ 下的 LaTeX 章节。 */
  async function readDocuments({
    project,
    documentDir,
  }: Opened): Promise<Document[]> {
    const latex =
      project.kind === "academic"
        ? (await listLatexFiles(project.folderPath)).files
            .filter(({ path }) => /^chapters\/.+\.tex$/iu.test(path))
            .map(({ path, name }) => ({
              path,
              name: path.slice(CHAPTER_PATH_PREFIX.length),
              number: chapterNumberFromName(name),
            }))
        : [];
    const files = [
      ...(await listChapters(project.folderPath, documentDir)),
      ...latex,
    ].sort(compareChapters);
    const documents = await Promise.all(
      files.map(({ path }) =>
        // 过大或正被替换的文件读不出来，不影响其余章节
        readDocument(project, documentDir, path).catch(() => undefined),
      ),
    );
    return documents.flatMap((item) =>
      item && hasBody(item.content) ? [item] : [],
    );
  }

  const pendingOf = (documents: readonly Document[], events: Event[]) => {
    const hashes = collectedHashes(events);
    return documents
      .filter(({ path, contentHash }) => hashes.get(path) !== contentHash)
      .map(({ path }) => path);
  };

  async function view(projectId: string): Promise<FactCollection> {
    const opened = await open(projectId);
    const documents = await readDocuments(opened);
    // 以下不再等待，避免旧的结果盖过期间推送的进度
    const pending = pendingOf(documents, opened.events());
    const running = jobs.get(projectId)?.running;
    const failed = failures.get(projectId);
    return {
      pending,
      ...(running ? { running } : {}),
      ...(failed ? { failed } : {}),
    };
  }

  async function publish(projectId: string): Promise<FactCollection> {
    const collection = await view(projectId);
    deps.post({ type: "facts.collection", projectId, collection });
    return collection;
  }

  /** 读一章并写下事实。整章读完才一次写入，停止或失败时不留半章。 */
  async function collectChapter(
    opened: Opened,
    chapter: string,
    order: readonly string[],
    runId: string,
    resolved: RequestModel,
    signal: AbortSignal,
  ): Promise<void> {
    const { project, store, documentDir } = opened;
    const { content, contentHash } = await readDocument(
      project,
      documentDir,
      chapter,
    );
    const events = opened.events();
    const known = projectFacts(events);
    const aliases = projectAliases(events);
    const quoted = (fact: NovelFact) =>
      missingQuotePart(content, fact.quote) === undefined;
    const rejectedByAuthor = new Set(
      events
        .filter(
          ({ type, actor }) =>
            type === "fact.rejected" && actor.type === "user",
        )
        .map(({ payload }) => payload.factId),
    );
    const position = new Map(order.map((path, index) => [path, index]));
    const proposed: Record<string, unknown>[] = [];
    let rejectedQuotes = 0;
    let dropped = 0;

    const addUsage = ({ input, output, cost }: Usage) => {
      if (closed) return;
      store.recordUsage({
        runId,
        model: resolved.model.id,
        inputTokens: input,
        outputTokens: output,
        costUsd: resolved.priceKnown ? cost.total : undefined,
        createdAt: timestamp(),
      });
    };
    const request = async (systemPrompt: string, prompt: string) => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const parsed = parseFacts(
          await requestText(resolved, {
            systemPrompt,
            prompt,
            signal,
            onUsage: addUsage,
          }),
        );
        if (parsed) return parsed;
      }
      throw new Error("模型没有按要求的格式返回整理结果");
    };
    const propose = async (draft: FactDraft) => {
      const quote = originalQuote(content, draft.quote) ?? draft.quote;
      if (missingQuotePart(content, quote) !== undefined) {
        rejectedQuotes += 1;
        return;
      }
      await proposeFact(
        {
          projectPath: project.folderPath,
          projectKind: project.kind,
          documentDir,
          runId,
          existing: () => known,
          emit: ({ factId, ...payload }) => {
            proposed.push({ factId, ...payload });
            known.push({
              ...payload,
              id: factId,
              status: "proposed",
              proposedAt: timestamp(),
            });
          },
        },
        { ...draft, chapter, quote },
      ).catch(() => {
        dropped += 1;
      });
    };

    for (let rest = content, first = true; rest; first = false) {
      const next = buildCollectRequest({
        kind: project.kind,
        chapter,
        first,
        text: rest,
        names: knownNames(known, aliases, {
          kind: project.kind,
          position,
          upTo: position.get(chapter) ?? order.length,
        }),
        relations: knownRelations(known),
        terms:
          project.kind === "academic"
            ? []
            : [
                ...new Set(
                  known.flatMap(({ kind, status, subject }) =>
                    kind === "term" && status !== "rejected" ? [subject] : [],
                  ),
                ),
              ],
        recorded: known.filter(
          (fact) =>
            fact.chapter === chapter &&
            quoted(fact) &&
            (fact.status !== "rejected" || rejectedByAuthor.has(fact.id)),
        ),
        window: {
          contextWindow: resolved.model.contextWindow,
          maxOutputTokens: resolved.model.maxTokens,
        },
      });
      const { facts, malformed } = await request(
        next.systemPrompt,
        next.prompt,
      );
      dropped += malformed;
      for (const draft of facts) await propose(draft);
      rest = next.rest;
    }

    signal.throwIfAborted();
    const event = (
      type: string,
      actor: Actor,
      payload: Record<string, unknown>,
    ): NewEvent => ({
      schemaVersion: 1,
      projectId: project.id,
      sessionId: COLLECT_SESSION_ID,
      runId,
      type,
      actor,
      occurredAt: timestamp(),
      visibility: "internal",
      payload,
    });
    const system: Actor = { type: "system", id: "fact-collection" };
    // 请求期间作者可能已经决定了一些，以此刻的状态为准
    const stale = projectFacts(opened.events()).filter(
      (fact) =>
        fact.status === "proposed" && fact.chapter === chapter && !quoted(fact),
    );
    store.appendEvents([
      ...stale.map(({ id }) => event("fact.rejected", system, { factId: id })),
      ...proposed.map((payload) => event("fact.proposed", OBSERVER, payload)),
      event(FACTS_COLLECTED, system, {
        chapter,
        contentHash,
        count: proposed.length,
        rejectedQuotes,
        dropped,
      }),
    ]);
  }

  async function work(
    opened: Opened,
    job: Job,
    chapters: readonly string[],
    order: readonly string[],
    mode: RunMode,
  ): Promise<void> {
    const projectId = opened.project.id;
    const { signal } = job.controller;
    const runId = createId("collect");
    let resolved: RequestModel | undefined;
    for (const [done, chapter] of chapters.entries()) {
      try {
        job.running = { chapter, done, total: chapters.length };
        await publish(projectId);
        resolved ??= await deps.resolveModel(opened.project.folderPath, mode);
        signal.throwIfAborted();
        await collectChapter(opened, chapter, order, runId, resolved, signal);
      } catch (error) {
        if (signal.aborted) return;
        failures.set(projectId, {
          chapter,
          reason: deps.redactError(
            error instanceof Error ? error.message : String(error),
          ),
        });
        break;
      }
    }
    // 最后一章写完的同时被停止：状态已由 stop 更新，也可能已有新任务
    if (signal.aborted) return;
    jobs.delete(projectId);
    await publish(projectId);
  }

  /** 每个项目同时只有一个任务；已在进行时只返回当前进度。指定的章节不论是否整理过都重新整理。 */
  async function collect(
    projectId: string,
    chapters?: readonly string[],
    mode: RunMode = "live",
  ): Promise<FactCollection> {
    if (!closed && !jobs.has(projectId)) {
      const job: Job = { controller: new AbortController() };
      jobs.set(projectId, job);
      let started = false;
      try {
        const opened = await open(projectId);
        const documents = await readDocuments(opened);
        const pending = pendingOf(documents, opened.events());
        const order = documents.map(({ path }) => path);
        const wanted = new Set(chapters?.map(normalizeChapterPath) ?? pending);
        const missing = [...wanted].find((path) => !order.includes(path));
        if (missing) throw new Error(`章节不存在或没有正文：${missing}`);
        const queue = order.filter((path) => wanted.has(path));
        if (queue[0] && !job.controller.signal.aborted) {
          started = true;
          failures.delete(projectId);
          const running = { chapter: queue[0], done: 0, total: queue.length };
          job.running = running;
          void work(opened, job, queue, order, mode).catch((error) => {
            if (!closed) console.error("[wordhub-worker] 整理事实失败", error);
          });
          return { pending, running };
        }
      } finally {
        if (!started && jobs.get(projectId) === job) jobs.delete(projectId);
      }
    }
    return view(projectId);
  }

  /** 正在读的这一章作废，已写完的保留；再次整理时从这一章继续。 */
  async function stop(projectId: string): Promise<FactCollection> {
    const job = jobs.get(projectId);
    if (!job) return view(projectId);
    job.controller.abort();
    jobs.delete(projectId);
    return publish(projectId);
  }

  /** 中止全部请求；之后不再写入数据库。 */
  function close(): void {
    closed = true;
    for (const job of jobs.values()) job.controller.abort();
  }

  return { view, collect, stop, close };
}

export type FactCollector = ReturnType<typeof createFactCollector>;
