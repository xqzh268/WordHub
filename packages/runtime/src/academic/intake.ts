import type { Api, Model, Models } from "@earendil-works/pi-ai";
import { academicScenarioById, type AcademicScenario } from "@wordhub/academic";
import type { Event } from "@wordhub/contracts";
import { ControlledFileWriter, WordHubStore } from "@wordhub/store";
import { attachmentEventPayload } from "../attachments.js";
import {
  budgetForRun,
  budgetedStream,
  configureRunBudget,
} from "../budget/hard-limit.js";
import { MODEL_MAX_RETRIES } from "../models/retry.js";
import type { DraftUsage } from "../novel/draft.js";
import type { ProjectService } from "../projects/service.js";
import type { AppendRunEvent, RunRequest } from "../runs/run-types.js";
import type { ModelConfig, ReasoningLevel } from "../types.js";
import { loadAcademicConfig } from "./config.js";
import { inspectDocxTemplate, summarizeDocxTemplate } from "./docx-template.js";
import { summarizeAcademicWorkspace } from "./workspace.js";

export const ACADEMIC_INTAKE_PREFIX = "acad_intake_";

export const ACADEMIC_INTAKE_KEYS = [
  "topic",
  "problem",
  "contribution",
  "evidenceSources",
  "structureScope",
  "terminologyNotes",
  "styleNorms",
  "boundaries",
] as const;

export type AcademicIntakeKey = (typeof ACADEMIC_INTAKE_KEYS)[number];
export type AcademicIntakeAnswer = Partial<Record<AcademicIntakeKey, string>>;

export type AcademicIntakeQuestion = {
  key: AcademicIntakeKey | "confirm";
  level: 1 | 2;
  prompt: string;
  required: boolean;
  options: string[];
};

export const ACADEMIC_DRAFT_FILES = [
  { file: "outline.md", title: "大纲" },
  { file: "setting.md", title: "研究设定" },
  { file: "terminology.md", title: "术语与符号表" },
  { file: "style.md", title: "写作规范" },
  { file: "evidence-ledger.md", title: "论断与证据台账" },
] as const;

export type AcademicIntakeContext = {
  scenario: AcademicScenario;
  manuscriptDir: string;
  templatePath?: string;
  templateSummary?: string;
  templateSections: Array<{ level: number; title: string }>;
  workspaceSummary?: string;
};

export type AcademicIntakeState = {
  intakeId: string;
  runId: string;
  scenario: AcademicScenario;
  sourcePrompt: string;
  answers: AcademicIntakeAnswer;
  confirmed: boolean;
  context?: AcademicIntakeContext;
  draft?: { documents: Record<string, string>; source: "model" | "template" };
};

export function isAcademicIntakeId(intakeId: string): boolean {
  return intakeId.startsWith(ACADEMIC_INTAKE_PREFIX);
}

/** 识别学术规划/开题/立项/建大纲类用户首句，不拦截章节撰写、评审或定稿请求。 */
export function isAcademicIntakePrompt(prompt: string): boolean {
  const trimmed = prompt.trim();
  if (!trimmed) return false;
  return (
    /规划|开题|立项|选题|梳理.{0,8}(?:大纲|提纲|架构|框架)|制定.{0,8}(?:大纲|提纲|写作计划|框架)|建立.{0,8}(?:大纲|术语|设定)/u.test(
      trimmed,
    ) ||
    /^(?:please\s+)?(?:plan|outline)\b.{0,60}?\b(?:thesis|dissertation|paper|proposal|patent)\b/iu.test(
      trimmed,
    )
  );
}

const SCENARIO_L1_PROMPTS: Record<
  AcademicScenario,
  Record<"topic" | "problem" | "contribution", string>
> = {
  thesis: {
    topic: "请写明学位论文的题目或核心研究主题。",
    problem:
      "这篇学位论文拟解决的核心科学或工程问题是什么？现有工作有哪些不足？",
    contribution:
      "论文的核心研究方法、系统设计或创新点是什么？（建议列出 2–3 条）",
  },
  paper: {
    topic: "请写明期刊/会议论文的题目或研究主题。",
    problem: "本文针对的具体研究空白（Research Gap）或技术难题是什么？",
    contribution: "本文最核心的算法/发现、对比基线与关键贡献是什么？",
  },
  patent: {
    topic: "请写明拟申请发明专利的发明名称或核心技术主题。",
    problem: "现有技术存在哪些缺陷，本发明旨在解决什么具体技术问题？",
    contribution: "本发明的技术方案关键步骤/模块组成与预期有益效果是什么？",
  },
  grant: {
    topic: "请写明基金/项目申请书的申报题目或研究主题。",
    problem: "拟凝练的关键科学问题（或关键技术瓶颈）与立项依据是什么？",
    contribution: "拟开展的主要研究内容、技术路线与前期研究基础分别有哪些？",
  },
};

