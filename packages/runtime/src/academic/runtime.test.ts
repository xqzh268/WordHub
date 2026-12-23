import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  agentCatalogFor,
  validateAgentForm,
  type AgentFormInput,
} from "../agents/custom.js";
import { listChapters, readChapter } from "../chapters/service.js";
import { definitionFor, workflowRoute } from "../coordinator/routing.js";
import { exportChapters } from "../export/run.js";
import { builtinModelConfig, ModelSettings } from "../models/settings.js";
import { ProjectService } from "../projects/service.js";
import { verifyCitations } from "../tools/citations.js";
import { PermissionGuard } from "../tools/permissions.js";
import { saveAcademicConfig } from "./config.js";

const roots: string[] = [];
const workspaceRoot = process.cwd();
const novelAgentsRoot = path.join(workspaceRoot, "packages/novel/agents");
const academicAgentsRoot = path.join(workspaceRoot, "packages/academic/agents");

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  while (roots.length) {
    const dir = roots.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("学术工作流路由与定义", () => {
  it("按学术意图正确路由，不影响小说路由", () => {
    expect(workflowRoute({ prompt: "起草第一章绪论" }, "academic")).toBe(
      "write-section",
    );
    expect(workflowRoute({ prompt: "撰写实验与分析全流程" }, "academic")).toBe(
      "write-section-full",
    );
    expect(
      workflowRoute({ prompt: "请评审当前文稿的引用与逻辑" }, "academic"),
    ).toBe("review-section");
    expect(
      workflowRoute({ prompt: "定稿 manuscript/第一章.md" }, "academic"),
    ).toBe("finalize-section");
    expect(workflowRoute({ prompt: "@all 请讨论方法设计" }, "academic")).toBe(
      "all",
    );
    expect(workflowRoute({ prompt: "写第一章" }, "novel")).toBe(
      "write-chapter",
    );
    expect(workflowRoute({ prompt: "请评审当前章节" }, "novel")).toBe(
      "review-only",
    );
  });

  it("学术工作流文件均可加载，write-section 包含 researcher -> writer -> editor -> reviewer", async () => {
    const writeSection = await definitionFor(
      workspaceRoot,
      "write-section",
      "academic",
    );
    expect(writeSection.nodes.map((n) => [n.agent, n.kind])).toEqual([
      ["researcher", "research"],
      ["writer", "write"],
      ["editor", "edit"],
      ["reviewer", "review"],
    ]);

    const full = await definitionFor(
      workspaceRoot,
      "write-section-full",
      "academic",
    );
    expect(full.nodes.some((n) => n.kind === "rework")).toBe(true);

    const review = await definitionFor(
      workspaceRoot,
      "review-section",
      "academic",
    );
    expect(review.nodes.map((n) => n.agent)).toEqual(["reviewer"]);

    const finalize = await definitionFor(
      workspaceRoot,
      "finalize-section",
      "academic",
    );
    expect(finalize.nodes.map((n) => n.agent)).toEqual(["observer"]);

    const all = await definitionFor(workspaceRoot, "all", "academic");
    expect(all.nodes.map((n) => n.agent)).toEqual([
      "researcher",
      "writer",
      "editor",
      "reviewer",
      "observer",
      "planner",
    ]);
  });
});

describe("学术评审引文核验", () => {
  it("支持学术评审分类、自定义文稿目录与工作区代码文件引用，拒绝 .wordhub 元数据与越界路径", async () => {
    const folder = await tempDir("wordhub-academic-cite-");
    await mkdir(path.join(folder, "docs", "thesis"), { recursive: true });
    await mkdir(path.join(folder, "src"), { recursive: true });
    await mkdir(path.join(folder, ".wordhub", "bible"), { recursive: true });
    await writeFile(
      path.join(folder, "docs", "thesis", "第一章.md"),
      "# 绪论\n系统采用双通道注意力模块提取多尺度特征。\n",
      "utf8",
    );
    await writeFile(
      path.join(folder, "src", "model.py"),
      "class DualChannelAttention:\n    # 提取多尺度特征的核心实现\n    pass\n",
      "utf8",
    );
    await writeFile(
      path.join(folder, ".wordhub", "bible", "terminology.md"),
      "DualChannelAttention：双通道注意力模块。\n",
      "utf8",
    );
    await writeFile(
      path.join(folder, ".wordhub", "project.json"),
      JSON.stringify({ schemaVersion: 1, kind: "academic" }),
      "utf8",
    );

    const options = { kind: "academic" as const, documentDir: "docs/thesis" };
    // evidence / citation / format 只需 1 处引文，可引代码文件
    await expect(
      verifyCitations(
        folder,
        "evidence",
        [{ source: "src/model.py", quote: "class DualChannelAttention" }],
        options,
      ),
    ).resolves.toBeUndefined();

    // terminology / logic 需要 2 处引文
    await expect(
      verifyCitations(
        folder,
        "terminology",
        [{ source: "docs/thesis/第一章.md", quote: "双通道注意力模块" }],
        options,
      ),
    ).rejects.toThrow(/至少要引用2处/u);

    await expect(
      verifyCitations(
        folder,
        "terminology",
        [
          { source: "docs/thesis/第一章.md", quote: "双通道注意力模块" },
          {
            source: ".wordhub/bible/terminology.md",
            quote: "DualChannelAttention：双通道注意力模块",
          },
        ],
        options,
      ),
    ).resolves.toBeUndefined();

    // 禁止引用 .wordhub 非 bible 内部文件或目录穿越
    await expect(
      verifyCitations(
        folder,
        "evidence",
        [{ source: ".wordhub/project.json", quote: "academic" }],
        options,
      ),
    ).rejects.toThrow(/无效/u);
    await expect(
      verifyCitations(
        folder,
        "evidence",
        [{ source: "../outside.txt", quote: "secret" }],
        options,
      ),
    ).rejects.toThrow(/无效/u);
  });
});

describe("ModelSettings 与学术角色/目录隔离", () => {
  it("无项目路径默认返回小说 5 角色；学术项目返回 6 角色并动态重写 manuscriptDir 写权限", async () => {
    const appData = await tempDir("wordhub-ms-appdata-");
    const academicFolder = await tempDir("wordhub-ms-academic-");
    await mkdir(path.join(academicFolder, ".wordhub"), { recursive: true });
    await writeFile(
      path.join(academicFolder, ".wordhub", "project.json"),
      JSON.stringify({
        schemaVersion: 1,
        projectId: "proj-acad",
        kind: "academic",
        linkedFolder: academicFolder,
        storage: "appData/WordHub/projects",
      }),
      "utf8",
    );
    await saveAcademicConfig(academicFolder, {
      scenario: "patent",
      manuscriptDir: "docs/thesis",
    });

    const settings = new ModelSettings(new ProjectService(appData), {
      novel: novelAgentsRoot,
      academic: academicAgentsRoot,
    });

    const fallback = await settings.view(undefined);
    expect(fallback.agents.map((a) => a.id).sort()).toEqual([
      "editor",
      "observer",
      "planner",
      "reviewer",
      "writer",
    ]);

    const academicView = await settings.view(academicFolder);
    expect(academicView.agents.map((a) => a.id).sort()).toEqual([
      "editor",
      "observer",
      "planner",
      "researcher",
      "reviewer",
      "writer",
    ]);
    expect(
      academicView.agents.find((a) => a.id === "researcher")?.displayName,
    ).toBe("调研");
    expect(
      academicView.agents.find((a) => a.id === "observer")?.displayName,
    ).toBe("记录员");

    const writer = await settings.resolve({
      agentId: "writer",
      projectPath: academicFolder,
    });
    const editor = await settings.resolve({
      agentId: "editor",
      projectPath: academicFolder,
    });
    const researcher = await settings.resolve({
      agentId: "researcher",
      projectPath: academicFolder,
    });
    for (const { definition } of [writer, editor]) {
      expect(definition?.writeScopes).toEqual([
        "docs/thesis/**",
        "chapters/**/*.tex",
      ]);
      if (!definition) throw new Error("缺少学术角色");
      const guard = new PermissionGuard();
      expect(guard.requiresApproval(definition, "latex.write")).toBe(true);
      expect(guard.requiresApproval(definition, "latex.edit")).toBe(true);
      for (const file of ["chapters/demo.tex", "chapters/附录/一.tex"]) {
        guard.assert(definition, "latex.write", file);
        guard.assert(definition, "latex.edit", file);
        expect(() => guard.assert(definition, "doc.write", file)).toThrow();
      }
      for (const file of [
        "main.tex",
        "docs/thesis/main.tex",
        "chapters/../main.tex",
        "chapters/a.md",
      ]) {
        expect(() => guard.assert(definition, "latex.write", file)).toThrow();
      }
    }
    expect(researcher.definition?.write).toBe("none");
  });
});

describe("学术自建 Agent 表单校验与文稿读写导出", () => {
  it("保留 researcher 标识并接受自定义 manuscriptDir 写范围", () => {
    const catalog = agentCatalogFor("academic", "docs/thesis");
    expect(catalog.writeScopes).toEqual([
      "docs/thesis/**",
      ".wordhub/bible/**",
    ]);
    expect(catalog.readScopes).toContain("manuscript");
    expect(catalog.readScopes).toContain("workspace");

    const input: AgentFormInput = {
      name: "patent-checker",
      displayName: "专利审查员",
      description: "检查权利要求书与说明书的对应关系",
      prompt: "你是专利审查助手。",
      model: { provider: "deepseek", id: "deepseek-flash", reasoning: "low" },
      tools: ["doc.read", "doc.write"],
      write: "write",
      writeScopes: ["docs/thesis/**"],
      readScopes: ["manuscript", "workspace", "bible"],
      confirmBeforeWrite: true,
      maxTurns: 8,
    };
    const config = builtinModelConfig();
    const ok = validateAgentForm(input, {
      config,
      others: [],
      projectKind: "academic",
      documentDir: "docs/thesis",
    });
    expect(ok.frontmatter.writeScopes).toEqual(["docs/thesis/**"]);

    expect(() =>
      validateAgentForm(
        { ...input, name: "researcher" },
        {
          config,
          others: [],
          projectKind: "academic",
          documentDir: "docs/thesis",
        },
      ),
    ).toThrow(/内置 Agent/u);

    expect(() =>
      validateAgentForm(
        { ...input, writeScopes: ["chapters/**"] },
        {
          config,
          others: [],
          projectKind: "academic",
          documentDir: "manuscript",
        },
      ),
    ).toThrow(/不支持的写入范围/u);
  });

  it("在 manuscript/ 下读写与导出，不会创建 chapters/", async () => {
    const folder = await tempDir("wordhub-academic-docs-");
    await mkdir(path.join(folder, "manuscript"), { recursive: true });
    await writeFile(
      path.join(folder, "manuscript", "第一章.md"),
      "# 第一章 绪论\n\n本文研究多智能体协作写作系统。\n",
      "utf8",
    );

    const list = await listChapters(folder, "manuscript");
    expect(list).toHaveLength(1);
    expect(list[0]?.path).toBe("manuscript/第一章.md");

    const file = await readChapter(
      folder,
      "manuscript/第一章.md",
      "manuscript",
    );
    expect(file.content).toContain("多智能体协作写作系统");

    const outPath = path.join(folder, "export.txt");
    const exported = await exportChapters({
      folder,
      directory: "manuscript",
      scope: "book",
      format: "txt-utf8",
      outPath,
    });
    expect(exported.chapters).toBe(1);
    expect(exported.bytes).toBeGreaterThan(0);

    await expect(stat(path.join(folder, "chapters"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
