/** 学术写作支持的四大场景定义。 */
export const ACADEMIC_SCENARIOS = [
  {
    id: "thesis",
    label: "学位论文",
    description:
      "毕业论文与学位论文写作，支持代码仓调研、多角色协作与既有 Word 模板填充。",
    outlineHint: "摘要、绪论、相关工作、方法设计、实验与分析、结论与展望",
  },
  {
    id: "paper",
    label: "期刊/会议论文",
    description:
      "中英文学术期刊与会议论文，遵循 IMRaD 或目标会议结构与引用规范。",
    outlineHint:
      "Abstract、Introduction、Related Work、Method、Experiments、Conclusion",
  },
  {
    id: "patent",
    label: "发明专利申请",
    description:
      "权利要求书、说明书（技术领域、背景技术、发明内容、附图说明、具体实施方式）与摘要。",
    outlineHint:
      "权利要求书、技术领域、背景技术、发明内容、附图说明、具体实施方式、摘要",
  },
  {
    id: "grant",
    label: "基金申请书",
    description:
      "面向 NSFC 等科研基金，聚焦科学问题、研究内容与研究基础的逻辑闭环。",
    outlineHint:
      "立项依据与研究内容、研究方案与可行性、特色与创新、研究基础与工作条件",
  },
] as const;

export type AcademicScenario = (typeof ACADEMIC_SCENARIOS)[number]["id"];

export const DEFAULT_ACADEMIC_SCENARIO: AcademicScenario = "thesis";

export function isAcademicScenario(value: unknown): value is AcademicScenario {
  return (
    typeof value === "string" &&
    ACADEMIC_SCENARIOS.some((scenario) => scenario.id === value)
  );
}

export function academicScenarioById(id: AcademicScenario) {
  return (
    ACADEMIC_SCENARIOS.find((scenario) => scenario.id === id) ??
    ACADEMIC_SCENARIOS[0]
  );
}
