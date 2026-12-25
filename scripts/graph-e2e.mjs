// 关系图谱端到端（真实 Electron，mock 后台，不调用模型）：
// 把人物状态、关系、事件与伏笔写进事件日志，再用界面检查：
// 事件与伏笔连到提到的人物；待确认的默认淡显、可只看已确认，已驳回的不出现；章节滑块与播放；
// 拖一个节点相连的跟着动、悬停淡出、类型开关、平移缩放；详情、出处、当场确认与全部确认；
// 改动会牵动谁、把核对请求填进输入框；人物采访与推演；窄窗口与重启后仍然正确。
// 用法：npm run build:desktop && node scripts/graph-e2e.mjs
import fs from "node:fs";
import fsp from "node:fs/promises";
import { electronBinary, mainArgs } from "./lib/electron-target.mjs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright";
import { closeApp } from "./lib/close-app.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { WordHubStore } = await import(
  new URL("../packages/store/dist/index.js", import.meta.url).href
);
const {
  ELECTRON_RUN_AS_NODE,
  DEEPSEEK_API_KEY: _key,
  ...cleanEnv
} = process.env;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-graph-e2e-"));
const storageRoot = path.join(tmp, "appdata");
const folder = path.join(tmp, "写作", "长安夜");
const chapterText = {
  第一章: "裴照认出了老周。老周的兄长刘伯在城南开着铺子。裴照是长安不良人。",
  第二章: "质库是当铺一类的放款铺。",
  第三章: "裴照与苏晚结伴同行。老周倒在质库后墙下。刘伯收了高敏为徒。",
  第十章: "苏晚拔刀指向裴照。裴照身后站着阿福。路人匆匆走过。",
};
fs.mkdirSync(path.join(folder, "chapters"), { recursive: true });
for (const [name, text] of Object.entries(chapterText))
  fs.writeFileSync(
    path.join(folder, "chapters", `${name}.md`),
    `# ${name}\n\n${text}\n`,
    "utf8",
  );

