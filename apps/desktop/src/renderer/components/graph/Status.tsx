import type { NovelFact } from "@wordhub/contracts";
import { useState } from "react";
import { cleanIpcError } from "../../lib/errors";
import { useWorkbench } from "../../state/store";
import { AskButton, chapterLabel } from "./shared";
import { t, tm } from "../../../i18n";

/** 整本书整理的动作；启动失败（如没有配置模型）时留下原因。 */
function useCollect() {
  const collection = useWorkbench((s) => s.factCollection);
  const collect = useWorkbench((s) => s.collectFacts);
  const stop = useWorkbench((s) => s.stopCollectingFacts);
  const [error, setError] = useState("");
  const run = (action: () => Promise<void>) => {
    setError("");
    action().catch((cause) => setError(cleanIpcError(cause)));
  };
  const { failed } = collection ?? {};
  return {
    pending: collection?.pending.length ?? 0,
    running: collection?.running,
    problem:
      error ||
      (failed &&
        t("{chapter}没有整理成：{reason}", {
          chapter: chapterLabel(failed.chapter),
          reason: tm(failed.reason),
        })),
    start: () => run(() => collect()),
    stop: () => run(stop),
  };
}

/** 正在整理与失败重试，空状态和标题旁都用。 */
function CollectProgress({
  running,
  problem,
  start,
  stop,
}: Pick<
  ReturnType<typeof useCollect>,
  "running" | "problem" | "start" | "stop"
>) {
  if (running)
    return (
      <span role="status" data-testid="collect-running">
        {t("正在整理{chapter}，第 {n} / {total} 章", {
          chapter: chapterLabel(running.chapter),
          n: Math.min(running.done + 1, running.total),
          total: running.total,
        })}
        <button type="button" onClick={stop} data-testid="collect-stop">
          {t("停止")}
        </button>
      </span>
    );
  if (!problem) return null;
  return (
    <span className="bad" role="alert" data-testid="collect-failed">
      {tm(problem)}

      <button type="button" onClick={start} data-testid="collect-retry">
        {t("重试")}
      </button>
    </span>
  );
}

/** 统计旁的安静提示：整理进度、还没整理的章节、待确认的条目。 */
export function GraphStatus({
  pending,
  scribe,
}: {
  /** 图上全部待确认的事实，不论哪一章 */
  pending: readonly NovelFact[];
  scribe: string;
}) {
  const collect = useCollect();
  const decide = useWorkbench((s) => s.decideFacts);
  return (
    <div className="graph-status">
      <CollectProgress {...collect} />
      {!collect.running && !collect.problem && collect.pending > 0 && (
        <AskButton
          question={t("整理这 {n} 章？由{scribe}逐章阅读，会产生模型费用。", {
            n: collect.pending,
            scribe,
          })}
          action={t("整理")}
          onConfirm={collect.start}
          testId="collect-rest"
        >
          {t("还有 {n} 章没整理", { n: collect.pending })}
        </AskButton>
      )}
      {pending.length > 0 && (
        <span data-testid="graph-pending">
          {t("{n} 条待确认", { n: pending.length })} ·{" "}
          <AskButton
            question={t("确认全书这 {n} 条？确认后作为评审核对的依据。", {
              n: pending.length,
            })}
            action={t("确认")}
            onConfirm={() =>
              void decide(
                pending.map((fact) => fact.id),
                "confirm",
              )
            }
            testId="graph-confirm-all"
          >
            {t("全部确认")}
          </AskButton>
        </span>
      )}
    </div>
  );
}

/** 还没有任何内容时：说明一句，给出整理全书的入口。 */
export function GraphEmpty({
  academic,
  scribe,
}: {
  academic: boolean;
  scribe: string;
}) {
  const folder = useWorkbench((s) => s.project.folder);
  const openView = useWorkbench((s) => s.setView);
  const collect = useCollect();
  const idle = !collect.running && !collect.problem;
  const what = academic ? t("概念、事件与伏笔") : t("人物、事件与伏笔");
  return (
    <div className="graph-empty" data-testid="graph-empty">
      <h2>
        {!folder
          ? t("先打开写作项目")
          : academic
            ? t("还没有概念关系")
            : t("还没有人物关系")}
      </h2>
      <p>
        {!folder
          ? t("在工作台打开已有项目或新建项目。")
          : collect.pending > 0
            ? t("从正文里整理出{what}，连成一张图。", { what })
            : t("写下正文后，可以在这里整理出{what}。", { what })}
      </p>
      {!idle && (
        <div className="graph-status">
          <CollectProgress {...collect} />
        </div>
      )}
      {idle && collect.pending > 0 && (
        <>
          <button
            type="button"
            className="btn btn-primary"
            onClick={collect.start}
            data-testid="collect-all"
          >
            {t("整理全书 {n} 章", { n: collect.pending })}
          </button>
          <small>{t("由{scribe}逐章阅读，会产生模型费用", { scribe })}</small>
        </>
      )}
      {idle && collect.pending === 0 && (
        <button
          type="button"
          className="text-link"
          onClick={() => openView("workspace")}
        >
          {t("回到工作台")}
        </button>
      )}
    </div>
  );
}
