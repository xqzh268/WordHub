import type { GraphKind, TimelineEntry } from "@wordhub/contracts";
import { Pause, Play } from "lucide-react";
import type { CSSProperties } from "react";
import { GRAPH_KINDS, kindGroupLabels } from "./shared";
import { chapterText, t } from "../../../i18n";

/** 右上角：三个类型开关兼图例，以及推演、居中。 */
export function GraphTools({
  academic,
  kinds,
  onKind,
  confirmedOnly,
  onConfirmedOnly,
  simOpen,
  onSim,
  onFit,
}: {
  academic: boolean;
  kinds: ReadonlySet<GraphKind>;
  onKind(kind: GraphKind): void;
  confirmedOnly: boolean;
  onConfirmedOnly(): void;
  simOpen: boolean;
  onSim(): void;
  onFit(): void;
}) {
  const labels = kindGroupLabels(academic);
  return (
    <div className="graph-tools">
      {GRAPH_KINDS.map((kind) => (
        <button
          key={kind}
          type="button"
          className={`graph-kind ${kind}`}
          aria-pressed={kinds.has(kind)}
          onClick={() => onKind(kind)}
          data-testid={`graph-kind-${kind}`}
        >
          <i aria-hidden="true" />
          {labels[kind]}
        </button>
      ))}
      <button
        type="button"
        className="btn"
        aria-pressed={confirmedOnly}
        onClick={onConfirmedOnly}
        data-testid="graph-confirmed-only"
      >
        {t("只看已确认")}
      </button>
      {!academic && (
        <button
          type="button"
          className="btn"
          aria-pressed={simOpen}
          onClick={onSim}
          data-testid="sim-open"
        >
          {t("推演")}
        </button>
      )}
      <button
        type="button"
        className="btn"
        onClick={onFit}
        data-testid="graph-fit"
      >
        {t("居中")}
      </button>
    </div>
  );
}

/** 底部：播放与章节滑块。 */
export function GraphTime({
  timeline,
  position,
  playing,
  onPlay,
  onChange,
}: {
  timeline: readonly TimelineEntry[];
  position: number;
  playing: boolean;
  onPlay(): void;
  onChange(position: number): void;
}) {
  const last = timeline.length - 1;
  const label = timeline[position]?.label;
  const current = label && chapterText(label);
  const Icon = playing ? Pause : Play;
  const played = { "--played": `${(position / Math.max(last, 1)) * 100}%` };
  return (
    <div className="graph-time">
      <button
        type="button"
        aria-label={playing ? t("暂停") : t("一章一章播放")}
        disabled={last < 1}
        onClick={onPlay}
        data-testid="graph-play"
      >
        <Icon
          size={12}
          fill="currentColor"
          strokeWidth={1}
          aria-hidden="true"
        />
      </button>
      <input
        type="range"
        min={0}
        max={last}
        value={position}
        disabled={last < 1}
        style={played as CSSProperties}
        aria-label={t("截至章节")}
        aria-valuetext={current}
        onChange={(event) => onChange(Number(event.target.value))}
        data-testid="graph-time"
      />
      <output data-testid="graph-time-label">{current}</output>
    </div>
  );
}
