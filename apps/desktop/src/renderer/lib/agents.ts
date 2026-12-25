import type { ProjectKind } from "@wordhub/contracts";
import { englishName, m, role, t, tm } from "../../i18n";

export type AgentMeta = {
  id: string;
  name: string;
  color: string;
  role: string;
  model: string;
  reasoning: string;
};

/** 内置五角色的展示元数据。模型分配遵循 docs/research/multi-agent-orchestration.md §7.2。 */
export const AGENTS: AgentMeta[] = [
  {
    id: "planner",
    name: role("纲领"),
    color: "var(--agent-planner)",
    role: m("问询需求，规划大纲与人物"),
    model: "deepseek-v4-pro",
    reasoning: "high",
  },
  {
    id: "writer",
    name: role("写手"),
    color: "var(--agent-writer)",
    role: m("按章撰写正文"),
    model: "deepseek-v4-pro",
    reasoning: "high",
  },
  {
    id: "editor",
    name: role("编辑"),
    color: "var(--agent-editor)",
    role: m("语言、格式与字数校验"),
    model: "deepseek-flash",
    reasoning: "low",
  },
  {
    id: "reviewer",
    name: role("评审"),
    color: "var(--agent-reviewer)",
    role: m("核验设定，纠正偏离大纲"),
    model: "deepseek-v4-pro",
    reasoning: "max",
  },
  {
    id: "observer",
    name: role("史官"),
    color: "var(--agent-observer)",
    role: m("抽取人物、事实与关系"),
    model: "deepseek-flash",
    reasoning: "low",
  },
];

/** 学术项目内置六角色的展示元数据。 */
export const ACADEMIC_AGENTS: AgentMeta[] = [
  {
    id: "planner",
    name: role("纲领"),
    color: "var(--agent-planner)",
    role: m("拆解写作任务，规划论文大纲与结构"),
    model: "deepseek-v4-pro",
    reasoning: "high",
  },
  {
    id: "researcher",
    name: role("调研"),
    color: "var(--agent-researcher)",
    role: m("梳理文献、代码仓与实验证据"),
    model: "deepseek-v4-pro",
    reasoning: "high",
  },
  {
    id: "writer",
    name: role("写手"),
    color: "var(--agent-writer)",
    role: m("按章撰写规范学术正文"),
    model: "deepseek-v4-pro",
    reasoning: "high",
  },
  {
    id: "editor",
    name: role("编辑"),
    color: "var(--agent-editor)",
    role: m("润色学术表达、格式与术语"),
    model: "deepseek-flash",
    reasoning: "low",
  },
  {
    id: "reviewer",
    name: role("评审"),
    color: "var(--agent-reviewer)",
    role: m("核查证据来源、引用与论证逻辑"),
    model: "deepseek-v4-pro",
    reasoning: "max",
  },
  {
    id: "observer",
    name: role("记录员"),
    color: "var(--agent-observer)",
    role: m("整理术语表、核心结论与章节摘要"),
    model: "deepseek-flash",
    reasoning: "low",
  },
];

let activeProjectKind: ProjectKind = "novel";
export function setActiveProjectKind(kind: ProjectKind): void {
  activeProjectKind = kind;
}
export const activeBuiltinAgents = (): AgentMeta[] =>
  activeProjectKind === "academic" ? ACADEMIC_AGENTS : AGENTS;

/** 项目里自建的 Agent（来自 .wordhub/agents），由侧栏读到后登记；内置的在上面的 AGENTS / ACADEMIC_AGENTS。 */
let customAgents: AgentMeta[] = [];
export function registerCustomAgents(list: AgentMeta[]): void {
  customAgents = list;
}
export const allAgents = (): AgentMeta[] => [
  ...activeBuiltinAgents(),
  ...customAgents,
];

/** @ 名单里列出的 Agent：史官/记录员只作为“定稿”动作的内部步骤，不单独对话（侧栏仍列出，可查看和切换模型）。 */
export const listedAgents = (): AgentMeta[] =>
  allAgents().filter((agent) => agent.id !== "observer");

/** 未登记的 id（例如已删除的自建 Agent 留在历史里）显示为中性占位，不冒充别的 Agent。 */
const unknownAgent = (id: string): AgentMeta => ({
  id,
  name: id,
  color: "var(--ink-4)",
  role: m("已不存在的 Agent"),
  model: "",
  reasoning: "",
});

export const agentById = (id: string): AgentMeta =>
  allAgents().find((agent) => agent.id === id) ?? unknownAgent(id);

