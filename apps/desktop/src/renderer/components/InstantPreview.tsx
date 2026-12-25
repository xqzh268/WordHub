import katex from "katex";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import {
  excerpt,
  matchRows,
  type PageRows,
  type PreviewSession,
} from "../state/instant-preview";
import { t } from "../../i18n";

function Formula({ source }: { source: string }) {
  const node = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = node.current;
    if (!el) return;
    try {
      katex.render(source, el, {
        output: "mathml",
        trust: false,
        maxExpand: 100,
        maxSize: 5,
        strict: "error",
      });
    } catch {
      el.textContent = source;
    }
  }, [source]);
  return <span ref={node} />;
}

function Typeset({ text }: { text: string }) {
  const heading = text.match(
    /^\\(?:chapter|(?:sub)*section)\*?\{([^{}]*)\}?$/u,
  );
  if (heading) return <strong>{heading[1]}</strong>;
  if (!text) return <>{t("空行")}</>;
  const chunks = text.split(
    /(\$\$[^$]+\$\$|\$[^$]+\$|\\\(.+?\\\)|\\\[.+?\\\])/gu,
  );
  return (
    <>
      {chunks.map((chunk, i) => {
        if (i % 2 === 0) return chunk;
        const delimiter =
          chunk.startsWith("$") && !chunk.startsWith("$$") ? 1 : 2;
        return <Formula key={i} source={chunk.slice(delimiter, -delimiter)} />;
      })}
    </>
  );
}

export type PageIndex = Map<
  number,
  { rows: PageRows; scale: number; node: HTMLDivElement }
>;
export function InstantPreview({
  session,
  host,
  index,
  path,
}: {
  session: PreviewSession;
  host: RefObject<HTMLDivElement | null>;
  index: PageIndex;
  path?: string;
}) {
  const edit = useStore(session.store, (s) => s.edit);
  const [, refresh] = useState(0);
  const [overflow, setOverflow] = useState<typeof edit>();
  const inline = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = inline.current;
    if (
      el &&
      (el.clientHeight > Number(el.dataset.limit) + 2 ||
        el.scrollWidth > el.clientWidth + 1)
    )
      setOverflow(edit);
  });
  const enabled = !!edit;
  useLayoutEffect(() => {
    const el = host.current;
    if (!el || !enabled) return;
    const update = () => refresh((n) => n + 1);
    el.addEventListener("scroll", update);
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [enabled, host]);
  if (!edit || edit.path !== path || !host.current) return null;
  const surface = host.current;
  const matches = [];
  for (const { node, scale, rows } of index.values()) {
    const hit = matchRows(rows, edit);
    if (!hit || !node.isConnected) continue;
    const y = node.offsetTop + hit.top * scale - surface.scrollTop;
    const x = node.offsetLeft + hit.left * scale - surface.scrollLeft;
    if (
      y < 0 ||
      y + hit.height * scale > surface.clientHeight ||
      x < 0 ||
      x + hit.width * scale > surface.clientWidth
    )
      continue;
    matches.push({ node, scale, hit });
  }
  const match = matches.length === 1 ? matches[0] : undefined;
  if (match && overflow !== edit) {
    const { node, hit, scale } = match;
    return (
      <>
        <div className="instant-label">{t("即时预览 · 排版中")}</div>
        {createPortal(
          <div
            className="instant-inline"
            data-testid="instant-preview"
            style={{
              left: hit.left * scale,
              top: hit.top * scale,
              width: hit.width * scale,
              height: hit.height * scale,
              // 模仿 PDF 里的中文宋体，不跟随界面字体
              fontFamily: '"SimSun", var(--font-serif)',
              fontSize: hit.font * scale,
              lineHeight: hit.pitch * scale + "px",
              textIndent: hit.indent * scale,
            }}
          >
            <div
              ref={inline}
              data-limit={(hit.height + hit.pitch - hit.font * 1.25) * scale}
              style={{
                transform: "translateY(" + -0.17 * hit.font * scale + "px)",
              }}
            >
              <Typeset text={hit.content} />
            </div>
          </div>,
          node,
        )}
      </>
    );
  }
  return (
    <aside className="instant-excerpt" data-testid="instant-preview">
      <small>
        {t("即时预览 · 第 {line} 行 · 等待 PDF 排版", { line: edit.line })}
      </small>
      <div>
        <Typeset text={excerpt(edit)} />
      </div>
    </aside>
  );
}
