import type { ToolStep } from "../../state/types";

/** 汇总里最多列出几类动作，其余并入“等 N 步”。 */
const MAX_KINDS = 3;

export type ToolSummary = {
  text: string;
  status: ToolStep["status"];
};

/** 把一轮里的全部步骤写成一行：运行中说明当前这一步，结束后按类别计数。 */
export function summarizeTools(tools: readonly ToolStep[]): ToolSummary {
  const running = tools.findLast((tool) => tool.status === "running");
  if (running) {
    const finished = tools.filter((tool) => tool.status !== "running").length;
    return {
      status: "running",
      text: [
        `正在${running.label}${running.target ? ` ${running.target}` : ""}`,
        ...(finished ? [`已完成 ${finished} 步`] : []),
      ].join(" · "),
    };
  }
  const only = tools.length === 1 ? tools[0] : undefined;
  if (only)
    return {
      status: only.status,
      text: [only.label, only.target].filter(Boolean).join(" "),
    };
  const counts = new Map<string, number>();
  for (const { label } of tools)
    counts.set(label, (counts.get(label) ?? 0) + 1);
  const failed = tools.filter((tool) => tool.status === "error").length;
  return {
    // 个别步骤失败很常见（例如先试探文件在不在），全部失败才标成失败。
    status: failed === tools.length ? "error" : "done",
    text: [
      ...[...counts]
        .slice(0, MAX_KINDS)
        .map(([label, count]) => (count > 1 ? `${label} ${count} 次` : label)),
      ...(counts.size > MAX_KINDS ? [`等 ${tools.length} 步`] : []),
      ...(failed ? [`${failed} 次未成功`] : []),
    ].join(" · "),
  };
}
