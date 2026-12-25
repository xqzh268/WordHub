// 布局回归：在演示数据下检查聊天区不出现横向溢出（长句、长路径必须自动折行）。
// 覆盖最窄窗口与常规窗口、亮色与暗色；同时输出审批卡截图到 artifacts/。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { closeApp } from "./lib/close-app.mjs";
import { electronBinary, mainArgs } from "./lib/electron-target.mjs";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright";

// IDE 终端可能注入 ELECTRON_RUN_AS_NODE=1，会让 Electron 退化为 Node。
const cleanEnv = () => {
  const { ELECTRON_RUN_AS_NODE, ...rest } = process.env;
  return rest;
};
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const userData = fs.mkdtempSync(path.join(os.tmpdir(), "wordhub-layout-"));
const problems = [];

const app = await _electron.launch({
  executablePath: electronBinary,
  args: [...mainArgs(root), `--user-data-dir=${userData}`],
  cwd: root,
  env: {
    ...cleanEnv(),
    WORDHUB_MOCK: "1",
    WORDHUB_DEMO: "1",
    WORDHUB_WORKSPACE_ROOT: root,
  },
});
try {
  const page = await app.firstWindow();
  await page.waitForSelector(".app");
  await page.evaluate(() => document.fonts.ready);

  // 模型名很长时，侧栏的角色名不能被挤成两行。
  await page.evaluate(async () => {
    const id = "vendor-very-long-model-name-20261224-preview";
    await window.wordhub.invoke("settings.addProvider", {
      custom: {
        id: "long-gw",
        label: "长名称服务商",
        baseUrl: "http://127.0.0.1:9/v1",
        api: "anthropic-messages",
        models: [{ id, contextWindow: 200_000, maxOutputTokens: 8192 }],
      },
    });
    for (const agentId of ["planner", "writer"])
      await window.wordhub.invoke("settings.setAgentModel", {
        agentId,
        model: { provider: "long-gw", id, reasoning: "off" },
      });
  });
  await page.reload();
  await page.locator(".approval", { hasText: "Agent请求写入" }).waitFor();
  await page
    .getByTestId("agent-model-writer")
    .filter({ hasText: "very-long" })
    .waitFor();

  for (const [width, height] of [
    [1080, 720],
    [1440, 940],
  ]) {
    await app.evaluate(
      ({ BrowserWindow }, size) => {
        BrowserWindow.getAllWindows()[0].setSize(size[0], size[1]);
      },
      [width, height],
    );
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      await page.waitForTimeout(300);
      const card = page.locator(".approval", { hasText: "Agent请求写入" });
      await card.scrollIntoViewIfNeeded();
      const metrics = await page.evaluate(() => {
        const scroller = document.querySelector(".chat-scroll");
        const approval = [...document.querySelectorAll(".approval")].find(
          (node) => node.textContent?.includes("Agent请求写入"),
        );
        const preview = approval?.querySelector(".approval-preview");
        const approvalBox = approval?.getBoundingClientRect();
        const scrollerBox = scroller?.getBoundingClientRect();
        return {
          chatOverflowX: scroller
            ? scroller.scrollWidth - scroller.clientWidth
            : -1,
          previewOverflowX: preview
            ? preview.scrollWidth - preview.clientWidth
            : -1,
          cardRightInsideChat:
            approvalBox && scrollerBox
              ? approvalBox.right <= scrollerBox.right + 0.5
              : false,
          previewWhiteSpace: preview
            ? getComputedStyle(preview).whiteSpace
            : "",
        };
      });
      const geometry = await page.evaluate(() => {
        const timeline = document.querySelector(".timeline");
        const edge = timeline?.getBoundingClientRect().left ?? 0;
        // 除了作者的消息，所有条目共用同一条左边线
        const offsets = [
          ...document.querySelectorAll(
            ".entry-agent .msg, .entry-notice .notice, .task-progress, .thread, .approval",
          ),
        ].map((node) => Math.abs(node.getBoundingClientRect().left - edge));
        const dots = [...document.querySelectorAll(".task-dot")];
        const gaps = dots.map(
          (dot) =>
            dot.nextElementSibling.getBoundingClientRect().left -
            dot.getBoundingClientRect().right,
        );
        // 圆点中心最上层必须是圆点自己，否则就是被别的内容盖住。
        const covered = [...document.querySelectorAll(".task-dot")].filter(
          (node) => {
            node.scrollIntoView({ block: "center" });
            const rect = node.getBoundingClientRect();
            return (
              document.elementFromPoint(
                rect.left + rect.width / 2,
                rect.top + rect.height / 2,
              ) !== node
            );
          },
        ).length;
        const agents = [...document.querySelectorAll(".agent-line")].map(
          (line) => {
            const name = line.querySelector(".agent-name");
            const model = line.querySelector(".agent-model");
            const lineBox = line.getBoundingClientRect();
            const nameBox = name.getBoundingClientRect();
            const modelBox = model.getBoundingClientRect();
            return {
              name: name.textContent,
              wrapped:
                nameBox.height >
                Number.parseFloat(getComputedStyle(name).fontSize) * 2,
              overflow:
                modelBox.right > lineBox.right + 0.5 ||
                nameBox.right > modelBox.left + 0.5,
            };
          },
        );
        const stage = document.querySelector(".paper-stage");
        return {
          paperOverflowX: stage ? stage.scrollWidth - stage.clientWidth : -1,
          covered,
          agents,
          dotCount: dots.length,
          maxOffset: Math.max(...offsets),
          minTextGap: gaps.length ? Math.min(...gaps) : 99,
        };
      });
      const label = `${width}x${height} ${theme}`;
      if (geometry.dotCount === 0)
        problems.push(`${label}: 演示数据里没有任务圆点，无法检查对齐`);
      if (geometry.paperOverflowX > 1)
        problems.push(`${label}: 纸面横向溢出 ${geometry.paperOverflowX}px`);
      if (geometry.covered)
        problems.push(`${label}: ${geometry.covered} 个任务圆点被盖住`);
      if (!geometry.agents.length)
        problems.push(`${label}: 侧栏没有角色，无法检查折行`);
      for (const agent of geometry.agents) {
        if (agent.wrapped)
          problems.push(`${label}: 侧栏“${agent.name}”被挤成两行`);
        if (agent.overflow)
          problems.push(`${label}: 侧栏“${agent.name}”的模型名超出或压住名称`);
      }
      if (geometry.maxOffset > 0.75)
        problems.push(
          `${label}: 对话条目偏离左边线 ${geometry.maxOffset.toFixed(1)}px`,
        );
      if (geometry.minTextGap < 7.5)
        problems.push(
          `${label}: 任务名称离圆点太近（${geometry.minTextGap.toFixed(1)}px）`,
        );
      if (metrics.chatOverflowX > 1)
        problems.push(`${label}: 聊天区横向溢出 ${metrics.chatOverflowX}px`);
      if (metrics.previewOverflowX > 1)
        problems.push(`${label}: 预览横向溢出 ${metrics.previewOverflowX}px`);
      if (!metrics.cardRightInsideChat)
        problems.push(`${label}: 审批卡超出聊天区右边界`);
      if (!metrics.previewWhiteSpace.startsWith("pre-wrap"))
        problems.push(
          `${label}: 预览未自动折行（white-space=${metrics.previewWhiteSpace}）`,
        );
      if (width === 1080 && theme === "light") {
        fs.mkdirSync(path.join(root, "artifacts"), { recursive: true });
        await card.screenshot({
          path: path.join(root, "artifacts", "approval-card.jpg"),
          type: "jpeg",
          quality: 88,
          scale: "css",
        });
      }
    }
  }
} finally {
  await closeApp(app);
}

const result = { ok: problems.length === 0, problems };
console.log(JSON.stringify(result, null, 2));
try {
  fs.rmSync(userData, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 400,
  });
} catch {
  /* Windows 句柄尚未释放，留给系统清理 */
}
if (!result.ok) process.exitCode = 1;
