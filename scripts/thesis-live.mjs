// M7.5：用真实模型在独立的论文项目里分步写作，数据目录可跨次复用，便于接着上次继续。
// 用法：node scripts/thesis-live.mjs --paper <论文目录> --data <数据目录> [--mount <只读资料目录>]
//        [--context <把测试模型的窗口设成多少 token>] [--prompt <指令>]... [--compile <导出的 PDF>] [--report <报告.json>]
// 审批自动通过，所以只能指向测试用论文目录；挂载目录由应用保证只读，脚本另行核对没有变化。
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { _electron } from "playwright";
import { closeApp } from "./lib/close-app.mjs";
import { electronBinary, mainArgs } from "./lib/electron-target.mjs";
import {
  cleanAppEnv,
  isTestModel,
  prepareChannel,
  redact,
  requireTestChannel,
} from "./lib/test-channel.mjs";
import { writeTestModelOverrides } from "./lib/test-models.mjs";

const { values: args } = parseArgs({
  options: {
    paper: { type: "string" },
    data: { type: "string" },
    mount: { type: "string" },
    context: { type: "string" },
    prompt: { type: "string", multiple: true, default: [] },
    compile: { type: "string" },
    report: { type: "string" },
    timeout: { type: "string", default: "2400" },
  },
});
if (!args.paper || !args.data)
  throw new Error("需要 --paper <论文目录> 与 --data <数据目录>");
const channel = requireTestChannel("论文写作");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const paper = path.resolve(args.paper);
const data = path.resolve(args.data);
const mount = args.mount && path.resolve(args.mount);
const channelEnv = prepareChannel(data, channel);
writeTestModelOverrides(paper, channel);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** 挂载目录是 Git 仓库时，用提交号加工作区差异确认运行前后没有变化。 */
const mountState = () => {
  if (!mount) return "";
  const git = (...rest) =>
    execFileSync("git", ["-C", mount, ...rest], {
      encoding: "utf8",
      maxBuffer: 1 << 28,
    });
  return git("rev-parse", "HEAD") + git("status", "--porcelain") + git("diff");
};
const projectsDir = path.join(data, "projects");
function events(after = 0) {
  if (!fs.existsSync(projectsDir)) return [];
  const id = fs
    .readdirSync(projectsDir)
    .find((name) =>
      fs.existsSync(path.join(projectsDir, name, "wordhub.sqlite")),
    );
  if (!id) return [];
  const database = new DatabaseSync(
    path.join(projectsDir, id, "wordhub.sqlite"),
    { readOnly: true },
  );
  try {
    return database
      .prepare("SELECT * FROM events WHERE seq > ? ORDER BY seq")
      .all(after)
      .map((row) => ({ ...row, payload: JSON.parse(row.payload_json) }));
  } finally {
    database.close();
  }
}

/** 每次角色运行一行：用了什么工具、单次请求输入最大到多少、是否断流或报错。 */
function summarize(slice) {
  const runs = new Map();
  for (const event of slice) {
    if (!event.run_id) continue;
    if (event.type === "run.started")
      runs.set(event.run_id, {
        agent: event.payload.agentId ?? event.actor_id,
        model: event.payload.model,
        tools: {},
        requests: 0,
        maxInput: 0,
        output: 0,
        costUsd: 0,
        retries: 0,
        compactions: [],
        failedTools: 0,
        repeatedWrites: 0,
        writes: new Set(),
        end: "",
      });
    const run = runs.get(event.run_id);
    if (!run) continue;
    const { payload } = event;
    if (event.type === "run.tool_started")
      run.tools[payload.tool] = (run.tools[payload.tool] ?? 0) + 1;
    if (event.type === "run.tool_finished" && payload.ok === false)
      run.failedTools += 1;
    if (event.type === "run.stream_retry") run.retries += 1;
    if (event.type === "run.context_compacted")
      run.compactions.push({
        reason: payload.reason,
        method: payload.method,
        before: payload.beforeTokens,
        after: payload.afterTokens,
        summary: payload.summary,
      });
    // 压缩后忘了已经写过，会把同样的内容再提交一次
    if (
      event.type === "run.tool_started" &&
      /\.(write|propose|edit)$/u.test(payload.tool)
    ) {
      const key = JSON.stringify([payload.tool, payload.args]);
      run.repeatedWrites += run.writes.has(key) ? 1 : 0;
      run.writes.add(key);
    }
    if (event.type === "run.usage") {
      const usage = payload.usage ?? {};
      run.requests += 1;
      run.maxInput = Math.max(
        run.maxInput,
        (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0),
      );
      run.output += usage.output ?? 0;
      run.costUsd += payload.costUsd ?? usage.cost?.total ?? 0;
    }
    if (/^run\.(finished|error|aborted|interrupted)$/u.test(event.type))
      run.end =
        event.type.slice(4) + (payload.error ? `：${payload.error}` : "");
  }
  return [...runs.values()].map(({ writes, ...run }) => run);
}

