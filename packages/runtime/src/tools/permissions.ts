import path from "node:path";
import type { AgentDefinition, WriteLevel } from "../types.js";
import { biblePath } from "./bible-path.js";

export type ToolDescriptor = {
  name: string;
  kind: "read" | "write" | "system";
};
export const BUILTIN_TOOLS: ToolDescriptor[] = [
  { name: "doc.read", kind: "read" },
  { name: "doc.write", kind: "write" },
  { name: "doc.propose", kind: "write" },
  { name: "bible.read", kind: "read" },
  { name: "bible.propose", kind: "write" },
  { name: "bible.edit", kind: "write" },
  { name: "history.search", kind: "read" },
  { name: "history.get", kind: "read" },
  { name: "challenge.raise", kind: "system" },
  { name: "challenge.reply", kind: "system" },
  { name: "reference.list", kind: "read" },
  { name: "reference.search", kind: "read" },
  { name: "reference.read", kind: "read" },
  { name: "workspace.tree", kind: "read" },
  { name: "workspace.search", kind: "read" },
  { name: "workspace.read", kind: "read" },
  { name: "latex.read", kind: "read" },
  { name: "latex.write", kind: "write" },
  { name: "latex.edit", kind: "write" },
  { name: "question.ask", kind: "system" },
  { name: "fact.propose", kind: "system" },
  { name: "chapter.summarize", kind: "system" },
];

/** 局部修改与对应的整篇写入适用同一套规则。 */
const LATEX_WRITE_TOOLS = new Set(["latex.write", "latex.edit"]);
export const BIBLE_WRITE_TOOLS: ReadonlySet<string> = new Set([
  "bible.propose",
  "bible.edit",
]);

export class PermissionDeniedError extends Error {
  constructor(
    readonly tool: string,
    message: string,
  ) {
    super(`权限拒绝：${tool}：${message}`);
    this.name = "PermissionDeniedError";
  }
}

export class PermissionGuard {
  constructor(
    private readonly tools: readonly ToolDescriptor[] = BUILTIN_TOOLS,
  ) {}

  assert(
    agent: AgentDefinition,
    toolName: string,
    relativePath?: string,
  ): void {
    const tool = this.tools.find((item) => item.name === toolName);
    if (!tool || !agent.tools.includes(toolName))
      throw new PermissionDeniedError(toolName, "Agent未声明此工具");
    // 参考库是单独的读取范围：声明了工具还要在 memoryScopes.read 里声明 references
    if (
      toolName.startsWith("reference.") &&
      !agent.memoryScopes.read.includes("references")
    )
      throw new PermissionDeniedError(toolName, "Agent没有参考库的读取范围");
    // 工作区与外部挂载目录是只读代码/实验资料范围：声明了工具还要在 memoryScopes.read 里声明 workspace
    if (
      toolName.startsWith("workspace.") &&
      !agent.memoryScopes.read.includes("workspace")
    )
      throw new PermissionDeniedError(
        toolName,
        "Agent没有工作区代码/资料的读取范围",
      );
    if (tool.kind !== "write") return;
    const latex = LATEX_WRITE_TOOLS.has(toolName);
    const bible = BIBLE_WRITE_TOOLS.has(toolName);
    const level: WriteLevel = agent.write;
    if (level === "none")
      throw new PermissionDeniedError(toolName, "Agent的写权限为none");
    if ((latex || toolName.endsWith(".write")) && level !== "write")
      throw new PermissionDeniedError(toolName, "当前只允许提出修改方案");
    if (!agent.writeScopes?.length)
      throw new PermissionDeniedError(toolName, "未声明写入范围，禁止写入");
    const target = relativePath?.replaceAll("\\", "/");
    if (
      !relativePath ||
      !target ||
      (latex &&
        (!/^chapters\/.+\.tex$/u.test(target) ||
          target.split("/").includes(".."))) ||
      (bible && target.split("/").includes("..")) ||
      (!latex && /\.tex[. ]*$/iu.test(target)) ||
      !agent.writeScopes.some((scope) =>
        // 设定集路径有几种等价写法，与 bible.read 保持一致
        (bible
          ? [
              target,
              biblePath(target),
              biblePath(target).replace(".wordhub/", ""),
            ]
          : [relativePath]
        ).some((candidate) => this.matches(scope, candidate)),
      )
    )
      throw new PermissionDeniedError(toolName, "路径不在Agent的写入范围内");
  }

  requiresApproval(agent: AgentDefinition, toolName: string): boolean {
    // 只有真正写文件的工具需要审批；fact.propose 这类“系统记录”工具只写事件日志，不审批。
    const tool = this.tools.find((item) => item.name === toolName);
    return (
      tool?.kind === "write" &&
      (LATEX_WRITE_TOOLS.has(toolName) ||
        // 批准后直接写入设定集，不受 confirmBeforeWrite 影响
        BIBLE_WRITE_TOOLS.has(toolName) ||
        ((toolName.endsWith(".write") || toolName.endsWith(".propose")) &&
          agent.confirmBeforeWrite === true))
    );
  }

  private matches(scope: string, relativePath: string): boolean {
    const normalizedScope = scope.replaceAll("\\", "/");
    const normalizedPath = path.posix.normalize(
      relativePath.replaceAll("\\", "/"),
    );
    if (
      normalizedPath.startsWith("../") ||
      normalizedPath === ".." ||
      path.posix.isAbsolute(normalizedPath) ||
      /^[a-z]:/iu.test(normalizedPath)
    )
      return false;
    let pattern = "^";
    for (let index = 0; index < normalizedScope.length; index += 1) {
      const current = normalizedScope[index];
      const next = normalizedScope[index + 1];
      if (current === "*" && next === "*") {
        if (normalizedScope[index + 2] === "/") {
          pattern += "(?:.*/)?";
          index += 2;
        } else {
          pattern += ".*";
          index += 1;
        }
      } else if (current === "*") {
        pattern += "[^/]*";
      } else if (current === "?") {
        pattern += "[^/]";
      } else {
        pattern += current?.replace(/[|\\{}()[\]^$+?.]/gu, "\\$&") ?? "";
      }
    }
    return new RegExp(`${pattern}$`, "u").test(normalizedPath);
  }
}
