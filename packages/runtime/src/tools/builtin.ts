import {
  ACADEMIC_REVIEW_CHECKLIST,
  DEFAULT_MANUSCRIPT_DIR,
} from "@wordhub/academic";
import {
  FACT_KINDS,
  type FactKind,
  type ProjectKind,
} from "@wordhub/contracts";
import { canonicalChapterPath, NOVEL_REVIEW_CHECKLIST } from "@wordhub/novel";
import { type ChallengeCategory, type Citation } from "./citations.js";
import type { EditToolInput } from "./edits.js";
import { HISTORY_PAGE_CHARS } from "./history-search.js";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { type Static, Type } from "typebox";

export type WriteToolInput = {
  path: string;
  content: string;
  expectedHash?: string | null;
};
export type BuiltinToolRuntime = {
  /** 正文目录，如 chapters/；写进 doc.read 的说明，免得模型猜路径。 */
  documentDirectory?: string;
  readDocument(
    path: string,
  ): Promise<{ text: string; contentHash: string | null }>;
  readBible(
    path: string,
  ): Promise<{ text: string; contentHash: string | null }>;
  writeDocument(input: {
    path: string;
    content: string;
    expectedHash?: string | null;
  }): Promise<{ revisionId: string; contentHash: string }>;
  proposeDocument(input: {
    path: string;
    content: string;
    expectedHash?: string | null;
  }): Promise<{ revisionId: string; contentHash: string }>;
  proposeBible?(input: {
    path: string;
    content: string;
    expectedHash?: string | null;
  }): Promise<{ revisionId: string; contentHash: string }>;
  editBible?(
    input: EditToolInput,
  ): Promise<{ revisionId: string; contentHash: string }>;
  searchHistory(
    query: string,
  ): Promise<{ text: string; shown: number; total: number }>;
  /** 返回某条记录的出处与全文。 */
  getHistory?(
    seq: number,
  ): Promise<{ where: string; text: string } | undefined>;
  challengeRaise?(input: {
    threadId?: string;
    target: string;
    claim: string;
    path?: string;
    range?: string;
    evidence?: string[];
    category: ChallengeCategory;
    citations: Citation[];
    severity: "blocking" | "minor";
  }): Promise<{ threadId: string; round: number }>;
  challengeReply?(input: {
    threadId: string;
    disposition: "accept" | "refute" | "partial";
    text: string;
    patchRef?: string;
  }): Promise<{ threadId: string; round: number }>;
  factPropose?(input: {
    kind: FactKind;
    subject: string;
    object?: string;
    relation?: string;
    statement: string;
    chapter: string;
    quote: string;
    note?: string;
  }): Promise<{ factId: string; duplicate?: boolean }>;
  chapterSummarize?(input: {
    chapter: string;
    summary: string;
  }): Promise<{ chapter: string }>;
  /** 参考库：不带 referenceId 时列出所有资料；带 referenceId 时列出该资料的章节 */
  referenceList?(referenceId?: string): Promise<unknown>;
  referenceSearch?(input: {
    query: string;
    referenceId?: string;
  }): Promise<unknown>;
  referenceRead?(input: {
    referenceId: string;
    chapterId: string;
    start?: number;
    end?: number;
  }): Promise<unknown>;
  workspaceTree?(input: {
    root?: string;
    path?: string;
    maxDepth?: number;
    maxEntries?: number;
    includeIgnored?: boolean;
  }): Promise<unknown>;
  workspaceSearch?(input: {
    query: string;
    root?: string;
    path?: string;
    glob?: string;
    caseSensitive?: boolean;
    maxResults?: number;
    includeIgnored?: boolean;
  }): Promise<unknown>;
  workspaceRead?(input: {
    path: string;
    root?: string;
    startLine?: number;
    endLine?: number;
  }): Promise<unknown>;
  readLatex?(path: string): Promise<{
    path: string;
    content: string;
    contentHash: string;
  }>;
  writeLatex?(input: {
    path: string;
    content: string;
    expectedHash: string | null;
  }): Promise<{ contentHash: string; guardedPlaceholders?: number }>;
  editLatex?(
    input: EditToolInput,
  ): Promise<{ contentHash: string; guardedPlaceholders?: number }>;
  questionAsk?(input: {
    target: string;
    question: string;
    blocking?: boolean;
  }): Promise<{ questionId: string }>;
};

