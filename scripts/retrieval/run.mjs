// 离线检索评测：不调用模型。用法：npm run eval:retrieval [-- --failures] [-- --write]
// --failures 列出没能用上的题；--write 把结果写成新的基线（baseline.json）。
import fs from "node:fs";
import path from "node:path";
import { importReference } from "../../packages/runtime/dist/references/index.js";
import { projectTools } from "../../packages/runtime/dist/tools/project.js";
import { WordHubStore } from "../../packages/store/dist/index.js";
import { QUESTIONS, verifyLabels } from "./dataset.mjs";
import { evaluate, SOURCES, toBaseline } from "./evaluate.mjs";

const problems = verifyLabels();
if (problems.length) {
  console.error(`标注有误：\n${problems.join("\n")}`);
  process.exit(1);
}
const started = Date.now();
const report = await evaluate({ WordHubStore, projectTools, importReference });
const percent = (value) => `${Math.round(value * 100)}%`;
const line = (label, item) =>
  `|${label}|${item.题数}|${percent(item.可用命中)}|${percent(item.命中)}|${percent(item.空结果)}|${item.字符中位数}|${item.字符最大值}|`;
console.log(
  `平均 ${report.ms.toFixed(1)} 毫秒，历史检索单次最多返回 ${report.longest} 字符，跨项目泄漏 ${report.leaks}\n\n|范围|题数|可用命中|命中|空结果|返回字符中位数|最大值|\n|---|---|---|---|---|---|---|`,
);
console.log(line("全部", report.total));
for (const [source, label] of Object.entries(SOURCES))
  console.log(line(label, report.bySource[source]));
console.log(line("问法含原词", report.byKind.word));
console.log(line("换了说法", report.byKind.para));
if (process.argv.includes("--failures"))
  for (const row of report.rows)
    if (row.kind !== "none" && !row.usable) {
      const { ask, answer } = QUESTIONS.find(({ id }) => id === row.id);
      console.log(`  ${row.id} ${ask} → ${answer}`);
    }
if (process.argv.includes("--write"))
  fs.writeFileSync(
    path.join(import.meta.dirname, "baseline.json"),
    `${JSON.stringify(toBaseline(report), null, 2)}\n`,
  );
console.log(`\n用时 ${((Date.now() - started) / 1000).toFixed(1)} 秒`);
