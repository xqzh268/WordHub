import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { WordHubStore } from "@wordhub/store";
import type { AgentDefinition } from "../types.js";
import { ContextBuilder } from "./builder.js";
import {
  charactersForChapter,
  collectProjectContextLayers,
  previousChapterTail,
  projectContext,
} from "./project.js";

const agent = {
  name: "writer",
  displayName: "写手",
  description: "测试",
  model: { provider: "deepseek", id: "deepseek-flash", reasoning: "low" },
  tools: [],
  write: "write",
  memoryScopes: { read: ["bible", "outline", "chapters"], write: [] },
  maxTurns: 1,
  source: "builtin",
  sourcePath: "writer",
  systemPrompt: "",
  version: "test",
} satisfies AgentDefinition;

describe("M4.2固定上下文", () => {
  it("按五层固定顺序注入本章纲领、设定、人物、上一章结尾和文风", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-context-"));
    const projectPath = path.join(root, "project");
    await mkdir(path.join(projectPath, ".wordhub", "bible"), {
      recursive: true,
    });
    await mkdir(path.join(projectPath, "chapters"), { recursive: true });
    await writeFile(
      path.join(projectPath, ".wordhub", "bible", "outline.md"),
      "# 大纲\n第2章：旧案留下的血字\n第3章：不良人夜入宫门\n",
    );
    await writeFile(
      path.join(projectPath, ".wordhub", "bible", "setting.md"),
      "唐代长安，夜禁森严。",
    );
    await writeFile(
      path.join(projectPath, ".wordhub", "bible", "characters.md"),
      "裴照：不良人，左手有旧伤。",
    );
    await writeFile(
      path.join(projectPath, ".wordhub", "bible", "style.md"),
      "冷峻克制，少用解释性旁白。",
    );
    await writeFile(
      path.join(projectPath, "chapters", "第二章.md"),
      `上一章开头。${"上一章结尾证据。".repeat(100)}`,
    );
    const store = new WordHubStore(path.join(root, "store"));
    const project = store.createProject({
      id: "project_context",
      name: "测试",
      folderPath: projectPath,
    });
    const layers = await collectProjectContextLayers({
      store,
      projectId: project.id,
      projectPath,
      prompt: "请写第三章",
      agent,
    });
    expect(layers.map((layer) => layer.id)).toEqual([
      "chapter-3",
      "setting",
      "characters",
      "previous-chapter-2",
      "style",
    ]);
    expect(layers[0]?.text).toBe("第3章：不良人夜入宫门");
    expect(layers[3]?.text.length).toBeLessThanOrEqual(800);
    expect(layers[3]?.text.length).toBeGreaterThanOrEqual(500);
    expect(layers[3]?.text.endsWith("上一章结尾证据。")).toBe(true);
    const built = await projectContext({
      store,
      projectId: project.id,
      sessionId: "session_context",
      projectPath,
      runId: "run_context",
      prompt: "请写第三章",
      agent,
    });
    const contextMessage = built.messages[0];
    expect(contextMessage?.role).toBe("user");
    if (contextMessage?.role === "user") {
      const content = JSON.stringify(contextMessage.content);
      expect(content.indexOf("【outline:chapter-3")).toBeLessThan(
        content.indexOf("【bible:setting"),
      );
      expect(content.indexOf("【bible:characters")).toBeLessThan(
        content.indexOf("【document:previous"),
      );
      expect(content.indexOf("【document:previous")).toBeLessThan(
        content.indexOf("【bible:style"),
      );
    }
    store.close();
  });

  it("附件注入到本轮最后一条用户消息并记入上下文清单", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-context-att-"));
    const projectPath = path.join(root, "project");
    const dir = path.join(
      projectPath,
      ".wordhub",
      "attachments",
      "att_txt_ctx",
    );
    await mkdir(dir, { recursive: true });
    const bytes = Buffer.from("图片说明文字：构型 A 的能隙为 2.1 eV。", "utf8");
    await writeFile(path.join(dir, "note.txt"), bytes);
    const store = new WordHubStore(path.join(root, "store"));
    const project = store.createProject({
      id: "project_context_attachment",
      name: "测试",
      folderPath: projectPath,
    });
    const built = await projectContext({
      store,
      projectId: project.id,
      sessionId: "session_context",
      projectPath,
      runId: "run_context",
      prompt: "请阅读附件",
      agent: {
        ...agent,
        name: "observer",
        tools: [],
        write: "none",
        memoryScopes: { read: ["outline"], write: [] },
      },
      attachments: [
        {
          id: "att_txt_ctx",
          kind: "file",
          name: "note.txt",
          mime: "text/plain",
          size: bytes.length,
          path: ".wordhub/attachments/att_txt_ctx/note.txt",
        },
      ],
    });
    const message = built.messages.at(-1);
    expect(message?.role).toBe("user");
    if (message?.role === "user") {
      expect(typeof message.content).toBe("string");
      expect(String(message.content)).toContain("请阅读附件");
      expect(String(message.content)).toContain("构型 A 的能隙为 2.1 eV。");
      expect(String(message.content)).toContain("【本条消息的用户附件】");
    }
    expect(built.manifest.at(-1)).toMatchObject({
      id: "user-attachments",
      kind: "custom",
      sourcePath: "note.txt",
    });
    expect(built.manifest.at(-1)?.text).toContain("构型 A 的能隙");
    expect(built.estimatedTokens).toBeGreaterThan(0);
    store.close();
  });

  it("总预算不足时保护完整当前指令并按层预算裁剪", () => {
    const prompt = "丙".repeat(8);
    const result = new ContextBuilder(12).build(
      [
        {
          id: "outline",
          kind: "outline",
          text: "甲".repeat(100),
          tokenBudget: 3,
        },
        { id: "style", kind: "bible", text: "乙".repeat(100), tokenBudget: 3 },
        {
          id: "notes",
          kind: "custom",
          text: "丁".repeat(100),
          tokenBudget: 5,
        },
      ],
      prompt,
    );
    expect(result.manifest.map((layer) => layer.estimatedTokens)).toEqual([
      3, 3, 2,
    ]);
    expect(result.manifest.map((layer) => layer.truncated)).toEqual([
      true,
      true,
      true,
    ]);
    expect(result.manifest[0]?.text).toBe("甲".repeat(6));
    expect(result.manifest[1]?.text).toBe("乙".repeat(6));
    expect(result.manifest[2]?.text).toBe("丁".repeat(4));
    expect(result.estimatedTokens).toBe(12);
    expect(result.messages).toHaveLength(2);
    if (result.messages[0]?.role === "user") {
      expect(result.messages[0].content).toContain("【outline:outline】");
      expect(result.messages[0].content).toContain("甲".repeat(6));
      expect(result.messages[0].content).toContain("乙".repeat(6));
      expect(result.messages[0].content).toContain("丁".repeat(4));
      expect(result.messages[0].content).not.toContain("丁".repeat(5));
    }
    const userMessage = result.messages[1];
    expect(userMessage?.role).toBe("user");
    if (userMessage?.role === "user") expect(userMessage.content).toBe(prompt);
  });

  it("剩余预算耗尽时不输出空层标题且当前指令保持完整", () => {
    const prompt = "丙".repeat(20);
    const result = new ContextBuilder(12).build(
      [
        {
          id: "outline",
          kind: "outline",
          text: "甲".repeat(100),
          tokenBudget: 3,
        },
        { id: "style", kind: "bible", text: "乙".repeat(100), tokenBudget: 3 },
      ],
      prompt,
    );
    expect(result.manifest[0]).toMatchObject({
      text: "甲".repeat(4),
      estimatedTokens: 2,
      truncated: true,
    });
    expect(result.manifest[1]).toMatchObject({
      text: "",
      estimatedTokens: 0,
      truncated: true,
    });
    expect(result.estimatedTokens).toBe(12);
    expect(result.messages).toHaveLength(2);
    if (result.messages[0]?.role === "user") {
      expect(result.messages[0].content).toContain("【outline:outline】");
      expect(result.messages[0].content).not.toContain("【bible:style】");
      expect(result.messages[0].content).not.toContain("乙");
    }
    const userMessage = result.messages[1];
    expect(userMessage?.role).toBe("user");
    if (userMessage?.role === "user") expect(userMessage.content).toBe(prompt);

    const noContext = new ContextBuilder(2).build(
      [{ id: "style", kind: "bible", text: "乙".repeat(10) }],
      "丙".repeat(4),
    );
    expect(noContext.manifest[0]).toMatchObject({
      text: "",
      estimatedTokens: 0,
      truncated: true,
    });
    expect(noContext.messages).toHaveLength(1);
    expect(noContext.messages[0]?.content).toBe("丙".repeat(4));
  });

  it("当前指令超过总上限时明确报错且不建议更换模型", () => {
    let message = "";
    try {
      new ContextBuilder(12).build(
        [
          {
            id: "outline",
            kind: "outline",
            text: "甲".repeat(100),
            tokenBudget: 3,
          },
        ],
        "丙".repeat(100),
      );
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain("当前输入约需 50 token");
    expect(message).toContain("超过单次上下文可用预算（固定上限 12 token）");
    expect(message).toContain("缩短当前指令");
    expect(message).not.toContain("模型");
    expect(message).not.toContain("换用");
    expect(message).not.toContain("更大");
  });

  it("人物档案按本章大纲筛选，同时保留主角段落", () => {
    const text = charactersForChapter(
      "# 人物档案\n\n## 主角：裴照\n- 身份：不良人。\n\n## 主要配角：韩敬\n- 身份：不良帅。\n\n## 主要配角：崔七娘\n- 身份：香料铺掌柜。",
      "第3章：韩敬来到巡铺。",
    );
    expect(text).toContain("主角：裴照");
    expect(text).toContain("主要配角：韩敬");
    expect(text).not.toContain("崔七娘");
  });

  it("按真实草稿的粗体人物段落筛选，保留首位主角及人物字段", () => {
    const source = [
      "**裴照**",
      "身份：不良人，负责坊市巡捕。",
      "**性格**",
      "话少，办事讲章程。",
      "他会追查 **旧案**。",
      "**韦韬**",
      "身份：县尉。",
      "**陈九**（已故，暗线人物）",
      "身份：生前为不良人。",
      "硬设定：右手食指断了一节。",
      "**郭元礼**",
      "身份：内常侍。",
      "**人物关系**",
      "裴照是陈九的徒弟。",
    ].join("\n\n");

    const text = charactersForChapter(source, "第四章：揭开陈九的旧事。");

    expect(text).toContain("**裴照**");
    expect(text).toContain("**性格**\n\n话少，办事讲章程。");
    expect(text).toContain("他会追查 **旧案**。");
    expect(text).toContain("**陈九**（已故，暗线人物）");
    expect(text).toContain("硬设定：右手食指断了一节。");
    expect(text).toContain("**人物关系**\n\n裴照是陈九的徒弟。");
    expect(text).not.toContain("**韦韬**");
    expect(text).not.toContain("**郭元礼**");
  });

  it("显式标记主角时以标记为准，并保留不同格式的相关人物", () => {
    const source = [
      "**韦韬**",
      "身份：县尉。",
      "**裴照**（主角）",
      "- **身份：** 不良人。",
      "## 暗线人物：陈九",
      "身份：裴照的师父。",
    ].join("\n\n");

    const text = charactersForChapter(source, "陈九的往事");

    expect(text).toContain("**裴照**（主角）");
    expect(text).toContain("## 暗线人物：陈九");
    expect(text).not.toContain("**韦韬**");
  });

  it("无可靠人名匹配时保留全文，避免省略未点名的人物", () => {
    const source =
      "**裴照**\r\n\r\n身份：不良人。\r\n\r\n**陈九**\r\n\r\n身份：师父。";

    expect(charactersForChapter(source, "第三章：主角追查旧案。")).toBe(source);
  });

  it("本章提到缺少身份字段的条目时保留全文", () => {
    const source = [
      "**裴照**",
      "身份：不良人。",
      "**韦韬**",
      "身份：县尉。",
      "**张阿满**",
      "在坊外修鼓。",
    ].join("\n\n");

    expect(charactersForChapter(source, "裴照找张阿满询问更鼓。")).toBe(source);
  });

  it("上一章尾部窗口保持500–800字并从完整句子开始", () => {
    const source = Array.from(
      { length: 70 },
      (_, index) => `第${index + 1}句：上一章中的连续叙述与证据推进。`,
    ).join("");
    const tail = previousChapterTail(source);
    expect(tail.length).toBeGreaterThanOrEqual(500);
    expect(tail.length).toBeLessThanOrEqual(800);
    expect(tail).toMatch(/^第\d+句：/u);
    expect(tail.endsWith("推进。")).toBe(true);
  });
});

