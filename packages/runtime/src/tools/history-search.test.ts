import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DECISION_ADDED,
  DECISION_UPDATED,
  type Event,
  type ProjectDecision,
} from "@wordhub/contracts";
import { WordHubStore } from "@wordhub/store";
import { describe, expect, it } from "vitest";
import { createBuiltinTools } from "./builtin.js";
import {
  HISTORY_PAGE_CHARS,
  HISTORY_RESULT_CHARS,
  decisionDocuments,
  dialogueDocuments,
  manuscriptDocuments,
  searchPassages,
  searchTerms,
} from "./history-search.js";
import { projectTools } from "./project.js";

const event = (
  seq: number,
  type: string,
  payload: Record<string, unknown>,
  runId = "r1",
): Event => ({
  id: `e${seq}`,
  seq,
  schemaVersion: 1,
  projectId: "p",
  sessionId: "s1",
  runId,
  type,
  actor:
    type === "chat.user_message"
      ? { type: "user", id: "user" }
      : { type: "agent", id: "editor" },
  occurredAt: "2026-12-24T08:00:00.000Z",
  visibility: "room",
  payload,
});

describe("可查找的内容", () => {
  it("对话写明会话、说话人、日期与编号，排除本轮与所属工作流", () => {
    const events = [
      event(1, "chat.user_message", { text: "卷名定了吗" }),
      event(2, "run.finished", { text: "定为沉沙" }),
      event(3, "chat.user_message", { text: "本轮的问题" }, "now"),
      event(4, "chat.user_message", { text: "工作流的指令" }, "flow"),
    ];
    expect(
      dialogueDocuments(events, {
        excludeRunIds: ["now", "flow", undefined],
        sessionTitles: new Map([["s1", "情节讨论"]]),
      }),
    ).toEqual([
      {
        where: "对话〈情节讨论〉，作者，2026-12-24，seq 1",
        text: "卷名定了吗",
      },
      {
        where: "对话〈情节讨论〉，editor 的答复，2026-12-24，seq 2",
        text: "定为沉沙",
      },
    ]);
  });

  it("文稿读磁盘上的现行文件，含子目录，跳过隐藏目录、其他格式与链接", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-search-"));
    const outside = await mkdtemp(path.join(os.tmpdir(), "wordhub-outside-"));
    try {
      const write = async (name: string, text: string) => {
        await mkdir(path.dirname(path.join(root, name)), { recursive: true });
        await writeFile(path.join(root, name), text);
      };
      await write("chapters/第一章.md", "正文");
      await write("chapters/卷二/第二章.tex", "正文二");
      await write("chapters/.cache/x.md", "缓存");
      await write("chapters/图.png", "图");
      await write("chapters/空.md", " ");
      await write(".wordhub/bible/setting.md", "设定");
      await write("私人笔记.md", "不在文稿目录");
      await writeFile(path.join(outside, "secret.md"), "目录外");
      await symlink(outside, path.join(root, "chapters", "外链"), "junction");
      const found = await manuscriptDocuments(root, [
        "chapters",
        "chapters",
        ".wordhub/bible",
        "没有这个目录",
      ]);
      expect(found.map(({ where }) => where).sort()).toEqual([
        ".wordhub/bible/setting.md",
        "chapters/卷二/第二章.tex",
        "chapters/第一章.md",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("按段落查找", () => {
  const search = (texts: string[], query: string) =>
    searchPassages(
      texts.map((text, index) => ({ where: `第${index + 1}篇`, text })),
      query,
    );

  it("中文取双字，英文数字取整词，单字保留", () => {
    expect(searchTerms("木匣是 K12 篙")).toEqual(["木匣", "匣是", "k12", "篙"]);
  });

  it("不要求整句相同，命中的词越多越靠前", () => {
    const { text, shown, total } = search(
      ["掌柜出门了。", "掌柜失踪前只吃素。", "今日无事。"],
      "掌柜 失踪 习惯",
    );
    expect(text).toBe("【第2篇】掌柜失踪前只吃素。\n【第1篇】掌柜出门了。");
    expect([shown, total]).toEqual([2, 2]);
  });

  it("单字也能查；同分时较新的在前；没有命中返回空", () => {
    expect(search(["篙断了。", "篙断了。"], "篙").text).toBe(
      "【第2篇】篙断了。\n【第1篇】篙断了。",
    );
    expect(search(["篙断了。"], "橹")).toEqual({
      text: "",
      shown: 0,
      total: 0,
    });
    expect(search([], "橹").shown).toBe(0);
    expect(search(["篙断了。"], "，。").shown).toBe(0);
  });

  it("只沾到一个常用字的段落不列出", () => {
    const common = Array.from({ length: 30 }, (_, i) => `钱${"。".repeat(i)}`);
    const { text } = search(
      [...common, "验尸时指甲里有朱砂。"],
      "验尸 朱砂 钱",
    );
    expect(text).toBe("【第31篇】验尸时指甲里有朱砂。");
  });

  it("总长有上限，一篇长文不会占满结果，没有句读的长行也会切开", () => {
    const { text, shown, total } = search(
      [
        "台账".repeat(3000),
        ...Array.from({ length: 30 }, () => "台账一条。".repeat(40)),
      ],
      "台账",
    );
    expect(text.length).toBeLessThanOrEqual(HISTORY_RESULT_CHARS);
    expect(text.match(/【第1篇】/gu)?.length ?? 0).toBeLessThanOrEqual(3);
    expect(total).toBeGreaterThan(shown);
  });
});

describe("查找项目决定", () => {
  const decision = (
    id: string,
    text: string,
    extra: Partial<ProjectDecision> = {},
  ): ProjectDecision => ({
    id,
    kind: "decision",
    text,
    status: "active",
    createdAt: "",
    updatedAt: "",
    ...extra,
  });
  const retired = { status: "retired" } as const;
  const lines = (
    decisions: ProjectDecision[],
    dialogue: string[],
    query: string,
  ) =>
    searchPassages(
      [
        ...decisionDocuments(decisions),
        ...dialogue.map((text) => ({ where: "对话", text })),
      ],
      query,
    ).text.split("\n");

  it("写明是否仍然有效；有效的排在同等相关的对话之前", () => {
    expect(
      lines(
        [
          decision("D1", "凶手是阿福", retired),
          decision("D2", "凶手是老周", { kind: "constraint" }),
        ],
        ["也许：凶手是老周", "今日无事"],
        "凶手 老周",
      ),
    ).toEqual([
      "【项目决定 D2，作者已确认】约定：凶手是老周",
      "【对话】也许：凶手是老周",
      "【项目决定 D1，已撤回，不再适用】决定：凶手是阿福",
    ]);
  });

  it("明显更相关的对话不会被决定压住", () => {
    expect(
      lines(
        [decision("D1", "凶手另有其人")],
        ["凶手把木匣沉进井里"],
        "凶手 木匣 井里",
      )[0],
    ).toContain("木匣沉进井里");
  });

  it("只查「项目决定」时全部列出：有效的在前，撤回的其次，对话在后", () => {
    const found = lines(
      [
        decision("D1", "甲", { kind: "constraint" }),
        decision("D2", "乙", retired),
        decision("D3", "丙。".repeat(100)),
      ],
      ["项目决定还没列。", "无关"],
      "「项目决定」",
    );
    expect(found.map((line) => line.slice(0, 8))).toEqual([
      "【项目决定 D3",
      "【项目决定 D1",
      "【项目决定 D2",
      "【对话】项目决定",
    ]);
  });

  it("正式工具读得到决定，只限本项目", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-decided-"));
    const store = new WordHubStore(path.join(root, "store"));
    const search = async (projectId: string) => {
      const { tools } = projectTools({
        store,
        projectId,
        sessionId: `${projectId}-s`,
        runId: "now",
        projectPath: path.join(root, projectId),
        agent: { name: "editor", tools: ["history.search"] } as never,
        event: () => "",
        approved: new Map(),
      });
      const tool = tools.find(({ name }) => name === "history.search")!;
      const { content } = await tool.execute("t", {
        query: "项目决定",
      } as never);
      return JSON.stringify(content);
    };
    try {
      for (const id of ["a", "b"]) {
        store.createProject({ id, name: id, folderPath: path.join(root, id) });
        store.createSession({ id: `${id}-s`, projectId: id, title: id });
      }
      const append = (type: string, payload: Record<string, unknown>) =>
        store.appendEvent({
          schemaVersion: 1,
          projectId: "a",
          sessionId: "a-s",
          runId: "decision_1",
          type,
          actor: { type: "user", id: "user" },
          occurredAt: "2026-12-24T08:00:00.000Z",
          visibility: "internal",
          payload,
        });
      append(DECISION_ADDED, { id: "D1", kind: "decision", text: "叫裴照" });
      expect(await search("a")).toContain(
        "【项目决定 D1，作者已确认】决定：叫裴照",
      );
      append(DECISION_UPDATED, { id: "D1", status: "retired" });
      expect(await search("a")).toContain("项目决定 D1，已撤回，不再适用");
      expect(await search("b")).toContain("没有找到");
    } finally {
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("history 工具", () => {
  const tools = (text: string) =>
    createBuiltinTools({
      searchHistory: async () => ({ text: "【甲】一段", shown: 1, total: 5 }),
      getHistory: async (seq: number) =>
        seq === 7 ? { where: "对话，seq 7", text } : undefined,
    } as unknown as Parameters<typeof createBuiltinTools>[0]);
  const run = async (name: string, args: object, text = "") => {
    const tool = tools(text).find((item) => item.name === name)!;
    const { content } = await tool.execute("t", args as never);
    return content.map((block) => ("text" in block ? block.text : "")).join("");
  };

  it("说明还有多少段没列出", async () => {
    expect(await run("history.search", { query: "甲" })).toContain(
      "共 5 段相关，按相关度列出 1 段",
    );
  });

  it("读全文时分页，拼起来与原文一致", async () => {
    const full = "甲乙丙丁".repeat(3000);
    const first = await run("history.get", { seq: 7 }, full);
    expect(first).toContain(`offset=${HISTORY_PAGE_CHARS}`);
    const second = await run(
      "history.get",
      { seq: 7, offset: HISTORY_PAGE_CHARS },
      full,
    );
    expect(second).not.toContain("offset=");
    const body = (page: string) => page.split("\n")[1]!;
    expect(body(first) + body(second)).toBe(full);
    expect(await run("history.get", { seq: 8 })).toContain("没有编号为 8");
  });
});
