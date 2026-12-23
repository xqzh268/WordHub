import type { AppEvent } from "@wordhub/contracts";

/** 合并窗口。用定时器而不是动画帧：窗口最小化时动画帧会停。 */
const FLUSH_MS = 40;
const DELTAS = new Set<unknown>(["run.reasoning_delta", "run.text"]);

type Payload = Record<string, unknown>;
const payloadOf = (event: AppEvent): Payload | undefined =>
  event.type === "run.event" &&
  event.payload &&
  typeof event.payload === "object"
    ? (event.payload as Payload)
    : undefined;

/**
 * 模型每秒会来几十段文字，逐段更新界面会越落越远。把同一次运行里连续到达的同类片段合并成一条，
 * 其他事件到达时先送出已攒的文字，顺序不变。
 */
export function batchDeltas(
  handle: (event: AppEvent) => void,
): (event: AppEvent) => void {
  let pending:
    | { event: AppEvent; payload: Payload; parts: string[] }
    | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    const ready = pending;
    pending = undefined;
    if (ready)
      handle({
        ...ready.event,
        payload: { ...ready.payload, delta: ready.parts.join("") },
      } as AppEvent);
  };
  return (event) => {
    const payload = payloadOf(event);
    if (
      !payload ||
      !DELTAS.has(payload.type) ||
      typeof payload.delta !== "string"
    ) {
      flush();
      handle(event);
      return;
    }
    if (
      pending &&
      pending.payload.type === payload.type &&
      pending.payload.runId === payload.runId &&
      pending.payload.sessionId === payload.sessionId
    ) {
      pending.parts.push(payload.delta);
      return;
    }
    flush();
    pending = { event, payload, parts: [payload.delta] };
    timer = setTimeout(flush, FLUSH_MS);
  };
}
