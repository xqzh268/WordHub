// 造一个中文界面时期留下的会话：说明行、报错、任务行、审批、质询、提问、草稿、上下文清单、摘要与项目决定都是中文。
// 作者与角色写的内容只用 AUTHOR 里的生僻字，界面上除此之外出现汉字就是漏翻。
import fs from "node:fs";
import path from "node:path";
import { WordHubStore } from "../../packages/store/dist/index.js";

/** 作者内容用字；另外允许章节文件名里的“第一章”。 */
const AUTHOR = /[蘅蕪瀟湘櫳翠庵怡紅黛釵襲霑][，。]?/gu;
const CHAPTER_FILE = /第.章(?=\.md|[\s·:：]*[蘅蕪瀟湘櫳翠庵怡紅黛釵襲霑])/gu;

/** 去掉作者内容后仍有汉字或中文标点的，就是没翻译的界面文字。 */
export function untranslated(text) {
  const rest = text.replace(CHAPTER_FILE, "").replace(AUTHOR, "");
  return /\p{Script=Han}/u.test(rest) || /[，；：、（）]/u.test(rest);
}

export const CHAPTERS = {
  "第一章.md": "# 第一章 蘅蕪\n\n黛釵襲霑，瀟湘櫳翠。怡紅庵。\n\n蘅蕪瀟湘。\n",
  "第二章.md": "# 第二章 瀟湘\n\n瀟湘蘅蕪，黛釵怡紅。\n",
  "Chapter 3 Rain.md":
    "# Rain\n\nThe drums sounded three hundred times, and the ward gates closed one after another along the avenue.\n\nHe did not move.\n",
};

export function writeChapters(folder) {
  const dir = path.join(folder, "chapters");
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(CHAPTERS))
    fs.writeFileSync(path.join(dir, name), text, "utf8");
}

