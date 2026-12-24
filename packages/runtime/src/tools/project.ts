import path from "node:path";
import { readdir, readFile, stat } from "node:fs/promises";
import {
  type Actor,
  type Hash,
  type ProjectKind,
  projectFacts,
} from "@wordhub/contracts";
import { CHAPTER_DIRECTORY, normalizeChapterPath } from "@wordhub/novel";
import {
  ControlledFileWriter,
  FileConflictError,
  contentHash,
  safeProjectTarget,
  type WordHubStore,
} from "@wordhub/store";
import { createBuiltinTools, type WriteToolInput } from "./builtin.js";
import type { AgentDefinition } from "../types.js";
import { guardRowPlaceholders } from "../latex/placeholder.js";
import { readDecisions } from "../decisions/state.js";
import { biblePath } from "./bible-path.js";
import { editFile } from "./edits.js";
import {
  decisionDocuments,
  dialogueDocuments,
  manuscriptDocuments,
  searchPassages,
} from "./history-search.js";
import { verifyCitations } from "./citations.js";
import type { AcademicMount } from "../academic/config.js";
import {
  listWorkspaceTree,
  readWorkspaceFile,
  searchWorkspace,
} from "../academic/workspace.js";
import {
  getReference,
  listReferences,
  readReferenceChapter,
  searchReferences,
} from "../references/library.js";

