import { describe, expect, it } from "vitest";
import {
  ACADEMIC_PROJECT_TYPE,
  ACADEMIC_REVIEW_CHECKLIST,
  ACADEMIC_SCENARIOS,
  DEFAULT_ACADEMIC_SCENARIO,
  DEFAULT_MANUSCRIPT_DIR,
  academicScenarioById,
  documentPathLabel,
  isAcademicScenario,
  isDocumentPath,
  isEditableDocumentPath,
  isSectionWritingRequest,
  manuscriptGlob,
  validateManuscriptDir,
} from "./index.js";

describe("@wordhub/academic", () => {
  it("exposes the four core academic scenarios", () => {
    expect(ACADEMIC_SCENARIOS.map((item) => item.id)).toEqual([
      "thesis",
      "paper",
      "patent",
      "grant",
    ]);
    expect(isAcademicScenario(DEFAULT_ACADEMIC_SCENARIO)).toBe(true);
    expect(isAcademicScenario("novel")).toBe(false);
    expect(academicScenarioById("patent").label).toBe("发明专利申请");
  });

  it("validates manuscriptDir and rejects unsafe or reserved paths", () => {
    expect(validateManuscriptDir("manuscript")).toBe("manuscript");
    expect(validateManuscriptDir("docs\\thesis/")).toBe("docs/thesis");
    expect(manuscriptGlob("docs/thesis")).toBe("docs/thesis/**");

    for (const bad of [
      "",
      "   ",
      "/abs/path",
      "C:\\thesis",
      "../escape",
      "a/../b",
      ".wordhub",
      ".git/manuscript",
      "node_modules/doc",
      ".hidden",
      "a/b/c/d/e",
      "bad:name",
    ]) {
      expect(() => validateManuscriptDir(bad)).toThrow();
    }
  });

  it("isolates editable document paths to single-level markdown inside manuscriptDir", () => {
    expect(isDocumentPath("manuscript/第一章.md")).toBe(true);
    expect(isDocumentPath("chapters/第一章.md")).toBe(false);
    expect(isEditableDocumentPath("manuscript/第一章.md")).toBe(true);
    expect(
      isEditableDocumentPath("docs/thesis/01-绪论.md", "docs/thesis"),
    ).toBe(true);
    expect(isEditableDocumentPath("manuscript/nested/第一章.md")).toBe(false);
    expect(isEditableDocumentPath("manuscript/../src/main.ts")).toBe(false);
    expect(isEditableDocumentPath("src/main.ts")).toBe(false);
    expect(documentPathLabel("manuscript/01-绪论.md")).toBe("01-绪论");
  });

  it("recognizes academic writing prompts and exposes checklist/project type", () => {
    expect(isSectionWritingRequest("请帮我写第一章绪论")).toBe(true);
    expect(isSectionWritingRequest("起草权利要求书")).toBe(true);
    expect(isSectionWritingRequest("撰写立项依据")).toBe(true);
    expect(isSectionWritingRequest("今天天气怎么样")).toBe(false);
    expect(ACADEMIC_PROJECT_TYPE.documentDirectory).toBe(
      DEFAULT_MANUSCRIPT_DIR,
    );
    expect(ACADEMIC_PROJECT_TYPE.rolePack.collaborators).toContain(
      "researcher",
    );
    expect(ACADEMIC_REVIEW_CHECKLIST.map((item) => item.id)).toEqual([
      "evidence",
      "citation",
      "terminology",
      "logic",
      "format",
    ]);
  });
});
