import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { NOVEL_PROJECT_TYPE } from "@wordhub/novel";
import { describe, expect, it } from "vitest";
import { definitionFor, workflowRoute } from "./routing.js";

describe("小说工作流资源", () => {
  it("从调用方工作区读取声明中的工作流，每次使用独立定义", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "wordhub-workflows-"));
    try {
      const directory = path.join(root, NOVEL_PROJECT_TYPE.workflows.directory);
      await mkdir(directory, { recursive: true });
      await writeFile(
        path.join(
          directory,
          NOVEL_PROJECT_TYPE.workflows.files["write-chapter"],
        ),
        JSON.stringify({ id: "write-chapter", label: "自定义写作", nodes: [] }),
        "utf8",
      );

      const first = await definitionFor(root, "write-chapter");
      expect(first.label).toBe("自定义写作");
      first.nodes.push({
        id: "review",
        agent: "reviewer",
        kind: "review",
        status: "pending",
        dependencies: [],
      });
      const second = await definitionFor(root, "write-chapter");
      expect(second.nodes).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("全体协作按已有角色顺序咨询，最后由纲领汇总", async () => {
    const definition = await definitionFor(process.cwd(), "all");
    expect(definition.nodes.map(({ agent }) => agent)).toEqual([
      "writer",
      "editor",
      "reviewer",
      "observer",
      "planner",
    ]);
    expect(definition.nodes.at(-1)?.dependencies).toEqual([
      "writer",
      "editor",
      "reviewer",
      "observer",
    ]);
  });
});

describe("排版检查与台账同步路由", () => {
  it.each([
    ["检查排版 chapters/5-implementation.tex", "check-layout"],
    ["排版检查：第五章", "check-layout"],
    ["检查编译第5章", "check-layout"],
    ["请检查排版", "check-layout"],
    ["同步台账 chapters/4-design.tex", "sync-ledger"],
    ["同步台账", "sync-ledger"],
    ["检查第三章引用", "review-section"],
    ["检查编译原理一章的引用", "review-section"],
    ["请评审第五章的排版", "review-section"],
    ["撰写第三章，写完检查排版", "write-section"],
    ["撰写第三章全流程", "write-section-full"],
    ["定稿第三章", "finalize-section"],
    ["怎么同步台账？", undefined],
  ])("学术项目：%s", (prompt, route) => {
    expect(workflowRoute({ prompt }, "academic")).toBe(route);
  });

  it("小说项目不识别；点名 Agent 时不进工作流", () => {
    expect(workflowRoute({ prompt: "检查排版" }, "novel")).toBeUndefined();
    expect(workflowRoute({ prompt: "同步台账" }, "novel")).toBeUndefined();
    expect(
      workflowRoute({ prompt: "检查排版", agentId: "editor" }, "academic"),
    ).toBeUndefined();
  });

  it("单独发起的工作流可以加载，节点由协调器补充", async () => {
    for (const id of ["check-layout", "sync-ledger"] as const)
      expect(
        (await definitionFor(process.cwd(), id, "academic")).nodes,
      ).toEqual([]);
  });
});

describe("英文指令", () => {
  it.each([
    ["Write chapter 3", "write-chapter"],
    ["please draft the opening of chapter twelve", "write-chapter"],
    ["Review chapter 2", "review-only"],
    ["Finalise chapters/第三章.md", "finalize-chapter"],
    ["Run the full workflow for chapter 4", "write-chapter-full"],
    ["Can you explain chapter 3?", undefined],
    ["I finalize drafts slowly", undefined],
    ["Rewrite the review of chapter 3", undefined],
  ])("小说：%s", (prompt, workflow) => {
    expect(workflowRoute({ prompt })).toBe(workflow);
  });

  it.each([
    ["Write the introduction", "write-section"],
    ["Draft section 3", "write-section"],
    ["Review the related work", "review-section"],
    ["Finalize manuscript/第一章.md", "finalize-section"],
    ["What is an introduction?", undefined],
  ])("学术：%s", (prompt, workflow) => {
    expect(workflowRoute({ prompt }, "academic")).toBe(workflow);
  });
});
