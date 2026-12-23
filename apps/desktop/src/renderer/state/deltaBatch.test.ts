import type { AppEvent } from "@wordhub/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { batchDeltas } from "./deltaBatch";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const run = (type: string, delta?: string, runId = "r1") =>
  ({
    type: "run.event",
    payload: { type, runId, ...(delta === undefined ? {} : { delta }) },
  }) as unknown as AppEvent;

it("连续的同类片段合并成一次更新", () => {
  const seen: AppEvent[] = [];
  const push = batchDeltas((event) => seen.push(event));
  push(run("run.text", "暮鼓"));
  push(run("run.text", "三百"));
  push(run("run.text", "声"));
  expect(seen).toEqual([]);
  vi.runAllTimers();
  expect(seen).toEqual([run("run.text", "暮鼓三百声")]);
  vi.runAllTimers();
  expect(seen).toHaveLength(1);
});

it("其他事件到达时先送出已攒的文字，顺序不变", () => {
  const seen: AppEvent[] = [];
  const push = batchDeltas((event) => seen.push(event));
  const events = [
    run("run.reasoning_delta", "想"),
    run("run.text", "甲"),
    run("run.text", "乙", "r2"),
    run("run.stream_retry"),
    run("run.text", "丙"),
    run("run.finished"),
    { type: "worker.state", payload: { state: "ready" } } as AppEvent,
  ];
  for (const event of events) push(event);
  expect(seen).toEqual(events);
});
