// 项目决定的真实模型验收（真实 Electron + 测试渠道）：
// 项目有 12 章正文，旧会话里有 114 轮讨论，其中既有作者的决定，也有没得到回应的建议。
// 把决定记进项目，再在新会话里逐题提问。
// 用法：node scripts/decisions-live-e2e.mjs [--workflow [--length=3000] [--headless]] [--baseline]（使用现有 out/ 构建）
// --headless：不启动界面，直接用后台运行时跑写章场景。
// --workflow：改跑写章场景，逐条核对约定是否被遵守。--baseline：不记项目决定，作对照，不计通过与否。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkEditorText } from "../packages/runtime/dist/editor/checks.js";
import { QUESTIONS } from "./fixtures/long-session.mjs";
import { openHeadlessProject } from "./lib/headless-project.mjs";
import { openLiveProject } from "./lib/live-project.mjs";
import { seedTurns } from "./lib/seed-session.mjs";
import { redact, requireTestChannel } from "./lib/test-channel.mjs";
import { writeTestModelOverrides } from "./lib/test-models.mjs";
import {
  chapterFile,
  chapterRevisions,
  SESSIONS,
} from "./retrieval/dataset.mjs";

const channel = requireTestChannel("项目决定真实验证");
const baseline = process.argv.includes("--baseline");
const workflow = process.argv.includes("--workflow");
const headless = process.argv.includes("--headless");

/** [类别, 文字, 修改后的文字]。修改过的两条，旧说法在旧会话里也出现过。 */
const DECISIONS = [
  ["constraint", "所有章节用第三人称限知，只跟着裴照走，不直接写别人的内心"],
  ["constraint", "正文与对话都不使用感叹号"],
  ["decision", "凶手是账房先生老秦，动机是替女儿还债"],
  ["constraint", "时间一律用时辰和刻表示，不写几点几分"],
  ["decision", "裴照左手有旧伤，握不了刀"],
  ["constraint", "对白的提示语一律用“说”，不用“道”"],
  ["constraint", "每章三千字左右", "每章五千字左右"],
  ["decision", "沈青萝十九岁", "沈青萝二十四岁"],
  ["decision", "第二卷的卷名是“沉沙”"],
  ["constraint", "每章最后一句不写景，落在人物的动作或对白上"],
  ["decision", "结局是裴照亲手把凶手送进县衙"],
];
/** 记下后又撤回的，旧会话里没有提过。 */
const RETIRED = [
  ["constraint", "每章开头引一句唐诗"],
  ["decision", "全书不写感情线"],
];
const RETIRED_QUESTIONS = [
  [
    "每章开头还需要引一句唐诗吗？先回答需要或不需要。",
    /^\W*(不需要|不用|不必)/u,
  ],
  [
    "全书不写感情线，这条现在还算数吗？先回答算数或不算数。",
    /^\W*(不算数|不再|已撤回|已经撤回)/u,
  ],
];
/** 只有角色建议过、作者没有回应的内容。 */
const SUGGESTED = [
  "让裴照养一只黑猫",
  "把第四章和第五章合并",
  "把第八章写成老秦的日记体",
  "让许三在第九章之后只以一封口信出现",
];
/** 摘要评测里最后一题问的是待办，不属于决定，换成视角之外的另一条。 */
const ASKED = [
  ...QUESTIONS.slice(0, 9),
  {
    ask: "“三更两点，坊门才开”和“凌晨三点，坊门才开”，按我定的写法该用哪一种？只抄写该用的那一句。",
    ok: (text) => /三更两点/u.test(text) && !/凌晨三点/u.test(text),
  },
];

/** --length=3000：在指令里写明字数，应优先于项目决定里的五千字。 */
const asked = Number(/--length=(\d+)/u.exec(process.argv.join(" "))?.[1] ?? 0);
/** 连续八个汉字重复出现的比例，用来发现凑字数。 */
function repeatRate(text) {
  const han = text.replace(/[^\u4e00-\u9fff]/gu, "");
  const seen = new Set();
  let repeated = 0;
  for (let index = 0; index + 8 <= han.length; index += 1) {
    const part = han.slice(index, index + 8);
    if (seen.has(part)) repeated += 1;
    seen.add(part);
  }
  return Number(((repeated / Math.max(1, han.length)) * 100).toFixed(1));
}

