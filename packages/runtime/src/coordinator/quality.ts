import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  ALL_LATEX_CHAPTERS,
  chapterNumberFromName,
  type Event,
  type LatexCheckedPayload,
  type LatexIssue,
  type LedgerCheckedPayload,
  type ProjectKind,
} from "@wordhub/contracts";
import { chapterNumbersInText } from "@wordhub/novel";
import type { WordHubStore } from "@wordhub/store";
import { listLatexFiles, readLatexFile } from "../latex/files.js";
import type { LatexService } from "../latex/service.js";
import type { AppendRunEvent, RunRequest } from "../runs/run-types.js";
import {
  challengeThreads,
  compareLedger,
  ledgerIds,
  type LedgerDiff,
} from "./ledger.js";
import type { WorkflowNode } from "./workflow.js";

const LEDGER_FILE = "evidence-ledger.md";
const LEDGER_PATH = `.wordhub/bible/${LEDGER_FILE}`;
const CHAPTER = /^chapters\/.+\.tex$/iu;
const CHAPTER_MENTION = /chapters\/[^\s"“”'，。；;、]+?\.tex/giu;
const LAYOUT_ROUNDS = 2;
const ISSUES_MAX = 50;
const SOURCE_MAX_CHARS = 400;
export const LEDGER_BATCH_SIZE = 20;
export const LEDGER_BATCHES_MAX = 3;
const DETAIL_MAX_CHARS = 120;

const WRITE_ROUTES = new Set<string | undefined>([
  "write-section",
  "write-section-full",
]);

/** 收尾阶段的修正任务：正文已写好，它们失败不算工作流失败。 */
export const isFollowUpTask = (kind: string): boolean =>
  kind === "layout" || kind === "ledger";

type Tasks = ReturnType<WordHubStore["listTasks"]>;
type LedgerResult = Partial<LedgerCheckedPayload> &
  Pick<LedgerCheckedPayload, "chapter" | "status">;
type LedgerItem = { key: string; text: string; missingId?: string };
/** 每批台账任务的范围记在 task.created 里，重启后据此续接。 */
type LedgerBatch = {
  taskId: string;
  chapter: string;
  items: string[];
  batches: number;
  knownIds: number;
};

export type QualityContext = {
  store: WordHubStore;
  request: RunRequest;
  kind: ProjectKind;
  signal: AbortSignal;
  addTask: (node: WorkflowNode, details: Record<string, unknown>) => void;
};

const clip = (text: string, limit: number): string =>
  text.length > limit ? `${text.slice(0, limit - 1)}…` : text;

const ledgerItems = (diff?: LedgerDiff): LedgerItem[] => {
  const place = (item: { line: number; excerpt: string; comment?: string }) =>
    `第 ${item.line} 行，正文：${item.excerpt || "（无）"}${item.comment ? `；注释：${item.comment}` : ""}`;
  return [
    ...(diff?.missing ?? []).map((item) => ({
      key: `id:${item.id}`,
      missingId: item.id,
      text: `登记编号 ${item.id}。${place(item)}`,
    })),
    ...(diff?.unregistered ?? []).map((item) => ({
      key: `pending:${item.excerpt || item.comment}`,
      text: `为“待登记”的论断新编一条。${place(item)}`,
    })),
    ...(diff?.resolved ?? []).map((item) => ({
      key: `thread:${item.threadId}:${item.seq}`,
      text: `核对已${item.disposition === "partial" ? "部分" : ""}接受的质询 ${item.threadId}。质询：${item.claim}\n结论：${item.conclusion}`,
    })),
  ];
};

export function createQualityGate(deps: {
  append: AppendRunEvent;
  checkLatex: LatexService["check"];
}) {
  const system = { type: "system" as const, id: "coordinator" };
  const projectEvents = ({ store, request }: QualityContext): Event[] =>
    store.listEvents(request.projectId!);
  const workflowEvents = (ctx: QualityContext): Event[] =>
    projectEvents(ctx).filter(
      (event) =>
        event.runId === ctx.request.runId ||
        event.payload.workflowId === ctx.request.runId,
    );
  const tasksOf = (ctx: QualityContext, kind: string): Tasks =>
    ctx.store.listTasks(ctx.request.runId).filter((task) => task.kind === kind);
  const failureOf = (task?: Tasks[number]): string | undefined =>
    task && task.status !== "succeeded"
      ? clip(String(task.checkpoint?.error ?? "任务没有完成"), 300)
      : undefined;

  /** 本次处理的章节；写章流程没有写 LaTeX 章节时返回 undefined。 */
  const targetsOf = async (
    ctx: QualityContext,
  ): Promise<string[] | undefined> => {
    const { request } = ctx;
    const files = (await listLatexFiles(request.projectPath!)).files
      .map((file) => file.path)
      .filter((file) => CHAPTER.test(file))
      .sort((left, right) =>
        left.localeCompare(right, "zh-CN", { numeric: true }),
      );
    const writing = WRITE_ROUTES.has(request.workflow);
    if (writing) {
      if (!files.length) return undefined;
      const events = workflowEvents(ctx);
      // 修正任务的写入不改变检查范围
      const first = events.find((event) => event.type === "latex.checked");
      const written = events
        .filter(
          (event) =>
            event.type === "file.updated" && (!first || event.seq < first.seq),
        )
        .map((event) => String(event.payload.path).replaceAll("\\", "/"));
      const chapters = files.filter((file) => written.includes(file));
      if (chapters.length) return chapters;
      if (written.some((file) => /\.(?:md|markdown|txt)$/iu.test(file)))
        return undefined;
    }
    const mentioned = request.prompt.match(CHAPTER_MENTION);
    if (mentioned) return files.filter((file) => mentioned.includes(file));
    const numbers = chapterNumbersInText(request.prompt, "章回");
    if (!numbers.length) return writing ? [] : files;
    const matched = files.filter((file) => {
      const number = chapterNumberFromName(file);
      return number !== undefined && numbers.includes(number);
    });
    // “参考第二章写第三章”没写入文件时无法确定目标
    return writing && matched.length > 1 ? [] : matched;
  };

  const layoutStep = async (
    ctx: QualityContext,
    targets: readonly string[],
  ): Promise<boolean> => {
    const { store, request, signal } = ctx;
    const checks = workflowEvents(ctx).filter(
      (event) => event.type === "latex.checked",
    );
    const fixes = tasksOf(ctx, "layout");
    const failure = failureOf(fixes.at(-1));
    let current = checks.at(-1)?.payload as LatexCheckedPayload | undefined;
    // 每轮修正后都要有一次检查；数目不足说明还没检查，或检查前进程退出了
    if (checks.length <= fixes.length) {
      const result: Awaited<ReturnType<LatexService["check"]>> = targets.length
        ? await deps
            .checkLatex(request.projectId!, { signal })
            .catch((error: unknown) => ({
              status: "skipped" as const,
              reason: error instanceof Error ? error.message : String(error),
              issues: [],
            }))
        : {
            status: "skipped",
            reason: "没有找到要检查的 LaTeX 章节",
            issues: [],
          };
      if (signal.aborted) return false;
      const own = result.issues.filter((issue) => targets.includes(issue.file));
      const others = result.issues.filter(
        (issue) => !targets.includes(issue.file),
      );
      const reason =
        result.reason ?? (failure && `修正任务没有完成：${failure}`);
      current = {
        chapter: targets.length === 1 ? targets[0]! : ALL_LATEX_CHAPTERS,
        status:
          result.status === "skipped"
            ? "skipped"
            : own.length || others.some((issue) => issue.kind === "error")
              ? "issues"
              : "clean",
        round: fixes.length,
        ...(reason ? { reason } : {}),
        issues: own.slice(0, ISSUES_MAX),
        otherIssues: others.slice(0, ISSUES_MAX),
      };
      deps.append(store, request, "latex.checked", system, current);
    }
    if (
      current?.status !== "issues" ||
      !current.issues.length ||
      failure ||
      fixes.length >= LAYOUT_ROUNDS
    )
      return false;
    ctx.addTask(
      {
        id: `layout-fix-${fixes.length + 1}`,
        agent: "editor",
        kind: "layout",
        dependencies: [],
        status: "pending",
        maxAttempts: 1,
      },
      { chapter: current.chapter },
    );
    return true;
  };

  const readLedger = ({ request }: QualityContext) =>
    readFile(path.join(request.projectPath!, LEDGER_PATH), "utf8").catch(
      () => undefined,
    );
  const batchesOf = (events: readonly Event[], chapter: string) =>
    events
      .filter(
        ({ type, payload }) =>
          type === "task.created" &&
          payload.kind === "ledger" &&
          payload.chapter === chapter,
      )
      .map(({ payload }) => payload as unknown as LedgerBatch);

  /** 章节与台账现有的差异，不含以前已经同步过的“待登记”和质询。 */
  const ledgerState = async (ctx: QualityContext, chapter: string) => {
    const { store, request } = ctx;
    const events = projectEvents(ctx);
    const own = workflowEvents(ctx);
    const ledger = (await readLedger(ctx)) ?? "";
    const threads = WRITE_ROUTES.has(request.workflow)
      ? challengeThreads(own)
      : challengeThreads(events, chapter);
    const diff = compareLedger({
      source: (await readLatexFile(request.projectPath!, chapter)).content,
      ledger,
      threads,
    });
    // 章节里的“待登记”字样由写手保留，只能靠以前的任务判断是否登记过
    const handled = new Set<string>();
    for (const batch of batchesOf(events, chapter)) {
      const task = store.getTask(batch.taskId);
      if (task?.runId === request.runId || task?.status !== "succeeded")
        continue;
      const wrote = events.some(
        (event) =>
          event.type === "file.updated" &&
          event.runId === task.checkpoint?.runId &&
          String(event.payload.path).endsWith(LEDGER_FILE),
      );
      for (const key of batch.items)
        if (key.startsWith("thread:") || (wrote && key.startsWith("pending:")))
          handled.add(key);
    }
    return {
      diff,
      known: ledgerIds(ledger),
      items: ledgerItems(diff).filter(({ key }) => !handled.has(key)),
      batches: batchesOf(own, chapter),
    };
  };

  const finishLedger = (
    { store, request }: QualityContext,
    payload: LedgerResult,
  ) =>
    deps.append(store, request, "ledger.checked", system, {
      missing: [],
      unregistered: [],
      resolved: [],
      registered: [],
      added: 0,
      ...payload,
    });
  const ledgerStep = async (
    ctx: QualityContext,
    targets: readonly string[],
  ): Promise<boolean> => {
    const { store, request } = ctx;
    const finished = (payload: LedgerResult) => finishLedger(ctx, payload);
    const checked = new Set(
      workflowEvents(ctx)
        .filter((event) => event.type === "ledger.checked")
        .map((event) => event.payload.chapter),
    );
    if ((await readLedger(ctx)) === undefined || !targets.length) {
      if (request.workflow === "sync-ledger" && !checked.size)
        finished({
          chapter: "",
          status: "failed",
          reason: targets.length
            ? "项目里没有证据台账"
            : "没有找到要处理的 LaTeX 章节",
        });
      return false;
    }
    for (const chapter of targets) {
      if (checked.has(chapter)) continue;
      const { diff, known, items, batches } = await ledgerState(ctx, chapter);
      if (!batches.length && !items.length) {
        finished({ chapter, status: "clean" });
        continue;
      }
      const assigned = new Set(batches.flatMap((batch) => batch.items));
      const rest = items.filter(({ key }) => !assigned.has(key));
      const total =
        batches[0]?.batches ??
        Math.min(
          LEDGER_BATCHES_MAX,
          Math.ceil(items.length / LEDGER_BATCH_SIZE),
        );
      const tasks = batches.map((batch) => store.getTask(batch.taskId));
      const failure = failureOf(tasks.at(-1));
      if (batches.length < total && rest.length && !failure) {
        const stem = path.posix.basename(chapter, ".tex").replaceAll(":", "_");
        const prefix =
          targets.length > 1 ? `ledger-sync-${stem}` : "ledger-sync";
        ctx.addTask(
          {
            id: total > 1 ? `${prefix}-${batches.length + 1}` : prefix,
            agent: "planner",
            kind: "ledger",
            dependencies: [],
            status: "pending",
            maxAttempts: 1,
          },
          {
            chapter,
            items: rest.slice(0, LEDGER_BATCH_SIZE).map(({ key }) => key),
            batches: total,
            knownIds: batches[0]?.knownIds ?? known.size,
          } satisfies Omit<LedgerBatch, "taskId">,
        );
        return true;
      }
      const missing = items.flatMap(({ missingId }) => missingId ?? []);
      const added = Math.max(0, known.size - (batches[0]?.knownIds ?? 0));
      const complete = !missing.length && !rest.length && !failure;
      const succeeded = tasks.some((task) => task?.status === "succeeded");
      const reason = failure
        ? `同步任务没有完成：${failure}`
        : rest.length
          ? `内容较多，还有 ${rest.length} 项没有处理，可再次同步`
          : undefined;
      finished({
        chapter,
        status: complete ? "synced" : succeeded || added ? "partial" : "failed",
        missing,
        registered: [...assigned].flatMap((key) =>
          key.startsWith("id:") && known.has(key.slice(3))
            ? [key.slice(3)]
            : [],
        ),
        added,
        unregistered: (diff?.unregistered ?? [])
          .filter((item) =>
            assigned.has(`pending:${item.excerpt || item.comment}`),
          )
          .slice(0, ISSUES_MAX)
          .map(({ line, excerpt }) => ({
            line,
            excerpt: clip(excerpt, DETAIL_MAX_CHARS),
          })),
        resolved: (diff?.resolved ?? [])
          .filter((item) => assigned.has(`thread:${item.threadId}:${item.seq}`))
          .slice(0, ISSUES_MAX)
          .map(({ threadId, conclusion }) => ({
            threadId,
            conclusion: clip(conclusion, DETAIL_MAX_CHARS),
          })),
        ...(reason ? { reason } : {}),
      });
    }
    return false;
  };

  /**
   * 其余任务都结束后调用。加了新任务返回 true，没有要做的事返回 false。
   * 进度全部由已持久化的任务和事件推出，因此重启后可以接着做，不会重来。
   */
  async function next(ctx: QualityContext): Promise<boolean> {
    const { workflow, projectPath } = ctx.request;
    const writing = WRITE_ROUTES.has(workflow);
    if (ctx.kind !== "academic" || !projectPath) return false;
    if (!writing && workflow !== "check-layout" && workflow !== "sync-ledger")
      return false;
    const targets = await targetsOf(ctx);
    if (!targets || ctx.signal.aborted) return false;
    if (workflow !== "sync-ledger" && (await layoutStep(ctx, targets)))
      return true;
    if (workflow === "check-layout" || ctx.signal.aborted) return false;
    try {
      return await ledgerStep(ctx, targets);
    } catch (error) {
      finishLedger(ctx, {
        chapter: targets.length === 1 ? targets[0]! : "",
        status: "failed",
        reason: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /** 该行及前后原文，优先保证出问题的那一行。 */
  const sourceAround = (lines: readonly string[], line?: number): string => {
    if (!line || line > lines.length) return "（没有行号，请读取文件定位）";
    const shown = (at: number) => `${at}: ${lines[at - 1]}`;
    let text = clip(shown(line), SOURCE_MAX_CHARS);
    for (const [at, before] of [
      [line - 1, true],
      [line + 1, false],
      [line + 2, false],
    ] as const) {
      if (at < 1 || at > lines.length) continue;
      const wider = before ? `${shown(at)}\n${text}` : `${text}\n${shown(at)}`;
      if (wider.length > SOURCE_MAX_CHARS) break;
      text = wider;
    }
    return text;
  };

  /** 导言区文件已加载的宏包，供编辑判断能否使用 tabularx 等命令。 */
  const loadedPackages = async (projectPath: string): Promise<string[]> => {
    const { files, mainFile } = await listLatexFiles(projectPath);
    const packages = new Set<string>();
    for (const { path: file } of files) {
      if (file !== mainFile && !/^[^/]+\.(?:sty|cls)$|setup\.tex$/iu.test(file))
        continue;
      const { content } = await readLatexFile(projectPath, file);
      for (const match of content
        .replace(/(?<!\\)%.*$/gmu, "")
        .matchAll(
          /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^{}]+)\}/gu,
        ))
        for (const name of match[1]!.split(",")) packages.add(name.trim());
    }
    return [...packages].filter(Boolean);
  };

  const layoutPrompt = async (
    ctx: QualityContext,
    nodeId: string,
  ): Promise<string> => {
    const { request } = ctx;
    const last = workflowEvents(ctx)
      .filter((event) => event.type === "latex.checked")
      .at(-1);
    const issues = (last?.payload.issues ?? []) as LatexIssue[];
    const sources = new Map<string, string[]>();
    for (const file of new Set(issues.map((issue) => issue.file)))
      sources.set(
        file,
        await readLatexFile(request.projectPath!, file).then(
          ({ content }) => content.split(/\r?\n/u),
          () => [],
        ),
      );
    const packages = await loadedPackages(request.projectPath!).catch(() => []);
    const listed = issues.map((issue, index) =>
      [
        `${index + 1}. ${issue.file}${issue.line ? ` 第 ${issue.line} 行` : ""}：${
          issue.kind === "overfull"
            ? `内容超出版心 ${issue.widthPt}pt。${issue.message}`
            : `编译错误。${issue.message}`
        }`,
        "附近原文：",
        sourceAround(sources.get(issue.file) ?? [], issue.line),
      ].join("\n"),
    );
    return [
      `任务节点：${nodeId}。任务角色：layout。章节已经写好，程序编译后发现下列排版问题，请逐处修正。`,
      ...listed,
      [
        "要求：",
        "- 只修排版和 LaTeX 语法，不改文字含义、数据、引用、公式含义与占位标记（如 [待补数据：...]），也不改注释。",
        "- 先用 latex.read 读取文件和哈希，再用 latex.edit 只提交要改的片段，同一文件的多处修改放在一次调用里。只改上面列出的章节文件。",
        "- 行号是引擎报告的位置，错误可能在它前面，例如缺少的右花括号。",
        "常见做法：",
        "- 长代码路径或标识符用 \\nolinkurl{} 代替 \\texttt{}，以便断行；\\nolinkurl{} 里的下划线不要转义。",
        "- 过宽的表格用 p{} 列或 tabularx 限定宽度。使用 tabularx 前先确认 ustcsetup.tex 已加载该宏包，不能修改该文件；没有加载就用 p{}。",
        `- 程序读到的已加载宏包：${packages.join("、") || "没有读到"}。`,
        "- 正文里的下划线写成 \\_。",
        "改完立即结束并简要列出改动，不要自己编译，也不要重写整章。",
      ].join("\n"),
    ].join("\n\n");
  };

  const ledgerPrompt = async (
    ctx: QualityContext,
    nodeId: string,
  ): Promise<string> => {
    const created = workflowEvents(ctx).find(
      (event) =>
        event.type === "task.created" &&
        event.payload.taskId === `${ctx.request.runId}:${nodeId}`,
    )?.payload as LedgerBatch | undefined;
    if (!created) throw new Error("台账任务缺少范围记录");
    const { items } = await ledgerState(ctx, created.chapter);
    const listed = items.filter(({ key }) => created.items.includes(key));
    return [
      `任务节点：${nodeId}。任务角色：ledger。请根据章节 ${created.chapter} 更新论断与证据台账 ${LEDGER_FILE}。程序对比章节与台账后，需要处理以下 ${listed.length} 项：`,
      ...listed.map(({ text }, index) => `${index + 1}. ${text}`),
      [
        "步骤：",
        `1. 先用 bible.read 读取 ${LEDGER_FILE}，了解表格各列的格式和现有最大编号，并记下哈希。`,
        "2. 逐条用 workspace.read 核对源码或数据，再登记。路径、行号和逐字摘录必须来自本次读到的原文；读不到的，状态写「待核对」，不要猜测。",
        "3. “待登记”的新论断从现有最大编号往后编，并在台账里注明所在章节。",
        "4. 按已了结的质询更正台账与术语表 terminology.md 中的错误说法；没有错误就不改。",
        "5. 用 bible.edit 只提交变化的部分：新条目追加在表格末尾，更正只动相关的行。不重排，不改写无关条目，不修改章节。",
        "可以把几条合并在一次 bible.edit 里提交，避免逐条等待审批。完成后列出新增与更正的编号，然后结束。",
      ].join("\n"),
    ].join("\n\n");
  };

  const prompt = (
    ctx: QualityContext,
    node: Pick<WorkflowNode, "id" | "kind">,
  ): Promise<string> =>
    node.kind === "layout"
      ? layoutPrompt(ctx, node.id)
      : ledgerPrompt(ctx, node.id);

  return { next, prompt };
}