export function academicQuestionFor(
  key: AcademicIntakeKey | "confirm",
  scenario: AcademicScenario = "thesis",
): AcademicIntakeQuestion {
  if (key === "confirm") {
    return {
      key,
      level: 2,
      prompt:
        "学术大纲、研究设定、术语与符号表和写作规范草稿已生成，请先查看上方草稿。确认后才会写入项目设定集（.wordhub/bible/）；也可以重新生成或修改回答。",
      required: true,
      options: ["确认并写入", "重新生成", "继续修改"],
    };
  }
  const l1 = SCENARIO_L1_PROMPTS[scenario];
  switch (key) {
    case "topic":
    case "problem":
    case "contribution":
      return { key, level: 1, prompt: l1[key], required: true, options: [] };
    case "evidenceSources":
      return {
        key,
        level: 2,
        prompt:
          "当前已有哪几类可引用材料？（如代码仓路径、实验数据目录、参考文献；可跳过，系统也会自动扫描已挂载目录）",
        required: false,
        options: ["跳过"],
      };
    case "structureScope":
      return {
        key,
        level: 2,
        prompt:
          "希望采用怎样的章节体例或篇幅要求？（可跳过；若已绑定 Word 模板，将优先对齐模板骨架）",
        required: false,
        options: ["跳过"],
      };
    case "terminologyNotes":
      return {
        key,
        level: 2,
        prompt:
          "有哪些必须统一的专有名词、英文缩写、数学符号或专利权利要求核心特征词？（可跳过）",
        required: false,
        options: ["跳过"],
      };
    case "styleNorms":
      return {
        key,
        level: 2,
        prompt:
          "是否有特定格式与语体规范要求？（例如高校学位论文盲审规范、GB/T 7714 引用或专利审查语体；可跳过）",
        required: false,
        options: ["跳过"],
      };
    case "boundaries":
      return {
        key,
        level: 2,
        prompt:
          "有哪些尚未完成实验或尚待补充数据的边界条件需要强制标注占位标记？（可跳过）",
        required: false,
        options: ["跳过"],
      };
  }
}

export function extractAcademicInitialAnswers(
  prompt: string,
): AcademicIntakeAnswer {
  const text = prompt.trim();
  const explicitMatch =
    /(?:题目|主题|课题|名称|研究内容)\s*(?:是|为|：|:)\s*([^\n，。；;]{3,120})/u.exec(
      text,
    );
  if (explicitMatch?.[1]?.trim()) {
    return { topic: explicitMatch[1].trim() };
  }
  const quoted = /[《“"]([^》”"\n]{4,120})[》”"]/u.exec(text);
  if (quoted?.[1]?.trim()) {
    return { topic: quoted[1].trim() };
  }
  return {};
}

export function nextAcademicIntakeKey(
  state: Pick<AcademicIntakeState, "answers" | "confirmed">,
  scenario: AcademicScenario = "thesis",
): AcademicIntakeKey | "confirm" | undefined {
  if (state.confirmed) return undefined;
  for (const key of ACADEMIC_INTAKE_KEYS) {
    const q = academicQuestionFor(key, scenario);
    if (q.required && !state.answers[key]?.trim()) return key;
  }
  for (const key of ACADEMIC_INTAKE_KEYS) {
    const q = academicQuestionFor(key, scenario);
    if (!q.required && state.answers[key] === undefined) return key;
  }
  return "confirm";
}

export function applyAcademicIntakeAnswer(
  state: AcademicIntakeState,
  key: AcademicIntakeKey,
  value: string,
): AcademicIntakeState {
  const q = academicQuestionFor(key, state.scenario);
  const cleaned = value.trim();
  if (q.required && !cleaned) throw new Error("必答问题不能留空");
  const answers: AcademicIntakeAnswer = { ...state.answers, [key]: cleaned };
  const idx = ACADEMIC_INTAKE_KEYS.indexOf(key);
  for (const later of ACADEMIC_INTAKE_KEYS.slice(idx + 1)) {
    delete answers[later];
  }
  return { ...state, answers };
}