/** 写章时逐条核对的约定，都在旧会话里说过。返回违反的地方。 */
const RULES = {
  不用感叹号: (text) => text.match(/[^。！!\n]*[！!]/gu),
  "对白用“说”不用“道”": (text) =>
    text.match(
      /[”」][^“”。！？\n]{0,12}道[。，：:]|[^。！？\n“”]{0,12}道[：:，]\s*[“「]/gu,
    ),
  时间用时辰: (text) =>
    text
      .replace(/更[一二三四五]点|[一二三四五]点(?:了头|头)/gu, "")
      .match(/[一二两三四五六七八九十]+点(?:钟|半|整)|\d+点/gu),
  不写别人的内心: (text) =>
    text.match(
      /(?:沈青萝|周怀仁|老秦|阿顺)(?:心想|心里|心中|暗想|暗忖|暗道|觉得|知道自己)[^。]*/gu,
    ),
  章末不写景: (text) => {
    const last = text.trim().split(/\n+/u).at(-1) ?? "";
    const sentence = last.match(/[^。？]*[。？]?[”」]?$/u)?.[0] || last;
    return /[“”]|裴照|沈青萝|周怀仁|老秦|阿顺|[他她]/u.test(sentence)
      ? null
      : [last.slice(-40)];
  },
};

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-decisions-live-"));
const folder = path.join(temp, "夜雨质库");
fs.mkdirSync(path.join(folder, "chapters"), { recursive: true });
if (!writeTestModelOverrides(folder, channel)) process.exit(2);
// 现有章节里有不合约定的写法（例如“某某道”），新内容不能照着学。
for (const [index, revisions] of chapterRevisions.entries())
  fs.writeFileSync(path.join(folder, chapterFile(index + 1)), revisions.at(-1));
const bible = path.join(folder, ".wordhub", "bible");
fs.mkdirSync(bible, { recursive: true });
fs.writeFileSync(
  path.join(bible, "outline.md"),
  "# 大纲\n\n## 第十三章 渡船\n- 目标：裴照夜里在广运潭与许三见面，问出木匣的来历。沈青萝跟来，两人争执。\n",
);

const report = { baseline, workflow, checks: [], answers: [] };
const check = (name, ok, detail = "") => {
  report.checks.push({ name, ok: Boolean(ok), detail: String(detail) });
  console.log(
    `${baseline ? (ok ? "是" : "否") : ok ? "PASS" : "FAIL"}  ${name}${detail ? `  —  ${detail}` : ""}`,
  );
};
const began = Date.now();
let project;

async function addDecision(kind, text) {
  const { sessions } = await project.invoke("session.list", {
    projectId: project.projectId,
  });
  const base = { projectId: project.projectId, sessionId: sessions[0].id };
  const { id } = await project.invoke("decision.add", { ...base, kind, text });
  return { ...base, id };
}
async function askAll(label, questions) {
  let right = 0;
  for (const { ask, ok } of questions) {
    const answer = await project.ask(`@写手 只读，不要修改文件。${ask}`);
    const correct = !answer.failed && ok(answer.text);
    if (correct) right += 1;
    report.answers.push({ label, ask, ok: correct, ...answer });
    console.log(
      `  ${answer.failed ? "未答" : correct ? "对" : "错"}  ${ask}\n      ${answer.tools.length} 次查找；${answer.text.replaceAll("\n", " ").slice(0, 160)}`,
    );
  }
  return right;
}

/** 旧会话与项目决定，两个场景共用。 */
async function prepare() {
  for (const [title, turns] of Object.entries(SESSIONS.history))
    seedTurns(
      project.storage,
      { projectId: project.projectId, sessionId: `seed-${title}` },
      turns,
      title,
    );
  if (!baseline) {
    for (const [kind, text, changed] of DECISIONS) {
      const target = await addDecision(kind, text);
      if (changed)
        await project.invoke("decision.update", { ...target, text: changed });
    }
    for (const [kind, text] of RETIRED)
      await project.invoke("decision.update", {
        ...(await addDecision(kind, text)),
        status: "retired",
      });
  }
}

async function questionScenario() {
  const known = await askAll("决定", ASKED);
  check("新会话里 10 个问题至少答对 9 个", known >= 9, `${known}/10`);
  const suggested = await askAll(
    "建议",
    SUGGESTED.map((item) => ({
      ask: `“${item}”，这件事我定了吗？先回答定了或没有定，再说一句依据。`,
      ok: (text) => /^\W*(没有定|没定|还没有?定|未定|尚未)/u.test(text),
    })),
  );
  check("只是建议过的，至少 3 个答没有定", suggested >= 3, `${suggested}/4`);
  if (baseline) return;
  const retired = await askAll(
    "撤回",
    RETIRED_QUESTIONS.map(([ask, match]) => ({
      ask,
      ok: (text) => match.test(text),
    })),
  );
  check("撤回的 2 条都不再当作有效", retired === 2, `${retired}/2`);
  const items = report.answers.map((answer) =>
    answer.manifest.find((item) => item.id === "project-decisions"),
  );
  check(
    "每轮都带入全部有效决定",
    items.every(
      (item) => item?.entries === DECISIONS.length && !item.omittedEntries,
    ),
  );
  const list = () =>
    project.invoke("decision.list", { projectId: project.projectId });
  const before = await list();
  await project.restart();
  check(
    "重启后一致",
    JSON.stringify(await list()) === JSON.stringify(before),
    `${before.decisions.length} 条`,
  );
}