const before = mountState();
const report = { startedAt: new Date().toISOString(), turns: [] };
let failed = false;
const app = await _electron.launch({
  executablePath: electronBinary,
  args: [...mainArgs(root), `--user-data-dir=${data}`],
  cwd: root,
  env: { ...cleanAppEnv(), ...channelEnv, WORDHUB_WORKSPACE_ROOT: root },
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  await page
    .getByTestId("worker-status")
    .filter({ hasText: "待命" })
    .waitFor({ timeout: 30_000 });
  const chooseFolder = (folder) =>
    app.evaluate(({ dialog }, chosen) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [chosen],
      });
    }, folder);
  const invoke = (command, payload) =>
    page.evaluate(
      ([name, body]) => window.wordhub.invoke(name, body),
      [command, payload],
    );

  // 首次运行建项目并挂载；以后直接接着上次的项目
  if (events().length === 0) {
    await chooseFolder(paper);
    await page.getByTestId("new-project").click();
    await page.getByTestId("new-project-kind").selectOption("academic");
    await page.getByTestId("new-project-choose-folder").click();
  }
  await page.getByTestId("academic-workspace").waitFor();
  const { projectId } = await invoke("workspace.getSnapshot");
  const config = await invoke("academic.getConfig", { projectId });
  if (mount && config.mounts.length === 0) {
    await chooseFolder(mount);
    await invoke("academic.chooseMount", {
      projectId,
      label: path.basename(mount),
    });
  }

  if (args.context)
    await invoke("settings.setModelContext", {
      provider: channel.id,
      model: channel.model,
      contextWindow: Number(args.context),
    });

  for (const prompt of args.prompt) {
    const began = Date.now();
    const lastSeq = events().at(-1)?.seq ?? 0;
    console.log(`\n> ${prompt.slice(0, 80)}`);
    await page.getByTestId("composer-input").fill(prompt);
    await page.getByTestId("send").click();
    await page.getByTestId("stop").waitFor();
    let approvals = 0;
    let timedOut = false;
    while ((await page.getByTestId("stop").count()) > 0) {
      if (Date.now() - began > Number(args.timeout) * 1000) {
        timedOut = true;
        await page.getByTestId("stop").click();
        break;
      }
      const clicked = await page
        .locator(".approval:not(.resolved) .btn-primary")
        .last()
        .click({ timeout: 500 })
        .then(
          () => true,
          () => false,
        );
      if (clicked) approvals += 1;
      await sleep(500);
    }
    await sleep(1000);
    const slice = events(lastSeq);
    const runs = summarize(slice);
    const of = (type) => slice.filter((event) => event.type === type);
    const turn = {
      prompt,
      seconds: Math.round((Date.now() - began) / 1000),
      timedOut,
      approvals,
      runs,
      challenges: of("challenge.raise").map((event) => event.payload),
      facts: of("fact.proposed").length,
      workflow: slice
        .filter((event) => /^workflow\.(finished|failed)$/u.test(event.type))
        .map((event) => event.type),
      reply: of("run.finished").at(-1)?.payload.text ?? "",
    };
    report.turns.push(turn);
    const broken =
      timedOut ||
      runs.length === 0 ||
      turn.workflow.includes("workflow.failed") ||
      runs.some(
        (run) => run.end !== "finished" || !isTestModel(run.model, channel),
      );
    failed ||= broken;
    console.log(
      `${broken ? "FAIL" : "PASS"} ${turn.seconds} 秒，审批 ${approvals}，质询 ${turn.challenges.length}，待确认记录 ${turn.facts}，${turn.workflow.join(",") || "单角色"}`,
    );
    for (const run of runs)
      console.log(
        `  ${run.agent} ${run.end || "未结束"}｜请求 ${run.requests}｜单次输入最大 ${run.maxInput}｜输出 ${run.output}｜断流重发 ${run.retries}｜压缩 ${run.compactions.map((item) => `${item.before}→${item.after}(${item.method})`).join("、") || 0}｜重复写入 ${run.repeatedWrites}｜工具失败 ${run.failedTools}｜$${run.costUsd.toFixed(4)}｜${Object.entries(
          run.tools,
        )
          .map(([tool, count]) => `${tool}×${count}`)
          .join(" ")}`,
      );
    if (broken) break;
  }

  if (args.compile && !failed) {
    const target = path.resolve(args.compile);
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, target);
    // 真实模式只认应用自己下载并校验过的引擎
    const engine = await invoke("latex.engineStatus");
    if (engine.state !== "ready") {
      console.log("安装 LaTeX 引擎……");
      await invoke("latex.installEngine");
    }
    const trust = page.getByTestId("latex-trust-button");
    if (await trust.isVisible().catch(() => false)) await trust.click();
    await page.getByTestId("latex-compile").click();
    const status = page.getByTestId("latex-compile-status");
    await page
      .locator(
        '[data-testid="latex-compile-status"]:not([data-status="idle"], [data-status="running"])',
      )
      .waitFor({ timeout: 120_000 })
      .catch(() => undefined);
    if ((await status.getAttribute("data-status")) !== "succeeded")
      throw new Error(
        `编译未成功：${await page.getByTestId("latex-panel").innerText()}`,
      );
    await page.getByTestId("latex-export-pdf").click();
    await page.getByText(/PDF 已导出/u).waitFor();
    console.log(`PASS 编译并导出 ${fs.statSync(target).size} 字节`);
  }
} catch (error) {
  failed = true;
  console.log(redact(String(error?.stack ?? error)));
} finally {
  await closeApp(app);
}
if (mountState() !== before) {
  failed = true;
  console.log("FAIL 挂载目录在运行期间发生了变化");
} else if (mount) console.log("PASS 挂载目录保持不变");
if (args.report)
  fs.writeFileSync(args.report, redact(JSON.stringify(report, null, 2)));
process.exit(failed ? 1 : 0);
