import type {
  FactGraphEdge,
  FactGraphNode,
  GraphKind,
} from "@wordhub/contracts";

/**
 * 图谱的物理：连线是弹簧，节点互相排斥、轻轻收向中央，拖一个会带动其余。
 * 与界面无关，也没有随机数：同样的输入走同样的步数，位置完全相同。
 */

export type Point = { x: number; y: number };

export type Body = Point & {
  id: string;
  kind: GraphKind;
  vx: number;
  vy: number;
  /** 圆点半径，连线越多越大 */
  r: number;
  /** 避让半径：名字也占地方，按名字的宽度算 */
  room: number;
  degree: number;
  /** 被拖住时固定在这里 */
  pin?: Point;
};

type Spring = { s: Body; t: Body; rest: number };

export type Layout = {
  bodies: Map<string, Body>;
  springs: Spring[];
  /** 热度：越高动得越快，逐步降到 target */
  alpha: number;
  target: number;
};

type LayoutNode = Pick<FactGraphNode, "id" | "kind" | "label">;
type LayoutEdge = Pick<FactGraphEdge, "source" | "target" | "kind">;

/** 没有连线的节点只有收拢的力，收紧些才不会飘到远处把画面撑大。 */
const LONER_PULL = 3;
const COOLING = 0.025;
const REST = 0.004;
const MAX_RADIUS = 22;
const FIRST_STEPS = 160;
/** 从 1 冷却到 REST 约 220 步，留出余量。 */
const MAX_STEPS = 400;

export const radiusOf = (kind: GraphKind, degree: number): number =>
  kind === "person" ? Math.min(MAX_RADIUS, 4 + Math.sqrt(degree) * 4.2) : 5;

/** 每个节点连着几条线。 */
export function degreesOf(edges: readonly LayoutEdge[]): Map<string, number> {
  const degrees = new Map<string, number>();
  for (const { source, target } of edges)
    for (const id of [source, target])
      degrees.set(id, (degrees.get(id) ?? 0) + 1);
  return degrees;
}

export const createLayout = (): Layout => ({
  bodies: new Map(),
  springs: [],
  alpha: 0,
  target: 0,
});

export const heat = (layout: Layout, alpha: number): void => {
  layout.alpha = Math.max(layout.alpha, alpha);
};

export const settled = (layout: Layout): boolean =>
  layout.target === 0 && layout.alpha <= REST;

export function pin(layout: Layout, id: string, at: Point): void {
  const body = layout.bodies.get(id);
  if (!body) return;
  body.pin = at;
  layout.target = 0.32;
  heat(layout, 0.32);
}

export function release(layout: Layout, id: string): void {
  const body = layout.bodies.get(id);
  if (body) body.pin = undefined;
  layout.target = 0;
}

/**
 * 换成新的节点与连线：留下的原地不动，新来的从相连的节点旁边长出来。
 * 第一次放入时先算到大致散开。结构没有变化时返回 false，图不必再动。
 */
export function updateLayout(
  layout: Layout,
  nodes: readonly LayoutNode[],
  edges: readonly LayoutEdge[],
): boolean {
  const before = layout.bodies;
  const degrees = degreesOf(edges);
  const near = new Map<string, Body>();
  for (const { source, target } of edges)
    for (const [id, other] of [
      [source, target],
      [target, source],
    ] as const) {
      const body = before.get(other);
      if (body && !near.has(id)) near.set(id, body);
    }

  let changed = before.size !== nodes.length;
  const bodies = new Map<string, Body>();
  nodes.forEach(({ id, kind, label }, index) => {
    const links = degrees.get(id) ?? 0;
    const r = radiusOf(kind, links);
    const size = {
      degree: links,
      r,
      room: Math.max(
        r + 16,
        [...label].length * (kind === "person" ? 7.5 : 6.5) + 8,
      ),
    };
    const old = before.get(id);
    if (old) {
      if (old.degree !== links) changed = true;
      bodies.set(id, Object.assign(old, size));
      return;
    }
    changed = true;
    const from = near.get(id);
    const angle = index * 2.4;
    const away = from ? from.r + 14 : 40 + index * 9;
    bodies.set(id, {
      id,
      kind,
      ...size,
      x: (from?.x ?? 0) + Math.cos(angle) * away,
      y: (from?.y ?? 0) + Math.sin(angle) * away,
      vx: 0,
      vy: 0,
    });
  });
  layout.bodies = bodies;
  layout.springs = edges.flatMap(({ source, target, kind }) => {
    const s = bodies.get(source);
    const t = bodies.get(target);
    return s && t && s !== t
      ? [{ s, t, rest: kind === "person" ? 165 : 105 }]
      : [];
  });
  if (!changed) return false;
  if (before.size === 0) {
    layout.alpha = 1;
    for (let i = 0; i < FIRST_STEPS; i += 1) step(layout);
    heat(layout, 0.5);
  } else heat(layout, 0.7);
  return true;
}