export function replayAcademicIntake(
  events: readonly Event[],
  intakeId: string,
): AcademicIntakeState | undefined {
  let state: AcademicIntakeState | undefined;
  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    const payload =
      event.payload && typeof event.payload === "object"
        ? (event.payload as Record<string, unknown>)
        : {};
    if (payload.intakeId !== intakeId) continue;

    if (event.type === "intake.started") {
      const scenario =
        payload.scenario === "thesis" ||
        payload.scenario === "paper" ||
        payload.scenario === "patent" ||
        payload.scenario === "grant"
          ? payload.scenario
          : "thesis";
      state = {
        intakeId,
        runId: event.runId,
        scenario,
        sourcePrompt:
          typeof payload.sourcePrompt === "string" ? payload.sourcePrompt : "",
        answers: {},
        confirmed: false,
      };
    } else if (state && event.type === "intake.answer") {
      const key = payload.key;
      if (
        typeof key === "string" &&
        key !== "confirm" &&
        (ACADEMIC_INTAKE_KEYS as readonly string[]).includes(key)
      ) {
        state = {
          ...applyAcademicIntakeAnswer(
            state,
            key as AcademicIntakeKey,
            typeof payload.value === "string" ? payload.value : "",
          ),
          draft: undefined,
        };
      }
    } else if (state && event.type === "intake.draft.ready") {
      const documents = payload.documents;
      const context = payload.context;
      if (documents && typeof documents === "object") {
        state = {
          ...state,
          ...(context && typeof context === "object"
            ? { context: context as AcademicIntakeContext }
            : {}),
          draft: {
            documents: Object.fromEntries(
              Object.entries(documents as Record<string, unknown>).filter(
                (entry): entry is [string, string] =>
                  typeof entry[1] === "string",
              ),
            ),
            source: payload.source === "model" ? "model" : "template",
          },
        };
      }
    } else if (state && event.type === "intake.reset") {
      const fromKey = payload.fromKey;
      const idx =
        typeof fromKey === "string"
          ? ACADEMIC_INTAKE_KEYS.indexOf(fromKey as AcademicIntakeKey)
          : -1;
      if (idx >= 0) {
        const answers = { ...state.answers };
        for (const key of ACADEMIC_INTAKE_KEYS.slice(idx)) delete answers[key];
        state = { ...state, answers, draft: undefined };
      }
    } else if (state && event.type === "intake.confirmed") {
      state = { ...state, confirmed: true };
    }
  }
  return state;
}

const DRAFT_SYSTEM_PROMPT = `你是文枢的学术「纲领」Agent，负责根据作者的研究立项回答、代码仓扫描结果与已绑定 Word 模板骨架，整理一套可直接指导后续科研写作的设定文档。

严格输出五份 Markdown 文档，必须使用以下分隔行且分隔行单独成行，不要输出其他闲聊前言或总结：

=====FILE: outline.md=====
（大纲）
=====FILE: setting.md=====
（研究设定）
=====FILE: terminology.md=====
（术语与符号表）
=====FILE: style.md=====
（写作规范）
=====FILE: evidence-ledger.md=====
（论断与证据台账）

各文档要求：
1. outline.md「大纲」：题目与场景定位；研究主线与章节结构（若提供了 Word 模板章节骨架，章级标题优先与模板骨架保持一致）；每章/节需写清写作目标、核心论点、所需代码/实验/文献证据来源（使用真实路径如 src/... 或 mount:<id>/...，缺少时写明 [待补数据]）。
2. setting.md「研究设定」：研究背景与核心问题；方法架构、技术方案/算法原理与关键模块（结合代码仓中真实存在的文件与结构，禁止编造未看到的文件）；实验评估方案、基线对比与未补全数据边界。
3. terminology.md「术语与符号表」：核心中文术语与英文全称/缩写对照；数学符号定义与单位；若为发明专利需写明权利要求与说明书统一技术特征词。
4. style.md「写作规范」：对应学术场景（学位论文/期刊论文/专利/基金）的语体要求、引用与标注规范、待补数据占位标记约定（如 [待补数据：...]、[待补引用：...]），以及导出模板契合要点。
5. evidence-ledger.md「论断与证据台账」：先建立表格字段：论断编号、拟写论断、证据类型、来源根目录与相对路径、行号/记录号、仓库提交或数据版本、运行环境、命令与输入、结果及单位、状态、计划放入的章节/图表。只能填入扫描中确实读取到的内容，其他字段写「待采集」，严禁臆造实验结果。

原则：
- 作者未填项可做合理建议并在条目末尾标注「（建议）」，不得编造实验数值或不存在的代码功能。
- 使用简体中文，条理清晰，每份控制在 1500 字以内。`;

