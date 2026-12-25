import {
  chapterLengthNotice,
  contextCompactedNotice,
  type Event,
  latexCheckedNotice,
  ledgerCheckedNotice,
  type QualityNotice,
  toolTarget,
} from "@wordhub/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type AgentFormInput,
  validateAgentForm,
} from "../../../../packages/runtime/src/agents/custom";
import { parseAgentMarkdown } from "../../../../packages/runtime/src/agents/registry";
import { reserveContextBudget } from "../../../../packages/runtime/src/context/builder";
import { sessionTurns } from "../../../../packages/runtime/src/context/summary/turns";
import { checkEditorText } from "../../../../packages/runtime/src/editor/checks";
import { UnencodableTextError } from "../../../../packages/runtime/src/export/txt";
import { overflowMessage } from "../../../../packages/runtime/src/host/compaction";
import { detectContextWindow } from "../../../../packages/runtime/src/models/context-window";
import {
  probeEndpoint,
  queryProviderBalance,
} from "../../../../packages/runtime/src/models/endpoints";
import { builtinModelConfig } from "../../../../packages/runtime/src/models/settings";
import { detectFormat } from "../../../../packages/runtime/src/references/parse/index";
import { cleanTags } from "../../../../packages/runtime/src/references/shelf";
import { fill, setLocale } from "./core";
import { EN_MESSAGES } from "./en-messages";
import { tm } from "./tm";

/** 用真实的后台函数生成中文，英文界面里不该剩下汉字与中文标点。 */
const CHINESE = /[\p{Script=Han}，。：；！？、《》「」（）]|……|\s{2,}|\s[,;:]/u;

const lines = ({ text, detail }: QualityNotice): string[] => [
  text,
  ...(detail ? [detail] : []),
];
const leftovers = (texts: readonly string[]) =>
  texts.map((text) => [text, tm(text)]).filter(([, en]) => CHINESE.test(en!));
const thrown = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("没有报错");
};

beforeAll(() => setLocale("en"));
afterAll(() => setLocale("zh"));