const findings = [];
const check = (name, passed, detail = "") => {
  findings.push({ name, passed, detail });
  console.log(
    `${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  —  ${detail}` : ""}`,
  );
  return passed;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (predicate, timeout = 10000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await predicate()) return true;
    await sleep(150);
  }
  return false;
};

let app;
let page;
const launch = async () => {
  app = await _electron.launch({
    executablePath: electronBinary,
    args: [...mainArgs(root), `--user-data-dir=${storageRoot}`],
    cwd: root,
    env: { ...cleanEnv, WORDHUB_MOCK: "1", WORDHUB_WORKSPACE_ROOT: root },
  });
  page = await app.firstWindow();
  await page.waitForSelector(".app");
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="worker-status"]')
        ?.textContent?.includes("待命"),
    null,
    { timeout: 30000 },
  );
};
const nodeNames = () =>
  page.$$eval('[data-node][data-kind="person"]', (items) =>
    items.map((item) => item.textContent ?? "").sort(),
  );
const edgeLabels = () =>
  page.$$eval('[data-testid^="graph-edge-"][data-kind="person"]', (items) =>
    items.map((item) => item.getAttribute("aria-label") ?? "").sort(),
  );
const text = async (id) => (await page.getByTestId(id).textContent()) ?? "";
const hasClass = (id, name) =>
  page
    .getByTestId(id)
    .evaluate((el, value) => el.classList.contains(value), name);
/** 节点在图上的位置（不受平移缩放影响） */
const placeOf = (name) =>
  page.getByTestId(`graph-node-${name}`).evaluate((el) => {
    const { e, f } = el.transform.baseVal[0].matrix;
    return { x: e, y: f };
  });
/** 圆点中心在屏幕上的位置 */
const dotOf = async (name) => {
  const box = await page
    .locator(`[data-testid="graph-node-${name}"] .dot`)
    .boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const dotRects = () =>
  page.$$eval("[data-node]", (items) =>
    items.map((item) => {
      const box = item.querySelector(".dot").getBoundingClientRect();
      return {
        name: item.dataset.node,
        x: box.x,
        y: box.y,
        w: box.width,
        h: box.height,
      };
    }),
  );
/** 等图与画面都停稳 */
const still = async () => {
  const read = () =>
    page.$$eval(".graph-world, [data-node]", (items) =>
      items.map((item) => item.getAttribute("transform")).join(),
    );
  let before = await read();
  return until(async () => {
    await sleep(300);
    const now = await read();
    const same = now === before;
    before = now;
    return same;
  }, 15000);
};
const openGraph = async () => {
  await page.click('[data-testid="rail-graph"]');
  await page.waitForSelector('[data-testid="graph"]');
};

try {
  await launch();
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [chosen],
    });
  }, folder);
  await page.getByTestId("new-project").click();
  await page.getByTestId("new-project-choose-folder").click();
  await page.waitForSelector('[data-testid="project-card"]', { timeout: 8000 });

  await openGraph();
  check(
    "还没有内容时给出引导，不显示空画布",
    (await page.locator('[data-testid="graph-empty"]').count()) === 1 &&
      (await page.locator('[data-testid="graph-canvas"]').count()) === 0,
  );
  await page.getByTestId("collect-all").waitFor();
  check(
    "空状态给出整理全书的入口，写明章数与费用",
    (await text("collect-all")).includes("整理全书 4 章") &&
      (await text("graph-empty")).includes("会产生模型费用"),
    await text("graph-empty"),
  );

  // ── 写入事实 ────────────────────────────────────────────
  const projectsRoot = path.join(storageRoot, "projects");
  const projectId = fs
    .readdirSync(projectsRoot)
    .find((n) => fs.existsSync(path.join(projectsRoot, n, "wordhub.sqlite")));
  const store = new WordHubStore(path.join(projectsRoot, projectId));
  const sessionId = store.listSessions(projectId)[0].id;
  store.startRun({ projectId, sessionId, runId: "run_seed", prompt: "seed" });
  let n = 0;
  const seed = (type, payload, actor = { type: "agent", id: "observer" }) =>
    store.appendEvent({
      schemaVersion: 1,
      occurredAt: new Date(Date.now() + n * 1000).toISOString(),
      projectId,
      sessionId,
      runId: "run_seed",
      type,
      actor,
      payload,
      idempotencyKey: `seed-${++n}`,
    });
  const fact = (id, chapter, kind, subject, extra, quote, decision) => {
    seed("fact.proposed", {
      factId: id,
      kind,
      subject,
      statement: extra.statement ?? `${subject}的${kind}`,
      chapter: `chapters/${chapter}.md`,
      quote,
      ...(extra.object
        ? { object: extra.object, relation: extra.relation }
        : {}),
    });
    if (decision)
      seed(`fact.${decision}`, { factId: id }, { type: "user", id: "user" });
  };
  fact(
    "r1",
    "第一章",
    "relation",
    "裴照",
    { object: "老周", relation: "旧识", statement: "裴照认识老周" },
    "裴照认出了老周",
    "confirmed",
  );
  fact(
    "r6",
    "第一章",
    "relation",
    "老周",
    { object: "刘伯", relation: "兄弟", statement: "刘伯是老周的兄长" },
    "老周的兄长刘伯",
    "confirmed",
  );
  fact(
    "s1",
    "第一章",
    "character_state",
    "裴照",
    { statement: "裴照是长安不良人" },
    "裴照是长安不良人",
    "confirmed",
  );
  fact(
    "t1",
    "第二章",
    "term",
    "质库",
    { statement: "质库是放款铺" },
    "质库是当铺一类的放款铺",
    "confirmed",
  );
  fact(
    "r2",
    "第三章",
    "relation",
    "裴照",
    { object: "苏晚", relation: "同伴", statement: "裴照与苏晚结伴" },
    "裴照与苏晚结伴同行",
    "confirmed",
  );
  fact(
    "s2",
    "第三章",
    "character_state",
    "老周",
    { statement: "老周在质库后墙死亡" },
    "老周倒在质库后墙下",
    "confirmed",
  );
  fact(
    "r7",
    "第三章",
    "relation",
    "刘伯",
    { object: "高敏", relation: "师徒", statement: "刘伯收高敏为徒" },
    "刘伯收了高敏为徒",
    "confirmed",
  );
  fact(
    "r3",
    "第十章",
    "relation",
    "苏晚",
    { object: "裴照", relation: "仇敌", statement: "苏晚与裴照反目" },
    "苏晚拔刀指向裴照",
    "confirmed",
  );
  fact(
    "r4",
    "第十章",
    "relation",
    "裴照",
    { object: "阿福", relation: "主仆", statement: "阿福是裴照的仆人" },
    "裴照身后站着阿福",
  );
  fact(
    "r5",
    "第十章",
    "relation",
    "裴照",
    { object: "路人", relation: "路过", statement: "路人经过" },
    "路人匆匆走过",
    "rejected",
  );
  fact(
    "c1",
    "第二章",
    "foreshadow",
    "旧当票",
    { statement: "旧当票背面写着刘伯的名字" },
    "质库是当铺一类的放款铺",
    "confirmed",
  );
  fact(
    "e1",
    "第三章",
    "event",
    "后墙命案",
    { statement: "老周死在后墙下，手里攥着旧当票" },
    "老周倒在质库后墙下",
    "confirmed",
  );
  fact(
    "e2",
    "第十章",
    "event",
    "拔刀相向",
    { statement: "苏晚与裴照当面反目" },
    "苏晚拔刀指向裴照",
  );
  store.close();

  await page.click('[data-testid="rail-workspace"]');
  await page.evaluate(() =>
    window.wordhub.invoke("run.restartWorker", undefined),
  );
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="worker-status"]')
        ?.textContent?.includes("待命"),
    null,
    { timeout: 20000 },
  );
  await openGraph();
  await page.waitForSelector('[data-testid="graph-canvas"]');
  await sleep(500);

  // ── 待确认默认淡显，可以只看已确认 ─────────────────────
  check(
    "待确认的默认就在图上，淡一档；已驳回的路人不出现",
    JSON.stringify(await nodeNames()) ===
      JSON.stringify(["刘伯", "裴照", "苏晚", "老周", "高敏", "阿福"].sort()) &&
      (await hasClass("graph-node-阿福", "pending")) &&
      !(await hasClass("graph-node-裴照", "pending")),
    (await nodeNames()).join("、"),
  );
  check(
    "统计：6 个人物，5 条关系，3 处事件与伏笔",
    (await text("graph-count")).includes("6 个人物，5 条关系，3 处事件与伏笔"),
    await text("graph-count"),
  );
  check(
    "事件与伏笔出现在图上，并连到文字里提到的人物；伏笔连到用到它的事件",
    (await text("graph-node-e1")) === "后墙命案" &&
      (await page.getByTestId("graph-edge-e1-老周").count()) === 1 &&
      (await page.getByTestId("graph-edge-e2-苏晚").count()) === 1 &&
      (await page.getByTestId("graph-edge-e2-裴照").count()) === 1 &&
      (await page.getByTestId("graph-edge-c1-刘伯").count()) === 1 &&
      (await page.getByTestId("graph-edge-c1-e1").count()) === 1,
  );
  await still();
  await page.screenshot({
    path: path.join(root, "artifacts", "graph-view.png"),
  });

  // ── 悬停与拖动 ─────────────────────────────────────────
  await page.hover('[data-testid="graph-node-刘伯"]');
  await sleep(300);
  check(
    "悬停：相连的亮着并显示关系名，其余淡出",
    (await hasClass("graph-node-苏晚", "dim")) &&
      !(await hasClass("graph-node-老周", "dim")) &&
      !(await hasClass("graph-node-高敏", "dim")) &&
      (await page.locator(".graph-edge-label").allTextContents())
        .sort()
        .join() === ["兄弟", "师徒"].sort().join(),
  );
  await page.mouse.move(8, 500);
  await still();
  const grab = await dotOf("裴照");
  const followed = await placeOf("阿福");
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x + 200, grab.y + 160, { steps: 10 });
  await sleep(900);
  const held = await dotOf("裴照");
  const pulled = await placeOf("阿福");
  const lit = await page.locator(".graph-node.now").count();
  const faded = await page.locator(".graph-node.dim").count();
  await page.mouse.up();
  const shift = Math.hypot(pulled.x - followed.x, pulled.y - followed.y);
  check(
    "拖一个节点：它跟着光标，相连的节点也跟着动",
    Math.hypot(held.x - grab.x - 200, held.y - grab.y - 160) < 4 && shift > 40,
    `阿福移动了 ${Math.round(shift)}`,
  );
  check("拖动时仍只亮出相连的", lit === 1 && faded > 0);
  check(
    "拖完松手不算点击，不会弹出详情；图随后停稳",
    (await page.getByTestId("graph-detail").count()) === 0 && (await still()),
  );

  // ── 类型开关与只看已确认 ───────────────────────────────
  await page.click('[data-testid="graph-kind-event"]');
  await page.click('[data-testid="graph-kind-clue"]');
  check(
    "关掉事件与伏笔后只剩人物，再打开就回来",
    (await page.locator('[data-node]:not([data-kind="person"])').count()) ===
      0 && (await nodeNames()).length === 6,
  );
  await page.click('[data-testid="graph-kind-event"]');
  await page.click('[data-testid="graph-kind-clue"]');
  check(
    "类型开关恢复后事件与伏笔都在",
    (await page.locator('[data-node]:not([data-kind="person"])').count()) === 3,
  );
  await page.click('[data-testid="graph-confirmed-only"]');
  check(
    "只看已确认：待确认的阿福与事件收起",
    JSON.stringify(await nodeNames()) ===
      JSON.stringify(["刘伯", "裴照", "苏晚", "老周", "高敏"].sort()) &&
      (await text("graph-count")).includes(
        "5 个人物，4 条关系，2 处事件与伏笔",
      ),
    await text("graph-count"),
  );
  check(
    "同一对人物的关系取最新的：苏晚与裴照现在是“仇敌”",
    (await edgeLabels()).some((label) => label.includes("苏晚与裴照：仇敌")),
    (await edgeLabels()).join(" | "),
  );

  // ── 播放 ───────────────────────────────────────────────
  await page.click('[data-testid="graph-play"]');
  await sleep(200);
  const opening = [await text("graph-time-label"), (await nodeNames()).length];
  check(
    "播放从第一章开始，一章一章长到最后一章后停下",
    opening[0] === "第一章" &&
      opening[1] === 3 &&
      (await until(
        async () =>
          (await text("graph-time-label")) === "第十章" &&
          (await page.getByTestId("graph-play").getAttribute("aria-label")) ===
            "一章一章播放",
        12000,
      )) &&
      (await nodeNames()).length === 5,
    opening.join("："),
  );

  // ── 时间滑块 ───────────────────────────────────────────
  const slider = page.locator('[data-testid="graph-time"]');
  check(
    "滑块默认在最新章节（第十章）",
    ((await page.locator('[data-testid="graph-time-label"]').textContent()) ??
      "") === "第十章",
  );
  await slider.fill("0");
  await sleep(200);
  check(
    "拖到第一章：后来才出现的苏晚、高敏不见了",
    JSON.stringify(await nodeNames()) ===
      JSON.stringify(["刘伯", "裴照", "老周"].sort()) &&
      (await edgeLabels()).length === 2,
    (await nodeNames()).join("、"),
  );
  await slider.fill("2");
  await sleep(200);
  check(
    "拖到第三章：苏晚是“同伴”（还没反目）",
    (await edgeLabels()).some(
      (label) =>
        label.includes("裴照与苏晚：同伴") ||
        label.includes("苏晚与裴照：同伴"),
    ),
    (await edgeLabels()).join(" | "),
  );
  await page.click('[data-testid="graph-node-老周"]');
  check(
    "节点详情：第三章时老周的状态是“死亡”，并带原文出处",
    (
      (await page.locator('[data-testid="node-state"]').textContent()) ?? ""
    ).includes("死亡") &&
      (await page.locator('[data-testid="graph-fact"]').count()) >= 3,
  );
  await slider.fill("0");
  await sleep(200);
  check(
    "回到第一章：老周还没有“死亡”状态（不剧透）",
    (await page.locator('[data-testid="node-state"]').count()) === 0 &&
      !(
        (await page.locator('[data-testid="node-detail"]').textContent()) ?? ""
      ).includes("死亡"),
  );
  await slider.fill("3");
  await sleep(200);

  // ── 详情 ───────────────────────────────────────────────
  await page.click('[data-testid="graph-node-裴照"]');
  const detail = await text("node-detail");
  check(
    "裴照的概要：首次出场、状态、关系与原文出处",
    detail.includes("首次出场于第一章") &&
      detail.includes("裴照是长安不良人") &&
      detail.includes("苏晚") &&
      detail.includes("裴照认出了老周"),
  );
  check(
    "关系写出变化过程（同伴，后来是仇敌），出处里两条原文都在",
    detail.includes("同伴，后来是仇敌") &&
      detail.includes("裴照与苏晚结伴同行") &&
      detail.includes("苏晚拔刀指向裴照"),
  );
  await page
    .locator('[data-testid="node-detail"] [data-testid="graph-link"]', {
      hasText: "苏晚",
    })
    .click();
  check(
    "点关系里的人名切到那个人",
    ((await page.locator('[data-testid="node-detail"] h2').textContent()) ??
      "") === "苏晚",
  );
  await page.click('[data-testid="graph-node-e1"]');
  const eventDetail = await text("node-detail");
  check(
    "事件有自己的概要：发生的章节、相关的人物与伏笔、原文",
    eventDetail.includes("发生于第三章") &&
      eventDetail.includes("老周") &&
      eventDetail.includes("旧当票") &&
      eventDetail.includes("老周倒在质库后墙下") &&
      (await page.getByTestId("graph-tab-interview").count()) === 0,
  );
  await page.keyboard.press("Escape");
  check("Esc 收起详情", (await page.getByTestId("graph-detail").count()) === 0);
  await page.focus('[data-testid="graph-node-苏晚"]');
  await page.keyboard.press("Enter");
  check(
    "键盘：在节点上按 Enter 打开详情",
    ((await page.locator('[data-testid="node-detail"] h2').textContent()) ??
      "") === "苏晚",
  );

  // ── 改动会牵动谁 ───────────────────────────────────────
  await page.click('[data-testid="graph-node-老周"]');
  await page.click('[data-testid="graph-impact-toggle"]');
  const impact = await text("graph-impact");
  const near = await page.getByTestId("impact-near").allTextContents();
  check(
    "牵动：列出直接相连的人与事，按章列出原文",
    near.sort().join() === ["裴照", "刘伯", "后墙命案"].sort().join() &&
      (await page.getByTestId("impact-chapter").count()) === 2 &&
      impact.includes("第一章") &&
      impact.includes("第三章") &&
      impact.includes("老周倒在质库后墙下"),
    near.join("、"),
  );
  check(
    "牵动：图上一层实色、两层淡色",
    (await hasClass("graph-node-裴照", "hit1")) &&
      (await hasClass("graph-node-苏晚", "hit2")) &&
      (await hasClass("graph-edge-裴照-老周", "hit1")),
  );
  await still();
  await page.screenshot({
    path: path.join(root, "artifacts", "graph-impact.png"),
  });
  await page.click('[data-testid="impact-review"]');
  await page.waitForSelector('[data-testid="rail-workspace"].active');
  const request = await page.getByTestId("composer-input").inputValue();
  check(
    "请评审核对：回到工作台，输入框填好一句话，没有自动发送",
    request ===
      "@评审 我打算改动老周的设定，请核对第一章、第三章里受影响的地方。",
    request,
  );
  await page.getByTestId("composer-input").fill("");
  await openGraph();
  await page.waitForSelector('[data-testid="graph-canvas"]');
  await page.click('[data-testid="graph-confirmed-only"]');
  await sleep(300);

  // ── 人物采访（mock 模型）────────────────────────────────
  await page.click('[data-testid="graph-node-裴照"]');
  await page.click('[data-testid="graph-tab-interview"]');
  check(
    "采访面板说明了人物与知识边界（截至第十章）",
    (
      (await page.locator('[data-testid="interview-scope"]').textContent()) ??
      ""
    ).includes("截至第十章") &&
      (
        (await page.locator('[data-testid="interview-scope"]').textContent()) ??
        ""
      ).includes("裴照"),
  );
  await page.fill('[data-testid="interview-input"]', "你怎么看老周？");
  await page.click('[data-testid="interview-send"]');
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid="interview-turn"]').length === 2,
    null,
    { timeout: 20000 },
  );
  const answer1 =
    (await page
      .locator('[data-testid="interview-turn"]')
      .nth(1)
      .textContent()) ?? "";
  check(
    "提问后得到人物的回答，问题与回答都显示在对话里",
    answer1.includes("模拟采访"),
    answer1.slice(0, 80),
  );
  check(
    "回答带编号的依据，并列出对应的章节与原文",
    (await page.locator('[data-testid="interview-turn"] sup.cite').count()) ===
      1 &&
      (await page.locator('[data-testid="interview-basis"] li').count()) ===
        1 &&
      (
        (await page.locator('[data-testid="interview-basis"]').textContent()) ??
        ""
      ).includes("第一章"),
  );
  check(
    "有依据且没越界时没有警告",
    (await page.locator('[data-testid="interview-warning"]').count()) === 0,
  );

  await page.click('[data-testid="interview-mode-author"]');
  check(
    "可以切换到“作者（分析）”模式",
    (await page.getAttribute(
      '[data-testid="interview-mode-author"]',
      "aria-pressed",
    )) === "true",
  );
  await page.click('[data-testid="interview-mode-character"]');

  // 拖到第一章：这是另一场采访（知识边界不同），回答里提到后文才出现的人物会被标红
  await slider.fill("0");
  await sleep(250);
  check(
    "换章节后是新的一场采访（对话为空，边界变成第一章）",
    (await page.locator('[data-testid="interview-turn"]').count()) === 0 &&
      (
        (await page.locator('[data-testid="interview-scope"]').textContent()) ??
        ""
      ).includes("截至第一章"),
  );
  await page.fill('[data-testid="interview-input"]', "越界测试：你认识谁？");
  await page.press('[data-testid="interview-input"]', "Enter");
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-testid="interview-turn"]').length === 2,
    null,
    { timeout: 20000 },
  );
  const warning =
    (await page
      .locator('[data-testid="interview-warning"]')
      .first()
      .textContent()
      .catch(() => "")) ?? "";
  check(
    "回答提到后文才出现的人物时给出越界警告（含该人物首次出现的章节）",
    warning.includes("苏晚") && warning.includes("第三章"),
    warning,
  );
  await page.click('[data-testid="interview-save"]');
  await page.waitForSelector('[data-testid="interview-saved"]');
  const savedPath = (
    (await page.locator('[data-testid="interview-saved"]').textContent()) ?? ""
  )
    .replace("已保存：", "")
    .trim();
  const savedFile = path.join(folder, ...savedPath.split("/"));
  check(
    "保存对话：写成 .wordhub/graph/interviews/ 下的 Markdown，含问答与依据说明",
    savedPath.startsWith(".wordhub/graph/interviews/") &&
      fs.existsSync(savedFile) &&
      fs.readFileSync(savedFile, "utf8").includes("越界测试"),
    savedPath,
  );
  // 回到第十章：之前那场采访还在
  await slider.fill("3");
  await sleep(250);
  check(
    "回到第十章，之前那场采访（2 条）还在",
    (await page.locator('[data-testid="interview-turn"]').count()) === 2,
  );
  await page.getByTestId("interview-send").scrollIntoViewIfNeeded();
  const panel = await page.evaluate(() => {
    const box = (s) => {
      const el = document.querySelector(s);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    };
    return {
      detail: box('[data-testid="graph-detail"]'),
      input: box('[data-testid="interview-input"]'),
      send: box('[data-testid="interview-send"]'),
      vh: innerHeight,
      vw: innerWidth,
    };
  });
  check(
    "采访面板的输入框与按钮都在详情栏内、没有被挤出窗口",
    panel.input.x >= panel.detail.x - 1 &&
      panel.input.x + panel.input.w <= panel.detail.x + panel.detail.w + 1 &&
      panel.send.x + panel.send.w <= panel.vw + 1 &&
      panel.send.y + panel.send.h <= panel.vh + 1,
    JSON.stringify(panel),
  );
  await page.screenshot({
    path: path.join(root, "artifacts", "graph-interview.png"),
  });
  await page.click('[data-testid="graph-tab-detail"]');

  // ── 推演（mock 模型）───────────────────────────────────
  await page.click('[data-testid="graph-node-裴照"]');
  await page.click('[data-testid="sim-open"]');
  await page.waitForSelector('[data-testid="sim-panel"]');
  const checkedNow = () =>
    page.$$eval('[data-testid^="sim-participant-"]', (items) =>
      items
        .filter((item) => item.checked)
        .map((item) =>
          item.getAttribute("data-testid").replace("sim-participant-", ""),
        ),
    );
  const defaults = await checkedNow();
  check(
    "打开推演：默认选中当前人物和与他有关系的人（2–4 人）",
    defaults.includes("裴照") && defaults.length >= 2 && defaults.length <= 4,
    defaults.join("、"),
  );
  for (const name of await checkedNow())
    if (name !== "裴照" && name !== "苏晚")
      await page.uncheck(`[data-testid="sim-participant-${name}"]`);
  if (!(await checkedNow()).includes("苏晚"))
    await page.check('[data-testid="sim-participant-苏晚"]');
  await page.uncheck('[data-testid="sim-participant-苏晚"]');
  check(
    "只选 1 个人物时不能开始，并提示先选 2–6 个",
    (await page.locator('[data-testid="sim-start"]').isDisabled()) &&
      (
        (await page.locator('[data-testid="sim-estimate"]').textContent()) ?? ""
      ).includes("2–6"),
  );
  await page.check('[data-testid="sim-participant-苏晚"]');
  await page.fill(
    '[data-testid="sim-premise"]',
    "苏晚发现了密信，并决定不告诉裴照",
  );
  await page.selectOption('[data-testid="sim-rounds"]', "2");
  // 改选人物后估算会重新计算；先等到“约 5 次”再断言，避免读到改选前的旧估算（CI 上出现过）。
  await page
    .waitForFunction(
      () =>
        document
          .querySelector('[data-testid="sim-estimate"]')
          ?.textContent?.includes("约 5 次模型调用"),
      null,
      { timeout: 10000 },
    )
    .catch(() => {});
  check(
    "开始前显示估算：2 人 × 2 轮 + 1 份报告 = 约 5 次模型调用",
    (
      (await page.locator('[data-testid="sim-estimate"]').textContent()) ?? ""
    ).includes("约 5 次模型调用"),
    (await page.locator('[data-testid="sim-estimate"]').textContent()) ?? "",
  );
  const chapterBefore = fs.readFileSync(
    path.join(folder, "chapters", "第一章.md"),
    "utf8",
  );
  await page.click('[data-testid="sim-start"]');
  await page.waitForSelector('[data-testid="sim-report"]', { timeout: 30000 });
  const entries = await page
    .locator('[data-testid="sim-entry"]')
    .allTextContents();
  check(
    "推演按“轮 × 人物”逐步进行：2 轮 × 2 人 = 4 条行动记录，每条带轮次与人物",
    entries.length === 4 &&
      entries[0].includes("第1轮 · 裴照") &&
      entries[1].includes("第1轮 · 苏晚") &&
      entries[2].includes("第2轮") &&
      entries.every((text) => text.includes("模拟推演")),
    entries.map((e) => e.slice(0, 24)).join(" | "),
  );
  check(
    "每条行动的“心思”折叠起来，标明只有本人知道",
    (await page.locator('[data-testid="sim-entry"] details').count()) === 4 &&
      (
        (await page
          .locator('[data-testid="sim-entry"] summary')
          .first()
          .textContent()) ?? ""
      ).includes("只有他自己知道"),
  );
  check(
    "生成推演报告（标明非正史）并显示本次用量",
    (
      (await page.locator('[data-testid="sim-report"]').textContent()) ?? ""
    ).includes("非正史") &&
      (
        (await page.locator('[data-testid="sim-report"]').textContent()) ?? ""
      ).includes("模拟报告") &&
      (await page.locator('[data-testid="sim-tokens"]').count()) === 1,
  );
  await page.click('[data-testid="sim-save"]');
  await page.waitForSelector('[data-testid="sim-saved"]');
  const branchPath = (
    (await page.locator('[data-testid="sim-saved"]').textContent()) ?? ""
  )
    .replace("已保存：", "")
    .trim();
  const branchText = fs.existsSync(path.join(folder, ...branchPath.split("/")))
    ? fs.readFileSync(path.join(folder, ...branchPath.split("/")), "utf8")
    : "";
  check(
    "保存为 .wordhub/graph/branches/ 下的 Markdown：标明非正史，含设定、报告与逐轮记录（含心思）",
    branchPath.startsWith(".wordhub/graph/branches/") &&
      branchText.includes("非正史") &&
      branchText.includes("苏晚发现了密信") &&
      branchText.includes("### 第1轮 · 裴照") &&
      branchText.includes("- 心思："),
    branchPath,
  );
  check(
    "推演不改章节文件",
    fs.readFileSync(path.join(folder, "chapters", "第一章.md"), "utf8") ===
      chapterBefore,
  );
  const simBox = await page.evaluate(() => {
    const box = (s) => {
      const el = document.querySelector(s);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, w: r.width, right: r.right };
    };
    return {
      aside: box('[data-testid="graph-detail"]'),
      panel: box('[data-testid="sim-panel"]'),
      premise: box('[data-testid="sim-premise"]'),
      vw: innerWidth,
      overflowX: document.documentElement.scrollWidth > innerWidth + 1,
    };
  });
  check(
    "推演面板没有溢出详情栏或窗口",
    !simBox.overflowX &&
      simBox.premise.right <= simBox.aside.right + 1 &&
      simBox.panel.right <= simBox.aside.right + 1,
    JSON.stringify(simBox),
  );
  await page.screenshot({
    path: path.join(root, "artifacts", "graph-sim.png"),
  });
  await page.click('[data-testid="sim-reset"]');
  check(
    "清空结果后回到设置状态",
    (await page.locator('[data-testid="sim-report"]').count()) === 0 &&
      (await page.locator('[data-testid="sim-start"]').isEnabled()),
  );
  await page.click('[data-testid="sim-open"]');
  check(
    "关闭推演后回到人物详情",
    (await page.locator('[data-testid="sim-panel"]').count()) === 0,
  );

  // ── 平移与缩放 ─────────────────────────────────────────
  await page.click('[data-testid="graph-close"]');
  await still();
  const world = () =>
    page.$eval(".graph-world", (el) => {
      const [move, scale] = [...el.transform.baseVal];
      return { x: move.matrix.e, y: move.matrix.f, k: scale.matrix.a };
    });
  const close = (a, b) =>
    Math.abs(a.x - b.x) < 3 &&
    Math.abs(a.y - b.y) < 3 &&
    Math.abs(a.k - b.k) < 0.01;
  const before = await world();
  const anchor = await dotOf("老周");
  await page.mouse.move(anchor.x, anchor.y);
  await page.mouse.wheel(0, -300);
  await sleep(200);
  const zoomed = await world();
  const anchored = await dotOf("老周");
  check(
    "滚轮以光标为中心缩放：光标下的节点不动",
    zoomed.k > before.k &&
      Math.hypot(anchored.x - anchor.x, anchored.y - anchor.y) < 2,
    `${before.k} → ${zoomed.k}`,
  );
  const box = await page.locator('[data-testid="graph-canvas"]').boundingBox();
  await page.mouse.move(box.x + 20, box.y + box.height - 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 80, box.y + box.height - 60, { steps: 4 });
  await page.mouse.up();
  await sleep(150);
  const panned = await world();
  check(
    "拖动空白处平移画布",
    Math.abs(panned.x - zoomed.x - 60) < 2 &&
      Math.abs(panned.y - zoomed.y + 40) < 2,
  );
  await page.click('[data-testid="graph-fit"]');
  await still();
  check(
    "“居中”回到看得见全图的画面",
    close(await world(), before),
    JSON.stringify(await world()),
  );
  await page.mouse.move(box.x + 20, box.y + box.height - 20);
  await page.mouse.wheel(0, 300);
  await page.mouse.dblclick(box.x + 20, box.y + box.height - 20);
  await still();
  check("双击空白处复位", close(await world(), before));

  // ── 版面 ───────────────────────────────────────────────
  const rects = await dotRects();
  check(
    "节点之间没有重叠",
    rects.every((a, i) =>
      rects
        .slice(i + 1)
        .every(
          (b) =>
            a.x >= b.x + b.w ||
            b.x >= a.x + a.w ||
            a.y >= b.y + b.h ||
            b.y >= a.y + a.h,
        ),
    ),
    JSON.stringify(
      rects.map((r) => [r.name, Math.round(r.x), Math.round(r.y)]),
    ),
  );
  const inside = (items, area) =>
    items.every(
      (r) =>
        r.x >= area.x &&
        r.y >= area.y &&
        r.x + r.w <= area.x + area.width &&
        r.y + r.h <= area.y + area.height,
    );
  check("居中后所有节点都在画布内", inside(rects, box));
  await page.click('[data-testid="graph-node-裴照"]');
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(906, 760),
  );
  await sleep(600);
  await still();
  const narrow = await page.evaluate(() => {
    const box = (s) => {
      const el = document.querySelector(s);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    };
    return {
      vw: innerWidth,
      overflowX: document.documentElement.scrollWidth > innerWidth + 1,
      detail: box('[data-testid="graph-detail"]'),
      canvas: box('[data-testid="graph-canvas"]'),
      time: box(".graph-time"),
    };
  });
  check(
    "窄窗口：没有横向溢出，详情浮在画布上，不压住章节条",
    !narrow.overflowX &&
      narrow.detail.x + narrow.detail.w <= narrow.vw + 1 &&
      narrow.canvas.w > 800 &&
      narrow.time.x + narrow.time.w <= narrow.detail.x,
    JSON.stringify(narrow),
  );
  check(
    "窄窗口：画面让位，节点都在详情左侧",
    inside(await dotRects(), {
      x: narrow.canvas.x,
      y: narrow.canvas.y,
      width: narrow.detail.x - narrow.canvas.x,
      height: narrow.canvas.h,
    }),
  );
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setSize(1440, 940),
  );
  await sleep(400);

  // ── 当场确认与全部确认 ─────────────────────────────────
  await page.click('[data-testid="graph-confirmed-only"]');
  await page.click('[data-testid="graph-node-阿福"]');
  check(
    "待确认的人物没有认知与采访，可以当场确认或驳回",
    (await page.getByTestId("graph-tab-interview").count()) === 0 &&
      (await page.getByTestId("graph-reject-r4").count()) === 1 &&
      (await text("graph-pending")).includes("2 条待确认"),
  );
  await page.click('[data-testid="graph-confirm-r4"]');
  check(
    "在详情里确认后，节点不再是待确认，统计少一条",
    (await until(
      async () => !(await hasClass("graph-node-阿福", "pending")),
    )) && (await text("graph-pending")).includes("1 条待确认"),
  );
  await page.click('[data-testid="graph-node-裴照"]');
  check(
    "人物概要里可以确认相关的全部",
    (await text("graph-confirm-related")).includes("确认相关的全部（1）"),
  );
  await page.click('[data-testid="graph-close"]');
  await page.click('[data-testid="graph-confirm-all"]');
  check(
    "“全部确认”先在原位问一句，此时还没有执行",
    (await page.getByTestId("graph-confirm-all-yes").count()) === 1 &&
      (await hasClass("graph-node-e2", "pending")),
  );
  await page.click('[data-testid="graph-confirm-all-yes"]');
  check(
    "确认后全部变为已确认，提示消失",
    (await until(
      async () => (await page.getByTestId("graph-pending").count()) === 0,
    )) && !(await hasClass("graph-node-e2", "pending")),
  );

  // ── 跳到章节 ───────────────────────────────────────────
  await page.click('[data-testid="graph-node-裴照"]');
  await page
    .locator('[data-testid="node-detail"] [data-testid="graph-jump"]', {
      hasText: "第一章",
    })
    .first()
    .click();
  await page.waitForSelector('[data-testid="rail-workspace"].active');
  check(
    "详情里的出处能跳回工作区并打开对应章节",
    await until(async () =>
      (await page.locator("body").innerText()).includes("裴照认出了老周"),
    ),
  );

  // ── 重启后仍在 ─────────────────────────────────────────
  await closeApp(app);
  await launch();
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [chosen],
    });
  }, folder);
  await page.getByTestId("new-project").waitFor();
  if ((await page.getByTestId("project-card").count()) === 0) {
    await page.getByTestId("new-project").click();
    await page.getByTestId("new-project-choose-folder").click();
  }
  await page.waitForSelector('[data-testid="project-card"]');
  await openGraph();
  await page.waitForSelector('[data-testid="graph-canvas"]');
  await sleep(400);
  check(
    "重启后图谱内容不变，确认的结果还在",
    (await text("graph-count")).includes(
      "6 个人物，5 条关系，3 处事件与伏笔",
    ) && (await page.locator(".graph-node.pending").count()) === 0,
    await text("graph-count"),
  );
} catch (error) {
  check("脚本未异常", false, String(error?.stack ?? error).slice(0, 500));
  try {
    fs.mkdirSync(path.join(root, "artifacts"), { recursive: true });
    await (await app?.firstWindow())?.screenshot({
      path: path.join(root, "artifacts", "graph-e2e-failure.png"),
    });
  } catch {
    /* 取证失败忽略 */
  }
} finally {
  try {
    fs.mkdirSync(path.join(root, "artifacts"), { recursive: true });
    await page?.screenshot({
      path: path.join(root, "artifacts", "graph-e2e-last.png"),
    });
  } catch {
    /* ignore */
  }
  await closeApp(app);
  const failed = findings.filter((f) => !f.passed);
  fs.writeFileSync(
    path.join(root, "artifacts", "graph-e2e-result.json"),
    JSON.stringify({ ok: failed.length === 0, findings }, null, 2),
  );
  console.log(`\n${findings.length - failed.length}/${findings.length} 通过`);
  await fsp
    .rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 })
    .catch(() => undefined);
  if (failed.length) process.exitCode = 1;
}
