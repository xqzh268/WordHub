import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { importReference } from "../../packages/runtime/src/references/index.ts";
import { projectTools } from "../../packages/runtime/src/tools/project.ts";
import { WordHubStore } from "../../packages/store/src/index.ts";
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
    const now = toBaseline(report);
    const baseline = read("baseline.json");
    expect(now.leaks).toBe(0);
    // 4,000 字符的片段加一句说明
    expect(now.longest).toBeLessThan(4100);
    // 改进检索后用 npm run eval:retrieval -- --write 更新基线。
    const lost = baseline.usable.filter((id) => !now.usable.includes(id));
    expect(lost).toEqual([]);
  });
});