const pathParameters = Type.Object({
  path: Type.String({ minLength: 1, maxLength: 500 }),
});
const writeParameters = Type.Object({
  path: Type.String({ minLength: 1, maxLength: 500 }),
  content: Type.String({ maxLength: 2_000_000 }),
  expectedHash: Type.Optional(
    Type.String({ pattern: "^sha256:[a-f0-9]{64}$" }),
  ),
});
const latexWriteParameters = Type.Object({
  path: Type.String({ minLength: 1, maxLength: 500 }),
  content: Type.String({ maxLength: 2_000_000 }),
  expectedHash: Type.Union([
    Type.String({ pattern: "^sha256:[a-f0-9]{64}$" }),
    Type.Null(),
  ]),
});
const editParameters = Type.Object({
  path: Type.String({ minLength: 1, maxLength: 500 }),
  expectedHash: Type.String({
    pattern: "^sha256:[a-f0-9]{64}$",
    description: "读取该文件时返回的内容哈希",
  }),
  edits: Type.Array(
    Type.Object({
      old: Type.String({
        minLength: 1,
        maxLength: 2_000_000,
        description:
          "要替换的原文，与文件逐字一致，且在文件中只出现一次；不唯一时多带几行上下文",
      }),
      new: Type.String({
        maxLength: 2_000_000,
        description: "替换后的内容，空字符串表示删除",
      }),
    }),
    {
      minItems: 1,
      maxItems: 50,
      description: "各处都对照修改前的文件，互不重叠；有一处不成立就全部不写入",
    },
  ),
});
const searchParameters = Type.Object({
  query: Type.String({
    minLength: 1,
    maxLength: 200,
    description: "几个可能出现在原文里的词，用空格隔开，例如“木匣 木料”",
  }),
});
const historyGetParameters = Type.Object({
  seq: Type.Integer({ minimum: 1, description: "history.search 给出的编号" }),
  offset: Type.Optional(
    Type.Integer({ minimum: 0, description: "从第几个字符开始，默认 0" }),
  ),
});
const buildChallengeParameters = (
  kind: ProjectKind = "novel",
  documentDir?: string,
) => {
  const checklist =
    kind === "academic" ? ACADEMIC_REVIEW_CHECKLIST : NOVEL_REVIEW_CHECKLIST;
  const exampleSource =
    kind === "academic"
      ? `${documentDir ?? DEFAULT_MANUSCRIPT_DIR}/第一章.md、src/model.py、mount:<id>/... 或 .wordhub/bible/terminology.md`
      : `${canonicalChapterPath(3)} 或 .wordhub/bible/characters.md`;
  return Type.Object({
    threadId: Type.Optional(Type.String({ maxLength: 100 })),
    target: Type.String({ minLength: 1, maxLength: 64 }),
    claim: Type.String({ minLength: 1, maxLength: 2000 }),
    path: Type.Optional(Type.String({ maxLength: 500 })),
    range: Type.Optional(Type.String({ maxLength: 200 })),
    evidence: Type.Optional(
      Type.Array(Type.String({ maxLength: 500 }), { maxItems: 8 }),
    ),
    category: Type.Union(
      checklist.map(({ id }) => Type.Literal(id)),
      {
        description: `评审分类：${checklist.map(({ id, label }) => id + label).join(" / ")}`,
      },
    ),
    citations: Type.Array(
      Type.Object({
        source: Type.String({
          minLength: 1,
          maxLength: 300,
          description: `出处文件的相对路径，如 ${exampleSource}`,
        }),
        quote: Type.String({
          minLength: 1,
          maxLength: 400,
          description: "逐字复制的原文片段（可用……连接两段）",
        }),
      }),
      { minItems: 1, maxItems: 6 },
    ),
    severity: Type.Union([Type.Literal("blocking"), Type.Literal("minor")]),
  });
};
const replyParameters = Type.Object({
  threadId: Type.String({ minLength: 1, maxLength: 100 }),
  disposition: Type.Union([
    Type.Literal("accept"),
    Type.Literal("refute"),
    Type.Literal("partial"),
  ]),
  text: Type.String({ minLength: 1, maxLength: 2000 }),
  patchRef: Type.Optional(Type.String({ maxLength: 200 })),
});
const factParameters = Type.Object({
  kind: Type.Union(
    FACT_KINDS.map((item) => Type.Literal(item)),
    {
      description:
        "character_state人物状态（死亡/受伤/身份变化/位置等） / term新名词 / foreshadow伏笔 / event关键事件 / relation人物关系（两个人物之间，需同时给 object 与 relation）",
    },
  ),
  subject: Type.String({
    minLength: 1,
    maxLength: 80,
    description: "事实的主体：人物名、名词本身、伏笔的称呼",
  }),
  object: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: 80,
      description: "仅 relation：关系的另一端人物名（subject → object）",
    }),
  ),
  relation: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: 20,
      description:
        "仅 relation：关系名，用 2–6 个字，如师徒、夫妻、仇敌、同伴、主仆",
    }),
  ),
  statement: Type.String({
    minLength: 1,
    maxLength: 300,
    description: "一句话陈述事实，只写正文里确实发生或说明的内容",
  }),
  chapter: Type.String({
    minLength: 1,
    maxLength: 300,
    description: `出处章节的相对路径，如 ${canonicalChapterPath(5)}`,
  }),
  quote: Type.String({
    minLength: 1,
    maxLength: 400,
    description: "逐字复制的正文原文，作为这条事实的锚点",
  }),
  note: Type.Optional(
    Type.String({ maxLength: 200, description: "不确定之处的备注" }),
  ),
});
const summaryParameters = Type.Object({
  chapter: Type.String({ minLength: 1, maxLength: 300 }),
  summary: Type.String({
    minLength: 1,
    maxLength: 800,
    description: "本章摘要：发生了什么、人物状态变化、留下的悬念，300字以内",
  }),
});
const referenceListParameters = Type.Object({
  referenceId: Type.Optional(
    Type.String({
      pattern: "^ref-[0-9a-f]{12}$",
      description:
        "资料标识；不填则列出参考库里的所有资料，填了则列出这份资料的章节",
    }),
  ),
});
const referenceSearchParameters = Type.Object({
  query: Type.String({
    minLength: 1,
    maxLength: 100,
    description: "要找的字词（子串匹配，不区分大小写）",
  }),
  referenceId: Type.Optional(
    Type.String({
      pattern: "^ref-[0-9a-f]{12}$",
      description: "只在这份资料里找；不填则全部资料",
    }),
  ),
});
const referenceReadParameters = Type.Object({
  referenceId: Type.String({ pattern: "^ref-[0-9a-f]{12}$" }),
  chapterId: Type.String({
    pattern: "^[0-9]{4}$",
    description: "章节标识，如 0003，来自 reference.list / reference.search",
  }),
  start: Type.Optional(
    Type.Integer({ minimum: 0, description: "起始字符偏移，默认 0" }),
  ),
  end: Type.Optional(
    Type.Integer({
      minimum: 1,
      description: "结束字符偏移；单次最多返回 2 万字，超出的用 start 续读",
    }),
  ),
});
const questionParameters = Type.Object({
  target: Type.String({ minLength: 1, maxLength: 64 }),
  question: Type.String({ minLength: 1, maxLength: 2000 }),
  blocking: Type.Optional(Type.Boolean()),
});
const workspaceTreeParameters = Type.Object({
  root: Type.Optional(
    Type.String({
      maxLength: 80,
      description:
        '目录标识："project"（默认，当前代码仓）或 "mount:<id>"（外部只读挂载目录）',
    }),
  ),
  path: Type.Optional(
    Type.String({
      maxLength: 500,
      description: '相对子目录路径（也可直接传 "mount:<id>/subdir"）',
    }),
  ),
  maxDepth: Type.Optional(
    Type.Integer({ minimum: 1, maximum: 6, description: "递归深度，默认 3" }),
  ),
  maxEntries: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 500,
      description: "最多返回条数，默认 200",
    }),
  ),
  includeIgnored: Type.Optional(
    Type.Boolean({
      description:
        "是否包含 .gitignore / 默认构建忽略项（始终不含 .git 和 .wordhub）",
    }),
  ),
});
const workspaceSearchParameters = Type.Object({
  query: Type.String({
    minLength: 1,
    maxLength: 200,
    description: "要检索的代码或实验文本关键词",
  }),
  root: Type.Optional(
    Type.String({
      maxLength: 80,
      description:
        '检索范围："all"（默认，项目+所有挂载）、"project" 或 "mount:<id>"',
    }),
  ),
  path: Type.Optional(
    Type.String({
      maxLength: 500,
      description: "限定只搜某个相对子目录或文件",
    }),
  ),
  glob: Type.Optional(
    Type.String({
      maxLength: 120,
      description: '文件名通配符，例如 "*.py" 或 "src/*.ts"',
    }),
  ),
  caseSensitive: Type.Optional(Type.Boolean()),
  maxResults: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 100,
      description: "最多返回匹配行数，默认 40",
    }),
  ),
  includeIgnored: Type.Optional(Type.Boolean()),
});
const workspaceReadParameters = Type.Object({
  path: Type.String({
    minLength: 1,
    maxLength: 500,
    description: '相对路径（如 "src/model.py" 或 "mount:<id>/metrics.csv"）',
  }),
  root: Type.Optional(
    Type.String({
      maxLength: 80,
      description: '"project"（默认）或 "mount:<id>"',
    }),
  ),
  startLine: Type.Optional(
    Type.Integer({ minimum: 1, description: "起始行号（从 1 开始），默认 1" }),
  ),
  endLine: Type.Optional(
    Type.Integer({ minimum: 1, description: "结束行号；单次最多 500 行" }),
  ),
});

