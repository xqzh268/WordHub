/** 学术评审清单；跨文本或跨来源冲突需提供两端原文引文。 */
export const ACADEMIC_REVIEW_CHECKLIST = [
  { id: "evidence", label: "证据与来源", requiredCitations: 1 },
  { id: "citation", label: "引用真实性", requiredCitations: 1 },
  { id: "terminology", label: "术语与符号一致", requiredCitations: 2 },
  { id: "logic", label: "论证与结构逻辑", requiredCitations: 2 },
  { id: "format", label: "格式与规范", requiredCitations: 1 },
] as const;

export type AcademicReviewCategory =
  (typeof ACADEMIC_REVIEW_CHECKLIST)[number]["id"];
