import type {
  ChapterContent,
  ChapterLengthPayload,
  Hash,
} from "@wordhub/contracts";
import {
  CHAPTER_PATH_PREFIX,
  type ChapterLength,
  normalizeChapterPath,
  parseChapterLength,
} from "@wordhub/novel";
import {
  ControlledFileWriter,
  FileConflictError,
  type WordHubStore,
} from "@wordhub/store";
import { readChapter } from "../chapters/service.js";
import { entryNumber } from "../context/summary/merge.js";
import { readSummary } from "../context/summary/state.js";
import { readDecisions } from "../decisions/state.js";
import { countWords } from "../editor/checks.js";
import { loadProjectPrefs } from "../projects/prefs.js";
import type { AppendRunEvent, RunRequest } from "../runs/run-types.js";
import type { ChapterExpander } from "./expand.js";

const CHECKED = "chapter.length_checked";
/** “五千字左右”允许少写的比例。 */
const TOLERANCE = 0.85;
const UNFINISHED = "补写没有完成";

/** 说的是每一章，而不是“第一章”。 */
const PER_CHAPTER =
  /每章|章节|单章|各章|(?<!第[\d零〇一二两三四五六七八九十百千]*)一章|\b(?:each|every|per|a)\s+chapter\b|\bchapters\b/iu;

const perChapterLength = (text: string): ChapterLength | undefined =>
  PER_CHAPTER.test(text) ? parseChapterLength(text) : undefined;

/** 依次看本轮指令、项目决定、本会话摘要里的约定，后两者新的优先。 */
export async function chapterLengthFor({
  store,
  request,
}: {
  store: WordHubStore;
  request: RunRequest;
}): Promise<ChapterLength | undefined> {
  const asked = parseChapterLength(request.prompt);
  if (asked) return asked;
  for (const { status, text } of readDecisions(
    store,
    request.projectId!,
  ).reverse()) {
    const length = status === "active" && perChapterLength(text);
    if (length) return length;
  }
  const enabled = await loadProjectPrefs(request.projectPath!).then(
    (prefs) => prefs.autoSessionSummary,
    () => false,
  );
  if (!enabled) return undefined;
  const entries =
    readSummary(
      store.listEvents(request.projectId!, request.sessionId),
      request.sessionId!,
    ).content?.entries ?? [];
  for (const { status, kind, text } of [...entries].sort(
    (a, b) => entryNumber(b.id) - entryNumber(a.id),
  )) {
    const length =
      status === "active" && kind === "constraint" && perChapterLength(text);
    if (length) return length;
  }
  return undefined;
}

/** 低于这个数就补写；只写了上限时不设下限。 */
const lowerBound = ({ min, max, target }: ChapterLength): number =>
  min ?? (max === undefined ? target * TOLERANCE : 0);

type LengthContext = { store: WordHubStore; request: RunRequest };

export function createLengthGate(deps: {
  append: AppendRunEvent;
  expandChapter: ChapterExpander;
}) {
  const record = (
    { store, request }: LengthContext,
    payload: ChapterLengthPayload,
  ) =>
    deps.append(
      store,
      request,
      CHECKED,
      { type: "system", id: "coordinator" },
      payload,
    );
  /** 按现行文稿的字数了结这一行说明。 */
  const conclude = async (
    context: LengthContext,
    {
      path,
      length,
      from,
      reason,
    }: { path: string; length: ChapterLength; from?: number; reason?: string },
  ) => {
    const { content } = await readChapter(context.request.projectPath!, path);
    const words = countWords(content);
    const short = words < lowerBound(length);
    record(context, {
      path,
      words,
      ...length,
      status: short
        ? "short"
        : length.max !== undefined && words > length.max
          ? "over"
          : "met",
      ...(from === undefined ? {} : { from }),
      ...(short && reason ? { reason } : {}),
    });
  };

  /** 扩写全章并一次写入；没有变长时不写，返回 false。 */
  const expand = async (
    context: LengthContext,
    writer: RunRequest,
    signal: AbortSignal,
    draft: ChapterContent,
    length: ChapterLength,
  ): Promise<boolean> => {
    const { store, request } = context;
    const { path } = draft;
    const words = countWords(draft.content);
    const content = await deps.expandChapter({
      store,
      request: writer,
      draft: draft.content,
      target: length.target,
      signal,
      onPart: (part, parts) =>
        record(context, {
          path,
          words,
          ...length,
          status: "expanding",
          part,
          parts,
        }),
    });
    signal.throwIfAborted();
    if (countWords(content) <= words) return false;
    const author = { type: "agent" as const, id: writer.agentId! };
    const { revision } = await new ControlledFileWriter(
      store,
      request.projectId!,
      request.projectPath!,
    ).writeText({
      relativePath: path,
      content,
      expectedHash: draft.contentHash as Hash,
      conflictPolicy: "reject",
      sessionId: writer.sessionId,
      runId: writer.runId,
      author,
    });
    // 记在写手那次运行名下，后面的节点把它当作写手的产物
    deps.append(store, writer, "file.updated", author, {
      path,
      revisionId: revision.id,
      content,
    });
    return true;
  };

  /** 写手交稿后核对字数，不够就扩写一遍。没有字数约定时什么都不做。 */
  async function ensure(
    context: LengthContext,
    writer: RunRequest,
    signal: AbortSignal,
  ): Promise<void> {
    const { store, request } = context;
    const length = await chapterLengthFor(context);
    if (!length) return;
    const path = store
      .listEvents(request.projectId!, request.sessionId)
      .filter(
        (event) =>
          event.type === "file.updated" && event.runId === writer.runId,
      )
      .map((event) => normalizeChapterPath(String(event.payload.path)))
      .filter((path) => path.startsWith(CHAPTER_PATH_PREFIX))
      .at(-1);
    if (!path) return;
    const draft = await readChapter(request.projectPath!, path);
    const words = countWords(draft.content);
    if (words >= lowerBound(length)) {
      await conclude(context, { path, length });
      return;
    }
    let from: number | undefined;
    let reason: string;
    try {
      const longer = await expand(context, writer, signal, draft, length);
      if (longer) from = words;
      reason = longer ? "已补写一遍" : "补写后没有变长";
    } catch (error) {
      const changed = error instanceof FileConflictError;
      reason = changed ? "扩写期间文稿被改动" : UNFINISHED;
      if (!changed && !signal.aborted)
        console.error("[wordhub-worker] 章节补写失败", error);
    }
    await conclude(context, { path, length, from, reason });
  }

  /** 补写途中进程退出后不续补，按现行文稿了结，从已写好的稿子继续。 */
  async function settle(context: LengthContext): Promise<void> {
    const { store, request } = context;
    const last = store
      .listEvents(request.projectId!, request.sessionId)
      .filter(
        (event) => event.type === CHECKED && event.runId === request.runId,
      )
      .at(-1)?.payload as ChapterLengthPayload | undefined;
    if (last?.status !== "expanding") return;
    const { path, min, max, target } = last;
    await conclude(context, {
      path,
      length: {
        ...(min === undefined ? {} : { min }),
        ...(max === undefined ? {} : { max }),
        target,
      },
      reason: UNFINISHED,
    });
  }

  return { ensure, settle };
}
