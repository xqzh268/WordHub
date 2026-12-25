import type { SessionTurnSource } from "@wordhub/contracts";
import { useEffect, useState } from "react";
import { showMentions } from "../../lib/agents";
import { commandLabel } from "../../lib/commands";
import { cleanIpcError } from "../../lib/errors";
import { t, tm } from "../../../i18n";

/** 出处轮次的原文，展开时读取。没有完成的轮次读不到，有 quote 时改为显示它。 */
export function TurnSource({
  projectId,
  sessionId,
  runId,
  quote,
}: {
  projectId: string;
  sessionId: string;
  runId: string;
  quote?: string;
}) {
  const [source, setSource] = useState<SessionTurnSource>();
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    setSource(undefined);
    setError("");
    void window.wordhub
      ?.invoke("session.summary.source", { projectId, sessionId, runId })
      .then((result) => {
        if (current) setSource(result);
      })
      .catch((cause) => {
        if (current) setError(cleanIpcError(cause));
      });
    return () => {
      current = false;
    };
  }, [projectId, sessionId, runId]);

  if (error && !quote)
    return (
      <p className="summary-error" role="alert">
        {t("未能读取原文：{error}", { error: tm(error) })}
      </p>
    );
  if (!source && !error) return <p role="status">{t("正在读取原文…")}</p>;
  const parts = [
    {
      label: t("作者"),
      text: showMentions(commandLabel((source ? source.user : quote) ?? "")),
    },
    { label: t("答复"), text: source?.assistant },
    { label: t("结果"), text: source?.outcome && tm(source.outcome) },
  ].filter((part) => part.text);
  return (
    <section className="summary-source" aria-label={t("出处原文")}>
      {parts.map((part) => (
        <div key={part.label}>
          <strong>{part.label}</strong>
          <p>{part.text}</p>
        </div>
      ))}
    </section>
  );
}
