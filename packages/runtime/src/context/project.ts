import { readdir, readFile } from "node:fs/promises";
import {
  ACADEMIC_PROJECT_TYPE,
  DEFAULT_MANUSCRIPT_DIR,
  academicScenarioById,
} from "@wordhub/academic";
import {
  FACT_KIND_LABELS,
  type ChatAttachment,
  type Event,
  type ProjectDecision,
  type ProjectKind,
  projectFacts,
  projectSummaries,
} from "@wordhub/contracts";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import {
  CHAPTER_DIRECTORY,
  NOVEL_PROJECT_TYPE,
  chapterNumberFromName,
  chapterNumberTokenInText,
  chapterOrdinal,
  chapterPathForName,
  normalizeChapterPath,
  parseChapterNumber,
} from "@wordhub/novel";
import { safeProjectTarget, type WordHubStore } from "@wordhub/store";
import {
  type AcademicConfig,
  defaultAcademicConfig,
} from "../academic/config.js";
import {
  inspectDocxTemplate,
  summarizeDocxTemplate,
} from "../academic/docx-template.js";
import { summarizeAcademicWorkspace } from "../academic/workspace.js";
import { prepareUserAttachmentInjection } from "../attachments.js";
import { parseStyleSamples } from "../references/style.js";
import {
  buildContextMessages,
  DEFAULT_CONTEXT_MAX_TOKENS,
  estimateTokens,
  fitContextLayers,
  reserveContextBudget,
} from "./builder.js";
import {
  selectSessionHistory,
  SESSION_HISTORY_LATEST_TOKEN_BUDGET,
  SESSION_HISTORY_MAX_TURNS,
  SESSION_HISTORY_TOKEN_BUDGET,
} from "./history.js";
import { readDecisions } from "../decisions/state.js";
import {
  PROJECT_DECISIONS_TOKEN_BUDGET,
  projectDecisionsItem,
  withoutDecided,
} from "./decisions.js";
import { loadProjectPrefs } from "../projects/prefs.js";
import { listLatexFiles } from "../latex/files.js";
import {
  composeSummary,
  SESSION_SUMMARY_TOKEN_BUDGET,
} from "./summary/compose.js";
import { readSummary } from "./summary/state.js";
import { contextLimits, type ModelWindow } from "./window.js";
import type {
  AgentDefinition,
  ContextLayer,
  ContextManifestItem,
} from "../types.js";

const BIBLE_FILES = {
  setting: "setting.md",
  characters: "characters.md",
  terminology: "terminology.md",
  style: "style.md",
} as const;

const STYLE_SAMPLES_NAME = "style-samples.md";
const { contextLayers, rolePack } = NOVEL_PROJECT_TYPE;
const academicContextLayers = ACADEMIC_PROJECT_TYPE.contextLayers;

const chapterNumber = (text: string): number | undefined => {
  const token = chapterNumberTokenInText(text, "章回节", {
    allowTenThousands: true,
  });
  return token ? parseChapterNumber(token) : undefined;
};

const chapterNameMatches = (name: string, number: number): boolean =>
  (chapterNumber(name) ?? chapterNumberFromName(name)) === number;

async function readBibleFile(
  projectPath: string,
  name: string,
): Promise<{ path: string; text: string } | undefined> {
  const relativePath = `.wordhub/bible/${name}`;
  const target = await safeProjectTarget(projectPath, relativePath, true);
  const text = await readFile(target, "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    },
  );
  return text === undefined ? undefined : { path: relativePath, text };
}

