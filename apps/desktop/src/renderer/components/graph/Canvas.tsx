import type { FactGraphEdge, FactGraphNode } from "@wordhub/contracts";
import {
  type PointerEvent as ReactPointerEvent,
  type Ref,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type Camera,
  type Label,
  type Size,
  crowdedLabels,
  fitCamera,
  revealCamera,
  zoomAt,
} from "./camera";
import { edgeLevel } from "./impact";
import {
  type Direction,
  type Point,
  createLayout,
  degreesOf,
  neighbour,
  pin,
  radiusOf,
  release,
  settle,
  settled,
  step,
  updateLayout,
} from "./layout";
import { m, t } from "../../../i18n";
import { joinPhrases } from "../../../i18n/format";

const FRAME = 1000 / 60;
/** 缩到比这更小时，事件与伏笔的名字全部收起来，悬停或放大再出现；人物名始终显示。 */
const SMALL_LABELS = 0.5;
/** 淡出的名字互相不避让，画面稍一缩小就收起来，免得叠成一片。 */
const FADED_LABELS = 0.9;

const calm = (): boolean =>
  matchMedia("(prefers-reduced-motion: reduce)").matches;

export type CanvasHandle = { fit(): void };

/**
 * 图谱画布。React 只管有哪些节点、文字与高亮；
 * 位置由下面的循环每帧直接写到元素上，停稳后循环也停下。
 */
