import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WordHubStore } from "@wordhub/store";
import { beforeEach, describe, expect, it } from "vitest";
import type { AgentDefinition } from "../types.js";
import { projectTools } from "./project.js";

const agent = {
  name: "editor",
  displayName: "编辑",
  description: "测试",
  model: { provider: "deepseek", id: "deepseek-flash", reasoning: "low" },
  tools: ["doc.read", "bible.read"],
  write: "none",
  writeScopes: [],
  memoryScopes: { read: ["bible", "outline", "chapters"], write: [] },
  maxTurns: 8,
  source: "builtin",
  sourcePath: "editor",
  systemPrompt: "",
  version: "t",
} satisfies AgentDefinition;

let read: (name: string, target: string) => Promise<string>;
let description: string;
beforeEach(async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-read-"));
  const projectPath = path.join(root, "长安夜");
  await mkdir(path.join(projectPath, "chapters"), { recursive: true });
  await mkdir(path.join(projectPath, ".wordhub", "bible"), { recursive: true });
  await writeFile(path.join(projectPath, "chapters", "第一章 夜巡.md"), "正文");
  await writeFile(
    path.join(projectPath, ".wordhub", "bible", "setting.md"),
    "设定",
  );
  const store = new WordHubStore(path.join(root, "store"));
  const project = store.createProject({
    name: "长安夜",
    folderPath: projectPath,
  });
  const { tools } = projectTools({
    store,
    projectId: project.id,
    sessionId: "s",
    runId: "r",
    projectPath,
    agent,
    approved: new Map(),
    event: () => "e",
  });
  const tool = (name: string) => tools.find((item) => item.name === name)!;
  description = tool("doc.read").description;
  read = async (name, target) => {
    const result = await tool(name).execute("t", { path: target });
    return result.content
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("");
  };
});

describe("doc.read 路径", () => {
  it("工具说明写明正文目录", () => {
    expect(description).toContain("chapters/");
  });

  it.each(["chapters", "chapters/", "./chapters/", "chapters\\"])(
    "目录写成 %s 都能列出清单",
    async (target) => {
      expect(await read("doc.read", target)).toContain("第一章 夜巡.md");
    },
  );

  it("可以列出项目根目录，但不暴露内部数据目录", async () => {
    const listing = await read("doc.read", ".");
    expect(listing).toContain("[目录] chapters");
    expect(listing).not.toContain(".wordhub");
  });

  it.each(["chapters/第一章.md", "chapters/草稿/第一章.md"])(
    "文件名猜错时列出最近目录的实际文件：%s",
    async (target) => {
      await expect(read("doc.read", target)).rejects.toThrow("第一章 夜巡.md");
    },
  );

  it("上级目录也不存在时退到项目根目录", async () => {
    await expect(read("doc.read", "正文/一.md")).rejects.toThrow(
      /项目根目录 下现有：[\s\S]*chapters/u,
    );
  });

  it("设定文件猜错时列出设定目录", async () => {
    await expect(read("bible.read", "world.md")).rejects.toThrow("setting.md");
  });

  it.each(["../外部.md", "/etc/passwd", "C:/a.md", ".wordhub/project.json"])(
    "越界路径仍被拒绝且不给清单：%s",
    async (target) => {
      const failure = await read("doc.read", target).catch(
        (error: Error) => error.message,
      );
      expect(failure).toMatch(/不在项目受控范围内|不允许访问/u);
    },
  );
});