export function seedOldSession(storage, projectId, title = "蘅蕪") {
  const store = new WordHubStore(storage);
  const sessionId = "old-session";
  const start = Date.now() - 3_600_000;
  let seq = 0;
  const run = (runId) =>
    store.startRun({ projectId, sessionId, runId, prompt: "seed" });
  const add = (runId, type, payload = {}, actorId = "system") =>
    store.appendEvent({
      schemaVersion: 1,
      occurredAt: new Date(start + ++seq * 1000).toISOString(),
      projectId,
      sessionId,
      runId,
      type,
      actor: { type: actorId === "user" ? "user" : "agent", id: actorId },
      payload,
      idempotencyKey: `old-${seq}`,
      visibility: "room",
    });
  try {
    store.createSession({ projectId, id: sessionId, title });

    run("r1");
    add("r1", "chat.user_message", { text: "@写手 蘅蕪瀟湘" }, "user");
    add("r1", "run.started", { agentId: "writer", model: "deepseek-flash" });
    add("r1", "context.injected", {
      manifest: [
        { id: "current-prompt", kind: "prompt", estimatedTokens: 12 },
        {
          id: "session-history",
          kind: "recent",
          estimatedTokens: 900,
          tokenBudget: 4000,
          includedTurns: 3,
          omittedTurns: 2,
          excerptedTurns: 1,
        },
        {
          id: "session-summary",
          kind: "memory",
          estimatedTokens: 240,
          coveredTurns: 6,
          entries: 4,
          omittedEntries: 1,
        },
        {
          id: "project-decisions",
          kind: "memory",
          estimatedTokens: 80,
          entries: 1,
        },
        {
          id: "outline",
          kind: "outline",
          sourcePath: ".wordhub/bible/outline.md",
          estimatedTokens: 1500,
          tokenBudget: 1500,
          truncated: true,
        },
        {
          id: "chapter",
          kind: "document",
          sourcePath: "chapters/第一章.md",
          estimatedTokens: 2100,
        },
        {
          id: "facts",
          kind: "memory",
          sourcePath: "已确认事实",
          estimatedTokens: 60,
        },
      ],
    });
    for (const [id, tool, args] of [
      ["1", "doc.read", { path: "chapters/第一章.md" }],
      ["2", "doc.read", { path: "chapters/第二章.md" }],
      ["3", "history.get", { seq: 12 }],
      ["4", "history.search", { query: "黛釵" }],
      ["5", "bible.read", {}],
    ]) {
      add("r1", "run.tool_started", { toolCallId: id, tool, args });
      add("r1", "run.tool_finished", { toolCallId: id, ok: id !== "3" });
    }
    add("r1", "run.usage", {
      usage: { input: 5200, output: 830, total: 6030, cost: 0.0012 },
    });
    add("r1", "run.finished", { text: "黛釵襲霑，瀟湘櫳翠。", ok: true });
    store.finishRun("r1", "completed");

    run("r2");
    add("r2", "chat.user_message", { text: "请评审当前章节的一致性" }, "user");
    add("r2", "workflow.started", { label: "写一章" });
    for (const [taskId, assignedAgent, kind, state] of [
      ["t1", "writer", "write", "succeeded"],
      ["t2", "editor", "edit", "succeeded"],
      ["t3", "reviewer", "review", "failed"],
      ["t4", "observer", "observe", "blocked"],
    ])
      add("r2", `task.${state}`, { taskId, assignedAgent, kind });
    add("r2", "run.context_compacted", {
      method: "fallback",
      beforeTokens: 123_000,
      afterTokens: 800,
    });
    add("r2", "chapter.length_checked", {
      path: "chapters/第一章.md",
      words: 4100,
      min: 5000,
      status: "short",
      reason: "已补写一遍",
    });
    add("r2", "chapter.length_checked", {
      path: "chapters/第二章.md",
      words: 4759,
      target: 5000,
      status: "met",
      from: 2100,
    });
    add("r2", "latex.checked", {
      chapter: "chapters/chap-03.tex",
      status: "issues",
      round: 0,
      issues: [
        { file: "a.tex", line: 12, kind: "overfull", widthPt: 8 },
        {
          file: "",
          kind: "error",
          message: "编译失败，引擎没有给出错误说明",
        },
      ],
      otherIssues: [{ file: "b.tex", line: 3, kind: "overfull", widthPt: 20 }],
    });
    add("r2", "ledger.checked", {
      chapter: "chapters/chap-03.tex",
      status: "partial",
      missing: ["C1", "C2"],
      registered: ["C3"],
      reason: "内容较多，还有 3 项没有处理，可再次同步",
    });
    add("r2", "permission.denied", { reason: "未声明写入范围，禁止写入" });
    add("r2", "editor.check", {
      ok: true,
      metrics: { wordCount: 4759, dialogueRatio: 0.231 },
    });
    add("r2", "editor.check", {
      ok: false,
      violations: [
        { message: "正文900字，少于最低要求2000字。" },
        { message: "对话占比80%，超过65%上限。" },
      ],
    });
    add(
      "r2",
      "challenge.raise",
      {
        threadId: "th1",
        target: "writer",
        round: 1,
        severity: "blocking",
        category: "timeline",
        claim: "蘅蕪瀟湘，黛釵襲霑。",
        citations: [
          { source: ".wordhub/bible/outline.md", quote: "怡紅" },
          { source: "chapters/第一章.md", quote: "櫳翠" },
        ],
      },
      "reviewer",
    );
    add(
      "r2",
      "challenge.reply",
      { threadId: "th1", round: 2, text: "瀟湘黛釵。" },
      "writer",
    );
    add("r2", "escalation.created", {
      threadId: "th1",
      reason: "质询经过两轮仍未解决，请用户裁决。",
    });
    add("r2", "workflow.failed", {});
    store.finishRun("r2", "failed");

    for (const [id, error] of Object.entries({
      e1: "服务商拒绝了密钥或没有权限（HTTP 401）：Invalid API key",
      e2: "当前输入约需 13000 token，超过单次上下文可用预算（固定上限 12000 token）。请缩短当前指令后重试。",
      e3: "模型的上下文窗口（32K）装不下这次任务，请换用窗口更大的模型或缩小任务",
    })) {
      run(id);
      add(id, "chat.user_message", { text: "怡紅黛釵" }, "user");
      add(id, "run.started", { agentId: "planner" });
      add(id, "run.error", { error });
      store.finishRun(id, "failed");
    }

    run("r3");
    add(
      "r3",
      "approval.requested",
      {
        tool: "doc.write",
        path: "chapters/第一章.md",
        contentLength: 1234,
        preview: "蘅蕪",
        diff: { addedLines: 3, removedLines: 1 },
      },
      "writer",
    );
    store.finishRun("r3", "completed");
    add("r2", "intake.question", {
      intakeId: "in1",
      questionId: "q1",
      key: "premise",
      level: 1,
      prompt: "用一句话说说这本书想写什么。",
    });
    add("r2", "intake.answer", { questionId: "q1", value: "蘅蕪瀟湘" });
    add("r2", "intake.question", {
      intakeId: "in1",
      questionId: "q2",
      key: "world",
      level: 2,
      required: false,
      prompt: "故事发生在怎样的世界或时代？（可跳过）",
    });
    add("r2", "intake.draft.ready", {
      intakeId: "in1",
      source: "template",
      error: "模型请求失败",
      documents: { "outline.md": "# 蘅蕪\n\n黛釵", "style.md": "瀟湘" },
    });

    const entry = (id, kind, text, status = "active", extra = {}) => ({
      id,
      kind,
      text,
      quote: "蘅蕪瀟湘",
      runId: "r1",
      turn: 1,
      status,
      ...extra,
    });
    add("r1", "session.summary.updated", {
      coveredTurns: 1,
      throughSeq: 5,
      entries: [
        entry("K1", "constraint", "蘅蕪怡紅"),
        entry("K2", "decision", "瀟湘黛釵"),
        entry("K3", "open", "櫳翠"),
        entry("K4", "decision", "襲霑", "replaced", { replacedBy: "K2" }),
        entry("K5", "open", "怡紅", "closed"),
        entry("K6", "constraint", "釵黛", "dismissed"),
      ],
      progress: "蘅蕪瀟湘。",
      model: "deepseek-flash",
      usage: { inputTokens: 900, outputTokens: 100, costUsd: 0.0004 },
    });
    const source = { sessionId, runId: "r1", quote: "蘅蕪瀟湘" };
    add("r1", "decision.added", {
      id: "D1",
      kind: "constraint",
      text: "黛釵襲霑",
      source,
    });
    add("r1", "decision.added", {
      id: "D2",
      kind: "decision",
      text: "怡紅櫳翠",
    });
    add("r1", "decision.added", { id: "D3", kind: "decision", text: "翠庵" });
    add("r1", "decision.updated", { id: "D3", status: "retired" });

    const fact = (id, chapter, kind, subject, quote, extra, decision) => {
      add("r1", "fact.proposed", {
        factId: id,
        kind,
        subject,
        statement: `${subject}${quote}`,
        chapter: `chapters/${chapter}.md`,
        quote,
        ...extra,
      });
      if (decision) add("r1", `fact.${decision}`, { factId: id }, "user");
    };
    const pair = { object: "釵釵", relation: "怡紅" };
    fact(
      "f1",
      "第一章",
      "character_state",
      "黛黛",
      "瀟湘櫳翠",
      {},
      "confirmed",
    );
    fact("f2", "第一章", "relation", "黛黛", "黛釵襲霑", pair, "confirmed");
    fact("f3", "第一章", "foreshadow", "翠庵", "怡紅庵", {}, "confirmed");
    fact("f4", "第二章", "event", "蘅蕪", "瀟湘蘅蕪", {
      statement: "黛黛釵釵蘅蕪",
    });
    fact("f5", "第二章", "term", "怡紅", "黛釵怡紅", {}, "rejected");
    fact(
      "f6",
      "第二章",
      "character_state",
      "釵釵",
      "黛釵怡紅",
      {},
      "confirmed",
    );
    add("r1", "chapter.summary", {
      chapter: "chapters/第一章.md",
      text: "蘅蕪瀟湘。",
    });
  } finally {
    store.close();
  }
}
