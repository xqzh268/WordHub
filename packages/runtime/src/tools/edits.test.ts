import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { contentHash, WordHubStore } from "@wordhub/store";
import { beforeEach, describe, expect, it } from "vitest";
import type { AgentDefinition } from "../types.js";
import { applyEdits } from "./edits.js";
import { PermissionGuard } from "./permissions.js";
import { projectTools } from "./project.js";

const failure = (source: string, edits: { old: string; new: string }[]) => {
  try {
    applyEdits(source, edits);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("应当抛出错误");
};

describe("applyEdits 套用局部修改", () => {
  it("按原文定位多处修改，与提交顺序无关，新文不参与匹配", () => {
    expect(
      applyEdits("甲乙丙丁", [
        { old: "丁", new: "甲" },
        { old: "甲", new: "丁丁" },
        { old: "乙", new: "" },
      ]),
    ).toBe("丁丁丙甲");
  });

  it("新文里的 $ 模式与反斜杠原样写入", () => {
    const text = "$& $1 $$ $` \\alpha";
    expect(applyEdits("前A后", [{ old: "A", new: text }])).toBe(`前${text}后`);
  });

  it("CRLF 文件接受 LF 原文，写回保持 CRLF", () => {
    expect(
      applyEdits("一\r\n二\r\n三\r\n四\r\n", [
        { old: "二\n三", new: "2\n2.5\n3" },
        { old: "\n四", new: "\n4" },
      ]),
    ).toBe("一\r\n2\r\n2.5\r\n3\r\n4\r\n");
  });

  it("LF 文件接受 CRLF 原文；混用换行时没改到的部分逐字不变", () => {
    expect(applyEdits("一\n二\n三", [{ old: "一\r\n二", new: "1\r\n2" }])).toBe(
      "1\n2\n三",
    );
    expect(applyEdits("a\r\nb\nc\nd\ne", [{ old: "d", new: "D" }])).toBe(
      "a\r\nb\nc\nD\ne",
    );
  });

  it("逐条指出没找到、出现多次、相同与为空的位置", () => {
    const message = failure("甲乙甲", [
      { old: "乙", new: "丙" },
      { old: "丁", new: "戊" },
      { old: "甲", new: "己" },
      { old: "乙\r\n", new: "乙\n" },
      { old: "", new: "庚" },
    ]);
    expect(message).not.toContain("第 1 处");
    expect(message).toContain("第 2 处：没有找到原文");
    expect(message).toContain("第 3 处：原文出现了 2 次");
    expect(message).toContain("第 4 处：原文与新文相同");
    expect(message).toContain("第 5 处：原文为空");
    expect(message).toContain("多带几行上下文");
  });

  it("自身重叠的出现也算多次", () => {
    expect(failure("aaa", [{ old: "aa", new: "b" }])).toContain("出现了 2 次");
  });

  it("重叠的修改被拒绝，首尾相接的可以", () => {
    const message = failure("甲乙丙丁戊", [
      { old: "丙丁", new: "x" },
      { old: "甲乙丙丁戊", new: "y" },
      { old: "戊", new: "z" },
    ]);
    expect(message).toContain("第 1 处与第 2 处");
    expect(message).toContain("第 2 处与第 3 处");
    expect(
      applyEdits("甲乙丙", [
        { old: "甲", new: "1" },
        { old: "乙", new: "2" },
      ]),
    ).toBe("12丙");
  });
});

const agent: AgentDefinition = {
  name: "writer",
  displayName: "写手",
  description: "测试",
  model: { provider: "deepseek", id: "deepseek-flash", reasoning: "low" },
  tools: ["latex.edit", "bible.edit"],
  write: "write",
  writeScopes: ["chapters/**/*.tex", "bible/**"],
  confirmBeforeWrite: false,
  memoryScopes: { read: ["bible"], write: [] },
  maxTurns: 8,
  source: "builtin",
  sourcePath: "writer",
  systemPrompt: "",
  version: "t",
};

describe("局部修改的权限与审批", () => {
  const guard = new PermissionGuard();

  it("总是要求审批", () => {
    for (const tool of agent.tools)
      expect(guard.requiresApproval(agent, tool), tool).toBe(true);
  });

  it("latex.edit 只能改 chapters/ 下的 .tex，且需要直接写入权限", () => {
    guard.assert(agent, "latex.edit", "chapters/4-design.tex");
    for (const target of [
      "main.tex",
      "chapters/../main.tex",
      "chapters/a.md",
      ".wordhub/bible/setting.md",
    ])
      expect(
        () =>
          guard.assert({ ...agent, writeScopes: ["**"] }, "latex.edit", target),
        target,
      ).toThrow();
    expect(() =>
      guard.assert(
        { ...agent, write: "propose" },
        "latex.edit",
        "chapters/4-design.tex",
      ),
    ).toThrow("只允许提出修改方案");
  });

  it("bible.edit 接受设定集的等价写法，不能越出设定集", () => {
    const planner = { ...agent, write: "propose" as const };
    for (const target of [
      "setting.md",
      "bible/setting.md",
      ".wordhub/bible/setting.md",
      ".wordhub\\bible\\setting.md",
    ])
      guard.assert(planner, "bible.edit", target);
    for (const target of ["../project.json", "bible/../../chapters/a.md"])
      expect(() =>
        guard.assert({ ...planner, writeScopes: ["**"] }, "bible.edit", target),
      ).toThrow();
  });
});

describe("局部修改写入文件", () => {
  let projectPath: string;
  let store: WordHubStore;
  let projectId: string;
  let dirty: string[];
  let events: Array<{ type: string; payload: Record<string, unknown> }>;
  let edit: (
    name: string,
    params: Record<string, unknown>,
  ) => Promise<{ text: string; details: Record<string, unknown> }>;
  const chapter = () => path.join(projectPath, "chapters", "a.tex");
  const setting = () =>
    path.join(projectPath, ".wordhub", "bible", "setting.md");
  const hash = (text: string) => contentHash(Buffer.from(text));

  beforeEach(async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-edit-"));
    projectPath = path.join(root, "论文");
    await mkdir(path.join(projectPath, "chapters"), { recursive: true });
    await mkdir(path.dirname(setting()), { recursive: true });
    await writeFile(chapter(), "一\r\n二\r\n");
    await writeFile(setting(), "原设定");
    store = new WordHubStore(path.join(root, "store"));
    projectId = store.createProject({
      name: "论文",
      folderPath: projectPath,
    }).id;
    dirty = [];
    events = [];
    const { tools } = projectTools({
      store,
      projectId,
      sessionId: "s",
      runId: "r",
      projectPath,
      projectKind: "academic",
      agent,
      approved: new Map(),
      markLatexDirty: async (id) => {
        dirty.push(id);
      },
      event: (type, payload) => {
        events.push({ type, payload });
        return "e";
      },
    });
    edit = async (name, params) => {
      const result = await tools
        .find((item) => item.name === name)!
        .execute("t", params);
      const [part] = result.content;
      return {
        text: part?.type === "text" ? part.text : "",
        details: result.details as Record<string, unknown>,
      };
    };
  });

  it("latex.edit 走受控写入：修订、事件、编译标记与行首占位保护，哈希可接着用", async () => {
    const first = await edit("latex.edit", {
      path: "chapters/a.tex",
      expectedHash: hash("一\r\n二\r\n"),
      edits: [{ old: "二", new: "a \\\\\n[待补数据：b] \\\\" }],
    });
    const content = "一\r\na \\\\\r\n{[待补数据：b]} \\\\\r\n";
    expect(await readFile(chapter(), "utf8")).toBe(content);
    expect(first.text).toContain("共 1 处");
    expect(first.text).toContain(hash(content));
    expect(first.text).toContain("1 处表格行首");
    expect(dirty).toEqual([projectId]);
    expect(events).toMatchObject([
      {
        type: "file.updated",
        payload: { path: "chapters/a.tex", content, format: "latex" },
      },
    ]);
    expect(
      store.listRevisions(projectId, "file:chapters/a.tex").at(-1),
    ).toMatchObject({ status: "current", contentHash: hash(content) });
    await edit("latex.edit", {
      path: "chapters/a.tex",
      expectedHash: first.details.contentHash,
      edits: [{ old: "一", new: "壹" }],
    });
    expect(await readFile(chapter(), "utf8")).toBe(content.replace("一", "壹"));
  });

  it("bible.edit 与 bible.propose 写入同一份修订历史", async () => {
    const { text } = await edit("bible.edit", {
      path: "bible/setting.md",
      expectedHash: hash("原设定"),
      edits: [{ old: "原", new: "新" }],
    });
    expect(await readFile(setting(), "utf8")).toBe("新设定");
    expect(text).toContain("已修改 1 处");
    expect(text).toContain(hash("新设定"));
    expect(events).toMatchObject([
      {
        type: "file.updated",
        payload: { path: ".wordhub/bible/setting.md", text: "新设定" },
      },
    ]);
    expect(
      store.listRevisions(projectId, "bible:.wordhub/bible/setting.md").at(-1),
    ).toMatchObject({ status: "current", contentHash: hash("新设定") });
  });

  it("哈希过期、文件不存在、路径越界或有一处不成立时都不写入", async () => {
    const edits = [{ old: "一", new: "1" }];
    const current = hash("一\r\n二\r\n");
    await expect(
      edit("latex.edit", {
        path: "chapters/a.tex",
        expectedHash: hash("旧"),
        edits,
      }),
    ).rejects.toThrow("重新读取");
    await expect(
      edit("bible.edit", {
        path: "setting.md",
        expectedHash: hash("旧"),
        edits: [{ old: "原", new: "新" }],
      }),
    ).rejects.toThrow("重新读取");
    for (const [name, target] of [
      ["latex.edit", "chapters/没有.tex"],
      ["bible.edit", "没有.md"],
    ] as const)
      await expect(
        edit(name, { path: target, expectedHash: current, edits }),
      ).rejects.toThrow("整篇写入");
    for (const [name, target] of [
      ["latex.edit", "main.tex"],
      ["latex.edit", "chapters/../main.tex"],
      ["bible.edit", "../project.json"],
    ] as const)
      await expect(
        edit(name, { path: target, expectedHash: current, edits }),
        target,
      ).rejects.toThrow();
    await expect(
      edit("latex.edit", {
        path: "chapters/a.tex",
        expectedHash: current,
        edits: [...edits, { old: "三", new: "3" }],
      }),
    ).rejects.toThrow("第 2 处");
    expect(await readFile(chapter(), "utf8")).toBe("一\r\n二\r\n");
    expect(await readFile(setting(), "utf8")).toBe("原设定");
    expect(events).toEqual([]);
  });

  it("不是 UTF-8 的文件不做局部修改", async () => {
    const data = Buffer.concat([Buffer.from("一"), Buffer.from([0xff])]);
    await writeFile(chapter(), data);
    await expect(
      edit("latex.edit", {
        path: "chapters/a.tex",
        expectedHash: contentHash(data),
        edits: [{ old: "一", new: "1" }],
      }),
    ).rejects.toThrow("UTF-8");
    expect(await readFile(chapter())).toEqual(data);
  });
});