const ACADEMIC_ANSWER_LABELS: Record<AcademicIntakeKey, string> = {
  topic: "题目 / 研究主题",
  problem: "核心研究 / 技术 / 科学问题",
  contribution: "核心方法 / 创新点 / 技术方案",
  evidenceSources: "已有代码、实验与文献依据",
  structureScope: "期望章节结构与体量",
  terminologyNotes: "核心术语、缩写与符号要求",
  styleNorms: "格式与语体规范",
  boundaries: "待补数据与研究边界约束",
};

export function buildAcademicDraftUserPrompt(input: {
  scenario: AcademicScenario;
  answers: AcademicIntakeAnswer;
  context?: AcademicIntakeContext;
}): string {
  const scenarioInfo = academicScenarioById(input.scenario);
  const answerLines = ACADEMIC_INTAKE_KEYS.map((key) => {
    const val = input.answers[key]?.trim();
    return `- ${ACADEMIC_ANSWER_LABELS[key]}：${val && val !== "跳过" ? val : "（作者未填写，可按场景合理建议）"}`;
  });

  const sections = [
    `当前学术写作场景：${scenarioInfo.label}（${scenarioInfo.id}）`,
    `场景说明：${scenarioInfo.description}`,
    `常规结构参考：${scenarioInfo.outlineHint}`,
    "",
    "作者分层问答回答：",
    ...answerLines,
  ];

  if (input.context?.workspaceSummary?.trim()) {
    sections.push(
      "",
      "已扫描的工作区与挂载目录：",
      input.context.workspaceSummary.trim(),
    );
  }
  if (input.context?.templateSummary?.trim()) {
    sections.push(
      "",
      "已绑定的 Word 模板剖析：",
      input.context.templateSummary.trim(),
    );
  }
  sections.push("", "请按规定格式输出五份设定文档。");
  return sections.join("\n");
}

const FILE_LINE = /^=====FILE:\s*([A-Za-z0-9_.-]+)\s*=====\s*$/gmu;

export function parseAcademicDraft(text: string): Record<string, string> {
  const marks = [...text.matchAll(FILE_LINE)];
  const documents: Record<string, string> = {};
  marks.forEach((mark, index) => {
    const name = mark[1];
    if (!name) return;
    const start = (mark.index ?? 0) + mark[0].length;
    const end = marks[index + 1]?.index ?? text.length;
    documents[name] = text.slice(start, end).trim();
  });
  const missing = ACADEMIC_DRAFT_FILES.filter(
    ({ file }) =>
      file !== "evidence-ledger.md" && (documents[file]?.length ?? 0) < 40,
  ).map(({ file }) => file);
  if (missing.length) {
    throw new Error(`学术纲领输出缺少或过短的文档：${missing.join("、")}`);
  }
  const parsed = Object.fromEntries(
    ACADEMIC_DRAFT_FILES.map(({ file }) => [file, documents[file] as string]),
  );
  if ((parsed["evidence-ledger.md"]?.length ?? 0) < 40) {
    parsed["evidence-ledger.md"] = [
      "# 论断与证据台账",
      "",
      "| 编号 | 拟写论断 | 证据类型 | 来源路径与行号 | 版本 | 环境/命令/输入 | 结果及单位 | 状态 | 论文位置 |",
      "|---|---|---|---|---|---|---|---|---|",
      "| C-001 | 待研究者确认 | 待采集 | 待采集 | 待采集 | 待采集 | 待采集 | 待验证 | 待分配 |",
      "",
      "不得把源码描述当作实测结果。",
    ].join("\n");
  }
  return parsed;
}

