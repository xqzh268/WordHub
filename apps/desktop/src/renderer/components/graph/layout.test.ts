import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { crowdedLabels, fitCamera, revealCamera, zoomAt } from "./camera";
import {
  type Body,
  createLayout,
  neighbour,
  pin,
  release,
  settle,
  settled,
  step,
  updateLayout,
} from "./layout";

type Kind = "person" | "event" | "clue";
const node = (id: string, kind: Kind = "person") => ({ id, kind, label: id });
const edge = (source: string, target: string, kind: Kind = "person") => ({
  source,
  target,
  kind,
});
const people = ["裴照", "老秦", "沈青萝", "阿顺"].map((id) => node(id));
const relations = [
  edge("裴照", "老秦"),
  edge("裴照", "沈青萝"),
  edge("老秦", "阿顺"),
];
const start = (nodes = people, edges = relations) => {
  const layout = createLayout();
  updateLayout(layout, nodes, edges);
  return layout;
};
const body = (layout: ReturnType<typeof createLayout>, id: string) =>
  layout.bodies.get(id) as Body;
const between = (a: Body, b: Body) => Math.hypot(a.x - b.x, a.y - b.y);

/** 接近真实的一本书：人物少，事件与伏笔多，大多连到两三个主角。 */
const book = (persons: number, things: number) => {
  const nodes = [
    ...Array.from({ length: persons }, (_, i) => node(`人物${i}`)),
    ...Array.from({ length: things }, (_, i) =>
      node(`夜渡口${i}`, i % 2 ? "clue" : "event"),
    ),
  ];
  const edges = [
    ...Array.from({ length: persons - 1 }, (_, i) =>
      edge(`人物${i + 1}`, `人物${Math.floor(i / 3)}`),
    ),
    ...Array.from({ length: things }, (_, i) => {
      const kind = i % 2 ? "clue" : "event";
      const main = i % 3;
      return [
        edge(`夜渡口${i}`, `人物${main}`, kind),
        edge(`夜渡口${i}`, `人物${3 + ((i * 7) % (persons - 3))}`, kind),
      ].slice(0, 1 + (i % 2));
    }).flat(),
  ];
  return { nodes, edges };
};

describe("图谱布局", () => {
  it("同样的输入走出同样的位置", () => {
    const [a, b] = [start(), start()];
    settle(a);
    settle(b);
    expect([...a.bodies.values()]).toEqual([...b.bodies.values()]);
  });

  it("会停下来，有连线的靠得更近", () => {
    const layout = start();
    expect(settled(layout)).toBe(false);
    settle(layout);
    expect(settled(layout)).toBe(true);
    expect(between(body(layout, "裴照"), body(layout, "老秦"))).toBeLessThan(
      between(body(layout, "沈青萝"), body(layout, "阿顺")),
    );
  });

  it("拖一个节点，相连的跟着动；拖着时不停，松手后停", () => {
    const layout = start();
    settle(layout);
    const before = { ...body(layout, "老秦") };
    const at = { x: body(layout, "裴照").x + 400, y: body(layout, "裴照").y };
    pin(layout, "裴照", at);
    for (let i = 0; i < 120; i += 1) step(layout);
    expect(body(layout, "裴照")).toMatchObject(at);
    expect(body(layout, "老秦").x - before.x).toBeGreaterThan(100);
    expect(settled(layout)).toBe(false);
    release(layout, "裴照");
    settle(layout);
    expect(settled(layout)).toBe(true);
  });

  it("新节点从相连的旁边长出来，原有的留在原地；内容没变就不再动", () => {
    const layout = start();
    settle(layout);
    const old = { ...body(layout, "阿顺") };
    const nodes = [...people, node("秦女")];
    const edges = [...relations, edge("阿顺", "秦女")];
    expect(updateLayout(layout, nodes, edges)).toBe(true);
    expect(body(layout, "阿顺")).toMatchObject({ x: old.x, y: old.y });
    expect(between(body(layout, "秦女"), old as Body)).toBeLessThan(40);
    settle(layout);
    expect(updateLayout(layout, nodes, edges)).toBe(false);
    expect(settled(layout)).toBe(true);
    updateLayout(layout, people, relations);
    expect(layout.bodies.has("秦女")).toBe(false);
  });

  it("10 个人物、50 个事件与伏笔：圆点与名字不叠在一起", () => {
    const { nodes, edges } = book(10, 50);
    const layout = start(nodes, edges);
    settle(layout);
    const bodies = [...layout.bodies.values()];
    let overlaps = 0;
    for (const [i, a] of bodies.entries())
      for (const b of bodies.slice(i + 1)) {
        expect(between(a, b)).toBeGreaterThan(a.r + b.r);
        // 名字在圆点下方一行
        const dx = Math.abs(a.x - b.x);
        const dy = Math.abs(a.y + a.r - b.y - b.r);
        if (dx < a.room + b.room - 16 && dy < 14) overlaps += 1;
      }
    expect(overlaps).toBeLessThanOrEqual(3);
  });

  it("空图、单节点、孤点与未知端点都不崩", () => {
    const empty = start([], []);
    expect(empty.bodies.size).toBe(0);
    expect(settled(empty)).toBe(true);
    const lone = start(
      [node("甲"), node("乙")],
      [edge("甲", "甲"), edge("甲", "不存在")],
    );
    settle(lone);
    for (const item of lone.bodies.values())
      expect(Number.isFinite(item.x + item.y)).toBe(true);
    expect(lone.springs).toEqual([]);
  });

  it("100 个节点、200 条线，单步在几毫秒内", () => {
    const nodes = Array.from({ length: 100 }, (_, i) => node(`节点${i}`));
    const edges = Array.from({ length: 200 }, (_, i) =>
      edge(`节点${i % 100}`, `节点${(i * 7 + 13) % 100}`),
    );
    const layout = start(nodes, edges);
    const from = performance.now();
    for (let i = 0; i < 300; i += 1) step(layout);
    const each = (performance.now() - from) / 300;
    console.log(`单步 ${each.toFixed(3)} 毫秒`);
    expect(each).toBeLessThan(4);
  });

  it("方向键走到那个方向上最近的节点", () => {
    const layout = start([node("中"), node("右"), node("上"), node("远")], []);
    const place = (id: string, x: number, y: number) =>
      Object.assign(body(layout, id), { x, y });
    place("中", 0, 0);
    place("右", 100, 10);
    place("上", 5, -80);
    place("远", 400, 0);
    expect(neighbour(layout, "中", "ArrowRight")).toBe("右");
    expect(neighbour(layout, "中", "ArrowUp")).toBe("上");
    expect(neighbour(layout, "右", "ArrowRight")).toBe("远");
    expect(neighbour(layout, "中", "ArrowLeft")).toBeUndefined();
  });
});

