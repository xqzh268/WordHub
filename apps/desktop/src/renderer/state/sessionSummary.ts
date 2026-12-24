import type { SessionSummaryState } from "@wordhub/contracts";

/** 键里带项目编号：读取期间切换了会话或项目，迟到的结果仍只会写回它自己的位置。 */
export const summaryKey = (projectId: string, sessionId: string): string =>
  `${projectId}/${sessionId}`;

type Read = (
  projectId: string,
  sessionId: string,
) => Promise<SessionSummaryState | undefined>;
type Write = (key: string, state: SessionSummaryState) => void;

/** 同一会话同时只读一次；读取期间的多次触发合并为随后再读一次。 */
export function createSummaryReader(read: Read, write: Write) {
  /** 正在读取的会话；值为 true 表示这次读到的可能已经过时。 */
  const reading = new Map<string, boolean>();
  return {
    async refresh(projectId: string, sessionId: string): Promise<void> {
      const key = summaryKey(projectId, sessionId);
      if (reading.has(key)) {
        reading.set(key, true);
        return;
      }
      let state: SessionSummaryState | undefined;
      do {
        reading.set(key, false);
        // 后台暂时不可用时保持现状，下一次事件或切换会话会再读
        state = await read(projectId, sessionId).catch(() => undefined);
      } while (reading.get(key));
      reading.delete(key);
      if (state) write(key, state);
    },
    /** 写入操作返回的最新状态；此前发出的读取作废重读。 */
    accept(projectId: string, sessionId: string, state: SessionSummaryState) {
      const key = summaryKey(projectId, sessionId);
      if (reading.has(key)) reading.set(key, true);
      write(key, state);
    },
  };
}
