import type { Text } from "@codemirror/state";
import { createStore } from "zustand/vanilla";

export interface LineEdit {
  path: string;
  line: number;
  before: string;
  after: string;
  column: number;
}
interface PreviewState {
  live: boolean;
  edit?: LineEdit;
}
export function createPreview() {
  const store = createStore<PreviewState>(() => ({ live: false }));
  return {
    store,
    toggle(live: boolean) {
      store.setState({ live, edit: undefined });
    },
    change(path: string, oldDoc: Text, doc: Text, head: number) {
      const { live, edit } = store.getState();
      if (!live) return;
      const line = doc.lineAt(head);
      const previous = oldDoc.line(Math.min(line.number, oldDoc.lines));
      const before =
        edit?.path === path &&
        edit.line === line.number &&
        edit.after === previous.text
          ? edit.before
          : previous.text;
      store.setState({
        edit: {
          path,
          line: line.number,
          before,
          after: line.text,
          column: head - line.from,
        },
      });
    },
    clear(edit: LineEdit | undefined) {
      if (edit && store.getState().edit === edit)
        store.setState({ edit: undefined });
    },
  };
}
export type PreviewSession = ReturnType<typeof createPreview>;

interface Fragment {
  str: string;
  width: number;
  height: number;
  transform: number[];
}
interface Row {
  text: string;
  left: number;
  right: number;
  baseline: number;
  font: number;
}
export function pdfRows(
  items: readonly (Fragment | { type: string })[],
  height: number,
) {
  const rows: Row[] = [];
  for (const item of items) {
    if (
      !("str" in item) ||
      !item.str.trim() ||
      item.transform[1] ||
      item.transform[2]
    )
      continue;
    const left = item.transform[4] ?? 0;
    const baseline = height - (item.transform[5] ?? 0);
    const right = left + item.width;
    const last = rows.at(-1);
    if (
      last &&
      Math.abs(last.baseline - baseline) < 1 &&
      left >= last.left &&
      left - last.right < item.height * 2
    ) {
      last.text += item.str;
      last.right = Math.max(last.right, right);
    } else
      rows.push({ text: item.str, left, right, baseline, font: item.height });
  }
  return rows;
}
export type PageRows = ReturnType<typeof pdfRows>;

// Restrict inline replacement to a uniquely identifiable CJK passage.
// Keep mixed typography, macros and uncertain matches in the separate preview.
export function matchRows(rows: PageRows, edit: LineEdit) {
  const { before, after } = edit;
  const plain = after.replace(/\$[^$\n]{1,100}\$/gu, "公式");
  if (
    before.length < 8 ||
    before.length > 300 ||
    !after ||
    after.length > 300 ||
    !/^[\p{Script=Han}，、；。！？：“”（）《》]+$/u.test(before) ||
    !/^[\p{Script=Han}a-zA-Z0-9 ，、；。！？：“”（）《》,.!?-]+$/u.test(plain)
  )
    return;
  const text = rows.map((row) => row.text).join("");
  const start = text.indexOf(before);
  if (start < 0 || start !== text.lastIndexOf(before)) return;
  const end = start + before.length;
  let offset = 0;
  const hits = rows.filter((row) => {
    const from = offset;
    offset += row.text.length;
    return from < end && offset > start;
  });
  const first = hits[0],
    last = hits.at(-1);
  if (!first || !last || first.font < 6 || first.font > 24) return;
  const font = first.font;
  const pitch =
    hits.length > 1
      ? (last.baseline - first.baseline) / (hits.length - 1)
      : font * 1.6;
  if (
    pitch < font * 1.1 ||
    pitch > font * 2.5 ||
    hits.some(
      (r, i) =>
        Math.abs(r.font - font) > 0.5 ||
        Math.abs(r.baseline - first.baseline - i * pitch) > 1,
    )
  )
    return;
  // TeX merges source lines. Reflow the rest of the paragraph so a wrapped
  // insertion never paints over the next line of the original PDF.
  let tail = last;
  for (const row of rows.slice(rows.indexOf(last) + 1)) {
    if (
      Math.abs(row.font - font) > 0.5 ||
      Math.abs(row.baseline - tail.baseline - pitch) > font * 0.24 ||
      row.left < first.left - 2.5 * font ||
      row.left > first.left + font ||
      row.left > tail.left + font ||
      hits.length >= 24 ||
      /\s/u.test(row.text)
    )
      break;
    hits.push(row);
    tail = row;
  }
  const lineHeight =
    hits.length > 1
      ? (tail.baseline - first.baseline) / (hits.length - 1)
      : pitch;
  const original = hits.map((row) => row.text).join("");
  if (!original.includes(before) || /\s/u.test(original)) return;
  const left = Math.min(...hits.map((r) => r.left));
  const right = Math.max(...hits.map((r) => r.right));
  const content = original.replace(before, () => after);
  const capacity = (right - left) * hits.length - (first.left - left);
  if (
    (original.length - before.length + plain.length) * font >
    capacity + font * 0.5
  )
    return;
  return {
    content,
    left,
    width: right - left,
    top: first.baseline - font,
    indent: first.left - left,
    font,
    pitch: lineHeight,
    height: tail.baseline - first.baseline + font * 1.25,
  };
}

export function excerpt({ after, column }: LineEdit) {
  const from = Math.max(0, column - 135);
  return (
    (from ? "…" : "") +
    after.slice(from, column + 100) +
    (column + 100 < after.length ? "…" : "")
  );
}
