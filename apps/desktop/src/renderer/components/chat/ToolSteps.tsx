import { Check, ChevronRight, Loader, X } from "lucide-react";
import type { ToolStep } from "../../state/types";
import { summarizeTools, targetText } from "./toolSummary";
import { t, tm } from "../../../i18n";

function StateIcon({ status }: { status: ToolStep["status"] }) {
  const Icon = status === "running" ? Loader : status === "error" ? X : Check;
  return (
    <span className={`tool-state tool-${status}`} aria-hidden="true">
      <Icon
        size={12}
        strokeWidth={2}
        className={status === "running" ? "spin" : undefined}
      />
    </span>
  );
}

/** 一轮里的全部步骤合成一行，点开才逐条列出。 */
export function ToolSteps({ tools }: { tools: ToolStep[] }) {
  const { text, status } = summarizeTools(tools);
  if (tools.length === 1)
    return (
      <p className="tool-steps tool-line" data-testid="tool-steps" title={text}>
        <StateIcon status={status} />
        <span className="tool-text">{text}</span>
      </p>
    );
  return (
    <details className="tool-steps" data-testid="tool-steps">
      <summary className="tool-line" title={text}>
        <StateIcon status={status} />
        <span className="tool-text">{text}</span>
        <ChevronRight size={13} strokeWidth={1.5} aria-hidden="true" />
      </summary>
      <ol className="tool-list">
        {tools.map((tool) => (
          <li key={tool.id}>
            <StateIcon status={tool.status} />
            <span>{tm(tool.label)}</span>
            {tool.target && (
              <span className="tool-target">{targetText(tool.target)}</span>
            )}
            {tool.status === "error" && <span>{t("未成功")}</span>}
          </li>
        ))}
      </ol>
    </details>
  );
}
