import type { ToolStep } from "../../state/types";
import { t, tm } from "../../../i18n";

/** 汇总里最多列出几类动作，其余并入“等 N 步”。 */
const MAX_KINDS = 3;

export type ToolSummary = {
  text: string;
  status: ToolStep["status"];
};

/** 步骤的对象多是路径与检索词，照原样显示；只有按序号读取历史时是后台拼的。 */
export const targetText = (target: string): string =>
  /^第 \d+ 条$/u.test(target) ? tm(target) : target;

/** 把一轮里的全部步骤写成一行：运行中说明当前这一步，结束后按类别计数。 */
export function summarizeTools(tools: readonly ToolStep[]): ToolSummary {
  const running = tools.findLast((tool) => tool.status === "running");
  if (running) {
    const finished = tools.filter((tool) => tool.status !== "running").length;
    return {
      status: "running",
      text: [
        [
          t("正在{label}", { label: tm(running.label) }),
          running.target && targetText(running.target),
        ]
          .filter(Boolean)
          .join(" "),
        ...(finished ? [t("已完成 {n} 步", { n: finished })] : []),
      ].join(" · "),
    };
  }
  const only = tools.length === 1 ? tools[0] : undefined;
  if (only)
    return {
      status: only.status,
      text: [tm(only.label), only.target && targetText(only.target)]
        .filter(Boolean)
        .join(" "),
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
        .map(([label, count]) =>
          count > 1
            ? t("{label} {n} 次", { label: tm(label), n: count })
            : tm(label),
        ),
      ...(counts.size > MAX_KINDS ? [t("等 {n} 步", { n: tools.length })] : []),
      ...(failed ? [t("{n} 次未成功", { n: failed })] : []),
    ].join(" · "),
  };
}
