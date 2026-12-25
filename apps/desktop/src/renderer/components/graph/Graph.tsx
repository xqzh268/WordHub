import { X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  type GraphKind,
  graphTimeline,
  projectGraph,
} from "@wordhub/contracts";
import { useWorkbench } from "../../state/store";
import { Canvas, type CanvasHandle } from "./Canvas";
import { GraphTime, GraphTools } from "./Controls";
import { NodeDetail } from "./Detail";
import { type Talk, Interview, emptyTalk } from "./Interview";
import { reach } from "./impact";
import { Knowledge } from "./Knowledge";
import { type SimState, Simulation, initialSim } from "./Simulation";
import { GraphEmpty, GraphStatus } from "./Status";
import { GRAPH_KINDS, kindLabels } from "./shared";
import { chapterText, m, role, t, tm } from "../../../i18n";
import { joinPhrases } from "../../../i18n/format";
import { projectTitle } from "../../lib/names";

/** 详情面板连同右侧边距的宽度，与 graph.css 的 --graph-side 一致 */
const PANEL = 346;
const PLAY_INTERVAL = 1100;

const TABS = [
  ["detail", m("概要")],
  ["knowledge", m("认知")],
  ["interview", m("采访")],
] as const;

/** 关系图谱：人物、事件与伏笔的投影，可以拖动、按章节回看，并查看改动会牵动谁。 */
export function GraphView() {
  const project = useWorkbench((s) => s.project);
  const academic = project.kind === "academic";
  const facts = useWorkbench((s) => s.facts);
  const summaries = useWorkbench((s) => s.summaries);
  const aliases = useWorkbench((s) => s.aliases);
  const knowledgeEntries = useWorkbench((s) => s.knowledge);
  const refreshFacts = useWorkbench((s) => s.refreshFacts);
  const refreshCollection = useWorkbench((s) => s.refreshFactCollection);
  useEffect(() => {
    void refreshFacts();
    void refreshCollection();
  }, [refreshFacts, refreshCollection, project.id]);

  const canvas = useRef<CanvasHandle>(null);
  /** null = 跟随最新章节；用户拖过滑块就固定在那一章 */
  const [upTo, setUpTo] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [confirmedOnly, setConfirmedOnly] = useState(false);
  const [kinds, setKinds] = useState<ReadonlySet<GraphKind>>(
    () => new Set(GRAPH_KINDS),
  );
  const [selected, setSelected] = useState<string | null>(null);
  const [impactOn, setImpactOn] = useState(false);
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("detail");
  const [talks, setTalks] = useState<Record<string, Talk>>({});
  const [simOpen, setSimOpen] = useState(false);
  const [sim, setSim] = useState<SimState>(() => initialSim([]));

  const timeline = useMemo(
    () => graphTimeline(facts, summaries),
    [facts, summaries],
  );
  const last = Math.max(timeline.length - 1, 0);
  const position = upTo === null ? last : Math.min(upTo, last);
  const current = timeline[position];

  const graph = useMemo(
    () =>
      projectGraph(facts, timeline, {
        upToIndex: position,
        includeProposed: !confirmedOnly,
        aliases,
      }),
    [facts, timeline, position, confirmedOnly, aliases],
  );
  const visible = useMemo(() => {
    const nodes = graph.nodes.filter((node) => kinds.has(node.kind));
    const ids = new Set(nodes.map((node) => node.id));
    return {
      nodes,
      edges: graph.edges.filter(
        (edge) => ids.has(edge.source) && ids.has(edge.target),
      ),
    };
  }, [graph, kinds]);
  const hasContent = useMemo(
    () =>
      projectGraph(facts, timeline, { includeProposed: true }).nodes.length > 0,
    [facts, timeline],
  );
  // 已确认过的全部人物名（不论哪一章、有没有合并），供“合并别名”选择
  const allNames = useMemo(
    () =>
      projectGraph(facts, timeline)
        .nodes.filter((node) => node.kind === "person")
        .map((node) => node.id),
    [facts, timeline],
  );
  const pending = useMemo(
    () =>
      facts.filter(
        (fact) => fact.status === "proposed" && fact.kind !== "term",
      ),
    [facts],
  );

  const node = visible.nodes.find((item) => item.id === selected);
  const select = (id: string | null) => {
    setSelected(id);
    if (id !== selected) {
      setImpactOn(false);
      setTab("detail");
    }
    // 推演正在进行时留着它的面板，点节点只是高亮
    if (sim.status !== "running" && sim.status !== "reporting")
      setSimOpen(false);
  };
  /** 从详情里点名字过去；它那一类正隐藏着就先显示出来 */
  const pick = (id: string) => {
    const kind = graph.nodes.find((item) => item.id === id)?.kind;
    if (kind) setKinds((now) => new Set(now).add(kind));
    select(id);
  };
  const close = () => {
    setSimOpen(false);
    setSelected(null);
    setImpactOn(false);
  };
  useEffect(() => {
    if (!selected || node) return;
    // 刚并进另一个人物的，接着看那个人物；拖到更早章节而消失的就收起
    const merged = graph.nodes.find((item) =>
      item.aliases.some((alias) => alias.name === selected),
    );
    setSelected(merged?.id ?? null);
    setImpactOn(false);
  }, [selected, node, graph]);
  const panelOpen = simOpen || node !== undefined;
  const panel = useRef<HTMLElement>(null);
  // 换了人物或页签，从头看起
  useEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
  }, [selected, tab, impactOn]);
  useEffect(() => {
    if (!panelOpen) return;
    const onKey = (event: KeyboardEvent) => {
      // 在输入框里按 Esc 多半是取消输入法，不收起面板
      const typing = (event.target as HTMLElement).closest(
        "input:not([type=range]), textarea, select",
      );
      if (event.key === "Escape" && !typing) close();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [panelOpen]);

  const levels = useMemo(
    () => (impactOn && node ? reach(visible.edges, node.id) : null),
    [impactOn, node, visible.edges],
  );

  // ── 播放：一章一章长出来 ─────────────────────────────
  useEffect(() => {
    if (!playing) return;
    if (position >= last) {
      setPlaying(false);
      setUpTo(null);
      return;
    }
    const timer = setTimeout(() => setUpTo(position + 1), PLAY_INTERVAL);
    return () => clearTimeout(timer);
  }, [playing, position, last]);
  const play = () => {
    if (playing) {
      setPlaying(false);
      return;
    }
    close();
    if (position >= last) setUpTo(0);
    setPlaying(true);
    canvas.current?.fit();
  };

  // ── 推演：只有已确认的人物能参加 ─────────────────────
  const candidates = useMemo(
    () =>
      graph.nodes
        .filter((item) => item.kind === "person" && !item.pending)
        .map((item) => item.id),
    [graph.nodes],
  );
  // 没开始推演时，参与名单只保留此刻（所选章节）图上有的人物
  useEffect(() => {
    setSim((state) =>
      state.status === "idle" &&
      state.participants.some((name) => !candidates.includes(name))
        ? {
            ...state,
            participants: state.participants.filter((name) =>
              candidates.includes(name),
            ),
          }
        : state,
    );
  }, [candidates]);
  const openSim = () => {
    setSimOpen(true);
    setImpactOn(false);
    setSim((state) => {
      if (state.status !== "idle" || state.participants.length > 0)
        return state;
      const picked = new Set<string>();
      if (selected && candidates.includes(selected)) {
        picked.add(selected);
        for (const { kind, source, target } of graph.edges)
          if (kind === "person" && (source === selected || target === selected))
            for (const name of [source, target])
              if (candidates.includes(name)) picked.add(name);
      }
      for (const name of candidates) if (picked.size < 3) picked.add(name);
      return { ...state, participants: [...picked].slice(0, 4) };
    });
  };

  const labels = kindLabels(academic);
  const scribe = tm(academic ? role("记录员") : role("史官"));
  const title = academic ? t("概念图谱") : t("关系图谱");
  const people = graph.nodes.filter((item) => item.kind === "person").length;
  const relations = graph.edges.filter((edge) => edge.kind === "person").length;
  const ready = Boolean(project.folder) && hasContent;
  return (
    <div
      className={`graph ${panelOpen ? "with-panel" : ""}`}
      data-testid="graph"
    >
      {ready && (
        <Canvas
          ref={canvas}
          nodes={visible.nodes}
          edges={visible.edges}
          selected={selected}
          levels={levels}
          side={panelOpen ? PANEL : 0}
          label={title}
          kindLabels={labels}
          onSelect={select}
        />
      )}
      <header className="graph-top">
        <div className="graph-head">
          <h1>
            {projectTitle(project.name)}
            <span className="sr-only">{title}</span>
          </h1>
          {ready && (
            <>
              <p data-testid="graph-count">
                {joinPhrases([
                  academic
                    ? t("{n} 个概念", { n: people })
                    : t("{n} 个人物", { n: people }),
                  t("{n} 条关系", { n: relations }),
                  t("{n} 处事件与伏笔", { n: graph.nodes.length - people }),
                ])}
              </p>
              <GraphStatus pending={pending} scribe={scribe} />
            </>
          )}
        </div>
        {ready && (
          <GraphTools
            academic={academic}
            kinds={kinds}
            onKind={(kind) =>
              setKinds((now) => {
                const next = new Set(now);
                if (!next.delete(kind)) next.add(kind);
                return next;
              })
            }
            confirmedOnly={confirmedOnly}
            onConfirmedOnly={() => setConfirmedOnly(!confirmedOnly)}
            simOpen={simOpen}
            onSim={() => (simOpen ? setSimOpen(false) : openSim())}
            onFit={() => canvas.current?.fit()}
          />
        )}
      </header>
      {!ready && <GraphEmpty academic={academic} scribe={scribe} />}
      {ready && graph.nodes.length === 0 && (
        <p className="graph-none" data-testid="graph-none">
          {confirmedOnly
            ? t("到这一章为止，还没有已确认的内容。")
            : t("到这一章为止，还没有内容。")}
        </p>
      )}
      {ready && (
        <GraphTime
          timeline={timeline}
          position={position}
          playing={playing}
          onPlay={play}
          onChange={(value) => {
            setPlaying(false);
            setUpTo(value === last ? null : value);
          }}
        />
      )}
      {ready && panelOpen && current && (
        <aside
          ref={panel}
          className="graph-detail selectable"
          aria-label={t("详情")}
          data-testid="graph-detail"
        >
          <button
            type="button"
            className="icon-btn graph-close"
            aria-label={t("关闭")}
            onClick={close}
            data-testid="graph-close"
          >
            <X size={16} strokeWidth={1.5} aria-hidden="true" />
          </button>
          {simOpen ? (
            <Simulation
              candidates={candidates}
              chapter={current.chapter}
              chapterLabel={chapterText(current.label)}
              state={sim}
              setState={(update) => setSim(update)}
            />
          ) : node ? (
            <>
              {/* 概念没有认知，也不能采访 */}
              {node.kind === "person" && !node.pending && !academic && (
                <div
                  className="graph-tabs"
                  role="tablist"
                  aria-label={labels.person}
                >
                  {TABS.map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={tab === id}
                      onClick={() => {
                        setTab(id);
                        setImpactOn(false);
                      }}
                      data-testid={`graph-tab-${id}`}
                    >
                      {t(label)}
                    </button>
                  ))}
                </div>
              )}
              {tab === "knowledge" && !node.pending ? (
                <Knowledge
                  node={node.id}
                  position={position}
                  timeline={timeline}
                  aliases={aliases}
                  entries={knowledgeEntries}
                />
              ) : tab === "interview" && !node.pending ? (
                <Interview
                  node={node.id}
                  chapter={current.chapter}
                  chapterLabel={chapterText(current.label)}
                  talk={talks[`${node.id}@${current.chapter}`] ?? emptyTalk()}
                  setTalk={(update) =>
                    setTalks((all) => {
                      const key = `${node.id}@${current.chapter}`;
                      return { ...all, [key]: update(all[key] ?? emptyTalk()) };
                    })
                  }
                />
              ) : (
                <NodeDetail
                  graph={graph}
                  node={node}
                  timeline={timeline}
                  position={position}
                  aliases={aliases}
                  allNames={allNames}
                  academic={academic}
                  impactOn={impactOn}
                  onImpact={() => setImpactOn(!impactOn)}
                  onPick={pick}
                />
              )}
            </>
          ) : null}
        </aside>
      )}
    </div>
  );
}
