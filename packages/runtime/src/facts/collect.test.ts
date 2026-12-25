import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  type FauxResponseFactory,
} from "@earendil-works/pi-ai/providers/faux";
import {
  type FactCollectionMessage,
  type ProjectKind,
  projectFacts,
  projectFinalized,
  projectSummaries,
} from "@wordhub/contracts";
import { contentHash, projectChat, WordHubStore } from "@wordhub/store";
import { afterEach, describe, expect, it } from "vitest";
import { sessionTurns } from "../context/summary/turns.js";
import type { RequestModel } from "../models/request.js";
import {
  COLLECT_SESSION_ID,
  createFactCollector,
  FACTS_COLLECTED,
} from "./collect.js";

type Reply = string | ((prompt: string) => string | Promise<string>);

const ONE = "chapters/第一章.md";
const TWO = "chapters/第二章.md";
const TEN = "chapters/第十章.md";
const BODIES = {
  [ONE]: "# 第一章\n\n裴照左手中了一刀。沈青萝是他的师妹。\n",
  [TWO]: "# 第二章\n\n沈青萝夜里渡了三河口。\n",
  [TEN]: "# 第十章\n\n裴照把铜鱼符按在案上。\n",
};
const state = (subject: string, quote: string, statement = quote) => ({
  kind: "character_state",
  subject,
  statement,
  quote,
});
const HURT = state("裴照", "裴照左手中了一刀");
const SISTER = {
  kind: "relation",
  subject: "沈青萝",
  object: "裴照",
  relation: "师妹",
  statement: "沈青萝是裴照的师妹",
  quote: "沈青萝是他的师妹",
};
const json = (...items: unknown[]) => JSON.stringify(items);

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function until(check: () => boolean) {
  const deadline = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("等待超时");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

async function setup(
  replies: Reply[],
  options: {
    files?: Record<string, string>;
    kind?: ProjectKind;
    contextWindow?: number;
    priceKnown?: boolean;
  } = {},
) {
  const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-collect-"));
  const folder = path.join(root, "长安夜");
  const write = async (file: string, text: string) => {
    const target = path.join(folder, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, text);
  };
  for (const [file, text] of Object.entries(options.files ?? BODIES))
    await write(file, text);
  const store = new WordHubStore(path.join(root, "store"));
  const project = store.createProject({
    id: "p1",
    name: "长安夜",
    folderPath: folder,
    kind: options.kind,
  });
  store.createSession({ projectId: "p1", id: "s1", title: "s1" });

  const prompts: string[] = [];
  const signals: Array<AbortSignal | undefined> = [];
  const faux = fauxProvider({
    provider: "deepseek",
    models: [
      {
        id: "deepseek-flash",
        contextWindow: options.contextWindow ?? 200_000,
        maxTokens: 4096,
      },
    ],
  });
  const reply = (items: Reply[]) =>
    faux.setResponses(
      items.map(
        (item): FauxResponseFactory =>
          async (context, request) => {
            const content = context.messages.at(-1)!.content;
            const prompt =
              typeof content === "string" ? content : JSON.stringify(content);
            prompts.push(prompt);
            signals.push(request?.signal);
            return fauxAssistantMessage(
              typeof item === "string" ? item : await item(prompt),
              { stopReason: "stop" },
            );
          },
      ),
    );
  reply(replies);
  const models = createModels();
  models.setProvider(faux.provider);
  const posts: FactCollectionMessage[] = [];
  const control: { resolveError?: string } = {};
  const collector = createFactCollector({
    projects: { recent: () => [project], store: async () => store },
    resolveModel: async (): Promise<RequestModel> => {
      if (control.resolveError) throw new Error(control.resolveError);
      return {
        models: {
          completeSimple: async (...args) => {
            const message = await models.completeSimple(...args);
            const cost = { ...message.usage.cost, total: 0.01 };
            return { ...message, usage: { ...message.usage, cost } };
          },
        },
        model: faux.getModel(),
        reasoning: "off",
        priceKnown: options.priceKnown ?? true,
      };
    },
    redactError: (text) => text.replaceAll("SECRET", "[已隐藏]"),
    post: (message) => posts.push(message),
  });
  let storeOpen = true;
  const closeStore = () => {
    if (storeOpen) store.close();
    storeOpen = false;
  };
  cleanups.push(async () => {
    collector.close();
    closeStore();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  const events = (type?: string) =>
    store.listEvents("p1").filter((event) => !type || event.type === type);
  const append = (
    type: string,
    payload: Record<string, unknown>,
    actor: "user" | "agent" = "user",
  ) =>
    store.appendEvent({
      schemaVersion: 1,
      projectId: "p1",
      sessionId: "s1",
      runId: "run_1",
      type,
      actor: { type: actor, id: actor },
      occurredAt: new Date().toISOString(),
      payload,
    });
  return {
    store,
    closeStore,
    write,
    reply,
    prompts,
    signals,
    posts,
    control,
    collector,
    events,
    append,
    facts: () => projectFacts(events()),
    view: () => collector.view("p1"),
    /** 开始整理并等到结束，返回最后推送的状态。 */
    run: async (chapters?: string[]) => {
      const before = posts.length;
      await collector.collect("p1", chapters);
      await until(
        () => posts.length > before && !posts.at(-1)!.collection.running,
      );
      return posts.at(-1)!.collection;
    },
  };
}

describe("整理全书", () => {
  it("按章节先后逐章请求，把已知人物带给后面的章，写入事件、用量并推送进度", async () => {
    const t = await setup([
      json(HURT, SISTER),
      json(state("沈青萝", "沈青萝夜里渡了三河口")),
      json({
        kind: "foreshadow",
        subject: "铜鱼符",
        statement: "裴照手里有铜鱼符",
        quote: "裴照把铜鱼符按在案上",
        object: "多余",
      }),
    ]);
    expect(await t.view()).toEqual({ pending: [ONE, TWO, TEN] });
    const started = await t.collector.collect("p1");
    expect(started.running).toEqual({ chapter: ONE, done: 0, total: 3 });
    await until(() => t.posts.length === 4);

    expect(
      t.posts.map(({ collection }) => [
        collection.pending.length,
        collection.running?.chapter,
        collection.running?.done,
      ]),
    ).toEqual([
      [3, ONE, 0],
      [2, TWO, 1],
      [1, TEN, 2],
      [0, undefined, undefined],
    ]);
    expect(t.prompts).toHaveLength(3);
    [ONE, TWO, TEN].forEach((chapter, index) => {
      expect(t.prompts[index]).toContain(`【章节】${chapter}`);
    });
    expect(t.prompts[0]).toContain("【已知人物】\n（无）");
    expect(t.prompts[1]).toContain("【已知人物】\n裴照\n沈青萝");
    expect(t.facts()).toMatchObject([
      { subject: "裴照", chapter: ONE, status: "proposed" },
      { kind: "relation", subject: "沈青萝", object: "裴照" },
      { subject: "沈青萝", chapter: TWO },
      { kind: "foreshadow", subject: "铜鱼符", chapter: TEN },
    ]);
    expect(t.events(FACTS_COLLECTED).map(({ payload }) => payload)).toEqual(
      [ONE, TWO, TEN].map((chapter, index) => ({
        chapter,
        contentHash: contentHash(BODIES[chapter as keyof typeof BODIES]),
        count: index ? 1 : 2,
        rejectedQuotes: 0,
        dropped: 0,
      })),
    );

    const [event] = t.events("fact.proposed");
    expect(event).toMatchObject({
      actor: { type: "agent", id: "observer" },
      visibility: "internal",
    });
    const db = new DatabaseSync(t.store.dbPath);
    const usage = db.prepare("SELECT * FROM usage").all();
    db.close();
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({
      run_id: event!.runId,
      model: "deepseek-flash",
    });
    expect(usage[0]!.cost_usd).toBeCloseTo(0.03);
  });

  it("不进入聊天、会话历史与会话摘要，也不算定稿、不写章节摘要、不留运行记录", async () => {
    const t = await setup([json(HURT), "[]", "[]"]);
    await t.run();
    const events = t.events();
    expect(events.length).toBeGreaterThan(0);
    expect(t.store.listEvents("p1", "s1")).toEqual([]);
    expect(projectChat(events)).toEqual([]);
    expect(sessionTurns(events, COLLECT_SESSION_ID)).toEqual([]);
    expect(t.store.listSessions("p1").map(({ id }) => id)).toEqual(["s1"]);
    expect(t.store.getRun(events[0]!.runId)).toBeUndefined();
    expect(projectSummaries(events)).toEqual([]);
    expect(projectFinalized(events).size).toBe(0);
  });

  it("价格未知时不记费用", async () => {
    const t = await setup(["[]"], {
      priceKnown: false,
      files: { [ONE]: BODIES[ONE] },
    });
    await t.run();
    const db = new DatabaseSync(t.store.dbPath);
    const row = db.prepare("SELECT cost_usd FROM usage").get();
    db.close();
    expect(row!.cost_usd).toBeNull();
  });
});

describe("核对", () => {
  const only = { files: { [ONE]: "# 一\n\n裴照左手\n中了一刀。\n" } };

  it("引文只差空白时改用正文原文；对不上的、不合格的单条丢掉，其余照收", async () => {
    const t = await setup(
      [
        json(
          HURT,
          state("裴照", "裴照右手中了一刀"),
          { ...SISTER, object: "", quote: "裴照左手" },
          { ...HURT, kind: "其他" },
        ),
      ],
      only,
    );
    await t.run();
    expect(t.facts().map(({ quote }) => quote)).toEqual(["裴照左手\n中了一刀"]);
    expect(t.events(FACTS_COLLECTED)[0]!.payload).toMatchObject({
      count: 1,
      rejectedQuotes: 1,
      dropped: 2,
    });
  });

  it("相同的事实只记一次", async () => {
    const t = await setup([json(HURT, HURT)], only);
    await t.run();
    expect(t.facts()).toHaveLength(1);
  });

  it("放不进窗口的长章分几次读，后面的请求带上前面记下的", async () => {
    const text = `裴照左手中了一刀。\n${"雨下了一夜。\n".repeat(1500)}沈青萝是他的师妹。\n`;
    const t = await setup(
      Array.from({ length: 9 }, () => (prompt: string) => {
        if (prompt.includes("裴照左手中了一刀。")) return json(HURT);
        return prompt.includes("沈青萝是他的师妹。") ? json(SISTER) : "[]";
      }),
      { files: { [ONE]: text }, contextWindow: 16_000 },
    );
    await t.run();
    expect(t.prompts.length).toBeGreaterThan(1);
    expect(t.prompts.at(-1)).toContain("character_state｜裴照");
    expect(t.facts()).toHaveLength(2);
    expect(t.events(FACTS_COLLECTED)).toHaveLength(1);
  });
});

describe("失败与停止", () => {
  it("格式不对重试一次，仍不对就停在这一章，已完成的保留，可以接着来", async () => {
    const t = await setup(["无法整理", json(HURT), "不行", "还是不行"]);
    expect(await t.run()).toEqual({
      pending: [TWO, TEN],
      failed: { chapter: TWO, reason: "模型没有按要求的格式返回整理结果" },
    });
    expect(t.facts()).toHaveLength(1);

    t.reply(["[]", "[]"]);
    const again = await t.collector.collect("p1");
    expect(again.failed).toBeUndefined();
    expect(again.running).toMatchObject({ chapter: TWO, total: 2 });
    await until(() => t.posts.at(-1)!.collection.pending.length === 0);
    expect(await t.view()).toEqual({ pending: [] });
    expect(t.prompts).toHaveLength(6);
  });

  it("没有密钥时说明原因，错误信息脱敏", async () => {
    const t = await setup([]);
    t.control.resolveError = "deepseek的API密钥未配置，请在设置页添加 SECRET";
    expect((await t.run()).failed).toEqual({
      chapter: ONE,
      reason: "deepseek的API密钥未配置，请在设置页添加 [已隐藏]",
    });
    expect(t.events()).toEqual([]);
  });

  it("停止后保留已完成的章，正在读的一章不留半截；同时只有一个任务", async () => {
    const waiting = gate();
    const t = await setup([
      json(HURT),
      async () => {
        await waiting.opened;
        return json(state("沈青萝", "沈青萝夜里渡了三河口"));
      },
    ]);
    await t.collector.collect("p1");
    await until(() => t.prompts.length === 2);
    expect((await t.collector.collect("p1")).running).toMatchObject({
      chapter: TWO,
      done: 1,
      total: 3,
    });
    expect(await t.collector.stop("p1")).toEqual({ pending: [TWO, TEN] });
    expect(t.signals[1]!.aborted).toBe(true);
    waiting.open();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(t.facts()).toHaveLength(1);
    expect(t.posts.at(-1)!.collection).toEqual({ pending: [TWO, TEN] });
    expect(t.prompts).toHaveLength(2);

    t.reply(["[]", "[]"]);
    expect(await t.run()).toEqual({ pending: [] });
  });

  it("应用退出时中止请求，之后不再写入", async () => {
    const waiting = gate();
    const t = await setup([
      async () => {
        await waiting.opened;
        return json(HURT);
      },
    ]);
    await t.collector.collect("p1");
    await until(() => t.prompts.length === 1);
    const posted = t.posts.length;
    t.collector.close();
    expect(t.signals[0]!.aborted).toBe(true);
    t.closeStore();
    waiting.open();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(t.posts).toHaveLength(posted);
  });
});

describe("待整理的章节", () => {
  it("没有正文的不算；定稿后没再改过的不算，改过的算", async () => {
    const t = await setup([], {
      files: { ...BODIES, "chapters/第三章.md": "# 第三章\n" },
    });
    t.append("chapter.finalized", {
      chapter: ONE,
      contentHash: contentHash(BODIES[ONE]),
    });
    expect((await t.view()).pending).toEqual([TWO, TEN]);
    await t.write(ONE, "# 第一章\n\n改过了。\n");
    expect((await t.view()).pending).toEqual([ONE, TWO, TEN]);
  });

  it("改动后只重读那一章：引文已消失的待确认事实自动驳回，已确认的不动", async () => {
    const t = await setup([
      json(HURT, SISTER, state("沈青萝", "沈青萝是他的师妹", "师妹露面")),
      "[]",
      "[]",
    ]);
    await t.run();
    const [hurt, sister] = t.facts();
    t.append("fact.confirmed", { factId: hurt!.id });
    t.append("fact.rejected", { factId: sister!.id });
    await t.write(ONE, "# 第一章\n\n裴照夜里进了城。沈青萝是他的师妹。\n");
    expect((await t.view()).pending).toEqual([ONE]);
    t.reply([json(state("裴照", "裴照夜里进了城"))]);
    expect(await t.run()).toEqual({ pending: [] });
    // 还在的与作者驳回过的都告诉模型，不要重复记
    expect(t.prompts.at(-1)).toContain("｜师妹露面");
    expect(t.prompts.at(-1)).toContain("沈青萝 →师妹→ 裴照");
    expect(t.prompts.at(-1)).not.toContain("｜裴照｜裴照左手中了一刀");
    expect(t.facts().map(({ status }) => status)).toEqual([
      "confirmed",
      "rejected",
      "proposed",
      "proposed",
    ]);

    await t.write(ONE, "# 第一章\n\n天亮了。\n");
    t.reply(["[]"]);
    await t.run();
    expect(t.facts().map(({ status }) => status)).toEqual([
      "confirmed",
      "rejected",
      "rejected",
      "rejected",
    ]);
    expect(t.events("fact.rejected").at(-1)!.actor.type).toBe("system");
  });

  it("可以指定章节重新整理；不存在的章节报错", async () => {
    const t = await setup(["[]", "[]", "[]", "[]"]);
    await t.run();
    await t.run([TWO]);
    expect(t.prompts).toHaveLength(4);
    expect(t.prompts[3]).toContain(TWO);
    await expect(
      t.collector.collect("p1", ["chapters/没有.md"]),
    ).rejects.toThrow("章节不存在");
    expect(await t.view()).toEqual({ pending: [] });
  });
});

it("学术项目：文稿目录与 LaTeX 章节都整理，关系是概念关系", async () => {
  const t = await setup(
    [
      json({
        ...SISTER,
        subject: "本文方法",
        object: "注意力机制",
        relation: "基于",
        quote: "本文方法基于注意力机制",
      }),
      json({
        kind: "event",
        subject: "消融实验",
        statement: "取 α=1 时误差下降",
        quote: "取 $\\alpha=1$ 时误差下降",
      }),
    ],
    {
      kind: "academic",
      files: {
        "manuscript/第一章.md": "# 绪论\n\n本文方法基于注意力机制。\n",
        "chapters/02-exp.tex": "\\section{实验}\n取 $\\alpha=1$ 时误差下降。\n",
        "main.tex": "\\documentclass{article}正文",
      },
    },
  );
  expect((await t.view()).pending).toEqual([
    "manuscript/第一章.md",
    "chapters/02-exp.tex",
  ]);
  expect(await t.run()).toEqual({ pending: [] });
  expect(t.prompts[1]).toContain("【已知概念】\n本文方法\n注意力机制");
  expect(t.facts()).toMatchObject([
    { kind: "relation", relation: "基于" },
    { kind: "event", chapter: "chapters/02-exp.tex" },
  ]);
});
