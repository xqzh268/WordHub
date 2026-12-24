import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DECISION_ADDED,
  DECISION_UPDATED,
  type ProjectDecision,
  type SummaryEntry,
} from "@wordhub/contracts";
import { WordHubStore } from "@wordhub/store";
import { describe, expect, it } from "vitest";
import type { AgentDefinition } from "../types.js";
import { estimateTokens } from "./builder.js";
import {
  PROJECT_DECISIONS_TOKEN_BUDGET,
  projectDecisionsItem,
  withoutDecided,
} from "./decisions.js";
import { projectContext } from "./project.js";
import { SUMMARY_UPDATED } from "./summary/state.js";
import { entry } from "./summary/test-events.js";

const decision = (
  number: number,
  text: string,
  extra: Partial<ProjectDecision> = {},
): ProjectDecision => ({
  id: `D${number}`,
  kind: "decision",
  text,
  status: "active",
  createdAt: "2026-12-24T08:00:00.000Z",
  updatedAt: "2026-12-24T08:00:00.000Z",
  ...extra,
});

describe("带入文本", () => {
  it("说明效力，约定与决定分组并带编号，撤回的不列", () => {
    const item = projectDecisionsItem(
      [
        decision(1, "主角叫裴照"),
        decision(2, "不用感叹号\n也不用省略号", { kind: "constraint" }),
        decision(3, "已撤回的", { status: "retired" }),
      ],
      PROJECT_DECISIONS_TOKEN_BUDGET,
    )!;
    expect(item).toMatchObject({
      id: "project-decisions",
      kind: "memory",
      entries: 2,
      tokenBudget: 1500,
    });
    expect(item).not.toHaveProperty("omittedEntries");
    expect(item).not.toHaveProperty("truncated");
    for (const part of [
      "作者已确认的定稿",
      "以本轮为准",
      "以决定为准",
      "不代表写入授权",
    ])
      expect(item.text).toContain(part);
    expect(item.text).toContain(
      "约定：\n- D2 不用感叹号 也不用省略号\n\n决定：\n- D1 主角叫裴照",
    );
    expect(item.text).not.toContain("已撤回的");
  });

  it("没有有效决定时不带入", () => {
    expect(projectDecisionsItem([], 1500)).toBeUndefined();
    expect(
      projectDecisionsItem([decision(1, "甲", { status: "retired" })], 1500),
    ).toBeUndefined();
  });

  it("先省较旧的决定，再省较旧的约定，写明条数且不超预算", () => {
    const all = [
      decision(1, `约一${"约".repeat(100)}`, { kind: "constraint" }),
      decision(2, `定二${"定".repeat(100)}`),
      decision(3, `约三${"约".repeat(100)}`, { kind: "constraint" }),
      decision(4, `定四${"定".repeat(100)}`),
    ];
    const kept = new Set<string>();
    for (let budget = 400; budget >= 0; budget -= 1) {
      const item = projectDecisionsItem(all, budget)!;
      expect(item.estimatedTokens).toBeLessThanOrEqual(budget);
      expect(item.entries! + (item.omittedEntries ?? 0)).toBe(4);
      kept.add(
        all
          .filter(({ id }) => item.text.includes(`- ${id} `))
          .map(({ id }) => id)
          .join(),
      );
      if (item.omittedEntries && item.text) {
        expect(item.text).toContain(`${item.omittedEntries} 条`);
        expect(item.text).toContain("history.search 查「项目决定」");
        expect(item.truncated).toBe(true);
      }
    }
    expect([...kept]).toEqual(["D1,D2,D3,D4", "D1,D3,D4", "D1,D3", "D3", ""]);
  });

  it("一条都放不下时仍写明条数；没有预算时文字为空但清单仍有记录", () => {
    const all = [decision(1, "长".repeat(300))];
    const notice = projectDecisionsItem(all, 60)!;
    expect(notice.text).toContain("1 条定稿因篇幅都没有带入");
    expect(notice).toMatchObject({ entries: 0, omittedEntries: 1 });
    expect(projectDecisionsItem(all, 0)).toMatchObject({
      text: "",
      estimatedTokens: 0,
      entries: 0,
      omittedEntries: 1,
      truncated: true,
    });
  });
});