export function Canvas({
  nodes,
  edges,
  selected,
  levels,
  side,
  label,
  kindLabels,
  onSelect,
  ref,
}: {
  nodes: readonly FactGraphNode[];
  edges: readonly FactGraphEdge[];
  selected: string | null;
  /** 正在看“改动会牵动谁”时，每个节点在第几层 */
  levels: ReadonlyMap<string, number> | null;
  /** 右侧被详情面板盖住的宽度 */
  side: number;
  label: string;
  kindLabels: Record<FactGraphNode["kind"], string>;
  onSelect(id: string | null): void;
  ref: Ref<CanvasHandle>;
}) {
  const [hover, setHover] = useState<string | null>(null);
  /** Tab 只停在一个节点上，方向键在节点之间走 */
  const [cursor, setCursor] = useState<string | null>(null);
  const stage = useRef<SVGSVGElement>(null);
  const world = useRef<SVGGElement>(null);
  const nodeEls = useRef(new Map<string, SVGGElement>());
  const pathEls = useRef(new Map<string, SVGPathElement>());
  const labelEls = useRef(new Map<string, SVGGElement>());
  const layout = useRef(createLayout());
  const camera = useRef<Camera>({ x: 0, y: 0, k: 1 });
  const size = useRef<Size>({ width: 0, height: 0 });
  /** 画面正滑向哪里：fit 跟着整张图走 */
  const aim = useRef<"fit" | Camera | null>("fit");
  /** 作者自己平移或缩放过，之后不再自动重排画面 */
  const manual = useRef(false);
  const raf = useRef(0);
  const last = useRef(0);
  const drag = useRef<{
    id: string | null;
    x: number;
    y: number;
    moved: boolean;
    /** 抓住的位置离节点中心多远 */
    grip: Point;
  } | null>(null);
  /** 刚拖完的那次 click 不算点击 */
  const dragged = useRef(false);

  const shown = new Set(nodes.map((node) => node.id));
  const focus =
    hover && shown.has(hover)
      ? hover
      : selected && shown.has(selected)
        ? selected
        : null;
  const tabStop = cursor && shown.has(cursor) ? cursor : (nodes[0]?.id ?? null);
  const near = useMemo(() => {
    const ids = new Set<string>();
    if (focus)
      for (const edge of edges)
        if (edge.source === focus || edge.target === focus)
          ids.add(edge.source).add(edge.target);
    return ids;
  }, [edges, focus]);
  /** 循环里要用到的最新属性 */
  const latest = useRef({ nodes, edges, focus, near, levels, side });
  latest.current = { nodes, edges, focus, near, levels, side };

  /** 名字挤在一起时，事件与伏笔的先让位；淡出的不占地方。 */
  const thin = (names: Label[]) => {
    const { bodies } = layout.current;
    const { nodes, focus, near, levels } = latest.current;
    const { k } = camera.current;
    const zoom = Math.max(1, k);
    const dots = [];
    for (const { id, kind, label } of nodes) {
      const body = bodies.get(id);
      const lit = levels
        ? levels.has(id)
        : !focus || id === focus || near.has(id);
      if (!body) continue;
      const person = kind === "person";
      const close = id === focus || near.has(id);
      if (!person && !close && k < (lit ? SMALL_LABELS : FADED_LABELS)) {
        nodeEls.current.get(id)?.classList.add("crowded");
        continue;
      }
      if (!lit) {
        nodeEls.current.get(id)?.classList.remove("crowded");
        continue;
      }
      const x = body.x * k;
      const y = body.y * k;
      if (person) dots.push({ x, y, r: body.r * k });
      names.push({
        id,
        x,
        y: y + body.r * k + (person ? 14 : 12) * zoom,
        chars: [...label].length,
        size: (person ? 15 : 12) * zoom,
        rank: person || id === focus ? 0 : near.has(id) ? 2 : 3,
      });
    }
    const hidden = crowdedLabels(names, dots);
    for (const { id } of names)
      (nodeEls.current.get(id) ?? labelEls.current.get(id))?.classList.toggle(
        "crowded",
        hidden.has(id),
      );
  };

  const draw = () => {
    const { bodies } = layout.current;
    const names: Label[] = [];
    for (const [id, el] of nodeEls.current) {
      const body = bodies.get(id);
      if (body)
        el.setAttribute(
          "transform",
          `translate(${body.x.toFixed(1)} ${body.y.toFixed(1)})`,
        );
    }
    for (const edge of latest.current.edges) {
      const s = bodies.get(edge.source);
      const t = bodies.get(edge.target);
      if (!s || !t) continue;
      const dx = t.x - s.x;
      const dy = t.y - s.y;
      const distance = Math.hypot(dx, dy) || 1;
      const bow = Math.min(22, distance * 0.09) / distance;
      const mx = (s.x + t.x) / 2 - dy * bow;
      const my = (s.y + t.y) / 2 + dx * bow;
      pathEls.current
        .get(edge.id)
        ?.setAttribute(
          "d",
          `M${s.x.toFixed(1)} ${s.y.toFixed(1)}Q${mx.toFixed(1)} ${my.toFixed(1)} ${t.x.toFixed(1)} ${t.y.toFixed(1)}`,
        );
      const text = labelEls.current.get(edge.id);
      if (!text) continue;
      // 关系名靠近对方那一头，免得都挤在当前节点周围
      const at = latest.current.focus;
      const u = edge.source === at ? 0.6 : edge.target === at ? 0.4 : 0.5;
      const w = 1 - u;
      const x = w * w * s.x + 2 * u * w * mx + u * u * t.x;
      const y = w * w * s.y + 2 * u * w * my + u * u * t.y;
      text.setAttribute(
        "transform",
        `translate(${x.toFixed(1)} ${y.toFixed(1)})`,
      );
      names.push({
        id: edge.id,
        x: x * camera.current.k,
        y: y * camera.current.k,
        chars: [...edge.label].length,
        size: 12 * Math.max(1, camera.current.k),
        rank: 1,
      });
    }
    thin(names);
    const { x, y, k } = camera.current;
    const el = world.current;
    if (!el) return;
    el.setAttribute(
      "transform",
      `translate(${x.toFixed(2)} ${y.toFixed(2)}) scale(${k.toFixed(4)})`,
    );
    // 缩小时文字保持原来的字号
    el.style.setProperty("--unzoom", String(Math.max(1, 1 / k)));
  };

  const target = (): Camera | null =>
    aim.current === "fit"
      ? fitCamera(
          layout.current.bodies.values(),
          size.current,
          latest.current.side,
        )
      : aim.current;

  const glide = (steps: number) => {
    const to = target();
    if (!to) return;
    const from = camera.current;
    const rate = 1 - 0.88 ** steps;
    const next = {
      x: from.x + (to.x - from.x) * rate,
      y: from.y + (to.y - from.y) * rate,
      k: from.k + (to.k - from.k) * rate,
    };
    camera.current = next;
    const far = Math.max(
      Math.abs(to.x - next.x),
      Math.abs(to.y - next.y),
      Math.abs(to.k - next.k) * 400,
    );
    if (far < 0.4 && settled(layout.current)) aim.current = null;
  };

  const frame = (now: number) => {
    // 按时间走步：高刷新率屏幕上不会更快，掉帧时最多补三步
    const steps = Math.min(3, Math.round((now - last.current) / FRAME));
    if (steps > 0) {
      last.current = steps === 3 ? now : last.current + steps * FRAME;
      for (let i = 0; i < steps; i += 1)
        if (!settled(layout.current)) step(layout.current);
      glide(steps);
      draw();
    }
    raf.current =
      settled(layout.current) && !aim.current
        ? 0
        : requestAnimationFrame(frame);
  };

  /** 让图动起来；系统要求减少动态效果时直接给出结果。 */
  const wake = () => {
    if (calm()) {
      if (drag.current?.moved) step(layout.current);
      else settle(layout.current);
      camera.current = target() ?? camera.current;
      aim.current = null;
      draw();
    } else if (!raf.current) {
      last.current = performance.now() - FRAME;
      raf.current = requestAnimationFrame(frame);
    }
  };

  const fit = () => {
    manual.current = false;
    aim.current = "fit";
    wake();
  };
  useImperativeHandle(ref, () => ({ fit }));

  const reveal = (id: string) => {
    const body = layout.current.bodies.get(id);
    if (!body || !manual.current) return;
    aim.current = revealCamera(camera.current, body, size.current, side);
    wake();
  };

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => {
      size.current = { width: el.clientWidth, height: el.clientHeight };
    };
    measure();
    const observer = new ResizeObserver(() => {
      measure();
      if (!manual.current) fit();
    });
    observer.observe(el);
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const box = el.getBoundingClientRect();
      manual.current = true;
      aim.current = null;
      camera.current = zoomAt(
        camera.current,
        { x: event.clientX - box.left, y: event.clientY - box.top },
        Math.exp(-event.deltaY * 0.0012),
      );
      draw();
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      observer.disconnect();
      el.removeEventListener("wheel", wheel);
      cancelAnimationFrame(raf.current);
      raf.current = 0;
    };
  }, []);

  useLayoutEffect(() => {
    const first = layout.current.bodies.size === 0;
    if (updateLayout(layout.current, nodes, edges)) {
      if (!manual.current) aim.current = "fit";
      if (first) camera.current = target() ?? camera.current;
      wake();
    }
    draw();
  }, [nodes, edges]);

  // 关系名的位置、名字的取舍跟着当前节点走
  useLayoutEffect(draw, [focus, levels]);

  // 详情开合时画面让位；作者调过画面就只把当前节点露出来
  useEffect(() => {
    if (!manual.current) fit();
    else if (selected) reveal(selected);
  }, [side, selected]);

  const toWorld = (event: ReactPointerEvent) => {
    const box = stage.current?.getBoundingClientRect();
    const { x, y, k } = camera.current;
    return {
      x: (event.clientX - (box?.left ?? 0) - x) / k,
      y: (event.clientY - (box?.top ?? 0) - y) / k,
    };
  };
  const nodeAt = (target: EventTarget): string | null =>
    (target as Element).closest<SVGGElement>("[data-node]")?.dataset.node ??
    null;

  const onPointerDown = (event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    dragged.current = false;
    const id = nodeAt(event.target);
    const body = id && layout.current.bodies.get(id);
    const at = toWorld(event);
    drag.current = {
      id,
      grip: body ? { x: body.x - at.x, y: body.y - at.y } : { x: 0, y: 0 },
      x: event.clientX,
      y: event.clientY,
      moved: false,
    };
  };
  const onPointerMove = (event: ReactPointerEvent) => {
    const current = drag.current;
    if (!current) return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (!current.moved) {
      if (Math.hypot(dx, dy) <= 3) return;
      current.moved = true;
      aim.current = null;
      stage.current?.setPointerCapture(event.pointerId);
      stage.current?.classList.add("dragging");
    }
    if (current.id) {
      const at = toWorld(event);
      pin(layout.current, current.id, {
        x: at.x + current.grip.x,
        y: at.y + current.grip.y,
      });
      wake();
      return;
    }
    manual.current = true;
    camera.current.x += dx;
    camera.current.y += dy;
    current.x = event.clientX;
    current.y = event.clientY;
    draw();
  };
  const onPointerEnd = () => {
    const current = drag.current;
    drag.current = null;
    if (!current?.moved) return;
    dragged.current = true;
    stage.current?.classList.remove("dragging");
    setHover(null);
    if (current.id) {
      release(layout.current, current.id);
      wake();
    }
  };

  // 人物画在最上面，不被事件与伏笔的名字盖住
  const layered = useMemo(
    () => [
      ...nodes.filter((node) => node.kind !== "person"),
      ...nodes.filter((node) => node.kind === "person"),
    ],
    [nodes],
  );
  const degrees = useMemo(() => degreesOf(edges), [edges]);
  const labels = useMemo(
    () => new Map(nodes.map((node) => [node.id, node.label])),
    [nodes],
  );
  return (
    <svg
      ref={stage}
      className="graph-stage"
      role="group"
      aria-label={label}
      data-testid="graph-canvas"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onClick={(event) => {
        if (!dragged.current) onSelect(nodeAt(event.target));
        dragged.current = false;
      }}
      onDoubleClick={(event) => {
        if (!nodeAt(event.target)) fit();
      }}
      onKeyDown={(event) => {
        const id = nodeAt(event.target);
        if (!id) return;
        if (event.key === "Enter" || event.key === " ") onSelect(id);
        else if (event.key.startsWith("Arrow")) {
          const next = neighbour(layout.current, id, event.key as Direction);
          if (next) nodeEls.current.get(next)?.focus();
        } else return;
        event.preventDefault();
      }}
    >
      <g ref={world} className="graph-world">
        {edges.map((edge) => {
          const level = levels && edgeLevel(levels, edge);
          const mine = edge.source === focus || edge.target === focus;
          const state = levels
            ? level
              ? `hit${level}`
              : "dim"
            : focus
              ? mine
                ? "on"
                : "dim"
              : "";
          return (
            <path
              key={edge.id}
              ref={(el) => {
                if (el) pathEls.current.set(edge.id, el);
                return () => void pathEls.current.delete(edge.id);
              }}
              className={`graph-edge ${edge.kind} ${edge.pending ? "pending" : ""} ${state}`}
              aria-label={t(
                edge.label
                  ? m("{source}与{target}：{relation}")
                  : m("{source}与{target}"),
                {
                  source: labels.get(edge.source),
                  target: labels.get(edge.target),
                  relation: edge.label,
                },
              )}
              data-kind={edge.kind}
              data-testid={`graph-edge-${edge.source}-${edge.target}`}
            />
          );
        })}
        {edges
          .filter(
            (edge) =>
              edge.label &&
              focus &&
              (edge.source === focus || edge.target === focus),
          )
          .map((edge) => (
            <g
              key={edge.id}
              ref={(el) => {
                if (el) labelEls.current.set(edge.id, el);
                return () => void labelEls.current.delete(edge.id);
              }}
            >
              <text className="graph-edge-label">{edge.label}</text>
            </g>
          ))}
        {layered.map((node) => {
          const level = levels?.get(node.id);
          const state = levels
            ? level === undefined
              ? "dim"
              : `hit${Math.max(1, level)}`
            : focus && node.id !== focus && !near.has(node.id)
              ? "dim"
              : "";
          const r = radiusOf(node.kind, degrees.get(node.id) ?? 0);
          return (
            <g
              key={node.id}
              ref={(el) => {
                if (el) nodeEls.current.set(node.id, el);
                return () => void nodeEls.current.delete(node.id);
              }}
              className={`graph-node ${node.kind} ${node.pending ? "pending" : ""} ${node.id === focus ? "now" : near.has(node.id) ? "near" : ""} ${state}`}
              role="button"
              tabIndex={node.id === tabStop ? 0 : -1}
              aria-label={joinPhrases([
                node.label,
                kindLabels[node.kind],
                node.pending && t("待确认"),
              ])}
              aria-pressed={node.id === selected}
              data-node={node.id}
              data-kind={node.kind}
              data-testid={`graph-node-${node.id}`}
              onPointerEnter={() => {
                if (!drag.current) setHover(node.id);
              }}
              onPointerLeave={() => {
                if (!drag.current) setHover(null);
              }}
              onFocus={() => {
                setCursor(node.id);
                reveal(node.id);
              }}
            >
              <circle className="halo" r={r + 12} />
              {node.kind === "clue" ? (
                <rect
                  className="dot"
                  x={-4}
                  y={-4}
                  width={8}
                  height={8}
                  rx={1}
                />
              ) : (
                <circle className="dot" r={r} />
              )}
              <g transform={`translate(0 ${r})`}>
                <text y={node.kind === "person" ? 19 : 16}>{node.label}</text>
              </g>
            </g>
          );
        })}
      </g>
    </svg>
  );
}