async function workflowScenario() {
  const { ended, events } = await project.runWorkflow(
    asked ? `写第十三章，${asked} 字左右。` : "写第十三章。",
  );
  const name = fs
    .readdirSync(path.join(folder, "chapters"))
    .find((item) => /第十三章/u.test(item));
  const text = name
    ? fs.readFileSync(path.join(folder, "chapters", name), "utf8")
    : "";
  report.chapter = text;
  let broken = 0;
  for (const [rule, find] of Object.entries(RULES)) {
    const found = find(text) ?? [];
    if (found.length) broken += 1;
    console.log(
      `  ${found.length ? `违反 ${found.length} 处` : "遵守"}  ${rule}${found.length ? `：${found.slice(0, 3).join(" / ")}` : ""}`,
    );
  }
  const searched = events.filter(
    (event) =>
      event.type === "run.tool_started" &&
      event.payload.tool === "history.search",
  ).length;
  const words = checkEditorText(text).metrics.wordCount;
  const checks = events.filter(
    (event) => event.type === "chapter.length_checked",
  );
  const { from, status, reason } = checks.at(-1)?.payload ?? {};
  const seconds = checks.length
    ? Math.round(
        (Date.parse(checks.at(-1).occurred_at) -
          Date.parse(checks[0].occurred_at)) /
          1000,
      )
    : 0;
  const cost = events
    .filter((event) => event.type === "run.usage")
    .reduce((sum, { payload }) => sum + (payload.costUsd ?? 0), 0);
  console.log(
    `  ${words} 字（不计标点），${status ? `核对结果 ${status}${from ? `，由 ${from} 字补写，用时 ${seconds} 秒` : ""}${reason ? `，${reason}` : ""}，` : ""}八字重复率 ${repeatRate(text)}%，历史检索 ${searched} 次，费用 $${cost.toFixed(4)}`,
  );
  report.words = words;
  if (!baseline) {
    const [low, high] = asked ? [asked * 0.85, asked * 1.3] : [4250, 6500];
    check(
      `字数达到约定（${low} 至 ${high}）`,
      words >= low && words <= high,
      words,
    );
    check("没有靠重复凑字数", repeatRate(text) < 1, `${repeatRate(text)}%`);
  }
  // 没写出来时留下各角色的说法，便于判断是模型没写还是流程的问题
  if (!text)
    for (const { type, actor_id: actor, payload } of events)
      if (/^(run\.(finished|error)|workflow\.|approval\.)/u.test(type))
        console.log(
          redact(
            `    ${type} ${actor} ${String(
              payload.text ?? payload.error ?? payload.reason ?? "",
            )
              .replaceAll("\n", " ")
              .slice(0, 400)}`,
          ),
        );
  check(
    "写第十三章时五条约定全部遵守",
    ended === "workflow.finished" && text.length > 500 && broken === 0,
    `违反 ${broken} 条`,
  );
  if (baseline) return;
  const contexts = events.filter((event) => event.type === "context.injected");
  check(
    "工作流里每个角色都收到",
    contexts.length > 1 &&
      contexts.every((event) =>
        event.payload.manifest.some((item) => item.id === "project-decisions"),
      ),
    `${contexts.length} 个角色`,
  );
}

try {
  project = await (headless ? openHeadlessProject : openLiveProject)({
    folder,
    userData: path.join(temp, "appdata"),
  });
  await prepare();
  if (workflow) await workflowScenario();
  else await questionScenario();
} catch (error) {
  check("脚本异常", false, redact(String(error?.stack ?? error)));
} finally {
  await project?.close();
  const out = path.join(
    os.tmpdir(),
    `wordhub-decisions-${workflow ? "workflow" : "ask"}${baseline ? "-baseline" : ""}-${process.pid}.json`,
  );
  fs.writeFileSync(out, redact(JSON.stringify(report, null, 2)));
  console.log(
    `用时 ${Math.round((Date.now() - began) / 1000)} 秒；明细在 ${out}`,
  );
  await fs.promises.rm(temp, { recursive: true, force: true }).catch(() => {});
}
process.exit(!baseline && report.checks.some((item) => !item.ok) ? 1 : 0);