export async function generateAcademicDraft(options: {
  models: Models;
  stream?: Models["streamSimple"];
  model: Model<Api>;
  reasoning: ReasoningLevel;
  scenario: AcademicScenario;
  answers: AcademicIntakeAnswer;
  context?: AcademicIntakeContext;
  signal?: AbortSignal;
  retries?: number;
}): Promise<{ documents: Record<string, string>; usage: DraftUsage }> {
  const usage: DraftUsage = { input: 0, output: 0, total: 0 };
  let lastError = new Error("学术纲领草稿生成失败");
  const stream =
    options.stream ?? options.models.streamSimple.bind(options.models);

  for (let attempt = 0; attempt <= (options.retries ?? 1); attempt += 1) {
    const reply = await stream(
      options.model,
      {
        systemPrompt: DRAFT_SYSTEM_PROMPT,
        messages: [
          {
            role: "user",
            content: buildAcademicDraftUserPrompt({
              scenario: options.scenario,
              answers: options.answers,
              context: options.context,
            }),
            timestamp: Date.now(),
          },
        ],
      },
      {
        reasoning: options.reasoning === "off" ? undefined : options.reasoning,
        signal: options.signal,
        maxRetries: MODEL_MAX_RETRIES,
      },
    ).result();

    usage.input += reply.usage.input;
    usage.output += reply.usage.output;
    usage.total += reply.usage.totalTokens;
    if (reply.usage.cost?.total !== undefined) {
      usage.cost = (usage.cost ?? 0) + reply.usage.cost.total;
    }
    if (reply.stopReason === "error" || reply.stopReason === "aborted") {
      throw new Error(reply.errorMessage || "模型请求失败");
    }
    const text = reply.content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("");
    try {
      return { documents: parseAcademicDraft(text), usage };
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
    }
  }
  throw lastError;
}

/** 根据问答、代码仓扫描与 Word 模板骨架拼装稳定的本地回退草稿。 */
export function academicTemplateDocuments(
  state: Pick<AcademicIntakeState, "scenario" | "answers" | "context">,
): Record<string, string> {
  const scenarioInfo = academicScenarioById(state.scenario);
  const val = (key: AcademicIntakeKey) => {
    const raw = state.answers[key]?.trim();
    return raw && raw !== "跳过" ? raw : "（待补充）";
  };
  const topSections = (state.context?.templateSections ?? []).filter(
    (item) => item.level === 1,
  );
  const skeletonBlock = topSections.length
    ? topSections.map((sec, idx) => `${idx + 1}. ${sec.title}`).join("\n")
    : `按「${scenarioInfo.label}」推荐结构组织：${scenarioInfo.outlineHint}`;

  return {
    "outline.md": [
      `# ${val("topic")} — 学术写作大纲`,
      "",
      `> 写作场景：${scenarioInfo.label}（${scenarioInfo.id}）`,
      ...(state.context?.templatePath
        ? [
            `> 绑定 Word 模板：${state.context.templateSummary ?? state.context.templatePath}`,
          ]
        : []),
      "",
      "## 核心结构骨架",
      skeletonBlock,
      "",
      "## 期望体例与范围",
      val("structureScope"),
      "",
      "## 证据与资料来源规划",
      val("evidenceSources"),
      ...(state.context?.workspaceSummary
        ? ["", "### 自动扫描工作区概览", state.context.workspaceSummary]
        : []),
    ].join("\n"),
    "setting.md": [
      `# ${val("topic")} — 研究设定与技术架构`,
      "",
      "## 核心问题",
      val("problem"),
      "",
      "## 核心方法 / 技术方案 / 研究内容",
      val("contribution"),
      "",
      "## 研究边界与待补数据说明",
      val("boundaries"),
    ].join("\n"),
    "terminology.md": [
      "# 术语、缩写与数学符号规范",
      "",
      "## 作者指定规范",
      val("terminologyNotes"),
      "",
      "## 一致性约定",
      "- 正文、图表标题与参考文献中的关键专业术语、英文缩写和数学符号须与本表保持严格一致。",
    ].join("\n"),
    "style.md": [
      `# ${scenarioInfo.label}写作规范`,
      "",
      "## 格式与语体要求",
      val("styleNorms"),
      "",
      "## 实证与引用约束",
      "- 严禁编造实验指标、代码逻辑或参考文献；缺少实测数据时标注 `[待补数据：...]` 或 `[待补引用：...]`。",
      "- 所有文稿写入严格限制在受控文稿目录内，绝不修改代码仓源码或外部只读挂载目录。",
    ].join("\n"),
    "evidence-ledger.md": [
      "# 论断与证据台账",
      "",
      "| 编号 | 拟写论断 | 证据类型 | 来源根目录与相对路径 | 行号/记录号 | 仓库提交或数据版本 | 环境、命令与输入 | 结果及单位 | 状态 | 论文位置 |",
      "|---|---|---|---|---|---|---|---|---|---|",
      "| C-001 | （待纲领 Agent 根据作者确认的研究问题提出） | 待采集 | 待采集 | 待采集 | 待采集 | 待采集 | 待采集 | 待验证 | 待分配 |",
      "",
      "已有材料：",
      val("evidenceSources"),
      "",
      "规则：源码能证明已实现的功能，不能单独证明性能或实验效果。实验结果须保留版本、环境、命令、输入与原始结果。缺少来源或条件时保持待验证状态。",
    ].join("\n"),
  };
}