const guardedNote = (count?: number): string =>
  count
    ? `。已把 ${count} 处表格行首的 […] 写成 {[…]}，否则会被 \\\\ 当成长度参数而无法编译`
    : "";

const textResult = (text: string, details: Record<string, unknown> = {}) => ({
  content: [{ type: "text" as const, text }],
  details,
});

export function createBuiltinTools(
  runtime: BuiltinToolRuntime,
  options?: { kind?: ProjectKind; documentDir?: string },
): AgentTool[] {
  const challengeParameters = buildChallengeParameters(
    options?.kind ?? "novel",
    options?.documentDir,
  );
  const docRead: AgentTool<typeof pathParameters> = {
    name: "doc.read",
    label: "读取文档",
    description: `读取项目文件夹内的文档；传入目录时返回目录清单。路径必须是相对路径。${runtime.documentDirectory ? `正文在 ${runtime.documentDirectory} 目录，不确定文件名时先读取该目录，不要猜。` : ""}`,
    parameters: pathParameters,
    execute: async (_id: string, params: Static<typeof pathParameters>) => {
      const result = await runtime.readDocument(params.path);
      return textResult(
        `内容哈希：${result.contentHash ?? "无（目录）"}\n${result.text}`,
        {
          path: params.path,
          contentHash: result.contentHash,
        },
      );
    },
  };
  const bibleRead: AgentTool<typeof pathParameters> = {
    name: "bible.read",
    label: "读取项目圣经",
    description: "读取.wordhub/bible目录内的设定文件。",
    parameters: pathParameters,
    execute: async (_id: string, params: Static<typeof pathParameters>) => {
      const result = await runtime.readBible(params.path);
      return textResult(
        `内容哈希：${result.contentHash ?? "无（目录）"}\n${result.text}`,
        {
          path: params.path,
          contentHash: result.contentHash,
        },
      );
    },
  };
  const docWrite: AgentTool<typeof writeParameters> = {
    name: "doc.write",
    label: "写入文档",
    description: "以受控修订方式写入章节文档，写入前会检查磁盘版本。",
    parameters: writeParameters,
    execute: async (_id: string, params: Static<typeof writeParameters>) => {
      const result = await runtime.writeDocument(params);
      return textResult(
        `已写入${params.path}，修订${result.revisionId}`,
        result,
      );
    },
  };
  const docPropose: AgentTool<typeof writeParameters> = {
    name: "doc.propose",
    label: "提出文档修改",
    description: "保存一个待审阅的章节修订，不直接替换当前文件。",
    parameters: writeParameters,
    execute: async (_id: string, params: Static<typeof writeParameters>) => {
      const result = await runtime.proposeDocument(params);
      return textResult(
        `已提出${params.path}的修订${result.revisionId}`,
        result,
      );
    },
  };
  const historySearch: AgentTool<typeof searchParameters> = {
    name: "history.search",
    label: "检索历史",
    description:
      "在已写文稿（章节与设定）、项目决定和以往各次对话里查找。写几个可能出现在原文里的词即可，命中任意一个就会列出，按相关度返回片段与出处。没查到时换成近义词或原文里更可能用的说法再试。核对某个细节或以前讨论过的结论时先用它，不必逐章通读。标“作者已确认”的是定稿；对话里角色的说法只是建议，除非作者明确同意。要看全文，文稿按路径读取，对话用 history.get。",
    parameters: searchParameters,
    execute: async (_id: string, params: Static<typeof searchParameters>) => {
      const { text, shown, total } = await runtime.searchHistory(params.query);
      const more =
        total > shown
          ? `\n（共 ${total} 段相关，按相关度列出 ${shown} 段；要更准可以加词）`
          : "";
      return textResult(
        shown
          ? `${text}${more}`
          : "没有找到。换成近义词，或原文里更可能用的说法再试。",
        { query: params.query, count: shown },
      );
    },
  };
  const biblePropose: AgentTool<typeof writeParameters> = {
    name: "bible.propose",
    label: "提出设定修改",
    description:
      "修改或新建设定集文件，路径写法与 bible.read 相同。content 是修改后的完整内容；修改现有文件须带 bible.read 返回的内容哈希。作者批准后写入。",
    parameters: writeParameters,
    execute: async (_id: string, params: Static<typeof writeParameters>) => {
      if (!runtime.proposeBible)
        return textResult("当前运行时未提供设定候选写入能力", {
          isError: true,
        });
      const result = await runtime.proposeBible(params);
      return textResult(
        `作者已批准，设定${params.path}已写入（修订${result.revisionId}）`,
        result,
      );
    },
  };
  const bibleEdit: AgentTool<typeof editParameters> = {
    name: "bible.edit",
    label: "修改项目设定",
    description:
      "局部修改已有的设定集文件，只提交变化的部分，路径写法与 bible.read 相同。须带 bible.read 返回的内容哈希，作者批准后写入。新建或大范围重写用 bible.propose。",
    parameters: editParameters,
    execute: async (_id, params) => {
      if (!runtime.editBible)
        return textResult("当前运行时未提供设定修改能力", { isError: true });
      const result = await runtime.editBible(params);
      return textResult(
        `作者已批准，设定 ${params.path} 已修改 ${params.edits.length} 处，新内容哈希 ${result.contentHash}`,
        result,
      );
    },
  };
  const historyGet: AgentTool<typeof historyGetParameters> = {
    name: "history.get",
    label: "读取历史原文",
    description: `按 history.search 给出的编号（seq）读取那条对话的全文，每次最多 ${HISTORY_PAGE_CHARS} 字，更长的用 offset 接着读。`,
    parameters: historyGetParameters,
    execute: async (_id, { seq, offset = 0 }) => {
      const found = await runtime.getHistory?.(seq);
      if (!found)
        return textResult(`没有编号为 ${seq} 的对话`, { isError: true });
      const end = Math.min(found.text.length, offset + HISTORY_PAGE_CHARS);
      const rest =
        end < found.text.length
          ? `\n（全文 ${found.text.length} 字，接着读用 offset=${end}）`
          : "";
      return textResult(
        `【${found.where}】\n${found.text.slice(offset, end)}${rest}`,
        { seq },
      );
    },
  };
  const challengeRaise: AgentTool<typeof challengeParameters> = {
    name: "challenge.raise",
    label: "发起质询",
    description:
      options?.kind === "academic"
        ? "针对学术文稿、设定或来源提出质询。必须选择分类，并用 citations 逐字引用出处原文（术语/逻辑类要引用矛盾的两端）；引文不是逐字原文时会被拒绝。"
        : "针对正文或设定提出质询。必须选择分类，并用 citations 逐字引用出处原文（时间线/人物/基本事实类要引用矛盾的两端）；引文不是逐字原文时会被拒绝。",
    parameters: challengeParameters,
    execute: async (_id, params) =>
      runtime.challengeRaise
        ? textResult(
            JSON.stringify(
              await runtime.challengeRaise({
                ...params,
                category: params.category as ChallengeCategory,
              }),
            ),
          )
        : textResult("当前运行时未提供质询能力", { isError: true }),
  };
  const challengeReply: AgentTool<typeof replyParameters> = {
    name: "challenge.reply",
    label: "回应质询",
    description: "回应已有质询并说明接受、反驳或部分接受。",
    parameters: replyParameters,
    execute: async (_id, params) =>
      runtime.challengeReply
        ? textResult(JSON.stringify(await runtime.challengeReply(params)))
        : textResult("当前运行时未提供质询能力", { isError: true }),
  };
  const factPropose: AgentTool<typeof factParameters> = {
    name: "fact.propose",
    label: "提出待确认事实",
    description:
      "把正文中的一条事实记为“待确认”，等用户确认后才会成为硬校验依据。必须逐字引用正文原文作为锚点，引文不是逐字原文会被拒绝。",
    parameters: factParameters,
    execute: async (_id, params) =>
      runtime.factPropose
        ? textResult(JSON.stringify(await runtime.factPropose(params)))
        : textResult("当前运行时未提供事实能力", { isError: true }),
  };
  const chapterSummarize: AgentTool<typeof summaryParameters> = {
    name: "chapter.summarize",
    label: "记录章节摘要",
    description: "为定稿章节写一段摘要，供后续章节的上下文使用。",
    parameters: summaryParameters,
    execute: async (_id, params) =>
      runtime.chapterSummarize
        ? textResult(JSON.stringify(await runtime.chapterSummarize(params)))
        : textResult("当前运行时未提供摘要能力", { isError: true }),
  };
  const referenceList: AgentTool<typeof referenceListParameters> = {
    name: "reference.list",
    label: "列出参考库",
    description:
      "列出参考库里的资料（书名、作者、章数）；传 referenceId 则列出该资料的章节。参考库是作者放进来的参考小说/资料，只读。",
    parameters: referenceListParameters,
    execute: async (_id, params) =>
      runtime.referenceList
        ? textResult(
            JSON.stringify(await runtime.referenceList(params.referenceId)),
          )
        : textResult("当前运行时未提供参考库", { isError: true }),
  };
  const referenceSearch: AgentTool<typeof referenceSearchParameters> = {
    name: "reference.search",
    label: "检索参考库",
    description:
      "在参考库里按字词全文检索，返回出处（资料、章节、偏移）和前后文片段，最多 30 条。找到后用 reference.read 读原文。",
    parameters: referenceSearchParameters,
    execute: async (_id, params) =>
      runtime.referenceSearch
        ? textResult(JSON.stringify(await runtime.referenceSearch(params)))
        : textResult("当前运行时未提供参考库", { isError: true }),
  };
  const referenceRead: AgentTool<typeof referenceReadParameters> = {
    name: "reference.read",
    label: "阅读参考库章节",
    description:
      "读取参考库里某章（或其中一段）的原文。引用时请注明资料名与章节，并且只借鉴笔法、节奏与结构，不得照抄原句或情节。",
    parameters: referenceReadParameters,
    execute: async (_id, params) =>
      runtime.referenceRead
        ? textResult(JSON.stringify(await runtime.referenceRead(params)))
        : textResult("当前运行时未提供参考库", { isError: true }),
  };
  const questionAsk: AgentTool<typeof questionParameters> = {
    name: "question.ask",
    label: "向Agent提问",
    description: "向另一个Agent提出一个可追踪的问题。",
    parameters: questionParameters,
    execute: async (_id, params) =>
      runtime.questionAsk
        ? textResult(JSON.stringify(await runtime.questionAsk(params)))
        : textResult("当前运行时未提供提问能力", { isError: true }),
  };
  const workspaceTree: AgentTool<typeof workspaceTreeParameters> = {
    name: "workspace.tree",
    label: "浏览工作区目录",
    description:
      "只读列出当前项目代码仓（root='project'）或外部挂载目录（root='mount:<id>'）的文件树，自动跳过 .git、.wordhub、node_modules 及 .gitignore 忽略文件。",
    parameters: workspaceTreeParameters,
    execute: async (_id, params) =>
      runtime.workspaceTree
        ? textResult(
            JSON.stringify(await runtime.workspaceTree(params), null, 2),
          )
        : textResult("当前项目未启用工作区只读访问", { isError: true }),
  };
  const workspaceSearch: AgentTool<typeof workspaceSearchParameters> = {
    name: "workspace.search",
    label: "检索工作区代码与资料",
    description:
      "在当前项目代码仓和外部只读挂载目录中全文检索代码、实验记录或配置文本，返回文件名、行号与引用路径。",
    parameters: workspaceSearchParameters,
    execute: async (_id, params) =>
      runtime.workspaceSearch
        ? textResult(
            JSON.stringify(await runtime.workspaceSearch(params), null, 2),
          )
        : textResult("当前项目未启用工作区只读检索", { isError: true }),
  };
  const workspaceRead: AgentTool<typeof workspaceReadParameters> = {
    name: "workspace.read",
    label: "只读查看工作区文件",
    description:
      "按行号区间只读读取项目源码或挂载目录文件（如 src/model.py 或 mount:<id>/metrics.csv）。返回带行号文本，严禁据此修改代码或挂载目录。",
    parameters: workspaceReadParameters,
    execute: async (_id, params) => {
      if (!runtime.workspaceRead)
        return textResult("当前项目未启用工作区只读读取", { isError: true });
      const result = (await runtime.workspaceRead(params)) as {
        binary?: boolean;
        notice?: string;
        citationPath?: string;
        startLine?: number;
        endLine?: number;
        totalLines?: number;
        hasMore?: boolean;
        numberedContent?: string;
      };
      if (result.binary) {
        return textResult(
          `${result.citationPath ?? params.path}：${result.notice ?? "二进制文件"}`,
          result,
        );
      }
      const header = [
        `路径：${result.citationPath ?? params.path}（第 ${result.startLine ?? 1}–${result.endLine ?? 0} 行 / 共 ${result.totalLines ?? 0} 行${result.hasMore ? "，仍有后续内容" : ""}）`,
        result.notice,
      ]
        .filter(Boolean)
        .join("\n");
      return textResult(`${header}\n${result.numberedContent ?? ""}`, result);
    },
  };
  const latexRead: AgentTool<typeof pathParameters> = {
    name: "latex.read",
    label: "读取 LaTeX 源码",
    description:
      "读取学术项目内的 UTF-8 LaTeX 源文件，返回内容哈希。仅供调研与修订使用。",
    parameters: pathParameters,
    execute: async (_id, params) => {
      if (!runtime.readLatex)
        return textResult("当前项目未启用 LaTeX 源码读取", { isError: true });
      const result = await runtime.readLatex(params.path);
      return textResult(
        `路径：${result.path}\n内容哈希：${result.contentHash}\n${result.content}`,
        result,
      );
    },
  };
  const latexWrite: AgentTool<typeof latexWriteParameters> = {
    name: "latex.write",
    label: "提出 LaTeX 源码修改",
    description:
      "通过受控修订写入项目内 .tex 文件。必须先用 latex.read 获取当前哈希。每次写入都需要用户审批，不能修改 .bib、模板类文件或其他源码。",
    parameters: latexWriteParameters,
    execute: async (_id, params) => {
      if (!runtime.writeLatex)
        return textResult("当前项目未启用 LaTeX 源码写入", { isError: true });
      if (
        params.expectedHash !== null &&
        !/^sha256:[a-f0-9]{64}$/u.test(params.expectedHash ?? "")
      )
        return textResult(
          "修改现有 LaTeX 文件必须提供 latex.read 返回的内容哈希，新建文件请明确传入 null",
          { isError: true },
        );
      const result = await runtime.writeLatex({
        path: params.path,
        content: params.content,
        expectedHash: params.expectedHash,
      });
      return textResult(
        `已写入 ${params.path}，新内容哈希 ${result.contentHash}${guardedNote(result.guardedPlaceholders)}`,
        result,
      );
    },
  };
  const latexEdit: AgentTool<typeof editParameters> = {
    name: "latex.edit",
    label: "修改 LaTeX 正文",
    description:
      "局部修改已有的 .tex 正文，只提交变化的部分。必须先用 latex.read 获取当前哈希，每次修改都需要用户审批。新建或大范围重写用 latex.write。",
    parameters: editParameters,
    execute: async (_id, params) => {
      if (!runtime.editLatex)
        return textResult("当前项目未启用 LaTeX 源码写入", { isError: true });
      const result = await runtime.editLatex(params);
      return textResult(
        `已修改 ${params.path} 共 ${params.edits.length} 处，新内容哈希 ${result.contentHash}${guardedNote(result.guardedPlaceholders)}`,
        result,
      );
    },
  };
  return [
    docRead,
    docWrite,
    docPropose,
    bibleRead,
    biblePropose,
    ...(runtime.editBible ? [bibleEdit] : []),
    historySearch,
    historyGet,
    ...(runtime.challengeRaise ? [challengeRaise] : []),
    ...(runtime.challengeReply ? [challengeReply] : []),
    ...(runtime.referenceList ? [referenceList] : []),
    ...(runtime.referenceSearch ? [referenceSearch] : []),
    ...(runtime.referenceRead ? [referenceRead] : []),
    ...(runtime.workspaceTree ? [workspaceTree] : []),
    ...(runtime.workspaceSearch ? [workspaceSearch] : []),
    ...(runtime.workspaceRead ? [workspaceRead] : []),
    ...(runtime.readLatex ? [latexRead] : []),
    ...(runtime.writeLatex ? [latexWrite] : []),
    ...(runtime.editLatex ? [latexEdit] : []),
    ...(runtime.questionAsk ? [questionAsk] : []),
    ...(runtime.factPropose ? [factPropose] : []),
    ...(runtime.chapterSummarize ? [chapterSummarize] : []),
  ];
}
