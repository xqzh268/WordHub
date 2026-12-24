import type { Event } from "@wordhub/contracts";

type PayloadEvent = Pick<Event, "seq" | "type" | "payload">;
type ActorEvent = Pick<Event, "type" | "payload"> & {
  actor: Pick<Event["actor"], "id">;
};

export const REPORT_MAX_CHARS = 6000;
export const REPORTS_TOTAL_MAX_CHARS = 8000;
export const THREADS_MAX_CHARS = 12000;

export type UpstreamFile = {
  path: string;
  revisionId?: string;
  format?: string;
  /** 正文字数，不计空白。 */
  chars?: number;
};
export type UpstreamReport = {
  seq: number;
  ok?: boolean;
  text: string;
  note?: string;
};

const optionalString = (value: unknown) =>
  typeof value === "string" ? value : undefined;

/** 保留开头和结尾；返回值连同省略说明不超过 limit。 */
function truncateMiddle(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const marker = (omitted: number) => `\n（中间省略约 ${omitted} 字）\n`;
  // 省略字数不会超过全文长度，按全文长度预留说明的位置
  const kept = Math.max(0, limit - marker(text.length).length);
  const tail = Math.floor(kept / 3);
  // 切口落在代理对中间时丢掉半个字符
  const start = text.slice(0, kept - tail).replace(/[\uD800-\uDBFF]$/u, "");
  const end = text.slice(text.length - tail).replace(/^[\uDC00-\uDFFF]/u, "");
  return `${start}${marker(text.length - start.length - end.length)}${end}`;
}

/** 在总上限内分配各条长度：短的完整保留，余量由长的均分。 */
function allocateLimits(lengths: number[]): number[] {
  const limits = lengths.map(() => 0);
  let remaining = REPORTS_TOTAL_MAX_CHARS;
  const shortestFirst = lengths
    .map((length, index) => ({ length, index }))
    .sort((left, right) => left.length - right.length);
  shortestFirst.forEach(({ length, index }, position) => {
    const share = Math.floor(remaining / (shortestFirst.length - position));
    limits[index] = Math.min(length, REPORT_MAX_CHARS, share);
    remaining -= limits[index];
  });
  return limits;
}

/** 把依赖节点的事件整理成提示词用的引用：文件不带正文，运行总结限长。 */
export function describeUpstream(events: readonly PayloadEvent[]): {
  files: UpstreamFile[];
  reports: UpstreamReport[];
} {
  const files = new Map<string, UpstreamFile>();
  const finished: { seq: number; ok?: boolean; text: string }[] = [];
  for (const { seq, type, payload } of events) {
    if (type === "file.updated" && typeof payload.path === "string") {
      // 先删后加，使顺序与最后一次写入一致
      files.delete(payload.path);
      files.set(payload.path, {
        path: payload.path,
        revisionId: optionalString(payload.revisionId),
        format: optionalString(payload.format),
        chars:
          typeof payload.content === "string"
            ? [...payload.content.replace(/\s/gu, "")].length
            : undefined,
      });
    } else if (type === "run.finished") {
      finished.push({
        seq,
        ok: typeof payload.ok === "boolean" ? payload.ok : undefined,
        text: optionalString(payload.text) ?? "",
      });
    }
  }
  const limits = allocateLimits(finished.map(({ text }) => text.length));
  return {
    files: [...files.values()],
    reports: finished.map((report, index) => {
      const text = truncateMiddle(report.text, limits[index]!);
      return text === report.text
        ? report
        : {
            ...report,
            text,
            note: `全文可用 history.get 读取（seq=${report.seq}），或用 history.search 查文中的词`,
          };
    }),
  };
}

/**
 * 整理质询线程。总长超限时，已解决线程只留 threadId 和结论；
 * 未解决线程始终完整保留，因此返回值仍可能超过上限。
 * 返工节点按裁决改稿，用 keepAdjudicated 保留经用户裁决的线程明细。
 */
export function describeThreads(
  events: readonly ActorEvent[],
  options: { keepAdjudicated?: boolean } = {},
): Record<string, unknown>[] {
  const full = events.map((event) => ({
    type: event.type,
    agent: event.actor.id,
    ...event.payload,
  }));
  if (JSON.stringify(full).length <= THREADS_MAX_CHARS) return full;

  const conclusions = new Map<string, Record<string, unknown>>();
  for (const { type, payload } of events) {
    const { threadId } = payload;
    if (typeof threadId !== "string") continue;
    if (type === "challenge.resolved" || type === "escalation.resolved")
      conclusions.set(threadId, {
        ...conclusions.get(threadId),
        threadId,
        status: "resolved",
        ...(payload.resolution !== undefined && {
          resolution: payload.resolution,
        }),
        ...(payload.decision !== undefined && { decision: payload.decision }),
      });
    // 解决后又被重新质询的线程按未解决处理
    else if (type === "challenge.raise") conclusions.delete(threadId);
  }
  if (options.keepAdjudicated)
    for (const { type, payload } of events)
      if (type === "escalation.resolved")
        conclusions.delete(String(payload.threadId));
  const emitted = new Set<string>();
  return full.flatMap((entry, index) => {
    const { threadId } = events[index]!.payload;
    const conclusion =
      typeof threadId === "string" ? conclusions.get(threadId) : undefined;
    if (!conclusion) return [entry];
    if (emitted.has(threadId as string)) return [];
    emitted.add(threadId as string);
    return [conclusion];
  });
}