export function projectTools(input: {
  store: WordHubStore;
  projectId: string;
  sessionId: string;
  runId: string;
  /** 所属工作流的运行，查找时与本轮一样排除。 */
  workflowId?: string;
  projectPath: string;
  agent: AgentDefinition;
  projectKind?: ProjectKind;
  documentDir?: string;
  academicMounts?: readonly AcademicMount[];
  markLatexDirty?: (projectId: string) => Promise<void>;
  /** 写手/编辑节点的目标章路径，由协调器从用户请求确定。 */
  expectedChapterPath?: string;
  event: (type: string, payload: Record<string, unknown>) => string;
  approved: Map<string, string>;
}) {
  const projectKind = input.projectKind ?? "novel";
  const documentDir = normalizeChapterPath(
    input.documentDir ?? CHAPTER_DIRECTORY,
  ).replace(/^\/+|\/+$/gu, "");
  const documentPrefix = `${documentDir}/`;
  const writer = new ControlledFileWriter(
    input.store,
    input.projectId,
    input.projectPath,
    { allowBible: true },
  );
  const readLatex = async (relativePath: string) => {
    if (projectKind !== "academic")
      throw new Error("LaTeX 源码工具仅适用于学术项目");
    const normalized = relativePath.replaceAll("\\", "/");
    if (
      !/\.tex$/iu.test(normalized) ||
      normalized
        .split("/")
        .some((part) =>
          ["node_modules", ".wordhub"].includes(part.toLowerCase()),
        )
    )
      throw new Error("学术 Agent 只能读取项目内的 .tex 正文文件");
    const target = await safeProjectTarget(input.projectPath, normalized, true);
    const data = await readFile(target);
    if (data.byteLength > 5 * 1024 * 1024)
      throw new Error("LaTeX 文件超过 5 MB，暂不支持 Agent 读取");
    return {
      path: normalized,
      content: data.toString("utf8"),
      contentHash: contentHash(data),
    };
  };
  const writableLatex = (relativePath: string): string => {
    if (projectKind !== "academic")
      throw new Error("LaTeX 源码工具仅适用于学术项目");
    const normalized = relativePath.replaceAll("\\", "/");
    if (
      !/^chapters\/.+\.tex$/iu.test(normalized) ||
      normalized
        .split("/")
        .some((part) =>
          ["node_modules", ".wordhub"].includes(part.toLowerCase()),
        )
    )
      throw new Error("学术 Agent 只能写入项目内的 .tex 正文文件");
    return normalized;
  };
  const writeLatex = async (value: {
    path: string;
    content: string;
    expectedHash: string | null;
  }) => {
    const normalized = writableLatex(value.path);
    await safeProjectTarget(input.projectPath, normalized, true);
    const { source, changed } = guardRowPlaceholders(value.content);
    const saved = await writer.writeText({
      relativePath: normalized,
      content: source,
      expectedHash: value.expectedHash as Hash,
      conflictPolicy: "reject",
      contentType: "text/plain",
      approvedByEventId: input.approved.get(value.path),
      sessionId: input.sessionId,
      runId: input.runId,
      author,
    });
    await input.markLatexDirty?.(input.projectId);
    input.event("file.updated", {
      projectId: input.projectId,
      path: normalized,
      revisionId: saved.revision.id,
      content: source,
      format: "latex",
    });
    return {
      contentHash: saved.contentHash,
      path: normalized,
      guardedPlaceholders: changed,
    };
  };
  // 设定修改一律先经作者审批（见 PermissionGuard.requiresApproval），执行到这里即已批准
  const writeBible = async (value: WriteToolInput) => {
    const relativePath = biblePath(value.path);
    const result = await writer.writeText({
      relativePath,
      content: value.content,
      // 没给哈希时只允许新建，避免覆盖没读过的现有设定
      expectedHash: (value.expectedHash as Hash | undefined) ?? null,
      sessionId: input.sessionId,
      runId: input.runId,
      artifactId: `bible:${relativePath}`,
      author,
    });
    input.event("file.updated", {
      path: relativePath,
      revisionId: result.revision.id,
      text: value.content,
    });
    return {
      revisionId: result.revision.id,
      contentHash: result.contentHash,
    };
  };
  const author: Actor = {
    type: "agent",
    id: input.agent.name,
    agentVersion: input.agent.version,
  };
  const listDirectory = async (target: string) => {
    const entries = await readdir(target, { withFileTypes: true });
    return (
      entries
        .filter((entry) => entry.name !== ".wordhub")
        .sort((left, right) => left.name.localeCompare(right.name, "zh-CN"))
        .map(
          (entry) =>
            `${entry.isDirectory() ? "[目录]" : "[文件]"} ${entry.name}`,
        )
        .join("\n") || "（目录为空）"
    );
  };
  /** 接受 "."、"./x" 和结尾带斜杠的写法；越界、绝对路径与 .wordhub 仍由受控检查拒绝。 */
  const readTarget = async (relativePath: string): Promise<string> => {
    const normalized = relativePath
      .trim()
      .replaceAll("\\", "/")
      .replace(/^(?:\.\/+)+/u, "")
      .replace(/(?<=[^/])\/+$/u, "");
    return normalized === "." || normalized === ""
      ? input.projectPath
      : safeProjectTarget(input.projectPath, normalized, true);
  };
  /** 路径猜错时列出最近的现有目录，让模型一步改正，而不是继续猜文件名。 */
  const missingHint = async (relativePath: string): Promise<string> => {
    let directory = path.posix.normalize(relativePath.replaceAll("\\", "/"));
    do {
      directory = path.posix.dirname(directory);
      const listing = await readTarget(directory)
        .then(listDirectory)
        .catch(() => undefined);
      if (listing)
        return `文件不存在：${relativePath}。${directory === "." ? "项目根目录" : `${directory}/`} 下现有：\n${listing.slice(0, 2000)}\n正文在 ${documentPrefix} 目录，请使用清单里的实际文件名。`;
    } while (directory !== "." && directory !== "/");
    return `文件不存在：${relativePath}。正文在 ${documentPrefix} 目录，可先读取该目录查看清单。`;
  };
  const read = async (relativePath: string) => {
    const target = await readTarget(relativePath);
    const info = await stat(target).catch(
      async (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
        throw new Error(await missingHint(relativePath));
      },
    );
    if (info.isDirectory())
      return { text: await listDirectory(target), contentHash: null };
    const data = await readFile(target);
    return { text: data.toString("utf8"), contentHash: contentHash(data) };
  };
  const proposal = async (value: WriteToolInput, relativePath = value.path) => {
    const revision = await writer.propose({
      relativePath,
      content: value.content,
      expectedHash: value.expectedHash as Hash | null | undefined,
      sessionId: input.sessionId,
      runId: input.runId,
      author,
      approvedByEventId: input.approved.get(relativePath),
    });
    input.event("revision.proposed", {
      revisionId: revision.id,
      path: relativePath,
      contentHash: revision.contentHash,
    });
    return { revisionId: revision.id, contentHash: revision.contentHash };
  };
  const dialogue = (seq?: number) =>
    dialogueDocuments(
      input.store
        .listEventsOfTypes(input.projectId, [
          "chat.user_message",
          "run.finished",
        ])
        .filter((event) => seq === undefined || event.seq === seq),
      {
        excludeRunIds: [input.runId, input.workflowId],
        sessionTitles: new Map(
          input.store
            .listSessions(input.projectId)
            .map(({ id, title }) => [id, title]),
        ),
      },
    );
  const tools = createBuiltinTools(
    {
      documentDirectory: documentPrefix,
      readDocument: read,
      readBible: (name) =>
        read(name === "." ? ".wordhub/bible" : biblePath(name)),
      writeDocument: async (value) => {
        try {
          const normalizedPath = normalizeChapterPath(value.path);
          if (
            input.expectedChapterPath &&
            normalizedPath.startsWith(documentPrefix) &&
            normalizedPath !== input.expectedChapterPath
          )
            throw new Error(
              `本次任务的章节必须写入${input.expectedChapterPath}，不要使用${normalizedPath}。`,
            );
          const result = await writer.writeText({
            relativePath: value.path,
            content: value.content,
            expectedHash: value.expectedHash as Hash | null | undefined,
            sessionId: input.sessionId,
            runId: input.runId,
            author,
            approvedByEventId: input.approved.get(value.path),
          });
          input.event("file.updated", {
            path: value.path,
            revisionId: result.revision.id,
            content: value.content,
          });
          return {
            revisionId: result.revision.id,
            contentHash: result.contentHash,
          };
        } catch (error) {
          if (!(error instanceof FileConflictError)) throw error;
          const result = await proposal(value);
          // 给模型一个真实工具错误，不能把候选当成已写入。
          throw new Error(
            `${error.message}。Agent内容已保存为候选${result.revisionId}，请通知用户处理冲突。`,
          );
        }
      },
      proposeDocument: proposal,
      proposeBible: writeBible,
      editBible: async (value) => {
        const { content } = await editFile(
          input.projectPath,
          biblePath(value.path),
          value,
        );
        return writeBible({
          path: value.path,
          content,
          expectedHash: value.expectedHash,
        });
      },
      referenceList: async (referenceId) => {
        if (referenceId) {
          const meta = await getReference(input.projectPath, referenceId);
          return {
            id: meta.id,
            title: meta.title,
            author: meta.author,
            chapters: meta.chapters.map((chapter) => ({
              id: chapter.id,
              title: chapter.title,
              chars: chapter.chars,
            })),
          };
        }
        return (await listReferences(input.projectPath)).map((meta) => ({
          id: meta.id,
          title: meta.title,
          author: meta.author,
          format: meta.format,
          // 作者给资料标的类型、年份、标签和阅读状态，Agent 据此挑该看哪本
          kind: meta.kind,
          year: meta.year,
          tags: meta.tags,
          status: meta.status,
          favorite: meta.favorite,
          chapterCount: meta.chapters.length,
          totalChars: meta.totalChars,
        }));
      },
      referenceSearch: async (value) =>
        searchReferences(input.projectPath, value.query, {
          referenceId: value.referenceId,
        }),
      referenceRead: async (value) =>
        readReferenceChapter(
          input.projectPath,
          value.referenceId,
          value.chapterId,
          { start: value.start, end: value.end },
        ),
      ...(projectKind === "academic"
        ? {
            readLatex,
            writeLatex,
            editLatex: async (value) => {
              const { content } = await editFile(
                input.projectPath,
                writableLatex(value.path),
                value,
              );
              return writeLatex({
                path: value.path,
                content,
                expectedHash: value.expectedHash,
              });
            },
            workspaceTree: async (value) =>
              listWorkspaceTree(
                input.projectPath,
                input.academicMounts ?? [],
                value,
              ),
            workspaceSearch: async (value) =>
              searchWorkspace(
                input.projectPath,
                input.academicMounts ?? [],
                value,
              ),
            workspaceRead: async (value) =>
              readWorkspaceFile(
                input.projectPath,
                input.academicMounts ?? [],
                value,
              ),
          }
        : {}),
      searchHistory: async (query) =>
        searchPassages(
          [
            ...(await manuscriptDocuments(input.projectPath, [
              documentDir,
              CHAPTER_DIRECTORY,
              ".wordhub/bible",
            ])),
            ...dialogue(),
            ...decisionDocuments(readDecisions(input.store, input.projectId)),
          ],
          query,
        ),
      getHistory: async (seq) => dialogue(seq)[0],
      challengeRaise: async (value) => {
        await verifyCitations(
          input.projectPath,
          value.category,
          value.citations,
          {
            kind: projectKind,
            documentDir,
            mounts: input.academicMounts,
          },
        );
        const threadId =
          value.threadId ?? `thread_${input.runId}_${Date.now().toString(36)}`;
        const alreadyEscalated = input.store
          .listEvents(input.projectId)
          .some(
            (event) =>
              event.type === "escalation.created" &&
              (event.payload as Record<string, unknown>).threadId === threadId,
          );
        if (alreadyEscalated) return { threadId, round: 2 };
        const round =
          input.store
            .listEvents(input.projectId)
            .filter(
              (event) =>
                event.type === "challenge.raise" &&
                event.payload &&
                typeof event.payload === "object" &&
                (event.payload as Record<string, unknown>).threadId ===
                  threadId,
            ).length + 1;
        if (round > 2) {
          input.event("escalation.created", {
            threadId,
            round: 2,
            reason: "质询已达两轮且仍未解决，请用户裁决。",
          });
          return { threadId, round: 2 };
        }
        input.event("challenge.raise", { threadId, ...value, round });
        return { threadId, round };
      },
      challengeReply: async (value) => {
        const alreadyEscalated = input.store
          .listEvents(input.projectId)
          .some(
            (event) =>
              event.type === "escalation.created" &&
              (event.payload as Record<string, unknown>).threadId ===
                value.threadId,
          );
        if (alreadyEscalated) return { threadId: value.threadId, round: 2 };
        const round = input.store
          .listEvents(input.projectId)
          .filter(
            (event) =>
              event.type === "challenge.raise" &&
              event.payload &&
              typeof event.payload === "object" &&
              (event.payload as Record<string, unknown>).threadId ===
                value.threadId,
          ).length;
        if (round >= 2 && value.disposition !== "accept") {
          input.event("escalation.created", {
            threadId: value.threadId,
            round,
            reason: "质询已达两轮且仍未解决，请用户裁决。",
          });
          return { threadId: value.threadId, round };
        }
        input.event("challenge.reply", { ...value, round });
        if (value.disposition === "accept")
          input.event("challenge.resolved", {
            threadId: value.threadId,
            round,
            resolution: "accepted",
          });
        return { threadId: value.threadId, round };
      },
      factPropose: async (value) => {
        const latexChapter =
          projectKind === "academic" &&
          /^chapters\/.+\.tex$/iu.test(value.chapter.replaceAll("\\", "/"));
        const chapter = latexChapter
          ? value.chapter.replaceAll("\\", "/")
          : normalizeChapterPath(value.chapter);
        if (!chapter.startsWith(documentPrefix) && !latexChapter)
          throw new Error(`事实的出处必须是 ${documentPrefix} 下的文稿文件。`);
        const isRelation = value.kind === "relation";
        const object = value.object?.trim();
        const relation = value.relation?.trim();
        if (isRelation && (!object || !relation))
          throw new Error(
            projectKind === "academic"
              ? "概念关系必须同时给出 object（另一端概念）和 relation（关系名）。"
              : "人物关系必须同时给出 object（另一端人物）和 relation（关系名）。",
          );
        if (isRelation && object === value.subject.trim())
          throw new Error(
            projectKind === "academic"
              ? "概念关系的两端不能是同一个概念。"
              : "人物关系的两端不能是同一个人。",
          );
        await verifyCitations(
          input.projectPath,
          projectKind === "academic" ? "format" : "style",
          [{ source: chapter, quote: value.quote }],
          { kind: projectKind, documentDir },
        );
        const existing = projectFacts(input.store.listEvents(input.projectId));
        const same = existing.find(
          (fact) =>
            fact.status !== "rejected" &&
            fact.chapter === chapter &&
            fact.subject === value.subject &&
            fact.statement === value.statement &&
            (fact.object ?? "") === (isRelation ? object : "") &&
            (fact.relation ?? "") === (isRelation ? relation : ""),
        );
        if (same) return { factId: same.id, duplicate: true };
        const factId = `fact_${input.runId}_${Date.now().toString(36)}_${existing.length}`;
        // 只有关系事实才带 object / relation，别的类别里多给的字段不入库
        const { object: _o, relation: _r, ...rest } = value;
        input.event("fact.proposed", {
          factId,
          ...rest,
          ...(isRelation ? { object, relation } : {}),
          chapter,
        });
        return { factId };
      },
      chapterSummarize: async (value) => {
        const latexChapter =
          projectKind === "academic" &&
          /^chapters\/.+\.tex$/iu.test(value.chapter.replaceAll("\\", "/"));
        const chapter = latexChapter
          ? value.chapter.replaceAll("\\", "/")
          : normalizeChapterPath(value.chapter);
        if (!chapter.startsWith(documentPrefix) && !latexChapter)
          throw new Error(`摘要的章节必须是 ${documentPrefix} 下的文件。`);
        input.event("chapter.summary", { chapter, text: value.summary });
        return { chapter };
      },
      questionAsk: async (value) => {
        const questionId = `question_${input.runId}_${Date.now().toString(36)}`;
        input.event("question.ask", { questionId, ...value });
        return { questionId };
      },
    },
    { kind: projectKind, documentDir },
  );
  return {
    tools: tools.filter((tool) => input.agent.tools.includes(tool.name)),
    writer,
    proposal,
  };
}