/** 自建角色的名字与说明由作者写，照原样显示。 */
export const agentName = (agent: Pick<AgentMeta, "id" | "name">): string =>
  activeBuiltinAgents().some((item) => item.id === agent.id)
    ? tm(agent.name)
    : agent.name;
export const agentRole = (agent: AgentMeta): string =>
  customAgents.some((item) => item.id === agent.id)
    ? tm(agent.role)
    : t(agent.role);

/** 内置角色的中英文名都认，英文不分大小写；与自建角色同名时以自建的为准。 */
export const agentByName = (name: string): AgentMeta | undefined =>
  allAgents().find((agent) => agent.name === name) ??
  activeBuiltinAgents().find(
    (agent) => englishName(agent.name)?.toLowerCase() === name.toLowerCase(),
  );

/** 把文字里认得出的 @名字 逐个换掉。 */
const replaceMentions = (
  text: string,
  nameOf: (agent: AgentMeta) => string,
): string =>
  text.replace(/(^|\s)@(\S+)/gu, (all, before: string, name: string) => {
    const agent = agentByName(name);
    return agent ? `${before}@${nameOf(agent)}` : all;
  });

/** 后台与记录里一律用中文名。 */
export const toBackendMentions = (text: string): string =>
  replaceMentions(text, (agent) => agent.name);
/** 历史消息按界面语言换名。 */
export const showMentions = (text: string): string =>
  replaceMentions(text, agentName);

/** 解析消息开头的 @mention，未指定时交给纲领（协调器默认入口）。 */
export function routeMessage(text: string): { agent: AgentMeta; body: string } {
  const match = /^@(\S+)\s*/.exec(text);
  const target = match?.[1] ? agentByName(match[1]) : undefined;
  return target
    ? { agent: target, body: text.slice(match![0].length) }
    : { agent: activeBuiltinAgents()[0]!, body: text };
}

const TOOL_LABELS: Record<string, string> = {
  wordhub_echo: m("回声工具"),
  "doc.read": m("读取文档"),
  "doc.write": m("写入文档"),
  "bible.read": m("读取项目设定"),
  "bible.propose": m("提出设定修改"),
  "bible.edit": m("修改项目设定"),
  "history.search": m("检索对话与文稿"),
  "history.get": m("读取历史原文"),
  "reference.list": m("列出参考库"),
  "reference.search": m("检索参考库"),
  "reference.read": m("阅读参考库章节"),
  "workspace.tree": m("浏览工作区目录"),
  "workspace.search": m("检索工作区代码与资料"),
  "workspace.read": m("只读查看工作区文件"),
  "latex.read": m("读取 LaTeX 源码"),
  "latex.write": m("修改 LaTeX 正文（需审批）"),
  "latex.edit": m("修改 LaTeX 正文"),
};
export const toolLabel = (name: string): string => TOOL_LABELS[name] ?? name;

const TASK_KIND_LABELS: Record<string, string> = {
  "agent.run": m("答复"),
  research: m("调研"),
  write: m("撰写"),
  edit: m("润色"),
  review: m("核验"),
  rework: m("返工"),
  consult: m("征询意见"),
  summary: m("汇总"),
  observe: m("定稿整理"),
  layout: m("修正排版"),
  ledger: m("同步台账"),
};
/** 任务行的显示名：「写手 · 撰写」。 */
export const taskLabel = (agentId?: string, kind?: string): string => {
  const agent = agentId
    ? allAgents().find((item) => item.id === agentId || item.name === agentId)
    : undefined;
  const action = kind ? (TASK_KIND_LABELS[kind] ?? kind) : "";
  return [agent?.name, action].filter(Boolean).join(" · ") || m("Agent任务");
};

export const WORKER_LABEL: Record<string, string> = {
  offline: m("后台未启动"),
  starting: m("后台启动中"),
  ready: m("后台待命"),
  busy: m("后台工作中"),
  stopped: m("后台已停止"),
  crashed: m("后台已崩溃"),
};

/** settings.models 的结果里，项目级（自建）Agent 对应的展示信息。 */
export function customAgentsFromModels(
  agents: Array<{
    id: string;
    displayName: string;
    description?: string;
    avatar?: { glyph?: string; color?: string };
    model: { id: string; reasoning: string };
    source: string;
  }>,
): AgentMeta[] {
  return agents
    .filter((agent) => agent.source === "project")
    .map((agent) => ({
      id: agent.id,
      name: agent.displayName,
      color: agent.avatar?.color || "var(--ink-3)",
      role: agent.description ?? m("自建 Agent"),
      model: agent.model.id,
      reasoning: agent.model.reasoning,
    }));
}
