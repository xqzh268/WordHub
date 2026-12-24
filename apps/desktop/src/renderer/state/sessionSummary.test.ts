import type { SessionSummaryState } from "@wordhub/contracts";
import { describe, expect, it, vi } from "vitest";
import { createSummaryReader, summaryKey } from "./sessionSummary";

const state = (coveredTurns: number): SessionSummaryState => ({
  enabled: true,
  updating: false,
  summary: {
    coveredTurns,
    throughSeq: 1,
    totalTurns: 9,
    entries: [],
    progress: "",
    updatedAt: "2026-12-24T00:00:00.000Z",
  },
});

function setup() {
  const waiting: {
    resolve: (value: SessionSummaryState) => void;
    reject: (cause: Error) => void;
  }[] = [];
  const read = vi.fn(
    (_projectId: string, _sessionId: string) =>
      new Promise<SessionSummaryState>((resolve, reject) => {
        waiting.push({ resolve, reject });
      }),
  );
  const write = vi.fn();
  return { waiting, read, write, reader: createSummaryReader(read, write) };
}

describe("会话摘要的读取", () => {
  it("读取期间的多次触发合并为再读一次，只写入最后一次结果", async () => {
    const { waiting, read, write, reader } = setup();
    const done = reader.refresh("p1", "s1");
    void reader.refresh("p1", "s1");
    void reader.refresh("p1", "s1");
    expect(read).toHaveBeenCalledTimes(1);
    waiting[0]!.resolve(state(1));
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    waiting[1]!.resolve(state(2));
    await done;
    expect(read).toHaveBeenCalledTimes(2);
    expect(write.mock.calls).toEqual([[summaryKey("p1", "s1"), state(2)]]);
  });

  it("不同会话、不同项目互不等待，乱序返回也各写各的", async () => {
    const { waiting, write, reader } = setup();
    const reads = [
      reader.refresh("p1", "s1"),
      reader.refresh("p1", "s2"),
      reader.refresh("p2", "s1"),
    ];
    waiting[2]!.resolve(state(3));
    waiting[1]!.resolve(state(2));
    waiting[0]!.resolve(state(1));
    await Promise.all(reads);
    expect(Object.fromEntries(write.mock.calls)).toEqual({
      "p1/s1": state(1),
      "p1/s2": state(2),
      "p2/s1": state(3),
    });
  });

  it("操作返回的新状态不会被更早发出的读取覆盖", async () => {
    const { waiting, read, write, reader } = setup();
    const done = reader.refresh("p1", "s1");
    reader.accept("p1", "s1", state(5));
    waiting[0]!.resolve(state(1));
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    waiting[1]!.resolve(state(6));
    await done;
    expect(write.mock.calls.map(([, value]) => value)).toEqual([
      state(5),
      state(6),
    ]);
  });

  it("读取失败不写入，之后可以再读", async () => {
    const { waiting, write, reader } = setup();
    const failed = reader.refresh("p1", "s1");
    waiting[0]!.reject(new Error("后台进程已退出"));
    await failed;
    expect(write).not.toHaveBeenCalled();
    const retried = reader.refresh("p1", "s1");
    waiting[1]!.resolve(state(1));
    await retried;
    expect(write).toHaveBeenCalledTimes(1);
  });
});
