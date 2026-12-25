import type { CSSProperties } from "react";

const tint = (color: string) => ({ "--agent": color }) as CSSProperties;

/** 角色的身份色圆点；旁边总有名字，读屏软件跳过它。 */
export function AgentDot({ color }: { color: string }) {
  return <i className="agent-dot" style={tint(color)} aria-hidden="true" />;
}

/** 带身份色的角色名。 */
export function AgentName({
  agent,
}: {
  agent: { name: string; color: string };
}) {
  return (
    <strong className="agent-ink" style={tint(agent.color)}>
      {agent.name}
    </strong>
  );
}
