import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WordHubStore } from "@wordhub/store";
import { afterEach, describe, expect, it } from "vitest";
import { agentCatalogFor, validateAgentForm } from "../agents/custom.js";
import { AgentRegistry } from "../agents/registry.js";
import { collectProjectContextLayers } from "../context/project.js";
import { builtinModelConfig } from "../models/settings.js";
import { verifyCitations } from "../tools/citations.js";
import { PermissionGuard } from "../tools/permissions.js";
import { projectTools } from "../tools/project.js";
import { type AcademicMount, saveAcademicConfig } from "./config.js";
import {
  createMountId,
  listWorkspaceTree,
  MAX_SEARCH_FILE_BYTES,
  readWorkspaceFile,
  searchWorkspace,
} from "./workspace.js";

const roots: string[] = [];
const academicAgentsRoot = path.join(process.cwd(), "packages/academic/agents");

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

describe("方式 C 工作区与外部只读挂载检索引擎", () => {
  it("支持 .gitignore 过滤（含注释、目录、锚定、通配与否定规则），并始终隔离 .git 与 .wordhub", async () => {
    const repo = await tempDir("wordhub-ws-tree-");
    await mkdir(path.join(repo, ".git", "objects"), { recursive: true });
    await mkdir(path.join(repo, ".wordhub", "bible"), { recursive: true });
    await mkdir(path.join(repo, "node_modules", "pkg"), { recursive: true });
    await mkdir(path.join(repo, "src"), { recursive: true });
    await mkdir(path.join(repo, "logs"), { recursive: true });
    await mkdir(path.join(repo, "sub"), { recursive: true });

    await writeFile(
      path.join(repo, ".gitignore"),
      [
        "# 忽略日志与构建产物",
        "",
        "*.log",
        "!important.log",
        "logs/",
        "/only-root.txt",
        "src/*.tmp",
      ].join("\n"),
      "utf8",
    );
    await writeFile(path.join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
    await writeFile(
      path.join(repo, ".wordhub", "project.json"),
      '{"kind":"academic"}\n',
    );
    await writeFile(path.join(repo, "node_modules", "pkg", "index.js"), "ok");
    await writeFile(path.join(repo, "src", "model.py"), "class Net:\n  pass\n");
    await writeFile(path.join(repo, "src", "scratch.tmp"), "ignore me");
    await writeFile(path.join(repo, "sub", "only-root.txt"), "keep nested");
    await writeFile(path.join(repo, "only-root.txt"), "ignore root");
    await writeFile(path.join(repo, "debug.log"), "ignore log");
    await writeFile(path.join(repo, "important.log"), "keep log");
    await writeFile(path.join(repo, "logs", "app.log"), "ignore dir");

    const tree = await listWorkspaceTree(repo, []);
    const paths = tree.entries.map((entry) => entry.path);
    expect(paths).toContain("src/model.py");
    expect(paths).toContain("important.log");
    expect(paths).toContain("sub/only-root.txt");
    expect(paths).not.toContain("debug.log");
    expect(paths).not.toContain("only-root.txt");
    expect(paths).not.toContain("src/scratch.tmp");
    expect(paths).not.toContain("logs");
    expect(paths).not.toContain("node_modules");
    expect(paths).not.toContain(".git");
    expect(paths).not.toContain(".wordhub");

    // includeIgnored 为 true 时可见构建忽略文件，但仍绝不暴露 .git 与 .wordhub
    const withIgnored = await listWorkspaceTree(repo, [], {
      includeIgnored: true,
    });
    const ignoredPaths = withIgnored.entries.map((entry) => entry.path);
    expect(ignoredPaths).toContain("debug.log");
    expect(ignoredPaths).toContain("node_modules");
    expect(ignoredPaths).not.toContain(".git");
    expect(ignoredPaths).not.toContain(".wordhub");

    // 截断限制
    const capped = await listWorkspaceTree(repo, [], {
      maxDepth: 1,
      maxEntries: 2,
    });
    expect(capped.entries).toHaveLength(2);
    expect(capped.truncated).toBe(true);
    expect(capped.totalShown).toBe(2);
  });

  it("支持多根目录搜索、glob 过滤与按行号读取，跳过二进制与超大文件", async () => {
    const repo = await tempDir("wordhub-ws-repo-");
    const extData = await tempDir("wordhub-ws-ext-");
    await mkdir(path.join(repo, "src"), { recursive: true });
    await writeFile(
      path.join(repo, "src", "trainer.py"),
      [
        "import math",
        "def train_step(lr=0.001):",
        "    # DualChannelLoss 核心损失",
        "    return lr * 0.5",
        "def eval_step():",
        "    return True",
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      path.join(repo, "src", "notes.md"),
      "说明：DualChannelLoss 在消融实验中提升 3.2%。\n",
      "utf8",
    );
    await writeFile(
      path.join(repo, "src", "weights.bin"),
      Buffer.from([0x00, 0x01, 0x02, 0x44, 0x75, 0x61, 0x6c]),
    );
    await writeFile(
      path.join(repo, "src", "blob.txt"),
      Buffer.from([65, 66, 0, 67, 68]), // 无二进制扩展名但含 null 字节
    );
    await writeFile(
      path.join(repo, "src", "huge.txt"),
      "DualChannelLoss\n".repeat(
        Math.ceil((MAX_SEARCH_FILE_BYTES + 1024) / 16),
      ),
      "utf8",
    );
    await writeFile(
      path.join(extData, "metrics.csv"),
      "model,acc\nDualChannelLoss,94.6\nBaseline,89.1\n",
      "utf8",
    );

    const mountId = createMountId("Exp Data!", new Set());
    expect(mountId).toBe("exp-data");
    expect(createMountId("Exp Data!", new Set(["exp-data"]))).toBe(
      "exp-data-2",
    );

    const mounts: AcademicMount[] = [
      { id: mountId, label: "实验数据", path: extData, readonly: true },
    ];

    const mountTree = await listWorkspaceTree(repo, mounts, {
      root: `mount:${mountId}`,
    });
    expect(mountTree.entries.map((item) => item.citationPath)).toEqual([
      "mount:exp-data/metrics.csv",
    ]);

    const allHits = await searchWorkspace(repo, mounts, {
      query: "DualChannelLoss",
    });
    expect(allHits.matches.map((item) => item.citationPath)).toEqual([
      "src/notes.md",
      "src/trainer.py",
      "mount:exp-data/metrics.csv",
    ]);

    const pyOnly = await searchWorkspace(repo, mounts, {
      query: "dualchannelloss",
      glob: "*.py",
    });
    expect(pyOnly.matches).toHaveLength(1);
    expect(pyOnly.matches[0]).toMatchObject({
      root: "project",
      path: "src/trainer.py",
      citationPath: "src/trainer.py",
      line: 3,
    });

    const sliced = await readWorkspaceFile(repo, mounts, {
      path: "src/trainer.py",
      startLine: 2,
      endLine: 4,
    });
    expect(sliced.binary).toBe(false);
    expect(sliced.startLine).toBe(2);
    expect(sliced.endLine).toBe(4);
    expect(sliced.totalLines).toBe(6);
    expect(sliced.hasMore).toBe(true);
    expect(sliced.numberedContent).toContain(
      "3:     # DualChannelLoss 核心损失",
    );

    const mountFile = await readWorkspaceFile(repo, mounts, {
      path: "mount:exp-data/metrics.csv",
    });
    expect(mountFile.root).toBe("mount:exp-data");
    expect(mountFile.citationPath).toBe("mount:exp-data/metrics.csv");
    expect(mountFile.content).toContain("DualChannelLoss,94.6");

    const binRead = await readWorkspaceFile(repo, mounts, {
      path: "src/blob.txt",
    });
    expect(binRead.binary).toBe(true);
    expect(binRead.content).toBe("");
    expect(binRead.notice).toContain("二进制");
  });

  it("拒绝路径穿越、保护目录直读与指向根目录外部的符号链接/目录联接", async () => {
    const repo = await tempDir("wordhub-ws-sec-repo-");
    const outside = await tempDir("wordhub-ws-sec-outside-");
    await mkdir(path.join(repo, ".wordhub"), { recursive: true });
    await mkdir(path.join(repo, ".git"), { recursive: true });
    await writeFile(path.join(repo, ".wordhub", "project.json"), "{}");
    await writeFile(path.join(repo, ".git", "config"), "[core]");
    await writeFile(path.join(outside, "secret.txt"), "TOP_SECRET");

    const linkPath = path.join(repo, "escape-link");
    await symlink(
      outside,
      linkPath,
      process.platform === "win32" ? "junction" : "dir",
    );

    const tree = await listWorkspaceTree(repo, []);
    expect(tree.entries.some((e) => e.name === "escape-link")).toBe(false);

    const searchRes = await searchWorkspace(repo, [], { query: "TOP_SECRET" });
    expect(searchRes.matches).toHaveLength(0);

    await expect(
      readWorkspaceFile(repo, [], { path: "escape-link/secret.txt" }),
    ).rejects.toThrow(/符号链接|越界/u);
    await expect(
      readWorkspaceFile(repo, [], { path: "../outside/secret.txt" }),
    ).rejects.toThrow(/相对路径|跳转|\.\./u);
    await expect(
      readWorkspaceFile(repo, [], { path: ".wordhub/project.json" }),
    ).rejects.toThrow(/不允许/u);
    await expect(
      readWorkspaceFile(repo, [], { path: ".git/config" }),
    ).rejects.toThrow(/不允许/u);
  });
});

describe("挂载目录引文校验、权限与上下文集成", () => {
  it("verifyCitations 支持并校验 mount:<id>/... 逐字引文", async () => {
    const repo = await tempDir("wordhub-cite-repo-");
    const ext = await tempDir("wordhub-cite-ext-");
    await writeFile(
      path.join(ext, "results.json"),
      '{"dataset": "CIFAR-100", "top1": 86.42}\n',
      "utf8",
    );
    const mounts: AcademicMount[] = [
      { id: "exp-out", label: "实验输出", path: ext, readonly: true },
    ];

    await expect(
      verifyCitations(
        repo,
        "evidence",
        [
          {
            source: "mount:exp-out/results.json",
            quote: '"dataset": "CIFAR-100", "top1": 86.42',
          },
        ],
        { kind: "academic", documentDir: "manuscript", mounts },
      ),
    ).resolves.toBeUndefined();

    await expect(
      verifyCitations(
        repo,
        "evidence",
        [
          {
            source: "mount:exp-out/results.json",
            quote: "虚构的不存在指标数据",
          },
        ],
        { kind: "academic", documentDir: "manuscript", mounts },
      ),
    ).rejects.toThrow(/没有逐字出现在/u);

    await expect(
      verifyCitations(
        repo,
        "evidence",
        [
          {
            source: "mount:missing/results.json",
            quote: '"dataset": "CIFAR-100"',
          },
        ],
        { kind: "academic", documentDir: "manuscript", mounts },
      ),
    ).rejects.toThrow(/读取失败或不存在/u);
  });

  it("PermissionGuard、projectTools、Context 与 AgentForm 正确接线且不污染小说模式", async () => {
    const repo = await tempDir("wordhub-perm-repo-");
    const ext = await tempDir("wordhub-perm-ext-");
    const storeDir = await tempDir("wordhub-perm-store-");
    await mkdir(path.join(repo, "src"), { recursive: true });
    await mkdir(path.join(repo, "thesis"), { recursive: true });
    await writeFile(
      path.join(repo, "src", "algo.ts"),
      "export const ALGO_NAME = 'SparseAttn';\n",
      "utf8",
    );
    await writeFile(
      path.join(ext, "bench.csv"),
      "name,latency_ms\nSparseAttn,4.2\n",
      "utf8",
    );
    const cfg = await saveAcademicConfig(repo, {
      scenario: "thesis",
      manuscriptDir: "thesis",
      mounts: [{ id: "bench", label: "基线测试", path: ext, readonly: true }],
    });

    const registry = new AgentRegistry(academicAgentsRoot);
    await registry.load();
    const researcher = registry.get("researcher")!;
    expect(researcher.tools).toEqual(
      expect.arrayContaining([
        "workspace.tree",
        "workspace.search",
        "workspace.read",
      ]),
    );

    const guard = new PermissionGuard();
    expect(() => guard.assert(researcher, "workspace.tree")).not.toThrow();
    expect(() => guard.assert(researcher, "workspace.search")).not.toThrow();
    expect(() => guard.assert(researcher, "workspace.read")).not.toThrow();

    const noWorkspaceScope = {
      ...researcher,
      memoryScopes: { read: ["bible", "outline", "manuscript"], write: [] },
    };
    expect(() => guard.assert(noWorkspaceScope, "workspace.read")).toThrow(
      /工作区代码\/资料的读取范围/u,
    );

    const store = new WordHubStore(storeDir);
    try {
      const project = store.createProject({
        id: "proj-perm",
        name: "Test",
        folderPath: repo,
        kind: "academic",
      });
      const session = store.createSession({
        projectId: project.id,
        title: "主会话",
      });

      const acadTools = projectTools({
        store,
        projectId: project.id,
        sessionId: session.id,
        runId: "run_test",
        projectPath: repo,
        agent: researcher,
        projectKind: "academic",
        documentDir: "thesis",
        academicMounts: cfg.mounts,
        approved: new Map(),
        event: () => "evt_1",
      }).tools;
      const readTool = acadTools.find((item) => item.name === "workspace.read");
      expect(readTool).toBeDefined();
      const toolOut = await readTool!.execute(
        "call_1",
        { path: "mount:bench/bench.csv" },
        new AbortController().signal,
        () => undefined,
      );
      expect(
        toolOut.content
          .map((c) => (c.type === "text" ? c.text : ""))
          .join("\n"),
      ).toContain("SparseAttn,4.2");

      // 小说模式绝不暴露 workspace.* 工具
      const novelTools = projectTools({
        store,
        projectId: project.id,
        sessionId: session.id,
        runId: "run_novel",
        projectPath: repo,
        agent: researcher,
        projectKind: "novel",
        approved: new Map(),
        event: () => "evt_2",
      }).tools;
      expect(novelTools.some((t) => t.name.startsWith("workspace."))).toBe(
        false,
      );

      // Context 注入保留受控文稿目录与工作区/挂载概览
      const layers = await collectProjectContextLayers({
        store,
        projectId: project.id,
        projectPath: repo,
        prompt: "调研研究方法",
        agent: researcher,
        projectKind: "academic",
        documentDir: "thesis",
        academicConfig: cfg,
      });
      const brief = layers.find((layer) => layer.id === "academic-brief");
      expect(brief?.text).toContain("受控文稿目录：thesis/");
      expect(brief?.text).toContain("src/");
      expect(brief?.text).toContain("mount:bench");
      expect(brief?.text).toContain("bench.csv");
      expect(brief?.text).toContain("正文仅允许写入此目录");

      // LaTeX 项目的正文在 chapters/，不能再说只允许写文稿目录
      await mkdir(path.join(repo, "chapters"), { recursive: true });
      await writeFile(path.join(repo, "chapters", "1-intro.tex"), "绪论");
      const latexBrief = (
        await collectProjectContextLayers({
          store,
          projectId: project.id,
          projectPath: repo,
          prompt: "检查排版",
          agent: researcher,
          projectKind: "academic",
          documentDir: "thesis",
          academicConfig: cfg,
        })
      ).find((layer) => layer.id === "academic-brief");
      expect(latexBrief?.text).toContain("chapters/ 下的 .tex");
      expect(latexBrief?.text).not.toContain("仅允许写入此目录");
    } finally {
      store.close();
    }

    // AgentForm 目录与校验隔离
    expect(agentCatalogFor("novel").tools).not.toContain("workspace.read");
    expect(agentCatalogFor("academic").tools).toEqual(
      expect.arrayContaining([
        "workspace.tree",
        "workspace.search",
        "workspace.read",
      ]),
    );
    expect(() =>
      validateAgentForm(
        {
          name: "code-auditor",
          displayName: "代码核查",
          description: "只读核对源码",
          prompt: "核对实现。",
          model: {
            provider: "deepseek",
            id: "deepseek-flash",
            reasoning: "low",
          },
          tools: ["workspace.read"],
          write: "none",
          writeScopes: [],
          readScopes: ["manuscript"],
          confirmBeforeWrite: false,
          maxTurns: 6,
        },
        { config: builtinModelConfig(), others: [], projectKind: "academic" },
      ),
    ).toThrow(/工作区资料/u);

    expect(await readFile(path.join(ext, "bench.csv"), "utf8")).toBe(
      "name,latency_ms\nSparseAttn,4.2\n",
    );
  });
});