const headingLevel = (line: string): number =>
  line.match(/^(#{1,6})\s/u)?.[1]?.length ?? 0;

const stripMarker = (line: string): string =>
  line
    .replace(/^\s*>+\s*/u, "")
    .replace(/^(?:#{1,6}\s+|[-*+]\s+|\d+[.)、]\s*)/u, "")
    // 模型常用 `**第3章**` 或 `3. **第3章**`，强调符号不改变章节语义。
    .replace(/[*_~]/gu, "")
    .trim();

const outlineChapterNumber = (line: string): number | undefined => {
  const normalized = stripMarker(line);
  return /^第\s*/u.test(normalized) ? chapterNumber(normalized) : undefined;
};

const CHARACTER_FIELDS =
  /^(?:姓名|身份|外貌(?:特征)?|性格|说话与行事(?:倾向)?|动机|弱点|人物弧光|惯用小动作|口头禅|硬设定)[:：]?$/u;
const CHARACTER_NOTES = /^(?:人物档案|人物关系)$/u;

type CharacterSection = {
  index: number;
  title: string;
  kind: "heading" | "bold" | "notes" | "ambiguous";
};

function characterSectionAt(
  lines: string[],
  index: number,
): CharacterSection | undefined {
  const line = lines[index] ?? "";
  const heading = line.match(/^#{2,6}\s+(.+?)\s*$/u)?.[1];
  if (heading) {
    const title = stripMarker(heading);
    return {
      index,
      title,
      kind: CHARACTER_NOTES.test(title) ? "notes" : "heading",
    };
  }
  // 纲领草稿常把人名单独写成粗体，后面接身份字段；允许名字后的括注。
  if (index > 0 && lines[index - 1]?.trim()) return undefined;
  const bold = line.match(
    /^ {0,3}\*\*([^*]+?)\*\*(?:[ \t]*([（(][^（）()]+[）)]))?[ \t]*$/u,
  );
  if (!bold?.[1]) return undefined;
  const name = bold[1].trim();
  const title = name + (bold[2] ?? "");
  if (CHARACTER_NOTES.test(name)) return { index, title, kind: "notes" };
  if (CHARACTER_FIELDS.test(name)) return undefined;
  let next = index + 1;
  while (next < lines.length && !lines[next]?.trim()) next += 1;
  const kind = /^身份\s*[:：]/u.test(stripMarker(lines[next] ?? ""))
    ? "bold"
    : "ambiguous";
  return { index, title, kind };
}

/** 保留本章提及的人物、主角及全局关系说明；无法匹配人名时保留全文。 */
export function charactersForChapter(text: string, references: string): string {
  const lines = text.split(/\r?\n/u);
  const candidates = lines
    .map((_, index) => characterSectionAt(lines, index))
    .filter((section): section is CharacterSection => section !== undefined);
  const profiles = candidates.filter((section) => section.kind !== "notes");
  const matches = new Set(
    profiles.filter(({ title }) => {
      const names = title
        .replace(/[（(][^）)]*[）)]/gu, "")
        .replace(/^[^:：]+[:：]/u, "")
        .split(/[、,，/]/u)
        .map((name) => name.trim())
        .filter((name) => name.length >= 2 && name !== "主角");
      return names.some((name) => references.includes(name));
    }),
  );
  // 相关人物或主角的条目边界不明确时，裁剪可能误删正文。
  if (
    !matches.size ||
    profiles.some(
      (section) =>
        section.kind === "ambiguous" &&
        (matches.has(section) || /主角/u.test(section.title)),
    )
  )
    return text;
  const sections = candidates.filter((section) => section.kind !== "ambiguous");
  const hasNamedLead = profiles.some(
    ({ title }) => /主角/u.test(title) && title !== "主角",
  );
  // 草稿未标注主角时，保留通常排在首位的粗体人物条目。
  const firstBold = hasNamedLead
    ? undefined
    : profiles.find(({ kind }) => kind === "bold");
  const selected = sections.flatMap((section, index) =>
    section.kind === "notes" ||
    matches.has(section) ||
    /主角/u.test(section.title) ||
    section === firstBold
      ? [
          {
            from: section.index,
            to: sections[index + 1]?.index ?? lines.length,
          },
        ]
      : [],
  );
  if (selected.length === sections.length) return text;
  return [
    ...lines.slice(0, sections[0]?.index),
    ...selected.flatMap(({ from, to }) => lines.slice(from, to)),
  ]
    .join("\n")
    .trim();
}

/** 取上一章末尾的完整句子，目标窗口为500–800字，避免从句中间截断。 */
export function previousChapterTail(
  text: string,
  minChars = 500,
  maxChars = 800,
): string {
  const normalized = text.replace(/\r\n/gu, "\n").trim();
  if (normalized.length <= maxChars) return normalized;
  const minStart = Math.max(0, normalized.length - maxChars);
  const maxStart = Math.max(minStart, normalized.length - minChars);
  for (let start = minStart; start <= maxStart; start += 1) {
    if (start === 0 || /[。！？!?；;\n]/u.test(normalized[start - 1] ?? ""))
      return normalized.slice(start).trimStart();
  }
  return normalized.slice(minStart).trimStart();
}

/**
 * 取出大纲里属于第 N 章的段落：从该章标题行开始，到下一个同级或更高级标题、
 * 或另一章的标题行为止（模型生成的大纲把目标、事件、悬念写在标题下面的列表里）。
 * 找不到标题式的章节段落时，退回到逐行匹配含“第N章”的行。
 */
export function outlineForChapter(
  text: string,
  number: number | undefined,
): string {
  if (number === undefined) return text;
  const lines = text.split(/\r?\n/u);
  const isChapterLine = (line: string) =>
    outlineChapterNumber(line) !== undefined;
  const start = lines.findIndex(
    (line) => isChapterLine(line) && outlineChapterNumber(line) === number,
  );
  if (start < 0)
    return lines.filter((line) => chapterNumber(line) === number).join("\n");
  const level = headingLevel(lines[start] ?? "");
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const otherLevel = headingLevel(line);
    const otherChapter = outlineChapterNumber(line);
    if (
      (otherChapter !== undefined && otherChapter !== number) ||
      (otherLevel > 0 && (level === 0 || otherLevel <= level))
    ) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join("\n").trim();
}

async function previousChapter(
  input: {
    store: WordHubStore;
    projectId: string;
    projectPath: string;
  },
  number: number | undefined,
  documentDir = CHAPTER_DIRECTORY,
): Promise<{ path: string; text: string } | undefined> {
  if (number === undefined || number <= 1) return undefined;
  const targetNumber = number - 1;
  const normalizedDir = normalizeChapterPath(documentDir).replace(
    /^\/+|\/+$/gu,
    "",
  );
  const prefix = `${normalizedDir}/`;
  const revision = [...input.store.listAllRevisions(input.projectId)]
    .reverse()
    .find(
      (candidate) =>
        candidate.status === "current" &&
        candidate.artifactId.startsWith(`file:${prefix}`) &&
        chapterNameMatches(candidate.artifactId, targetNumber),
    );
  if (revision)
    return {
      path: revision.artifactId.slice(5),
      text: await readFile(revision.snapshotPath, "utf8"),
    };
  const directory = await safeProjectTarget(input.projectPath, normalizedDir);
  const names = await readdir(directory).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  const name = names
    .filter((candidate) => chapterNameMatches(candidate, targetNumber))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))[0];
  if (!name) return undefined;
  const relativePath =
    normalizedDir === CHAPTER_DIRECTORY
      ? chapterPathForName(name)
      : `${prefix}${name}`;
  const target = await safeProjectTarget(input.projectPath, relativePath);
  return { path: relativePath, text: await readFile(target, "utf8") };
}

const hasLatexChapters = (projectPath: string): Promise<boolean> =>
  listLatexFiles(projectPath).then(
    ({ files }) => files.some(({ path }) => /^chapters\/.+\.tex$/iu.test(path)),
    () => false,
  );

function academicBriefText(
  config: AcademicConfig,
  documentDir: string,
  workspaceSummary?: string,
  templateSummary?: string,
  latex = false,
): string {
  const scenario = academicScenarioById(config.scenario);
  const lines = [
    `当前学术写作场景：${scenario.label}（${scenario.id}）`,
    `场景说明：${scenario.description}`,
    `建议结构参考：${scenario.outlineHint}`,
    latex
      ? `受控文稿目录：${documentDir}/（Markdown 文稿）。本项目使用 LaTeX，正文是 chapters/ 下的 .tex 文件，经 latex.write 或 latex.edit 修改；除这两处外禁止修改项目内文件、代码或外部挂载目录`
      : `受控文稿目录：${documentDir}/（正文仅允许写入此目录，禁止修改项目内代码或外部挂载目录）`,
  ];
  if (config.mounts.length) {
    lines.push(
      `已挂载只读目录：${config.mounts.map((item) => `${item.label}（mount:${item.id} -> ${item.path}）`).join("；")}`,
    );
  }
  if (templateSummary?.trim()) {
    lines.push(templateSummary.trim());
  } else if (config.templatePath) {
    lines.push(`目标 Word 模板：${config.templatePath}`);
  }
  if (workspaceSummary?.trim()) {
    lines.push(workspaceSummary.trim());
  }
  return lines.join("\n");
}

export async function collectProjectContextLayers(input: {
  store: WordHubStore;
  projectId: string;
  projectPath: string;
  prompt: string;
  agent: AgentDefinition;
  projectKind?: ProjectKind;
  documentDir?: string;
  academicConfig?: AcademicConfig;
}): Promise<ContextLayer[]> {
  const isAcademic = input.projectKind === "academic";
  const scopes = new Set(input.agent.memoryScopes.read);
  const layers: ContextLayer[] = [];
  const number = chapterNumber(input.prompt);
  let chapterOutline = "";
  const documentDir =
    input.documentDir ??
    (isAcademic
      ? (input.academicConfig?.manuscriptDir ?? DEFAULT_MANUSCRIPT_DIR)
      : CHAPTER_DIRECTORY);

  if (isAcademic) {
    const config = input.academicConfig ?? defaultAcademicConfig();
    const workspaceSummary = scopes.has("workspace")
      ? await summarizeAcademicWorkspace(input.projectPath, {
          ...config,
          manuscriptDir: documentDir,
        }).catch(() => undefined)
      : undefined;
    const templateSummary = config.templatePath
      ? await inspectDocxTemplate(config.templatePath)
          .then(summarizeDocxTemplate)
          .catch(() => undefined)
      : undefined;
    layers.push({
      ...academicContextLayers.brief,
      sourcePath: ".wordhub/academic.json",
      text: academicBriefText(
        config,
        documentDir,
        workspaceSummary,
        templateSummary,
        await hasLatexChapters(input.projectPath),
      ),
    });
  }

  if (scopes.has("outline") || scopes.has("bible")) {
    const outline = await readBibleFile(input.projectPath, "outline.md");
    chapterOutline = outline ? outlineForChapter(outline.text, number) : "";
    if (chapterOutline.trim())
      layers.push({
        ...(isAcademic ? academicContextLayers.outline : contextLayers.outline),
        id:
          number === undefined
            ? (isAcademic
                ? academicContextLayers.outline
                : contextLayers.outline
              ).id
            : `chapter-${number}`,
        sourcePath: outline
          ? `${outline.path}${number === undefined ? "" : `#${chapterOrdinal(number)}`}`
          : undefined,
        text: chapterOutline,
      });
  }

  if (scopes.has("bible")) {
    const setting = await readBibleFile(input.projectPath, BIBLE_FILES.setting);
    if (setting?.text.trim())
      layers.push({
        ...(isAcademic ? academicContextLayers.setting : contextLayers.setting),
        sourcePath: setting.path,
        text: setting.text,
      });
    if (isAcademic) {
      const terminology = await readBibleFile(
        input.projectPath,
        BIBLE_FILES.terminology,
      );
      if (terminology?.text.trim())
        layers.push({
          ...academicContextLayers.terminology,
          sourcePath: terminology.path,
          text: terminology.text,
        });
    } else {
      const characters = await readBibleFile(
        input.projectPath,
        BIBLE_FILES.characters,
      );
      if (characters?.text.trim())
        layers.push({
          ...contextLayers.characters,
          sourcePath: characters.path,
          text: charactersForChapter(
            characters.text,
            `${chapterOutline}\n${input.prompt}`,
          ),
        });
    }
  }

  const hasDocScope = scopes.has("chapters") || scopes.has("manuscript");
  if (scopes.has("bible") || hasDocScope) {
    const events = input.store.listEvents(input.projectId);
    // 只给“当前章之前”的章节：写第 3 章不该看到第 5 章的事实。
    const before = (chapter: string) => {
      const chapterNo = chapterNumberFromName(
        chapter.split("/").at(-1) ?? chapter,
      );
      return number === undefined || chapterNo === undefined
        ? true
        : chapterNo < number;
    };
    const order = (chapter: string) =>
      chapterNumberFromName(chapter.split("/").at(-1) ?? chapter) ?? 0;
    const summaries = projectSummaries(events)
      .filter((item) => before(item.chapter))
      .sort((a, b) => order(a.chapter) - order(b.chapter));
    if (summaries.length)
      layers.push({
        ...(isAcademic
          ? academicContextLayers.summaries
          : contextLayers.summaries),
        sourcePath: isAcademic ? "文稿摘要" : "章节摘要",
        text: summaries
          .map((item) => `${item.chapter}：${item.text}`)
          .join("\n"),
      });
    const facts = projectFacts(events)
      .filter((fact) => fact.status === "confirmed" && before(fact.chapter))
      .sort((a, b) => order(a.chapter) - order(b.chapter));
    if (facts.length)
      layers.push({
        ...(isAcademic ? academicContextLayers.facts : contextLayers.facts),
        sourcePath: isAcademic ? "已确认记录" : "已确认事实",
        text: facts
          .map(
            (fact) =>
              `- [${fact.chapter}·${FACT_KIND_LABELS[fact.kind]}] ${
                fact.kind === "relation"
                  ? `${fact.subject} →${fact.relation}→ ${fact.object}`
                  : fact.subject
              }：${fact.statement}（原文：“${fact.quote}”）`,
          )
          .join("\n"),
      });
  }

  if (hasDocScope) {
    const previous = await previousChapter(input, number, documentDir);
    if (previous?.text.trim())
      layers.push({
        ...(isAcademic
          ? academicContextLayers.previousSection
          : contextLayers.previousChapter),
        id: `previous-chapter-${number! - 1}`,
        sourcePath: previous.path,
        text: previousChapterTail(previous.text),
      });
  }

  if (scopes.has("bible")) {
    const style = await readBibleFile(input.projectPath, BIBLE_FILES.style);
    if (style?.text.trim())
      layers.push({
        ...(isAcademic ? academicContextLayers.style : contextLayers.style),
        sourcePath: style.path,
        text: style.text,
      });
    if (!isAcademic) {
      // 文风示范（作者从参考库里挑的片段）：只给会写正文的 Agent 和纲领
      const writes =
        input.agent.name === rolePack.coordinator ||
        input.agent.tools.some(
          (tool) => tool === "doc.write" || tool === "doc.propose",
        );
      if (writes) {
        const samples = await readBibleFile(
          input.projectPath,
          STYLE_SAMPLES_NAME,
        );
        if (samples?.text.trim() && parseStyleSamples(samples.text).length)
          layers.push({
            ...contextLayers.styleSamples,
            sourcePath: samples.path,
            text: samples.text,
          });
      }
    }
  }
  return layers;
}

/** 附件截断时留给项目资料与会话历史的空间。 */
const ATTACHMENT_RESERVED_TOKENS = 1500;

/** 摘要层：没有摘要或设置关闭时不带入；已成为项目决定的条目不再重复。 */
async function sessionSummaryLayer(
  events: readonly Event[],
  input: { sessionId: string; projectPath: string },
  decisions: readonly ProjectDecision[],
  tokenBudget: number,
): Promise<{ item: ContextManifestItem; throughSeq?: number } | undefined> {
  const { content } = readSummary(events, input.sessionId);
  if (!content) return undefined;
  const enabled = await loadProjectPrefs(input.projectPath).then(
    (prefs) => prefs.autoSessionSummary,
    () => false,
  );
  if (!enabled) return undefined;
  const summary = composeSummary(
    {
      ...content,
      entries: withoutDecided(content.entries, decisions),
    },
    tokenBudget,
  );
  return {
    item: {
      id: "session-summary",
      kind: "memory",
      text: summary.text,
      tokenBudget,
      estimatedTokens: summary.estimatedTokens,
      coveredTurns: content.coveredTurns,
      entries: summary.entries,
      omittedEntries: summary.omittedEntries,
      ...(summary.truncated ? { truncated: true } : {}),
    },
    // 一条也没放下时，覆盖到的轮次仍按省略说明。
    ...(summary.text || !summary.truncated
      ? { throughSeq: content.throughSeq }
      : {}),
  };
}

export async function projectContext(input: {
  store: WordHubStore;
  projectId: string;
  sessionId: string;
  projectPath: string;
  runId: string;
  workflowId?: string;
  prompt: string;
  agent: AgentDefinition;
  projectKind?: ProjectKind;
  documentDir?: string;
  academicConfig?: AcademicConfig;
  attachments?: readonly ChatAttachment[];
  supportsImages?: boolean;
  /** 实际使用的模型的窗口；不传时按固定预算。 */
  window?: ModelWindow;
  /** 调用方已算好的总预算，优先于 window。 */
  maxTokens?: number;
}) {
  const maxTokens =
    input.maxTokens ??
    (input.window
      ? contextLimits(input.window).initialTokens
      : DEFAULT_CONTEXT_MAX_TOKENS);
  const scale = maxTokens / DEFAULT_CONTEXT_MAX_TOKENS;
  const scaled = (tokens: number) => Math.round(tokens * scale);
  const layers = (await collectProjectContextLayers(input)).map((layer) =>
    layer.tokenBudget === undefined
      ? layer
      : { ...layer, tokenBudget: scaled(layer.tokenBudget) },
  );
  const injection = await prepareUserAttachmentInjection(
    input.projectPath,
    input.attachments,
    {
      supportsImages: input.supportsImages,
      maxBlockTokens:
        maxTokens -
        estimateTokens(input.prompt) -
        scaled(ATTACHMENT_RESERVED_TOKENS),
    },
  );
  const budget = reserveContextBudget(input.prompt, {
    attachmentText: injection.block,
    maxTokens,
  });
  const promptTokens = budget.promptTokens;
  const attachmentTokens = budget.attachmentTokens;
  const events = input.store.listEvents(input.projectId, input.sessionId);
  const decisions = readDecisions(input.store, input.projectId);
  // 定稿与约定比资料更不能丢，先于项目资料占用预算；本轮指令与附件已在上面扣除。
  const decided = projectDecisionsItem(
    decisions,
    Math.min(scaled(PROJECT_DECISIONS_TOKEN_BUDGET), budget.remainingTokens),
  );
  const afterDecisions =
    budget.remainingTokens - (decided?.estimatedTokens ?? 0);
  const summary = await sessionSummaryLayer(
    events,
    input,
    decisions,
    Math.min(scaled(SESSION_SUMMARY_TOKEN_BUDGET), afterDecisions),
  );
  const available = afterDecisions - (summary?.item.estimatedTokens ?? 0);
  const unshared = fitContextLayers(layers, available);
  // 资料用不完的空间都可给历史；资料占满时也为历史保底，避免最近一轮被挤掉。
  const historyBudget = Math.min(
    scaled(SESSION_HISTORY_LATEST_TOKEN_BUDGET),
    Math.max(
      unshared.remainingTokens,
      Math.min(scaled(SESSION_HISTORY_TOKEN_BUDGET), Math.floor(available / 3)),
    ),
  );
  const history = selectSessionHistory(events, {
    sessionId: input.sessionId,
    currentRunId: input.runId,
    currentWorkflowId: input.workflowId,
    maxTurns: SESSION_HISTORY_MAX_TURNS,
    tokenBudget: historyBudget,
    scale,
    coveredThroughSeq: summary?.throughSeq,
  });
  const fitted = history.estimatedTokens
    ? fitContextLayers(layers, available - history.estimatedTokens)
    : unshared;
  const historyItem: ContextManifestItem | undefined =
    history.includedTurns > 0 || history.omittedTurns > 0
      ? {
          id: "session-history",
          kind: "recent",
          text: history.text,
          tokenBudget: historyBudget,
          estimatedTokens: history.estimatedTokens,
          includedTurns: history.includedTurns,
          omittedTurns: history.omittedTurns,
          ...(history.excerptedTurns > 0
            ? { excerptedTurns: history.excerptedTurns }
            : {}),
          ...(history.omittedTurns > 0 || history.excerptedTurns > 0
            ? { truncated: true }
            : {}),
        }
      : undefined;
  const manifest = [
    ...(decided ? [decided] : []),
    ...fitted.manifest,
    ...(summary ? [summary.item] : []),
    ...(historyItem ? [historyItem] : []),
  ];
  const messages = buildContextMessages(manifest, input.prompt);

  if (injection.block) {
    const lastIndex = messages.length - 1;
    const last = messages[lastIndex];
    if (last?.role === "user") {
      const baseText =
        typeof last.content === "string"
          ? last.content
          : last.content
              .filter((part): part is TextContent => part.type === "text")
              .map((part) => part.text)
              .join("");
      const promptText = baseText
        ? `${baseText}\n\n${injection.block}`
        : injection.block;
      const content: string | (TextContent | ImageContent)[] = injection.images
        .length
        ? [{ type: "text", text: promptText }, ...injection.images]
        : promptText;
      messages[lastIndex] = { ...last, content };
    }
    manifest.push({
      id: "user-attachments",
      kind: "custom",
      sourcePath: injection.names.join("、"),
      text: injection.block,
      estimatedTokens: attachmentTokens,
      ...(injection.truncated ? { truncated: true } : {}),
    });
  }

  return {
    messages,
    manifest,
    estimatedTokens:
      manifest.reduce((sum, item) => sum + item.estimatedTokens, 0) +
      promptTokens,
  };
}
