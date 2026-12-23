import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { contentHash, WordHubStore } from "@wordhub/store";
import { beforeEach, describe, expect, it } from "vitest";
import type { AgentDefinition } from "../types.js";
import { PermissionGuard } from "./permissions.js";
import { projectTools } from "./project.js";

const agent = (writeScopes: string[]): AgentDefinition => ({
  name: "planner",
  displayName: "纲领",
  description: "测试",
  model: { provider: "deepseek", id: "deepseek-flash", reasoning: "low" },
  tools: ["bible.read", "bible.propose"],
  write: "propose",
  writeScopes,
  confirmBeforeWrite: false,
  memoryScopes: { read: ["bible"], write: ["bible"] },
  maxTurns: 8,
  source: "builtin",
  sourcePath: "planner",
  systemPrompt: "",
  version: "t",
});

describe("bible.propose 的路径权限与审批", () => {
  const guard = new PermissionGuard();
  const allowed = (scope: string, target: string) => {
    try {
      guard.assert(agent([scope]), "bible.propose", target);
      return true;
    } catch {
      return false;
    }
  };

  it.each(["bible/**", ".wordhub/bible/**"])(
    "范围 %s 接受与 bible.read 相同的各种写法",
    (scope) => {
      for (const target of [
        "setting.md",
        "bible/setting.md",
        ".wordhub/bible/setting.md",
        ".wordhub\\bible\\setting.md",
      ])
        expect(allowed(scope, target), target).toBe(true);
    },
  );

  it("不能借相对路径写到设定集以外", () => {
    for (const target of [
      "../project.json",
      "bible/../../chapters/第一章.md",
      "../../chapters/第一章.md",
    ])
      for (const scope of ["bible/**", "chapters/**", "**"])
        expect(allowed(scope, target), `${scope} ${target}`).toBe(false);
    expect(allowed("chapters/**", "setting.md")).toBe(false);
  });

  it("即使 Agent 没要求写前确认，也必须由作者审批", () => {
    expect(guard.requiresApproval(agent(["bible/**"]), "bible.propose")).toBe(
      true,
    );
  });
});

describe("bible.propose 批准后写入", () => {
  let setting: string;
  let folder: string;
  let events: Array<{ type: string; payload: Record<string, unknown> }>;
  let propose: (params: Record<string, unknown>) => Promise<unknown>;
  beforeEach(async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "wordhub-bible-"));
    folder = path.join(root, "长安夜", ".wordhub", "bible");
    setting = path.join(folder, "setting.md");
    await mkdir(folder, { recursive: true });
    await writeFile(setting, "原设定");
    const store = new WordHubStore(path.join(root, "store"));
    const projectPath = path.join(root, "长安夜");
    const project = store.createProject({
      name: "长安夜",
      folderPath: projectPath,
    });
    events = [];
    const { tools } = projectTools({
      store,
      projectId: project.id,
      sessionId: "s",
      runId: "r",
      projectPath,
      agent: agent(["bible/**"]),
      approved: new Map(),
      event: (type, payload) => {
        events.push({ type, payload });
        return "e";
      },
    });
    const tool = tools.find((item) => item.name === "bible.propose")!;
    propose = (params) => tool.execute("t", params);
  });

  it("带着读到的哈希修改现有文件", async () => {
    await propose({
      path: "setting.md",
      content: "原设定\n新设定",
      expectedHash: contentHash(Buffer.from("原设定")),
    });
    expect(await readFile(setting, "utf8")).toBe("原设定\n新设定");
    expect(events).toMatchObject([
      {
        type: "file.updated",
        payload: { path: ".wordhub/bible/setting.md" },
      },
    ]);
  });

  it("没带哈希或哈希过期时拒绝覆盖现有文件", async () => {
    await expect(
      propose({ path: "setting.md", content: "覆盖" }),
    ).rejects.toThrow();
    await expect(
      propose({
        path: "setting.md",
        content: "覆盖",
        expectedHash: contentHash(Buffer.from("旧版本")),
      }),
    ).rejects.toThrow();
    expect(await readFile(setting, "utf8")).toBe("原设定");
    expect(events).toEqual([]);
  });

  it("新建设定文件不需要哈希", async () => {
    await propose({ path: "bible/evidence-ledger.md", content: "台账" });
    expect(
      await readFile(path.join(folder, "evidence-ledger.md"), "utf8"),
    ).toBe("台账");
  });
});