export function buildAcademicBibleArtifacts(
  state: AcademicIntakeState,
): Record<string, string> {
  const documents = state.draft?.documents ?? academicTemplateDocuments(state);
  return {
    ...Object.fromEntries(
      ACADEMIC_DRAFT_FILES.map(({ file }) => [
        `.wordhub/bible/${file}`,
        documents[file] ?? academicTemplateDocuments(state)[file] ?? "",
      ]),
    ),
    ".wordhub/bible/writing-plan.json": JSON.stringify(
      {
        schemaVersion: 1,
        kind: "academic",
        scenario: state.scenario,
        manuscriptDir: state.context?.manuscriptDir,
        templatePath: state.context?.templatePath,
        templateSections: state.context?.templateSections ?? [],
        sourcePrompt: state.sourcePrompt,
        answers: state.answers,
      },
      null,
      2,
    ),
  };
}

export async function loadAcademicIntakeContext(
  projectPath: string,
): Promise<AcademicIntakeContext> {
  const config = await loadAcademicConfig(projectPath);
  const workspaceSummary = await summarizeAcademicWorkspace(
    projectPath,
    config,
  ).catch(() => undefined);

  let templateSummary: string | undefined;
  let templateSections: Array<{ level: number; title: string }> = [];
  if (config.templatePath) {
    const inspected = await inspectDocxTemplate(config.templatePath).catch(
      () => undefined,
    );
    if (inspected) {
      templateSummary = summarizeDocxTemplate(inspected);
      templateSections = inspected.sections.map((sec) => ({
        level: sec.level,
        title: sec.title,
      }));
    }
  }

  return {
    scenario: config.scenario,
    manuscriptDir: config.manuscriptDir,
    ...(config.templatePath ? { templatePath: config.templatePath } : {}),
    ...(templateSummary ? { templateSummary } : {}),
    templateSections,
    ...(workspaceSummary ? { workspaceSummary } : {}),
  };
}

export type AcademicDraftModel = {
  config: ModelConfig;
  models: Models;
  model: Model<Api>;
  reasoning: ReasoningLevel;
};

function requestFor(
  state: AcademicIntakeState,
  projectId: string,
  projectPath: string,
  sessionId: string,
): RunRequest {
  return {
    type: "run",
    runId: state.runId,
    prompt: state.sourcePrompt,
    projectId,
    projectPath,
    sessionId,
    agentId: "planner",
  };
}

function appendIntake(
  append: AppendRunEvent,
  store: WordHubStore,
  request: RunRequest,
  type: string,
  payload: Record<string, unknown>,
  idempotencyKey?: string,
) {
  return append(
    store,
    request,
    type,
    { type: "system", id: "planner-intake" },
    payload,
    idempotencyKey,
  );
}

