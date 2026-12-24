import type { SessionSummaryState } from "@wordhub/contracts";
import { createLatestReader } from "./latestReader";

/** 键里带项目编号：读取期间切换了会话或项目，迟到的结果仍只会写回它自己的位置。 */
export const summaryKey = (projectId: string, sessionId: string): string =>
  `${projectId}/${sessionId}`;

type Read = (
  projectId: string,
  sessionId: string,
) => Promise<SessionSummaryState | undefined>;
type Write = (key: string, state: SessionSummaryState) => void;

export function createSummaryReader(read: Read, write: Write) {
  const reader = createLatestReader<[string, string], SessionSummaryState>(
    read,
    (state, projectId, sessionId) =>
      write(summaryKey(projectId, sessionId), state),
  );
  return {
    refresh: reader.refresh,
    accept: (
      projectId: string,
      sessionId: string,
      state: SessionSummaryState,
    ) => reader.accept(state, projectId, sessionId),
  };
}
