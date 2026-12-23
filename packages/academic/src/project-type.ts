import { DEFAULT_MANUSCRIPT_DIR } from "./documents.js";
import { ACADEMIC_REVIEW_CHECKLIST } from "./review.js";

/** 学术项目使用的文档、上下文和写作资源。资源路径相对于工作区根目录。 */
export const ACADEMIC_PROJECT_TYPE = {
  kind: "academic",
  documentUnit: "section",
  documentDirectory: DEFAULT_MANUSCRIPT_DIR,
  sourceFormat: "md",
  readScopes: ["bible", "outline", "manuscript", "references", "workspace"],
  contextLayers: {
    brief: { id: "academic-brief", kind: "outline", tokenBudget: 600 },
    outline: { id: "outline", kind: "outline", tokenBudget: 1600 },
    setting: { id: "setting", kind: "bible", tokenBudget: 1800 },
    terminology: { id: "terminology", kind: "bible", tokenBudget: 1400 },
    summaries: { id: "summaries", kind: "memory", tokenBudget: 1200 },
    facts: { id: "facts", kind: "memory", tokenBudget: 1400 },
    previousSection: { kind: "document", tokenBudget: 500 },
    style: { id: "style", kind: "bible", tokenBudget: 800 },
  },
  rolePack: {
    directory: "packages/academic/agents",
    coordinator: "planner",
    collaborators: ["researcher", "writer", "editor", "reviewer", "observer"],
  },
  workflows: {
    directory: "packages/academic/workflows",
    files: {
      "write-section": "write-section.json",
      "write-section-full": "write-section-full.json",
      "review-section": "review-section.json",
      "finalize-section": "finalize-section.json",
      "check-layout": "check-layout.json",
      "sync-ledger": "sync-ledger.json",
    },
    collaboration: "all",
  },
  reviewChecklist: ACADEMIC_REVIEW_CHECKLIST,
  exportFormats: ["docx", "txt-utf8", "txt-gb18030"],
} as const;

export type AcademicWorkflowId =
  | keyof typeof ACADEMIC_PROJECT_TYPE.workflows.files
  | typeof ACADEMIC_PROJECT_TYPE.workflows.collaboration;

export type AcademicExportFormat =
  (typeof ACADEMIC_PROJECT_TYPE.exportFormats)[number];
