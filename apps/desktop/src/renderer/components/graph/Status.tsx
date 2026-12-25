import type { NovelFact } from "@wordhub/contracts";
import { useState } from "react";
import { cleanIpcError } from "../../lib/errors";
import { useWorkbench } from "../../state/store";
import { AskButton, chapterLabel } from "./shared";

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
      (failed && `${chapterLabel(failed.chapter)}没有整理成：${failed.reason}`),
    start: () => run(() => collect()),
    stop: () => run(stop),
  };
}

const COST = "逐章阅读，会产生模型费用";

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
        正在整理{chapterLabel(running.chapter)}，第{" "}
        {Math.min(running.done + 1, running.total)} / {running.total} 章
        <button type="button" onClick={stop} data-testid="collect-stop">
          停止
        </button>
      </span>
    );
  if (!problem) return null;
  return (
    <span className="bad" role="alert" data-testid="collect-failed">
      {problem}
      <button type="button" onClick={start} data-testid="collect-retry">
        重试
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
          question={`整理这 ${collect.pending} 章？由${scribe}${COST}。`}
          action="整理"
          onConfirm={collect.start}
          testId="collect-rest"
        >
          还有 {collect.pending} 章没整理
        </AskButton>
      )}
      {pending.length > 0 && (
        <span data-testid="graph-pending">
          {pending.length} 条待确认 ·{" "}
          <AskButton
            question={`确认全书这 ${pending.length} 条？确认后作为评审核对的依据。`}
            action="确认"
            onConfirm={() =>
              void decide(
                pending.map((fact) => fact.id),
                "confirm",
              )
            }
            testId="graph-confirm-all"
          >
            全部确认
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
  const what = academic ? "概念、事件与伏笔" : "人物、事件与伏笔";
  return (
    <div className="graph-empty" data-testid="graph-empty">
      <h2>
        {!folder ? "先打开写作项目" : `还没有${academic ? "概念" : "人物"}关系`}
      </h2>
      <p>
        {!folder
          ? "在工作台打开已有项目或新建项目。"
          : collect.pending > 0
            ? `从正文里整理出${what}，连成一张图。`
            : `写下正文后，可以在这里整理出${what}。`}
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
            整理全书 {collect.pending} 章
          </button>
          <small>
            由{scribe}
            {COST}
          </small>
        </>
      )}
      {idle && collect.pending === 0 && (
        <button
          type="button"
          className="text-link"
          onClick={() => openView("workspace")}
        >
          回到工作台
        </button>
      )}
    </div>
  );
}