describe("历史、附件与项目资料的预算分配", () => {
  const setup = async (bibleChars: number) => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "wordhub-context-share-"),
    );
    const projectPath = path.join(root, "project");
    const bible = path.join(projectPath, ".wordhub", "bible");
    await mkdir(bible, { recursive: true });
    for (const name of ["outline", "setting", "terminology", "style"])
      await writeFile(path.join(bible, `${name}.md`), "资".repeat(bibleChars));
    const store = new WordHubStore(path.join(root, "store"));
    const project = store.createProject({
      id: "project_share",
      name: "测试",
      folderPath: projectPath,
    });
    const session = store.createSession({
      projectId: project.id,
      title: "会话",
    });
    const addTurn = (runId: string, user: string, answer: string) => {
      const base = {
        schemaVersion: 1 as const,
        projectId: project.id,
        sessionId: session.id,
        runId,
        occurredAt: new Date().toISOString(),
      };
      store.appendEvent({
        ...base,
        type: "chat.user_message",
        actor: { type: "user", id: "user" },
        payload: { text: user },
      });
      store.appendEvent({
        ...base,
        type: "run.finished",
        actor: { type: "agent", id: "writer" },
        payload: { ok: true, text: answer },
      });
    };
    const attach = async (index: number, text: string) => {
      const id = `att_share_${index}`;
      const name = `资料${index}.txt`;
      const dir = path.join(projectPath, ".wordhub", "attachments", id);
      await mkdir(dir, { recursive: true });
      const bytes = Buffer.from(text, "utf8");
      await writeFile(path.join(dir, name), bytes);
      return {
        id,
        kind: "file" as const,
        name,
        mime: "text/plain",
        size: bytes.length,
        path: `.wordhub/attachments/${id}/${name}`,
      };
    };
    const build = (
      prompt: string,
      attachments?: Awaited<ReturnType<typeof attach>>[],
      window?: Parameters<typeof projectContext>[0]["window"],
    ) =>
      projectContext({
        store,
        projectId: project.id,
        sessionId: session.id,
        projectPath,
        runId: "run_now",
        prompt,
        agent,
        projectKind: "academic",
        attachments,
        window,
      });
    return { store, addTurn, attach, build };
  };
  const layerTokens = (built: Awaited<ReturnType<typeof projectContext>>) =>
    built.manifest
      .filter((item) => item.id !== "session-history")
      .reduce((sum, item) => sum + item.estimatedTokens, 0);

  it("资料层占满剩余预算时仍带入最近一轮，资料让出历史实际占用的部分", async () => {
    const { store, addTurn, build } = await setup(20_000);
    // 指令约 7,000 token，剩余 5,000，少于资料各层上限之和。
    const prompt = "令".repeat(14_000);
    const before = await build(prompt);
    expect(before.manifest.some((item) => item.id === "session-history")).toBe(
      false,
    );
    expect(layerTokens(before)).toBe(5000);

    addTurn("run_short", "请列几种改法", "改".repeat(2500));
    const whole = await build(prompt);
    const history = whole.manifest.find(
      (item) => item.id === "session-history",
    );
    expect(history).toMatchObject({
      includedTurns: 1,
      omittedTurns: 0,
      tokenBudget: 1666,
    });
    expect(history).not.toHaveProperty("excerptedTurns");
    expect(history).not.toHaveProperty("truncated");
    expect(history?.text).toContain("改".repeat(2500));
    expect(layerTokens(whole)).toBe(5000 - history!.estimatedTokens);
    expect(whole.estimatedTokens).toBe(12_000);

    addTurn("run_long", "再详细些", "细".repeat(20_000));
    const excerpted = await build(prompt);
    expect(
      excerpted.manifest.find((item) => item.id === "session-history"),
    ).toMatchObject({
      includedTurns: 1,
      omittedTurns: 1,
      excerptedTurns: 1,
      truncated: true,
      tokenBudget: 1666,
    });
    expect(excerpted.estimatedTokens).toBeLessThanOrEqual(12_000);
    store.close();
  });

  it("传入模型窗口时，总量、各资料层与历史按同一比例缩放", async () => {
    const { store, addTurn, attach, build } = await setup(20_000);
    addTurn("run_long", "请列几种改法", "改".repeat(40_000));
    const budgets = (built: Awaited<ReturnType<typeof build>>) =>
      Object.fromEntries(
        built.manifest.map((item) => [item.id, item.tokenBudget]),
      );
    const fixed = budgets(await build("按第二种改"));
    const same = await build("按第二种改", undefined, {
      contextWindow: 100_000,
      maxOutputTokens: 8192,
    });
    expect(budgets(same)).toEqual(fixed);

    // 窗口 40 万对应 40,000，是固定预算的 10/3
    const large = await build("按第二种改", undefined, {
      contextWindow: 400_000,
      maxOutputTokens: 8192,
    });
    expect(budgets(large)).toMatchObject({
      setting: Math.round((fixed.setting! * 10) / 3),
      style: Math.round((fixed.style! * 10) / 3),
      "session-history": 20_000,
    });
    expect(large.estimatedTokens).toBeGreaterThan(30_000);
    expect(large.estimatedTokens).toBeLessThanOrEqual(40_000);

    const small = { contextWindow: 16_000, maxOutputTokens: 8192 };
    const attached = await build(
      "按第二种改",
      [await attach(1, "附".repeat(30_000))],
      small,
    );
    expect(attached.estimatedTokens).toBeLessThanOrEqual(3200);
    await expect(build("令".repeat(7000), undefined, small)).rejects.toThrow(
      "上限 3200 token",
    );
    store.close();
  });

  it("资料较少时最近一轮 7,000 字答复完整带入，资料不受影响", async () => {
    const { store, addTurn, build } = await setup(200);
    const before = await build("按第二种改");
    addTurn("run_long", "请列几种改法", "改".repeat(7000));
    const built = await build("按第二种改");
    const history = built.manifest.find(
      (item) => item.id === "session-history",
    );
    expect(history?.tokenBudget).toBe(6000);
    expect(history?.text).toContain("改".repeat(7000));
    expect(layerTokens(built)).toBe(layerTokens(before));
    store.close();
  });

  it.each([2, 8])(
    "%i 个 30,000 字附件可以发送，每个都有内容，并为历史留出空间",
    async (count) => {
      const { store, addTurn, attach, build } = await setup(20_000);
      addTurn("run_long", "请列几种改法", "改".repeat(7000));
      const marks = [..."甲乙丙丁戊己庚辛"].slice(0, count);
      const attachments = await Promise.all(
        marks.map((mark, index) => attach(index, mark.repeat(30_000))),
      );
      const built = await build("请对照这些附件", attachments);
      const content = String(
        (built.messages.at(-1) as { content: unknown }).content,
      );
      for (const mark of marks) expect(content).toContain(mark.repeat(1000));
      expect(content.match(/已截断，全文 30000 字/gu)).toHaveLength(count);
      expect(built.estimatedTokens).toBeLessThanOrEqual(12_000);
      expect(
        built.manifest.find((item) => item.id === "session-history"),
      ).toMatchObject({ includedTurns: 1, excerptedTurns: 1 });
      store.close();
    },
  );
});