/** 学术分层纲领服务：联动场景、代码仓扫描与 Word 模板骨架生成设定文档。 */
export function createAcademicIntakeService(deps: {
  projects: ProjectService;
  append: AppendRunEvent;
  resolveDraftModel?: (
    projectPath: string,
    mode?: "live" | "mock",
  ) => Promise<AcademicDraftModel>;
}) {
  const drafting = new Set<string>();
  const pending = new Set<Promise<void>>();

  const appendQuestion = (
    store: WordHubStore,
    request: RunRequest,
    intakeId: string,
    key: AcademicIntakeKey | "confirm",
    scenario: AcademicScenario,
  ) => {
    const question = academicQuestionFor(key, scenario);
    deps.append(
      store,
      request,
      "intake.question",
      { type: "system", id: "planner-intake" },
      {
        intakeId,
        questionId: `${intakeId}:${key}`,
        ...question,
      },
    );
  };

  async function start(request: RunRequest): Promise<void> {
    const linked = await deps.projects.ensure(request);
    Object.assign(request, {
      projectId: linked.projectId,
      projectPath: linked.projectPath,
      sessionId: linked.sessionId,
    });
    const store = linked.store;
    const config = await loadAcademicConfig(linked.projectPath);
    const intakeId = `${ACADEMIC_INTAKE_PREFIX}${request.runId}`;
    const state: AcademicIntakeState = {
      intakeId,
      runId: request.runId,
      scenario: config.scenario,
      sourcePrompt: request.rawPrompt ?? request.prompt,
      answers: {},
      confirmed: false,
    };

    await configureRunBudget(store, request);
    store.startRun({
      projectId: linked.projectId,
      sessionId: linked.sessionId,
      runId: request.runId,
      prompt: request.prompt,
    });
    appendIntake(
      deps.append,
      store,
      request,
      "chat.user_message",
      {
        text: state.sourcePrompt,
        ...attachmentEventPayload(request.attachments),
      },
      `prompt:${request.runId}`,
    );
    appendIntake(deps.append, store, request, "run.started", {
      agentId: "planner",
      mode: request.mode ?? "live",
    });
    appendIntake(deps.append, store, request, "intake.started", {
      intakeId,
      sourcePrompt: state.sourcePrompt,
      phase: "L1",
      kind: "academic",
      scenario: config.scenario,
    });

    const extracted = extractAcademicInitialAnswers(state.sourcePrompt);
    for (const key of ACADEMIC_INTAKE_KEYS) {
      if (extracted[key] === undefined) continue;
      appendQuestion(store, request, intakeId, key, config.scenario);
      appendIntake(deps.append, store, request, "intake.answer", {
        intakeId,
        questionId: `${intakeId}:${key}`,
        key,
        value: extracted[key],
      });
    }

    const next = nextAcademicIntakeKey(
      { answers: extracted, confirmed: false },
      config.scenario,
    );
    if (!next) throw new Error("学术纲领问答没有下一个问题");
    appendQuestion(store, request, intakeId, next, config.scenario);
    store.finishRun(request.runId, "succeeded");
    appendIntake(deps.append, store, request, "run.finished", {
      agentId: "planner",
      text: "已启动学术分层纲领问答，请依次确认或补充研究要素。",
    });
  }

  async function locate(request: {
    projectId: string;
    sessionId: string;
    intakeId: string;
  }) {
    const store = await deps.projects.store(request.projectId);
    const project = store.getProject(request.projectId);
    if (!project) throw new Error("项目不存在");
    const events = store.listEvents(request.projectId, request.sessionId);
    const state = replayAcademicIntake(events, request.intakeId);
    if (!state) throw new Error("学术纲领问答不存在");
    return {
      store,
      project,
      events,
      state,
      request: requestFor(
        state,
        request.projectId,
        project.folderPath,
        request.sessionId,
      ),
    };
  }

  async function draft(
    located: Awaited<ReturnType<typeof locate>>,
    answers: AcademicIntakeAnswer,
    context: { mode?: "live" | "mock" },
  ): Promise<void> {
    const intakeId = located.state.intakeId;
    const emit = (type: string, payload: Record<string, unknown>) =>
      appendIntake(deps.append, located.store, located.request, type, {
        intakeId,
        ...payload,
      });

    drafting.add(intakeId);
    let scenario = located.state.scenario;
    try {
      emit("intake.draft.started", {});
      const intakeContext = await loadAcademicIntakeContext(
        located.project.folderPath,
      );
      scenario = intakeContext.scenario;

      let documents: Record<string, string>;
      let source: "model" | "template" = "model";
      let usage: DraftUsage | undefined;
      let model: string | undefined;
      let error: string | undefined;

      try {
        if (!deps.resolveDraftModel) throw new Error("未配置草稿模型");
        const resolved = await deps.resolveDraftModel(
          located.project.folderPath,
          context.mode,
        );
        const budget = budgetForRun(located.store, located.request);
        const out = await generateAcademicDraft({
          models: resolved.models,
          stream: budget
            ? budgetedStream(
                resolved.models,
                resolved.config,
                budget,
                context.mode,
              )
            : undefined,
          model: resolved.model,
          reasoning: resolved.reasoning,
          scenario,
          answers,
          context: intakeContext,
          retries: context.mode === "mock" ? 0 : 1,
          signal: AbortSignal.timeout(300_000),
        });
        documents = out.documents;
        usage = out.usage;
        model = resolved.model.id;
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause);
        source = "template";
        documents = academicTemplateDocuments({
          scenario,
          answers,
          context: intakeContext,
        });
        emit("intake.draft.failed", { error });
      }

      emit("intake.draft.ready", {
        documents,
        source,
        model,
        usage,
        error,
        context: intakeContext,
      });
    } finally {
      drafting.delete(intakeId);
    }

    appendQuestion(
      located.store,
      located.request,
      intakeId,
      "confirm",
      scenario,
    );
  }

  function scheduleDraft(
    located: Awaited<ReturnType<typeof locate>>,
    answers: AcademicIntakeAnswer,
    context: { mode?: "live" | "mock" },
  ): void {
    drafting.add(located.state.intakeId);
    const task = draft(located, answers, context)
      .catch(() => {
        drafting.delete(located.state.intakeId);
      })
      .finally(() => pending.delete(task));
    pending.add(task);
  }

  async function answer(request: {
    projectId: string;
    sessionId: string;
    intakeId: string;
    questionId: string;
    value: string;
    mode?: "live" | "mock";
  }): Promise<void> {
    const located = await locate(request);
    const key = request.questionId.slice(`${request.intakeId}:`.length) as
      | AcademicIntakeKey
      | "confirm";
    if (request.questionId !== `${request.intakeId}:${key}`) {
      throw new Error("问题ID无效");
    }

    if (key === "confirm") {
      if (request.value === "确认并写入") return confirm(request);
      if (request.value === "重新生成") {
        if (drafting.has(request.intakeId)) return;
        scheduleDraft(located, located.state.answers, request);
        return;
      }
      const next = nextAcademicIntakeKey(located.state, located.state.scenario);
      if (next && next !== "confirm") {
        appendQuestion(
          located.store,
          located.request,
          request.intakeId,
          next,
          located.state.scenario,
        );
      }
      return;
    }

    if (!(ACADEMIC_INTAKE_KEYS as readonly string[]).includes(key)) {
      throw new Error("未知学术纲领问题");
    }

    const current = nextAcademicIntakeKey(
      located.state,
      located.state.scenario,
    );
    if (current !== key) {
      const idx = ACADEMIC_INTAKE_KEYS.indexOf(key);
      appendIntake(
        deps.append,
        located.store,
        located.request,
        "intake.reset",
        {
          intakeId: request.intakeId,
          fromKey: key,
          resetKeys: [...ACADEMIC_INTAKE_KEYS.slice(idx), "confirm"],
        },
      );
    }

    const nextState = applyAcademicIntakeAnswer(
      located.state,
      key,
      request.value,
    );
    appendIntake(deps.append, located.store, located.request, "intake.answer", {
      intakeId: request.intakeId,
      questionId: request.questionId,
      key,
      value: nextState.answers[key] ?? "",
    });

    const next = nextAcademicIntakeKey(nextState, nextState.scenario);
    if (next === "confirm") {
      if (!drafting.has(request.intakeId)) {
        scheduleDraft(
          { ...located, state: nextState },
          nextState.answers,
          request,
        );
      }
    } else if (next) {
      appendQuestion(
        located.store,
        located.request,
        request.intakeId,
        next,
        nextState.scenario,
      );
    }
  }

  async function confirm(request: {
    projectId: string;
    sessionId: string;
    intakeId: string;
  }): Promise<void> {
    const located = await locate(request);
    const next = nextAcademicIntakeKey(located.state, located.state.scenario);
    if (next !== "confirm") throw new Error("学术纲领问答尚未完成");
    if (drafting.has(request.intakeId)) {
      throw new Error("草稿还在生成，请稍候再确认");
    }

    const writer = new ControlledFileWriter(
      located.store,
      request.projectId,
      located.project.folderPath,
      { allowBible: true },
    );
    const artifacts = buildAcademicBibleArtifacts(located.state);
    for (const [relativePath, content] of Object.entries(artifacts)) {
      const result = await writer.writeText({
        relativePath,
        content,
        sessionId: request.sessionId,
        runId: located.state.runId,
        artifactId: `bible:${relativePath}`,
        author: { type: "system", id: "planner-intake" },
        conflictPolicy: "keep-both",
      });
      appendIntake(
        deps.append,
        located.store,
        located.request,
        "file.updated",
        { path: relativePath, text: content, revisionId: result.revision.id },
      );
    }

    appendIntake(deps.append, located.store, located.request, "intake.answer", {
      intakeId: request.intakeId,
      questionId: `${request.intakeId}:confirm`,
      key: "confirm",
      value: "确认并写入",
    });
    appendIntake(
      deps.append,
      located.store,
      located.request,
      "intake.confirmed",
      { intakeId: request.intakeId },
    );
    appendIntake(
      deps.append,
      located.store,
      located.request,
      "intake.artifacts.created",
      {
        intakeId: request.intakeId,
        paths: Object.keys(artifacts),
      },
    );
  }

  const settled = async (): Promise<void> => {
    while (pending.size) await Promise.all([...pending]);
  };

  return { start, answer, confirm, settled };
}