export function step(layout: Layout): void {
  layout.alpha += (layout.target - layout.alpha) * COOLING;
  const alpha = layout.alpha;
  const bodies = [...layout.bodies.values()];
  for (let i = 0; i < bodies.length; i += 1) {
    const p = bodies[i]!;
    for (let j = i + 1; j < bodies.length; j += 1) {
      const q = bodies[j]!;
      const dx = q.x - p.x || 0.1;
      const dy = q.y - p.y || 0.1;
      const distance = Math.sqrt(dx * dx + dy * dy);
      const gap = p.room + q.room;
      const bump = distance < gap ? ((gap - distance) / gap) * 5 : 0;
      const charge = p.kind === "person" && q.kind === "person" ? 950 : 560;
      const force =
        ((charge * alpha) / Math.max(distance, 24) + bump) / distance;
      p.vx -= dx * force;
      p.vy -= dy * force;
      q.vx += dx * force;
      q.vy += dy * force;
    }
  }
  for (const { s, t, rest } of layout.springs) {
    const dx = t.x - s.x;
    const dy = t.y - s.y;
    const distance = Math.sqrt(dx * dx + dy * dy) || 1;
    const total = s.degree + t.degree;
    const force =
      (0.9 * alpha * (distance - rest)) /
      distance /
      Math.min(s.degree, t.degree, 4);
    s.vx += (dx * force * t.degree) / total;
    s.vy += (dy * force * t.degree) / total;
    t.vx -= (dx * force * s.degree) / total;
    t.vy -= (dy * force * s.degree) / total;
  }
  for (const body of bodies) {
    if (body.pin) {
      body.x = body.pin.x;
      body.y = body.pin.y;
      body.vx = 0;
      body.vy = 0;
      continue;
    }
    // 画布是横的，上下收得更紧
    const pull = alpha * (body.degree ? 1 : LONER_PULL);
    body.vx = (body.vx - body.x * 0.045 * pull) * 0.62;
    body.vy = (body.vy - body.y * 0.11 * pull) * 0.62;
    body.x += body.vx;
    body.y += body.vy;
  }
}

/** 一口气算到停下，用于“减少动态效果”。 */
export function settle(layout: Layout): void {
  for (let i = 0; i < MAX_STEPS && !settled(layout); i += 1) step(layout);
}

export type Direction = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

/** 从一个节点往某个方向走，最近的是谁；偏离方向越多算得越远。 */
export function neighbour(
  layout: Layout,
  id: string,
  direction: Direction,
): string | undefined {
  const from = layout.bodies.get(id);
  if (!from) return undefined;
  const vertical = direction === "ArrowUp" || direction === "ArrowDown";
  const sign = direction === "ArrowUp" || direction === "ArrowLeft" ? -1 : 1;
  let best: string | undefined;
  let cost = Number.POSITIVE_INFINITY;
  for (const body of layout.bodies.values()) {
    const along = sign * (vertical ? body.y - from.y : body.x - from.x);
    const aside = Math.abs(vertical ? body.x - from.x : body.y - from.y);
    if (body === from || along <= 0) continue;
    const score = along + aside * 2;
    if (score < cost) {
      cost = score;
      best = body.id;
    }
  }
  return best;
}
