// 整本书一次整理的真实模型检查（测试渠道，不启动界面）：12 章小说整理一遍，打印结果供人工判断。
// 用法：npm run typecheck && node scripts/facts-collect-live.mjs（使用 packages/*/dist）
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openHeadlessProject } from "./lib/headless-project.mjs";
import { redact, requireTestChannel } from "./lib/test-channel.mjs";
import { writeTestModelOverrides } from "./lib/test-models.mjs";
import { chapterFile, chapterRevisions } from "./retrieval/dataset.mjs";

const channel = requireTestChannel("整理全书真实验证");
const TIMEOUT_MS = 30 * 60_000;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-collect-live-"));
const folder = path.join(temp, "夜雨质库");
fs.mkdirSync(path.join(folder, "chapters"), { recursive: true });
if (!writeTestModelOverrides(folder, channel)) process.exit(2);
for (const [index, revisions] of chapterRevisions.entries())
  fs.writeFileSync(path.join(folder, chapterFile(index + 1)), revisions.at(-1));

/** 出现次数，从多到少。 */
const tally = (items) => {
  const counts = new Map();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
};
const line = (items) =>
  items.map(([name, count]) => `${name} ${count}`).join("，");

const began = Date.now();
let project;
let ok = false;
try {
  project = await openHeadlessProject({
    folder,
    userData: path.join(temp, "appdata"),
  });
  const { projectId, invoke } = project;
  let state = await invoke("facts.collect", { projectId, mode: "live" });
  let shown;
  while (state.running && Date.now() - began < TIMEOUT_MS) {
    if (state.running.chapter !== shown) {
      shown = state.running.chapter;
      console.log(
        `${Math.round((Date.now() - began) / 1000)} 秒  ${state.running.done}/${state.running.total}  ${shown}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
    state = await invoke("facts.collection", { projectId });
  }
  const seconds = Math.round((Date.now() - began) / 1000);
  ok = !state.running && !state.failed && state.pending.length === 0;
  if (state.running) {
    console.log("超时，已停止");
    await invoke("facts.collect.stop", { projectId });
  }
  if (state.failed)
    console.log(`失败：${state.failed.chapter}：${state.failed.reason}`);

  const { facts } = await invoke("fact.list", { projectId });
  const collected = project
    .events()
    .filter(({ type }) => type === "facts.collected")
    .map(({ payload }) => payload);
  console.log("\n【每章】");
  for (const item of collected) {
    const own = facts.filter(({ chapter }) => chapter === item.chapter);
    console.log(
      `${item.chapter}：${item.count} 条（${line(tally(own.map(({ kind }) => kind)))}），引文被拒 ${item.rejectedQuotes}，其他不合格 ${item.dropped}`,
    );
  }
  console.log(`\n【类别】${line(tally(facts.map(({ kind }) => kind)))}`);
  console.log("\n【关系】");
  for (const { subject, relation, object, chapter } of facts.filter(
    ({ kind }) => kind === "relation",
  ))
    console.log(`${chapter}  ${subject} →${relation}→ ${object}`);
  console.log(
    `\n【人物名】${line(
      tally(
        facts
          .filter(
            ({ kind }) => kind === "relation" || kind === "character_state",
          )
          .flatMap(({ subject, object }) =>
            object ? [subject, object] : [subject],
          ),
      ),
    )}`,
  );
  console.log("\n【事件与伏笔的短名】");
  for (const { kind, subject, statement } of facts.filter(
    ({ kind }) => kind === "event" || kind === "foreshadow",
  ))
    console.log(`${kind}  ${subject}：${statement}`);

  const db = new DatabaseSync(path.join(project.storage, "wordhub.sqlite"), {
    readOnly: true,
  });
  const usage = db
    .prepare(
      "SELECT SUM(input_tokens) AS input, SUM(output_tokens) AS output, SUM(cost_usd) AS cost FROM usage",
    )
    .get();
  db.close();
  const sum = (key) => collected.reduce((total, item) => total + item[key], 0);
  console.log(
    `\n共 ${facts.length} 条，引文被拒 ${sum("rejectedQuotes")} 条，其他不合格 ${sum("dropped")} 条；用时 ${seconds} 秒；输入 ${usage.input} token，输出 ${usage.output} token，费用 $${(usage.cost ?? 0).toFixed(4)}`,
  );
} catch (error) {
  console.error(redact(String(error?.stack ?? error)));
} finally {
  await project?.close();
  await fs.promises.rm(temp, { recursive: true, force: true }).catch(() => {});
}
process.exit(ok ? 0 : 1);
