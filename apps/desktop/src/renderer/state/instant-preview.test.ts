import { Text } from "@codemirror/state";
import { describe, it, expect } from "vitest";
import { createPreview, matchRows, pdfRows, excerpt } from "./instant-preview";

describe("即时预览", () => {
  const before = "研究生学位论文质量";
  const edit = {
    before,
    after: "新" + before,
    line: 1,
    column: 1,
    path: "chapter.tex",
  };
  const row = (str: string, baseline: number) => ({
    str,
    height: 10,
    width: str.length * 10,
    transform: [10, 0, 0, 10, 10, baseline],
  });
  const rows = pdfRows(
    [row(before, 90), row("正文。", 74), row("下一段", 44)],
    100,
  );
  it("保留相邻原文并在段落边界停止", () => {
    expect(matchRows(rows, edit)).toMatchObject({
      content: edit.after + "正文。",
      top: 0,
      pitch: 16,
    });
    expect(
      matchRows(rows, { ...edit, after: "$E=mc^2$" + before })?.content,
    ).toContain("$E=mc^2$");
  });
  it("多处匹配、超长文本和复杂命令使用局部预览", () => {
    expect(matchRows([...rows, ...rows], edit)).toBeUndefined();
    expect(
      matchRows(rows, { ...edit, after: before.repeat(10) }),
    ).toBeUndefined();
    expect(
      matchRows(rows, { ...edit, after: "\\includegraphics{image}" }),
    ).toBeUndefined();
    expect(
      excerpt({ ...edit, after: "字".repeat(600) + "新", column: 601 }),
    ).toMatch(/^….{134}新$/u);
  });
  it("只有最新编辑对应的绘制结果可以移除即时预览", () => {
    const session = createPreview();
    const a = Text.of([before]),
      b = Text.of([edit.after]),
      c = Text.of(["修改" + before]);
    session.change(edit.path, a, b, 1);
    expect(session.store.getState().edit).toBeUndefined();
    session.toggle(true);
    session.change(edit.path, a, b, 1);
    const old = session.store.getState().edit;
    session.change(edit.path, b, c, 2);
    session.clear(old);
    expect(session.store.getState().edit).toMatchObject({
      before,
      after: "修改" + before,
    });
    session.toggle(false);
    expect(session.store.getState().edit).toBeUndefined();
  });
});
