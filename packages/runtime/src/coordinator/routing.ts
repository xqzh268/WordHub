import path from "node:path";
import {
  ACADEMIC_PROJECT_TYPE,
  isSectionWritingRequest,
} from "@wordhub/academic";
import type { ProjectKind } from "@wordhub/contracts";
import { NOVEL_PROJECT_TYPE, isChapterWritingRequest } from "@wordhub/novel";
import { loadWorkflow, type WorkflowDefinition } from "./workflow.js";
import type { RunRequest } from "../runs/run-types.js";

function projectTypeFor(kind: ProjectKind = "novel") {
  return kind === "academic" ? ACADEMIC_PROJECT_TYPE : NOVEL_PROJECT_TYPE;
}

/** 后面必须是结尾、分隔符或检查范围，避免误收“检查编译原理一章的引用”。 */
const COMMAND_END =
  "(?=$|[\\s:：，,。]|第|本章|这章|各章|全部|所有|全文|一下|chapters/)";
const LAYOUT_CHECK = new RegExp(
  `^(?:请)?(?:检查排版|排版检查|检查编译)${COMMAND_END}`,
  "u",
);
const LEDGER_SYNC = new RegExp(`^(?:请)?同步台账${COMMAND_END}`, "u");

/** 英文界面下作者会直接用英文下指令，只认写在开头的。 */
const ENGLISH = {
  finalize: /^(?:please\s+)?finali[sz]e\b/iu,
  full: /^(?:please\s+)?(?:run\s+)?(?:the\s+)?full\s+(?:workflow|pipeline)\b/iu,
  review: /^(?:please\s+)?review\b/iu,
};

export function workflowRoute(
  input: Pick<RunRequest, "prompt" | "rawPrompt" | "agentId" | "workflow">,
  kind: ProjectKind = "novel",
): RunRequest["workflow"] {
  if (input.workflow) return input.workflow;
  const { rolePack, workflows } = projectTypeFor(kind);
  if (/^@(all|全部)\b/iu.test(input.rawPrompt ?? input.prompt))
    return workflows.collaboration;
  if (
    (input.rawPrompt ?? "").trimStart().startsWith("@") ||
    (input.agentId && input.agentId !== rolePack.coordinator)
  )
    return undefined;
  if (kind === "academic") {
    const prompt = input.prompt.trim();
    if (/^定稿/u.test(prompt) || ENGLISH.finalize.test(prompt))
      return "finalize-section";
    if (LAYOUT_CHECK.test(prompt)) return "check-layout";
    if (LEDGER_SYNC.test(prompt)) return "sync-ledger";
    if (/全流程/u.test(prompt) || ENGLISH.full.test(prompt))
      return "write-section-full";
    if (isSectionWritingRequest(input.prompt)) return "write-section";
    if (
      /^(请)?(评审|审阅|核查)|检查.{0,12}(一致|引用|逻辑|术语|证据)/u.test(
        input.prompt,
      ) ||
      ENGLISH.review.test(prompt)
    )
      return "review-section";
    return undefined;
  }
  const prompt = input.prompt.trim();
  if (/^定稿/u.test(prompt) || ENGLISH.finalize.test(prompt))
    return "finalize-chapter";
  if (/全流程/u.test(prompt) || ENGLISH.full.test(prompt))
    return "write-chapter-full";
  if (isChapterWritingRequest(prompt)) return "write-chapter";
  if (
    /^(请)?评审|检查.{0,12}一致性/u.test(prompt) ||
    ENGLISH.review.test(prompt)
  )
    return "review-only";
  return undefined;
}
export async function definitionFor(
  root: string,
  workflow: NonNullable<RunRequest["workflow"]>,
  kind: ProjectKind = "novel",
): Promise<WorkflowDefinition> {
  const { rolePack, workflows } = projectTypeFor(kind);
  if (workflow !== workflows.collaboration) {
    const files = workflows.files as Record<string, string>;
    if (!Object.hasOwn(files, workflow))
      throw new Error(`工作流不存在：${workflow}`);
    return loadWorkflow(path.join(root, workflows.directory, files[workflow]!));
  }
  const agents = [...rolePack.collaborators];
  return {
    id: workflows.collaboration,
    label: "全体协作",
    nodes: [
      ...agents.map((agent) => ({
        id: agent,
        agent,
        kind: "consult",
        status: "pending" as const,
        dependencies: [],
        maxAttempts: 1,
      })),
      {
        id: "summary",
        agent: rolePack.coordinator,
        kind: "summary",
        status: "pending",
        dependencies: agents,
        maxAttempts: 1,
      },
    ],
  };
}