describe("后台文字在英文界面里", () => {
  it("章节字数", () => {
    const goals = [
      { min: 4000, max: 6000 },
      { min: 5000 },
      { max: 5000 },
      { target: 5000 },
    ];
    const notices = goals.flatMap((goal) =>
      ["chapters/第三章.md", "chapters/chapter-12.md", "", undefined].flatMap(
        (path) =>
          [
            { status: "expanding", part: 2, parts: 5 },
            { status: "met" },
            { status: "met", from: 2100 },
            { status: "over" },
            { status: "short" },
            { status: "short", reason: "已补写一遍" },
            { status: "short", reason: "补写没有完成" },
            { status: "short", reason: "补写后没有变长" },
          ].flatMap((state) =>
            lines(
              chapterLengthNotice({ words: 4759, path, ...goal, ...state }),
            ),
          ),
      ),
    );
    expect(leftovers(notices)).toEqual([]);
    expect(
      tm(
        chapterLengthNotice({
          path: "chapters/第三章.md",
          words: 4100,
          min: 5000,
          status: "short",
          reason: "已补写一遍",
        }).text,
      ),
    ).toBe(
      "Chapter 3 has 4,100 words, still short of the target of 5,000 words (already expanded once)",
    );
  });

  it("排版检查与证据台账", () => {
    const issues = [
      { file: "a.tex", line: 12, kind: "overfull", message: "", widthPt: 8 },
      { file: "", kind: "error", message: "编译失败，引擎没有给出错误说明" },
      { file: "chapters/b.tex", kind: "error", message: "Undefined \\foo" },
    ];
    const latex = ["chapters/chap-03.tex", "chapters/", "chapters/intro.tex"]
      .flatMap((chapter) =>
        [0, 1, 2].flatMap((round) => [
          { chapter, round, status: "clean" },
          { chapter, round, status: "clean", otherIssues: issues.slice(0, 1) },
          { chapter, round, status: "issues", issues },
          { chapter, round, status: "issues", issues, otherIssues: issues },
          { chapter, round, status: "issues", otherIssues: issues },
          { chapter, round, status: "skipped" },
          { chapter, round, status: "skipped", reason: "编译超时" },
          {
            chapter,
            round,
            status: "skipped",
            reason: "没有找到主文件 main.tex",
          },
          {
            chapter,
            round,
            status: "issues",
            issues,
            reason: "修正任务没有完成：模型达到输出上限，任务未完成",
          },
        ]),
      )
      .flatMap((payload) => lines(latexCheckedNotice(payload)));
    const ledger = ["clean", "synced", "partial", "failed"].flatMap((status) =>
      [
        {},
        { added: 3 },
        { missing: ["C1", "C2"], registered: ["C3", "C4", "C5"] },
        {
          chapter: "chapters/a.tex",
          missing: ["C1"],
          reason: "内容较多，还有 3 项没有处理，可再次同步",
          unregistered: [{ line: 4, excerpt: "a claim" }],
          resolved: [{ threadId: "t", conclusion: "agreed" }],
        },
      ].flatMap((extra) => lines(ledgerCheckedNotice({ status, ...extra }))),
    );
    expect(leftovers([...latex, ...ledger])).toEqual([]);
    expect(
      tm("a.tex:12 内容超出版心 8pt\n位置不明 编译失败，引擎没有给出错误说明"),
    ).toBe(
      "a.tex:12 content runs 8pt past the text area\nUnknown location: compiling failed, and the engine didn't say why",
    );
    expect(tm("仍缺：C1、C2")).toBe("Still missing: C1, C2");
  });

  it("上下文整理、超限与编辑检查", () => {
    const over = (options: object) =>
      thrown(() =>
        reserveContextBudget("word ".repeat(9000), {
          maxTokens: 100,
          ...options,
        }),
      );
    const texts = [
      contextCompactedNotice({ beforeTokens: 123_000, afterTokens: 800 }).text,
      contextCompactedNotice({
        method: "fallback",
        beforeTokens: 9000,
        afterTokens: 20_000,
      }).text,
      over({}),
      over({ attachmentText: "x".repeat(4000) }),
      over({}).replace(/。$/u, ""),
      overflowMessage(128_000),
      `${overflowMessage(1_000_000)}。服务商返回：prompt is too long`,
      toolTarget({ seq: 12 })!,
      ...checkEditorText("a“b c d e f”此外", {
        minWords: 100,
        maxDialogueRatio: 0.1,
        aiClicheWords: [],
      }).violations.map(({ message }) => message),
      ...checkEditorText("a b c d", { maxWords: 3 }).violations.map(
        ({ message }) => message,
      ),
    ];
    expect(leftovers(texts)).toEqual([]);
    // 几条检查结果用分号接在一起
    expect(
      tm(
        "编辑检查发现2项：正文900字，少于最低要求2000字。；对话占比80%，超过65%上限。",
      ),
    ).toBe(
      "The editor check found 2 issues: The manuscript has 900 words, below the minimum of 2,000. Dialogue makes up 80% of the text, over the 65% limit.",
    );
    expect(tm(over({}).replace(/。$/u, ""))).toMatch(
      /for a single request\. Shorten the message, then try again$/u,
    );
  });

  it("工作流结果", () => {
    const event = (seq: number, type: string, payload: object) =>
      ({
        seq,
        type,
        payload,
        runId: "r",
        sessionId: "s",
        occurredAt: new Date(seq).toISOString(),
      }) as unknown as Event;
    const outcome = (status: string, files: number, threads: number) => {
      const turns = sessionTurns(
        [
          event(1, "workflow.started", {}),
          event(2, "chat.user_message", { text: "go" }),
          ...Array.from({ length: files }, (_, i) =>
            event(3 + i, "file.updated", { path: `chapters/${i}.md` }),
          ),
          ...Array.from({ length: threads }, (_, i) =>
            event(50 + i, "challenge.raise", { threadId: `t${i}` }),
          ),
          event(99, `workflow.${status}`, {}),
        ],
        "s",
      );
      return turns.flatMap((turn) => (turn.outcome ? [turn.outcome] : []));
    };
    const texts = ["finished", "failed", "cancelled"].flatMap((status) =>
      [0, 2, 12].flatMap((files) =>
        [0, 1, 3].flatMap((threads) => outcome(status, files, threads)),
      ),
    );
    expect(texts.length).toBe(27);
    expect(leftovers(texts)).toEqual([]);
  });

  it("服务商返回的错误", async () => {
    const reply = (status: number, body: string) =>
      (async () => new Response(body, { status })) as unknown as typeof fetch;
    const failing = (name: string) =>
      (async () => {
        throw Object.assign(new Error("ECONNREFUSED 127.0.0.1"), { name });
      }) as unknown as typeof fetch;
    const upstream = JSON.stringify({
      error: { message: "Incorrect key sk-abc123, see docs" },
    });
    const fetches = [
      ...[400, 401, 402, 404, 418, 429, 500].flatMap((status) => [
        reply(status, upstream),
        reply(status, "{}"),
      ]),
      reply(200, upstream),
      reply(200, "<html>"),
      reply(200, "{}"),
      failing("TimeoutError"),
      failing("TypeError"),
    ];
    const texts: string[] = [];
    for (const fetchImpl of fetches)
      for (const baseUrl of ["https://a.example", "https://a.example/v1"]) {
        const input = { baseUrl, model: "zz-unknown", fetchImpl };
        const probe = await probeEndpoint(input);
        texts.push(...probe.results.map((item) => item.message ?? ""));
        texts.push((await queryProviderBalance(input)).message ?? "");
        texts.push(
          (await queryProviderBalance({ ...input, apiKey: "k" })).message ?? "",
        );
        const detected = await detectContextWindow({
          ...input,
          api: "openai-completions",
        });
        if ("message" in detected) texts.push(detected.message ?? "");
      }
    expect(leftovers(texts)).toEqual([]);
    expect(tm("服务商拒绝了密钥或没有权限（HTTP 401）：bad key")).toBe(
      "The provider rejected the API key, or the key doesn't have access (HTTP 401): bad key",
    );
    expect(
      tm(
        "未检测到上下文长度，可手动填写（服务商拒绝了密钥或没有权限（HTTP 401））",
      ),
    ).toBe(
      "Couldn't detect the context length, so enter it yourself. Reason: The provider rejected the API key, or the key doesn't have access (HTTP 401)",
    );
  });

  it("配置、导入与导出的报错", () => {
    const file = "D:\\My Books\\x\\.wordhub\\agents\\a\\AGENT.md";
    const fields = {
      name: "abc",
      displayName: "D",
      description: "d",
      model: "{provider: a, id: b, reasoning: low}",
      tools: "[]",
      write: "none",
      memoryScopes: "{read: [], write: []}",
      maxTurns: "5",
    };
    const agent = (change: Record<string, string | undefined>) =>
      thrown(() =>
        parseAgentMarkdown(
          `---\n${Object.entries({ ...fields, ...change })
            .filter(([, value]) => value !== undefined)
            .map(([key, value]) => `${key}: ${value}`)
            .join("\n")}\n---\nbody`,
          file,
          "project",
        ),
      );
    const form = (patch: Partial<AgentFormInput>) =>
      thrown(() =>
        validateAgentForm(
          {
            name: "proofreader",
            displayName: "Proof",
            description: "Reads chapters",
            prompt: "You are a proofreader.",
            model: {
              provider: "deepseek",
              id: "deepseek-flash",
              reasoning: "low",
            },
            tools: ["doc.read"],
            write: "none",
            writeScopes: [],
            readScopes: ["chapters"],
            confirmBeforeWrite: false,
            maxTurns: 6,
            ...patch,
          },
          {
            config: builtinModelConfig(),
            others: [{ name: "writer", displayName: "写手" }],
          },
        ),
      );
    const texts = [
      ...Object.keys(fields).map((key) => agent({ [key]: undefined })),
      agent({ name: "A B" }),
      agent({ model: "x" }),
      agent({ model: "{provider: a}" }),
      agent({ tools: "x" }),
      agent({ write: "all" }),
      agent({ maxTurns: "900" }),
      thrown(() => parseAgentMarkdown("no", file, "project")),
      ...["a.mobi", "a.azw3", "a.doc", "a.xyz", "README"].map((name) =>
        thrown(() => detectFormat(name)),
      ),
      new UnencodableTextError("GB18030", ["ᚠ"]).message,
      new UnencodableTextError("GB18030", [..."ᚠᚡᚢᚣᚤᚥᚦᚧᚨᚩᚪᚫ"]).message,
      thrown(() => cleanTags(["a, b"])),
      thrown(() => cleanTags(["x".repeat(40)])),
      `Agent不存在或配置无效：foo；${agent({ write: undefined })}；${agent({ tools: "x" })}`,
      "Agent不存在或配置无效：foo；",
      "请求失败：key [已隐藏] is invalid",
      form({ name: "X" }),
      form({ displayName: "" }),
      form({ displayName: "a b" }),
      form({ displayName: "写手" }),
      form({ description: "" }),
      form({ prompt: "x".repeat(9000) }),
      form({ tools: ["a", "b"] }),
      form({ tools: ["doc.write"], write: "propose", writeScopes: ["x/**"] }),
      form({ tools: ["bible.propose"], write: "write" }),
      form({ readScopes: ["x", "y"] }),
      form({ maxTurns: 99 }),
      form({ avatar: { color: "red" } }),
      form({ model: { provider: "a", id: "b", reasoning: "low" } }),
    ];
    expect(leftovers(texts)).toEqual([]);
    expect(tm(agent({ name: undefined }))).toBe(
      `${file}: the name field is missing`,
    );
  });

  it("每个句式填上变量后都由自己的译文显示", () => {
    const wrong = Object.keys(EN_MESSAGES).flatMap((key) => {
      const count = new Set(key.match(/\{\d+\}/gu)).size;
      // “12.3 万”由 tm 直接换算
      if (!count || key === "{0} 万") return [];
      const params = Object.fromEntries(
        Array.from({ length: count }, (_, index) => [index, `x${index + 7}`]),
      );
      const text = fill(key, params);
      const entry = EN_MESSAGES[key]!;
      const forms = typeof entry === "string" ? [entry] : entry;
      const wanted = forms.map((form) => fill(form, params));
      return wanted.includes(tm(text)) ? [] : [[text, tm(text)]];
    });
    expect(wrong).toEqual([]);
  });

  it("相邻的占位符分不清各自的内容，句式里不许出现", () => {
    expect(Object.keys(EN_MESSAGES).filter((key) => /\}\{/u.test(key))).toEqual(
      [],
    );
  });

  it("任务行后一段是动作，不是角色", () => {
    expect(tm("调研 · 调研")).toBe("Researcher · Research");
    expect(tm("编辑 · 润色")).toBe("Editor · Polish");
    expect(tm("评审 · 核验")).toBe("Reviewer · Verify");
    expect(tm("校对 · 调研")).toBe("校对 · Research");
  });
});