describe("画面", () => {
  const size = { width: 1200, height: 800 };
  const points = [
    { x: -300, y: -100 },
    { x: 500, y: 200 },
  ];

  it("居中后所有节点都在画面里，详情打开时让出右侧", () => {
    for (const side of [0, 346]) {
      const camera = fitCamera(points, size, side);
      for (const { x, y } of points) {
        expect(x * camera.k + camera.x).toBeGreaterThanOrEqual(69);
        expect(x * camera.k + camera.x).toBeLessThanOrEqual(1131 - side);
        expect(y * camera.k + camera.y).toBeGreaterThanOrEqual(109);
        expect(y * camera.k + camera.y).toBeLessThanOrEqual(671);
      }
    }
    expect(fitCamera([], size, 0)).toEqual({ x: 600, y: 400, k: 1 });
  });

  it("缩放以光标为中心，有上下限", () => {
    const camera = { x: 100, y: 50, k: 1 };
    const next = zoomAt(camera, { x: 300, y: 250 }, 2);
    expect(next).toEqual({ x: -100, y: -150, k: 2 });
    expect(zoomAt(camera, { x: 0, y: 0 }, 100).k).toBe(3);
    expect(zoomAt(camera, { x: 0, y: 0 }, 0.001).k).toBe(0.3);
  });

  it("只在节点被挡住时才挪画面", () => {
    const camera = { x: 0, y: 0, k: 1 };
    expect(revealCamera(camera, { x: 400, y: 300 }, size, 346)).toEqual(camera);
    expect(revealCamera(camera, { x: 1100, y: 300 }, size, 346).x).toBe(-316);
  });

  it("名字挤在一起时，次要的让位，人物名始终留着", () => {
    const label = (id: string, x: number, rank: number) => ({
      id,
      x,
      y: 0,
      chars: 3,
      size: 12,
      rank,
    });
    const labels = [
      label("事件", 10, 3),
      label("裴照", 0, 0),
      label("老秦", 20, 0),
      label("远处", 200, 3),
      label("压着圆点", 300, 3),
    ];
    expect([...crowdedLabels(labels, [{ x: 300, y: 10, r: 12 }])]).toEqual([
      "事件",
      "压着圆点",
    ]);
  });
});
