import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
} from "@earendil-works/pi-ai/providers/faux";
import { WordHubStore } from "@wordhub/store";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import { AgentRegistry } from "../agents/registry.js";
import { collectProjectContextLayers } from "../context/project.js";
import { ProjectService } from "../projects/service.js";
import { createRunExecutor } from "../runs/executor.js";
import { saveAcademicConfig } from "./config.js";
import {
  ACADEMIC_INTAKE_KEYS,
  ACADEMIC_INTAKE_PREFIX,
  academicQuestionFor,
  createAcademicIntakeService,
  generateAcademicDraft,
  isAcademicIntakePrompt,
} from "./intake.js";

const roots: string[] = [];
const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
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

async function createMinimalDocxTemplate(targetPath: string): Promise<void> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file(
    "word/styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${W_NS}">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="正文"/></w:style>
  <w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/></w:style>
</w:styles>`,
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W_NS}">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:t>第一章 绪论</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:t>第二章 相关技术综述</w:t></w:r></w:p>
    <w:sectPr><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr>
  </w:body>
</w:document>`,
  );
  await writeFile(targetPath, await zip.generateAsync({ type: "nodebuffer" }));
}

describe("学术分层纲领问答", () => {
  it("准确识别学术规划请求并按场景生成差异化问题", () => {
    expect(isAcademicIntakePrompt("帮我规划毕业论文大纲")).toBe(true);
    expect(isAcademicIntakePrompt("梳理发明专利整体框架")).toBe(true);
    expect(isAcademicIntakePrompt("起草第一章绪论")).toBe(false);
    expect(isAcademicIntakePrompt("请评审当前文稿逻辑")).toBe(false);

    expect(academicQuestionFor("problem", "thesis").prompt).toContain(
      "学位论文",
    );
    expect(academicQuestionFor("problem", "patent").prompt).toContain("发明");
    expect(academicQuestionFor("problem", "grant").prompt).toContain(
      "科学问题",
    );
  });

  it("修改前序回答会发出带 resetKeys 的 intake.reset，且联动代码仓与模板骨架生成设定", async () => {
    const dir = await tempDir("wordhub-acad-intake-");
    const appData = path.join(dir, "appdata");
    const repo = path.join(dir, "repo");
    const tplPath = path.join(dir, "template.docx");
    await mkdir(path.join(repo, "src"), { recursive: true });
    await writeFile(path.join(repo, "src", "engine.py"), "def run(): pass\n");
    await createMinimalDocxTemplate(tplPath);

    const projects = new ProjectService(appData);
    await projects.init();
    try {
      const project = await projects.create({
        name: "论文项目",
        folderPath: repo,
        kind: "academic",
      });
      await saveAcademicConfig(repo, {
        scenario: "thesis",
        manuscriptDir: "manuscript",
        templatePath: tplPath,
      });

      const emitted: Array<{
        type: string;
        payload: Record<string, unknown>;
      }> = [];
      const service = createAcademicIntakeService({
        projects,
        append: (store, request, type, actor, payload, key) => {
          emitted.push({ type, payload });
          return store.appendEvent({
            schemaVersion: 1,
            id: `evt_${emitted.length}`,
            projectId: request.projectId!,
            sessionId: request.sessionId!,
            runId: request.runId,
            type,
            actor,
            occurredAt: new Date().toISOString(),
            idempotencyKey: key,
            visibility: "room",
            payload,
          });
        },
      });

      await service.start({
        type: "run",
        runId: "run_acad_1",
        prompt: "帮我规划毕业论文大纲，题目是《面向代码仓的多智能体论文写作》",
        projectId: project.id,
        projectPath: repo,
        sessionId: project.sessionId,
        agentId: "planner",
      });

      const intakeId = `${ACADEMIC_INTAKE_PREFIX}run_acad_1`;
      expect(
        emitted.find((e) => e.type === "intake.started")?.payload,
      ).toMatchObject({ kind: "academic", scenario: "thesis", intakeId });

      // 已从首句提取 topic，第一道待答问题应直接到 problem
      await service.answer({
        projectId: project.id,
        sessionId: project.sessionId,
        intakeId,
        questionId: `${intakeId}:problem`,
        value: "现有写作工具无法只读理解代码库与保持 Word 模板样式",
      });

      // 修改 topic 触发重设后续回答
      await service.answer({
        projectId: project.id,
        sessionId: project.sessionId,
        intakeId,
        questionId: `${intakeId}:topic`,
        value: "多智能体代码理解与学位论文自动编排系统",
      });
      const resetEvent = emitted.find((e) => e.type === "intake.reset");
      expect(resetEvent?.payload).toMatchObject({
        fromKey: "topic",
        resetKeys: [...ACADEMIC_INTAKE_KEYS, "confirm"],
      });

      // 重新完成所有问题并等草稿生成完毕
      for (const key of ACADEMIC_INTAKE_KEYS.slice(1)) {
        await service.answer({
          projectId: project.id,
          sessionId: project.sessionId,
          intakeId,
          questionId: `${intakeId}:${key}`,
          value:
            key === "problem"
              ? "代码语义提取与模板样式保真协同难题"
              : key === "contribution"
                ? "提出方式 C 只读检索架构与 OOXML 保样式回填引擎"
                : "",
        });
      }
      await service.settled();

      // 确认前 .wordhub/bible 尚未落盘
      await expect(
        readFile(path.join(repo, ".wordhub", "bible", "outline.md"), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });

      // 确认后写入设定文档和证据台账 + writing-plan.json
      await service.confirm({
        projectId: project.id,
        sessionId: project.sessionId,
        intakeId,
      });
      const outline = await readFile(
        path.join(repo, ".wordhub", "bible", "outline.md"),
        "utf8",
      );
      expect(outline).toContain("第二章 相关技术综述");
      expect(outline).toContain("src/engine.py");
      const plan = JSON.parse(
        await readFile(
          path.join(repo, ".wordhub", "bible", "writing-plan.json"),
          "utf8",
        ),
      );
      expect(plan.kind).toBe("academic");
      expect(plan.templateSections).toHaveLength(2);

      // 验证上下文收集会把模板骨架写入 academic-brief
      const store = await projects.store(project.id);
      const reg = new AgentRegistry(academicAgentsRoot);
      await reg.load();
      const layers = await collectProjectContextLayers({
        store,
        projectId: project.id,
        projectPath: repo,
        prompt: "起草第一章绪论",
        agent: reg.get("writer")!,
        projectKind: "academic",
        documentDir: "manuscript",
        academicConfig: {
          schemaVersion: 1,
          scenario: "thesis",
          manuscriptDir: "manuscript",
          mounts: [],
          templatePath: tplPath,
        },
      });
      expect(layers.find((l) => l.id === "academic-brief")?.text).toContain(
        "第二章 相关技术综述",
      );
    } finally {
      projects.close();
    }
  });

  it("可通过 createRunExecutor 路由学术首句到学术分层纲领服务并完成持久化确认", async () => {
    const dir = await tempDir("wordhub-acad-exec-");
    const appData = path.join(dir, "appdata");
    const repo = path.join(dir, "code-repo");
    await mkdir(repo, { recursive: true });
    await writeFile(path.join(repo, "main.py"), "print('ok')\n");

    const messages: Array<Record<string, unknown>> = [];
    const waitForMessage = async (
      predicate: (m: Record<string, unknown>) => boolean,
      label: string,
      timeoutMs = 5000,
    ) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const hit = messages.find(predicate);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error(`等待消息超时：${label}`);
    };

    const executor = createRunExecutor({
      storageRoot: appData,
      workspaceRoot: process.cwd(),
      post: (message) => messages.push(message),
    });
    await executor.ready;
    try {
      await executor.handle({
        type: "project.create",
        name: "学术问答",
        folderPath: repo,
        kind: "academic",
        requestId: "req_create",
      });
      const createRes = await waitForMessage(
        (m) => m.type === "response" && m.requestId === "req_create",
        "project.create response",
      );
      expect(createRes.ok).toBe(true);

      const projList = JSON.parse(
        await readFile(path.join(appData, "projects.json"), "utf8"),
      ) as Array<{ id: string }>;
      const projectId = projList[0]!.id;
      const store = new WordHubStore(path.join(appData, "projects", projectId));
      const sessionId = store.listSessions(projectId)[0]!.id;
      store.close();

      await executor.handle({
        type: "run",
        runId: "run_acad_exec",
        prompt: "规划期刊论文开题大纲",
        rawPrompt: "规划期刊论文开题大纲",
        agentId: "planner",
        projectId,
        projectPath: repo,
        sessionId,
        mode: "mock",
      });
      await waitForMessage(
        (m) => m.type === "run.finished" && m.runId === "run_acad_exec",
        "run_acad_exec finished",
      );

      const intakeId = `${ACADEMIC_INTAKE_PREFIX}run_acad_exec`;
      for (const [key, value] of [
        ["topic", "分布式编译器优化综述"],
        ["problem", "跨节点图优化缺少统一中间表示"],
        ["contribution", "提出多层融合调度算法"],
        ["evidenceSources", ""],
        ["structureScope", ""],
        ["terminologyNotes", ""],
        ["styleNorms", ""],
        ["boundaries", ""],
      ] as const) {
        const requestId = `ans_${key}`;
        await executor.handle({
          type: "intake.answer",
          projectId,
          sessionId,
          intakeId,
          questionId: `${intakeId}:${key}`,
          value,
          requestId,
          mode: "mock",
        });
        const ansRes = await waitForMessage(
          (m) => m.type === "response" && m.requestId === requestId,
          `intake.answer ${key}`,
        );
        expect(ansRes.ok).toBe(true);
      }

      const verifyStore = new WordHubStore(
        path.join(appData, "projects", projectId),
      );
      try {
        const deadline = Date.now() + 5000;
        while (
          !verifyStore
            .listEvents(projectId, sessionId)
            .some((e) => e.type === "intake.draft.ready") &&
          Date.now() < deadline
        ) {
          await new Promise((r) => setTimeout(r, 20));
        }
        expect(
          verifyStore
            .listEvents(projectId, sessionId)
            .some((e) => e.type === "intake.draft.ready"),
        ).toBe(true);

        await executor.handle({
          type: "intake.confirm",
          projectId,
          sessionId,
          intakeId,
          requestId: "req_confirm",
          mode: "mock",
        });
        const confirmRes = await waitForMessage(
          (m) => m.type === "response" && m.requestId === "req_confirm",
          "intake.confirm response",
        );
        expect(confirmRes.ok).toBe(true);
        expect(
          verifyStore
            .listEvents(projectId, sessionId)
            .some((e) => e.type === "intake.artifacts.created"),
        ).toBe(true);

        for (const file of [
          "outline.md",
          "setting.md",
          "terminology.md",
          "style.md",
          "writing-plan.json",
        ]) {
          const content = await readFile(
            path.join(repo, ".wordhub", "bible", file),
            "utf8",
          );
          expect(content.length).toBeGreaterThan(0);
        }
        expect(
          await readFile(
            path.join(repo, ".wordhub", "bible", "terminology.md"),
            "utf8",
          ),
        ).toContain("术语");
      } finally {
        verifyStore.close();
      }
    } finally {
      executor.close();
    }
  });

  it("generateAcademicDraft 重试成功后兼容旧版四份文档并补齐证据台账", async () => {
    const faux = fauxProvider({
      provider: "deepseek",
      models: [{ id: "deepseek-v4-pro", reasoning: true }],
    });
    let calls = 0;
    const validDraft = [
      "=====FILE: outline.md=====",
      [
        "# 面向代码仓的学位论文写作大纲",
        "## 第一章 绪论",
        "阐述多智能体代码仓只读理解、模板保样式回填与科学写作一致性的研究背景与核心目标。",
      ].join("\n\n"),
      "=====FILE: setting.md=====",
      [
        "# 研究设定与系统架构",
        "本系统基于受控只读工作区检索协议与 OOXML 保样式填充引擎构建端到端学术写作工作流。",
      ].join("\n\n"),
      "=====FILE: terminology.md=====",
      [
        "# 术语、缩写与数学符号规范",
        "- WordHub（文枢）：本地优先的多智能体科研写作工作台。",
        "- OOXML：Office Open XML 开放文档格式标准。",
      ].join("\n\n"),
      "=====FILE: style.md=====",
      [
        "# 学位论文写作规范",
        "全文遵循高校硕士学位论文规范，所有数据、实验指标与源码路径均须依据实测结果准确引用。",
      ].join("\n\n"),
    ].join("\n");

    faux.setResponses([
      () => {
        calls += 1;
        return fauxAssistantMessage("抱歉，这是一段未按格式分隔的草稿响应。", {
          stopReason: "stop",
        });
      },
      () => {
        calls += 1;
        return fauxAssistantMessage(validDraft, { stopReason: "stop" });
      },
    ]);

    const models = createModels();
    models.setProvider(faux.provider);

    const out = await generateAcademicDraft({
      models,
      model: faux.getModel(),
      reasoning: "off",
      scenario: "thesis",
      answers: {
        topic: "面向代码仓的学位论文写作系统",
        problem: "代码语义理解与学校 Word 模板样式保留协同难题",
        contribution: "提出只读工作区架构与 OOXML 保样式模板回填引擎",
      },
      context: {
        scenario: "thesis",
        manuscriptDir: "manuscript",
        templateSections: [{ level: 1, title: "第一章 绪论" }],
      },
      retries: 1,
    });

    expect(calls).toBe(2);
    expect(Object.keys(out.documents)).toEqual([
      "outline.md",
      "setting.md",
      "terminology.md",
      "style.md",
      "evidence-ledger.md",
    ]);
    expect(out.documents["outline.md"]).toContain("第一章 绪论");
    expect(out.documents["setting.md"]).toContain("OOXML 保样式填充引擎");
    expect(out.documents["terminology.md"]).toContain("OOXML");
    expect(out.documents["style.md"]).toContain("学位论文写作规范");
    expect(out.usage.total).toBeGreaterThan(0);
  });
});
