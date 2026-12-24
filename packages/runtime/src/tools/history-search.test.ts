import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Event } from "@wordhub/contracts";
import { describe, expect, it } from "vitest";
import { createBuiltinTools } from "./builtin.js";
import {
  HISTORY_PAGE_CHARS,
  HISTORY_RESULT_CHARS,
  dialogueDocuments,
  manuscriptDocuments,
  searchPassages,
  searchTerms,
} from "./history-search.js";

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
