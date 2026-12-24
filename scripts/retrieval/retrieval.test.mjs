import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { importReference } from "../../packages/runtime/src/references/index.ts";
import { projectTools } from "../../packages/runtime/src/tools/project.ts";
import { WordHubStore } from "../../packages/store/src/index.ts";
import { bestWindow, latestOnly, passages, terms } from "./candidates.mjs";
import { QUESTIONS, verifyLabels } from "./dataset.mjs";
import { evaluate, toBaseline } from "./evaluate.mjs";

const read = (name) =>
  JSON.parse(fs.readFileSync(path.join(import.meta.dirname, name), "utf8"));

describe("检索评测集", () => {
  it("题量与来源分布达标", () => {
    const answered = QUESTIONS.filter((item) => item.kind !== "none");
    expect(answered.length).toBeGreaterThanOrEqual(60);
    expect(QUESTIONS.length - answered.length).toBeGreaterThanOrEqual(8);
    for (const source of ["chapter", "history", "thesis", "reference"])
      expect(
        answered.filter((item) => item.source === source).length,
      ).toBeGreaterThanOrEqual(10);
  });

  it("每个答案原句只出现在标注的条目里", () => {
    expect(verifyLabels()).toEqual([]);
  });

  it("每题都有录制的查询词，且问法没有变过", () => {
    const { queries } = read("queries.json");
    for (const { id, ask } of QUESTIONS) {
      expect(queries[id]?.ask).toBe(ask);
      expect(queries[id].calls.length).toBeGreaterThan(0);
    }
  });

  it("正式工具不比基线差，也没有跨项目泄漏", async () => {
    const report = await evaluate({
      WordHubStore,
      projectTools,
      importReference,
    });
    const now = toBaseline(report).现状;
    const baseline = read("baseline.json").现状;
    expect(now.leaks).toBe(0);
    // 改进检索后用 npm run eval:retrieval -- --write 更新基线。
    const lost = baseline.usable.filter((id) => !now.usable.includes(id));
    expect(lost).toEqual([]);
  });
});

describe("候选方案的取词与摘录", () => {
  it("中文取双字，英文数字取整词", () => {
    expect(terms("木匣是 K12 吗")).toEqual(["木匣", "匣是", "k12", "吗"]);
  });

  it("单字查询也能命中", () => {
    const search = passages([{ id: "1", where: "第三章", text: "篙断了。" }]);
    expect(search("篙")).toBe("【第三章】篙断了。");
    expect(search("橹")).toBe("");
  });

  it("摘录命中最多的一段", () => {
    const text = `${"无关。".repeat(200)}木匣里只剩半块虎符。${"无关。".repeat(200)}`;
    expect(bestWindow(text, ["木匣", "虎符"], 100)).toContain("虎符");
  });

  it("同一文件只留最后一次修订", () => {
    const list = [
      { id: "1", file: "a", text: "旧" },
      { id: "2", text: "对话" },
      { id: "3", file: "a", text: "新" },
    ];
    expect(latestOnly(list).map((item) => item.id)).toEqual(["2", "3"]);
  });
});