describe("与摘要条目是否同一件事", () => {
  const source = {
    sessionId: "s1",
    runId: "run_1",
    quote: "都用第三人称",
    summaryText: "全书第三人称",
  };
  const upgraded = decision(1, "一律用第三人称叙述", { source });

  const kept = (
    entries: Parameters<typeof withoutDecided>[0],
    item: ReturnType<typeof decision>,
  ) => withoutDecided(entries, [item]).map(({ id }) => id);

  it("升级来的按条目原文、现文本或同一出处识别", () => {
    for (const same of [
      entry("K1", "全书第三人称。", { runId: "run_x" }),
      entry("K9", "一律用第三人称叙述", { runId: "run_x" }),
      entry("K9", "重建后换了说法", { quote: "都用第三人称" }),
    ])
      expect(kept([same], upgraded)).toEqual([]);
    expect(
      kept(
        [entry("K2", "别的", { quote: "都用第三人称", runId: "run_2" })],
        upgraded,
      ),
    ).toEqual(["K2"]);
  });

  it("一句原话拆成几条时，升级其中一条不影响其余", () => {
    const quote = "都用第三人称";
    expect(
      kept(
        [
          entry("K1", "全书第三人称", { quote }),
          entry("K2", "只跟着裴照走", { quote }),
        ],
        upgraded,
      ),
    ).toEqual(["K2"]);
  });

  it("从作者消息记下的只比文字，不误伤同一条消息里的其他约定", () => {
    const quote = "第三人称，叫裴照";
    const pinned = decision(1, "主角叫裴照", {
      source: { sessionId: "s1", runId: "run_1", quote },
    });
    expect(
      kept(
        [entry("K1", "全书第三人称", { quote }), entry("K2", "主角叫裴照")],
        pinned,
      ),
    ).toEqual(["K1"]);
  });
});

