import { readFileSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import type { LatexIssue } from "@wordhub/contracts";
import { contentHash } from "@wordhub/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LatexCheckResult } from "../latex/check.js";
import type { LatexService } from "../latex/service.js";
import { fixture, waitFor } from "./test-helpers.js";

type Context = { messages: Array<{ role: string; content: unknown }> };
type Call = { name: string; args: Record<string, unknown> };
/** 按任务角色给出要调用的工具；返回字符串表示直接结束。 */
type Script = (role: string, prompt: string) => Call | string | undefined;

const CHAPTER = "chapters/5-implementation.tex";
const LEDGER = ".wordhub/bible/evidence-ledger.md";
const issue = (line: number, file = CHAPTER): LatexIssue => ({
  file,
  line,
  kind: "error",
  message: `问题${line}`,
});
const clean: LatexCheckResult = { status: "clean", issues: [] };
const issues = (...found: LatexIssue[]): LatexCheckResult => ({
  status: "issues",
  issues: found,
});

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(options: {
  checks?: LatexCheckResult[];
  check?: LatexService["check"];
  script?: Script;
  source?: string;
  kind?: "academic" | "novel";
  root?: string;
  /** 不自动批准写入。 */
  holdApproval?: boolean;
}) {
  const prompts: { role: string; prompt: string }[] = [];
  const results = [...(options.checks ?? [clean])];
  const checkLatex = vi.fn(
    options.check ??
      (async () => (results.length > 1 ? results.shift()! : results[0]!)),
  );
  const respond = (context: Context) => {
    const text = JSON.stringify(context.messages);
    const role = /任务角色：([\w.]+)/u.exec(text)?.[1] ?? "";
    const done = fauxAssistantMessage(`${role}完成。`, { stopReason: "stop" });
    if (context.messages.some((message) => message.role === "toolResult"))
      return done;
    const prompt = JSON.stringify(context.messages.at(-1)?.content);
    prompts.push({ role, prompt });
    const action =
      options.script?.(role, prompt) ??
      (role === "write"
        ? {
            name: "latex_write",
            args: {
              path: CHAPTER,
              expectedHash: null,
              content: options.source ?? "\\chapter{实现}\n正文。\n",
            },
          }
        : undefined);
    return action && typeof action === "object"
      ? fauxAssistantMessage(fauxToolCall(action.name, action.args as never), {
          stopReason: "toolUse",
        })
      : done;
  };
  const f = await fixture(respond as never, {
    checkLatex,
    root: options.root,
  });
  cleanups.push(async () => {
    f.executor.close();
    await rm(f.root, { recursive: true, force: true, maxRetries: 3 }).catch(
      () => undefined,
    );
  });
  if (!options.root) {
    await f.executor.handle({
      type: "project.create",
      name: "论文",
      folderPath: f.project,
      kind: options.kind ?? "academic",
      requestId: "create",
    });
    if (options.kind !== "novel")
      await writeFile(path.join(f.project, "chapters/1-intro.tex"), "绪论。\n");
  }
  // 审批一律通过
  const approved = new Set<unknown>();
  const timer = setInterval(() => {
    if (options.holdApproval) return;
    for (const message of f.messages)
      if (message.type === "approval.requested" && !approved.has(message)) {
        approved.add(message);
        void f.executor.handle({
          type: "run.approve",
          runId: String(message.runId),
          approved: true,
          requestId: `approve-${approved.size}`,
        } as never);
      }
  }, 5);
  cleanups.push(() => clearInterval(timer));

  const of = (type: string) => f.messages.filter((m) => m.type === type);
  return {
    ...f,
    prompts,
    checkLatex,
    of,
    nodes: () =>
      of("run.started").flatMap((m) => (m.nodeId ? [String(m.nodeId)] : [])),
    start: (prompt: string, runId = "flow") =>
      f.executor.handle({
        type: "run",
        runId,
        prompt,
        projectPath: f.project,
        mode: "mock",
      }),
    ended: () =>
      waitFor(() =>
        f.messages.some((m) =>
          /^workflow\.(finished|failed|cancelled)$/u.test(String(m.type)),
        ),
      ),
  };
}
const BASE = ["researcher", "writer", "editor", "reviewer"];

describe("写章后的编译检查", () => {
  it("干净时只记录结果，不加任务", async () => {
    const f = await setup({});
    await f.start("撰写第五章");
    await f.ended();
    expect(f.of("workflow.finished")).toHaveLength(1);
    expect(f.nodes()).toEqual(BASE);
    expect(f.of("latex.checked")).toMatchObject([
      { chapter: CHAPTER, status: "clean", round: 0, issues: [] },
    ]);
    // 没有台账文件时不提台账
    expect(f.of("ledger.checked")).toEqual([]);
  });

  it("一轮修好：提示词带行号和原文，用 latex.edit 改动后再检查", async () => {
    const f = await setup({
      checks: [issues(issue(2), issue(1, "ustcsetup.tex")), clean],
      source: "\\chapter{实现}\n变量 a_b 有误。\n",
      script: (role) =>
        role === "layout"
          ? {
              name: "latex_edit",
              args: {
                path: CHAPTER,
                expectedHash: contentHash(
                  readFileSync(path.join(f.project, CHAPTER)),
                ),
                edits: [{ old: "a_b", new: "a\\_b" }],
              },
            }
          : undefined,
    });
    await writeFile(
      path.join(f.project, "ustcsetup.tex"),
      "\\usepackage{tabularx,url}\n% \\usepackage{longtable}\n",
    );
    await f.start("撰写第五章");
    await f.ended();
    expect(f.nodes()).toEqual([...BASE, "layout-fix-1"]);
    expect(f.of("latex.checked")).toMatchObject([
      {
        status: "issues",
        round: 0,
        issues: [{ line: 2 }],
        otherIssues: [{ file: "ustcsetup.tex" }],
      },
      { status: "clean", round: 1 },
    ]);
    expect(f.of("workflow.finished")).toHaveLength(1);
    expect(await readFile(path.join(f.project, CHAPTER), "utf8")).toContain(
      "a\\_b",
    );
    const prompt = f.prompts.find(({ role }) => role === "layout")!.prompt;
    expect(prompt).toContain(`${CHAPTER} 第 2 行`);
    expect(prompt).toContain("2: 变量 a_b 有误。");
    expect(prompt).toContain("latex.edit");
    expect(prompt).toContain("tabularx、url");
    expect(prompt).not.toContain("longtable");
    expect(prompt).not.toContain("ustcsetup.tex 第");
  });

  it("两轮没修好仍正常结束，并保留剩余问题", async () => {
    const f = await setup({ checks: [issues(issue(2))] });
    await f.start("撰写第五章全流程");
    await f.ended();
    expect(f.nodes()).toEqual([
      ...BASE,
      "rework",
      "layout-fix-1",
      "layout-fix-2",
    ]);
    expect(f.of("latex.checked").map((m) => [m.status, m.round])).toEqual([
      ["issues", 0],
      ["issues", 1],
      ["issues", 2],
    ]);
    expect(f.of("workflow.finished")).toHaveLength(1);
  });

  it("修正任务失败时记录原因，不再重试，工作流仍成功", async () => {
    const f = await setup({
      checks: [issues(issue(2))],
      script: (role) => {
        if (role === "layout") throw new Error("模型不可用");
        return undefined;
      },
    });
    await f.start("撰写第五章");
    await f.ended();
    expect(f.nodes().filter((id) => id.startsWith("layout"))).toEqual([
      "layout-fix-1",
    ]);
    expect(f.of("latex.checked").at(-1)).toMatchObject({
      status: "issues",
      round: 1,
      reason: expect.stringContaining("修正任务没有完成"),
    });
    expect(f.of("workflow.finished")).toHaveLength(1);
    expect(f.of("workflow.failed")).toEqual([]);
  });

  it("跳过检查时说明原因并正常结束", async () => {
    const f = await setup({
      checks: [{ status: "skipped", reason: "项目尚未被信任", issues: [] }],
    });
    await f.start("撰写第五章");
    await f.ended();
    expect(f.of("latex.checked")).toMatchObject([
      { status: "skipped", reason: "项目尚未被信任" },
    ]);
    expect(f.of("workflow.finished")).toHaveLength(1);
  });

  it("只有模板出错时不交给编辑", async () => {
    const f = await setup({ checks: [issues(issue(1, "ustcsetup.tex"))] });
    await f.start("撰写第五章");
    await f.ended();
    expect(f.nodes()).toEqual(BASE);
    expect(f.of("latex.checked")).toMatchObject([
      { status: "issues", issues: [], otherIssues: [{ line: 1 }] },
    ]);
  });

  it("写章本身失败时不检查，工作流失败", async () => {
    const f = await setup({
      script: (role) => {
        if (role === "write") throw new Error("模型不可用");
        return undefined;
      },
    });
    await f.start("撰写第五章");
    await f.ended();
    expect(f.of("workflow.failed")).toHaveLength(1);
    expect(f.checkLatex).not.toHaveBeenCalled();
  });

  it("修正后重启，从未完成的检查接着做，不重复修正", async () => {
    let calls = 0;
    const first = await setup({
      check: async () =>
        ++calls === 1 ? issues(issue(2)) : new Promise<never>(() => undefined),
    });
    void first.start("撰写第五章");
    await waitFor(() => calls === 2);
    first.executor.close();

    const second = await setup({ root: first.root, checks: [clean] });
    await second.executor.handle({
      type: "challenge.decide",
      workflowId: "flow",
      threadId: "none",
      decision: "accept",
      requestId: "resume",
    });
    await second.ended();
    expect(second.nodes()).toEqual([]);
    expect(second.of("latex.checked")).toMatchObject([
      { chapter: CHAPTER, status: "clean", round: 1 },
    ]);
    expect(second.of("workflow.finished")).toHaveLength(1);
  });

  it("取消工作流会中止编译，不再记录检查结果", async () => {
    let signal: AbortSignal | undefined;
    const f = await setup({
      check: (_id, options) =>
        new Promise((resolve) => {
          signal = options?.signal;
          signal?.addEventListener("abort", () =>
            resolve({ status: "skipped", reason: "检查已取消", issues: [] }),
          );
        }),
    });
    void f.start("撰写第五章");
    await waitFor(() => signal !== undefined);
    await f.executor.handle({ type: "abort", runId: "flow" });
    await f.ended();
    expect(signal?.aborted).toBe(true);
    expect(f.of("workflow.cancelled")).toHaveLength(1);
    expect(f.of("workflow.finished")).toEqual([]);
    expect(f.of("latex.checked")).toEqual([]);
  });

  it("取消时连同等待审批的 Agent 一起停止，不写入文件", async () => {
    const f = await setup({ holdApproval: true });
    void f.start("撰写第五章");
    await waitFor(() => f.of("approval.requested").length > 0);
    await f.executor.handle({ type: "abort", runId: "flow" });
    await f.ended();
    expect(f.of("workflow.cancelled")).toHaveLength(1);
    expect(f.of("run.aborted")).toHaveLength(1);
    expect(f.nodes()).toEqual(["researcher", "writer"]);
    await expect(readFile(path.join(f.project, CHAPTER))).rejects.toThrow();
  });

  it("小说项目与 Markdown 学术项目不受影响", async () => {
    const novel = await setup({
      kind: "novel",
      script: (role) =>
        role === "write"
          ? {
              name: "doc_write",
              args: { path: "chapters/第三章.md", content: "正文。" },
            }
          : undefined,
    });
    await novel.start("写第三章");
    await novel.ended();
    const markdown = await setup({
      script: (role) =>
        role === "write"
          ? {
              name: "doc_write",
              args: { path: "manuscript/第五章.md", content: "正文。" },
            }
          : undefined,
    });
    await rm(path.join(markdown.project, "chapters/1-intro.tex"));
    await writeFile(path.join(markdown.project, LEDGER), "| C-01 | x |");
    await markdown.start("撰写第五章");
    await markdown.ended();
    for (const f of [novel, markdown]) {
      expect(f.of("workflow.finished")).toHaveLength(1);
      expect(f.checkLatex).not.toHaveBeenCalled();
      expect(f.of("latex.checked")).toEqual([]);
      expect(f.of("ledger.checked")).toEqual([]);
    }
  });
});

describe("单独检查排版", () => {
  it("指明章号只看该章，没指明则覆盖全部章节", async () => {
    const found = issues(issue(1), issue(1, "chapters/1-intro.tex"));
    for (const [prompt, own] of [
      ["检查排版 第五章", 1],
      ["检查排版", 2],
    ] as const) {
      const f = await setup({ checks: [found, clean] });
      await writeFile(path.join(f.project, CHAPTER), "正文。\n");
      await f.start(prompt);
      await f.ended();
      expect(f.nodes()).toEqual(["layout-fix-1"]);
      expect(f.of("latex.checked")[0]?.issues).toHaveLength(own);
      expect(f.of("workflow.finished")).toHaveLength(1);
    }
  });

  it("指明的章节不存在时说明原因", async () => {
    const f = await setup({});
    await f.start("检查排版 chapters/9-none.tex");
    await f.ended();
    expect(f.checkLatex).not.toHaveBeenCalled();
    expect(f.of("latex.checked")).toMatchObject([
      { status: "skipped", reason: expect.stringContaining("没有找到") },
    ]);
  });
});

describe("台账同步", () => {
  const rows = (from: number, to: number) =>
    Array.from(
      { length: to - from + 1 },
      (_, index) => `| C-${from + index} | 论断 |`,
    ).join("\n");
  const HEADER = "| 编号 | 论断 |\n|---|---|\n| C-01 | 旧 |";
  const register = (project: string, prompt: string): Call => {
    const text = readFileSync(path.join(project, LEDGER), "utf8");
    const ids = [...prompt.matchAll(/登记编号 (C-\d+)/gu)].map((m) => m[1]);
    const last = text.trimEnd().split("\n").at(-1)!;
    return {
      name: "bible_edit",
      args: {
        path: "evidence-ledger.md",
        expectedHash: contentHash(Buffer.from(text)),
        edits: [
          {
            old: last,
            new: [last, ...ids.map((id) => `| ${id} | 新 |`)].join("\n"),
          },
        ],
      },
    };
  };

  it("一批登记完：写章后自动进行，提示词附正文节选", async () => {
    const f = await setup({
      source: "调度器只读状态。% 依据 C-28 至 C-30\n",
      script: (role, prompt) =>
        role === "ledger" ? register(f.project, prompt) : undefined,
    });
    await writeFile(path.join(f.project, LEDGER), HEADER);
    await f.start("撰写第五章");
    await f.ended();
    expect(f.nodes()).toEqual([...BASE, "ledger-sync"]);
    expect(f.of("ledger.checked")).toMatchObject([
      {
        chapter: CHAPTER,
        status: "synced",
        missing: [],
        registered: ["C-28", "C-29", "C-30"],
        added: 3,
      },
    ]);
    const prompt = f.prompts.find(({ role }) => role === "ledger")!.prompt;
    expect(prompt).toContain("调度器只读状态。");
    expect(prompt).toContain("bible.edit");
    expect(prompt).toContain("待核对");
  });

  it("超过 20 项分批，最多三批，剩下的写进说明", async () => {
    const f = await setup({
      source: "论断。% C-10 至 C-79\n",
      script: (role, prompt) =>
        role === "ledger" ? register(f.project, prompt) : undefined,
    });
    await writeFile(path.join(f.project, LEDGER), HEADER);
    await f.start("撰写第五章");
    await f.ended();
    expect(f.nodes().slice(BASE.length)).toEqual([
      "ledger-sync-1",
      "ledger-sync-2",
      "ledger-sync-3",
    ]);
    const [checked] = f.of("ledger.checked");
    expect(checked).toMatchObject({ status: "partial", added: 60 });
    expect(checked?.missing).toHaveLength(10);
    expect(checked?.missing).toContain("C-79");
  });

  it("任务失败或没有登记都不影响章节成功", async () => {
    for (const [fail, status] of [
      [true, "failed"],
      [false, "partial"],
    ] as const) {
      const f = await setup({
        source: "论断。% C-28\n",
        script: (role) => {
          if (role === "ledger" && fail) throw new Error("模型不可用");
          return undefined;
        },
      });
      await writeFile(path.join(f.project, LEDGER), HEADER);
      await f.start("撰写第五章");
      await f.ended();
      expect(f.of("ledger.checked")).toMatchObject([
        { status, missing: ["C-28"], added: 0 },
      ]);
      expect(f.of("workflow.finished")).toHaveLength(1);
    }
  });

  it("单独同步：逐章处理，已同步过的“待登记”不重复交办", async () => {
    const f = await setup({
      script: (role, prompt) =>
        role === "ledger"
          ? register(f.project, `${prompt}登记编号 C-50`)
          : undefined,
    });
    await writeFile(path.join(f.project, LEDGER), `${HEADER}\n${rows(28, 29)}`);
    await writeFile(path.join(f.project, CHAPTER), "已有论断。% C-28\n");
    await writeFile(
      path.join(f.project, "chapters/1-intro.tex"),
      "新论断。% 待登记\n",
    );
    await f.start("同步台账");
    await f.ended();
    expect(f.nodes()).toEqual(["ledger-sync-1-intro"]);
    expect(f.of("ledger.checked")).toMatchObject([
      {
        chapter: "chapters/1-intro.tex",
        status: "synced",
        added: 1,
        unregistered: [{ line: 1, excerpt: "新论断。" }],
      },
      { chapter: CHAPTER, status: "clean" },
    ]);
    expect(f.checkLatex).not.toHaveBeenCalled();

    f.messages.length = 0;
    await f.start("同步台账 第一章", "again");
    await f.ended();
    expect(f.nodes()).toEqual([]);
    expect(f.of("ledger.checked")).toMatchObject([{ status: "clean" }]);
  });

  it("没有台账时说明原因", async () => {
    const f = await setup({});
    await f.start("同步台账");
    await f.ended();
    expect(f.of("ledger.checked")).toMatchObject([
      { status: "failed", reason: "项目里没有证据台账" },
    ]);
  });
});
