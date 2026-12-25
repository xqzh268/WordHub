import type { Point } from "./layout";

/** 画面：屏幕位置 = 图上位置 × k + (x, y)。 */
export type Camera = Point & { k: number };
export type Size = { width: number; height: number };

const MIN_ZOOM = 0.3;
const MAX_ZOOM = 3;
/** 四周留给标题、章节条与节点名字的地方。 */
const PAD = { x: 70, top: 110, bottom: 130 };

/** 把所有节点放进画面；side 是右侧被详情面板盖住的宽度。 */
export function fitCamera(
  points: Iterable<Point>,
  size: Size,
  side: number,
): Camera {
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const { x, y } of points) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  if (left > right) return { x: size.width / 2, y: size.height / 2, k: 1 };
  const width = Math.max(size.width - side - PAD.x * 2, 80);
  const height = Math.max(size.height - PAD.top - PAD.bottom, 80);
  const k = Math.max(
    MIN_ZOOM,
    Math.min(1.25, width / (right - left || 1), height / (bottom - top || 1)),
  );
  return {
    k,
    x: PAD.x + width / 2 - ((left + right) / 2) * k,
    y: PAD.top + height / 2 - ((top + bottom) / 2) * k,
  };
}

/** 以屏幕上的一点为中心缩放，那一点下的内容不动。 */
export function zoomAt(camera: Camera, at: Point, factor: number): Camera {
  const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, camera.k * factor));
  const ratio = k / camera.k;
  return {
    k,
    x: at.x - (at.x - camera.x) * ratio,
    y: at.y - (at.y - camera.y) * ratio,
  };
}

/** 作者自己调过画面时不整体重排，只挪到这个节点露出来为止。 */
export function revealCamera(
  camera: Camera,
  point: Point,
  size: Size,
  side: number,
): Camera {
  const x = point.x * camera.k + camera.x;
  const y = point.y * camera.k + camera.y;
  const right = Math.max(PAD.x, size.width - side - PAD.x);
  return {
    k: camera.k,
    x: camera.x + Math.min(right, Math.max(PAD.x, x)) - x,
    y: camera.y + Math.min(size.height - PAD.bottom, Math.max(PAD.top, y)) - y,
  };
}

export type Label = Point & {
  id: string;
  /** 字数与字号，用来估算占多大地方 */
  chars: number;
  size: number;
  /** 小的先占位；0 必定显示 */
  rank: number;
};

/** 屏幕上哪些名字要让位：按 rank 依次占位，压到已占位置的就收起来。 */
export function crowdedLabels(
  labels: readonly Label[],
  /** 名字不能压住的圆点 */
  dots: ReadonlyArray<Point & { r: number }>,
): Set<string> {
  const taken = dots.map(({ x, y, r }) => ({ x, y, w: r, h: r }));
  const hidden = new Set<string>();
  for (const { id, x, y, chars, size, rank } of [...labels].sort(
    (a, b) => a.rank - b.rank,
  )) {
    const box = { x, y, w: (chars * size) / 2 + 2, h: size / 2 + 2 };
    const clash =
      rank > 0 &&
      taken.some(
        (other) =>
          Math.abs(other.x - box.x) < other.w + box.w &&
          Math.abs(other.y - box.y) < other.h + box.h,
      );
    if (clash) hidden.add(id);
    else taken.push(box);
  }
  return hidden;
}