describe("带入上下文", () => {
  const agent: AgentDefinition = {
    name: "writer",
    displayName: "写手",
    description: "测试",
    model: { provider: "deepseek", id: "deepseek-flash", reasoning: "low" },
    tools: [],
    write: "none",
    memoryScopes: { read: ["bible"], write: [] },
    maxTurns: 1,
    source: "builtin",
    sourcePath: "writer",
    systemPrompt: "",
    version: "test",
  };

  async function setup() {
    const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-decided-"));
    const folder = path.join(root, "项目");
    await mkdir(path.join(folder, ".wordhub/bible"), { recursive: true });
    await writeFile(
      path.join(folder, ".wordhub/bible/setting.md"),
      `唐代长安。${"设定".repeat(4000)}`,
    );
    const store = new WordHubStore(path.join(root, "store"));
    store.createProject({ id: "p1", name: "项目", folderPath: folder });
    for (const id of ["s1", "s2"])
      store.createSession({ projectId: "p1", id, title: id });
    const append = (
      type: string,
      payload: Record<string, unknown>,
      runId = "run_x",
    ) =>
      store.appendEvent({
        schemaVersion: 1,
        projectId: "p1",
        sessionId: "s1",
        runId,
        type,
        actor: { type: "user", id: "user" },
        occurredAt: new Date().toISOString(),
        visibility: "room",
        payload,
      }).seq;
    for (let index = 1; index <= 3; index += 1) {
      append("chat.user_message", { text: `问${index}` }, `run_${index}`);
      append("run.finished", { ok: true, text: `答${index}` }, `run_${index}`);
    }
    const summarize = (entries: SummaryEntry[]) =>
      append(SUMMARY_UPDATED, {
        entries,
        progress: "",
        coveredTurns: 1,
        throughSeq: 2,
      });
    const build = async (
      options: Partial<Parameters<typeof projectContext>[0]> = {},
    ) => {
      const { messages, manifest, estimatedTokens } = await projectContext({
        store,
        projectId: "p1",
        sessionId: "s1",
        projectPath: folder,
        runId: "run_now",
        prompt: "继续",
        agent,
        ...options,
      });
      return {
        manifest,
        estimatedTokens,
        text: messages.map((message) =>
          String((message as { content: unknown }).content),
        ),
      };
    };
    return { store, append, summarize, build };
  }

  it("排在全部资料之前，其他会话同样带入；全部撤回后与没有时逐字一致", async () => {
    const f = await setup();
    const plain = await f.build();
    expect(plain.manifest.map(({ id }) => id)).toEqual([
      "setting",
      "session-history",
    ]);
    f.append(DECISION_ADDED, { id: "D1", kind: "decision", text: "叫裴照" });
    for (const sessionId of ["s1", "s2"]) {
      const built = await f.build({ sessionId });
      expect(built.manifest[0]).toMatchObject({
        id: "project-decisions",
        entries: 1,
      });
      expect(built.text[0]).toMatch(/^【memory:project-decisions】/u);
      expect(built.text[0]).toContain("- D1 叫裴照");
    }
    f.append(DECISION_UPDATED, { id: "D1", status: "retired" });
    expect(await f.build()).toEqual(plain);
    f.store.close();
  });

  it("升级过的摘要条目不重复带入，撤回后、重建换了编号后也不带入", async () => {
    const f = await setup();
    const quote = "都用第三人称";
    const other = entry("K2", "每章三千字", { runId: "run_2" });
    f.summarize([entry("K1", "全书第三人称", { quote }), other]);
    expect((await f.build()).text[0]).toContain("全书第三人称");
    f.append(DECISION_ADDED, {
      id: "D1",
      kind: "constraint",
      text: "一律第三人称叙述",
      source: {
        sessionId: "s1",
        runId: "run_1",
        quote,
        summaryText: "全书第三人称",
      },
    });
    const check = async () => {
      const { text, manifest } = await f.build();
      const summary = manifest.find(({ id }) => id === "session-summary")!;
      expect(summary).toMatchObject({ entries: 1, omittedEntries: 0 });
      expect(summary.text).toContain("每章三千字");
      expect(text[0]).not.toContain("全书第三人称");
      expect(text[0]).not.toContain("使用第三人称");
      return text[0]!;
    };
    expect(await check()).toContain("- D1 一律第三人称叙述");
    f.summarize([entry("K8", "使用第三人称", { quote }), other]);
    await check();
    f.append(DECISION_UPDATED, { id: "D1", status: "retired" });
    expect(await check()).not.toContain("一律第三人称叙述");
    f.summarize([entry("K12", "全书第三人称", { runId: "run_3" }), other]);
    await check();
    f.store.close();
  });

  it("32K 窗口下本轮指令完整，决定先于摘要与资料占用预算且不超额", async () => {
    const f = await setup();
    for (let index = 1; index <= 60; index += 1)
      f.append(DECISION_ADDED, {
        id: `D${index}`,
        kind: index <= 5 ? "constraint" : "decision",
        text: `第${index}条${"定".repeat(80)}`,
      });
    f.summarize([entry("K1", "每章三千字")]);
    const window = { contextWindow: 32_000, maxOutputTokens: 8192 };
    const prompt = `请改写：${"更鼓三声。".repeat(500)}结尾标记`;
    const built = await f.build({ window, prompt });
    expect(built.text.at(-1)).toBe(prompt);
    const [item] = built.manifest;
    expect(item!.tokenBudget).toBeLessThan(PROJECT_DECISIONS_TOKEN_BUDGET);
    expect(item!.estimatedTokens).toBeLessThanOrEqual(item!.tokenBudget!);
    expect(item!.omittedEntries).toBeGreaterThan(0);
    expect(item!.text).toContain(`${item!.omittedEntries} 条`);
    for (const id of [1, 2, 3, 4, 5, 60])
      expect(item!.text).toContain(`- D${id} `);
    expect(item!.text).not.toContain("- D6 ");
    expect(built.estimatedTokens).toBeLessThanOrEqual(9523);

    // 指令几乎占满时，剩下的先给决定。
    const tight = await f.build({ window, prompt: "甲".repeat(18_900) });
    const left = 9523 - estimateTokens("甲".repeat(18_900));
    expect(tight.manifest[0]!.tokenBudget).toBe(left);
    expect(tight.manifest[0]!.text).toContain("60 条定稿");
    const full = await f.build({ window, prompt: "甲".repeat(19_046) });
    expect(full.text).toEqual(["甲".repeat(19_046)]);
    expect(full.manifest[0]).toMatchObject({ entries: 0, omittedEntries: 60 });
    f.store.close();
  });
});
