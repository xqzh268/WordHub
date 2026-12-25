import {
  pdfRows,
  type PreviewSession,
  type LineEdit,
} from "../state/instant-preview";
import { InstantPreview, type PageIndex } from "./InstantPreview";
import type {
  LatexDiagnosticLocationPayload,
  LatexPdfPreviewPayload,
  LatexSyncPdfToSourcePayload,
  LatexSyncSourceToPdfPayload,
} from "@wordhub/contracts";
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist/build/pdf.mjs";
import type {
  PDFDocumentProxy,
  RenderTask,
} from "pdfjs-dist/types/src/display/api";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  Download,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  type MouseEvent,
  useLayoutEffect,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { cleanIpcError } from "../lib/errors";

GlobalWorkerOptions.workerSrc = workerUrl;

import { useUnsavedLatex } from "../state/latex-source";
import { m, t, tm } from "../../i18n";

export function LatexPdfPreview({
  session,
  selectedPath,
  projectId,
  mainFile,
  sourceJump,
  onJumpComplete,
  onJumpToSource,
  refreshRef,
}: {
  session: PreviewSession;
  selectedPath?: string;
  projectId: string;
  mainFile?: string;
  sourceJump?: LatexDiagnosticLocationPayload;
  onJumpComplete: (location: LatexDiagnosticLocationPayload) => void;
  onJumpToSource: (location: LatexDiagnosticLocationPayload) => void;
  refreshRef: {
    current: ((draft?: Uint8Array, chapter?: string) => Promise<void>) | null;
  };
}) {
  const [index] = useState<PageIndex>(() => new Map());
  const [frames] = useState(() => new WeakMap<PDFDocumentProxy, LineEdit>());
  const [edits] = useState(
    () => new WeakMap<LatexPdfPreviewPayload, LineEdit>(),
  );
  const [artifact, setArtifact] = useState<LatexPdfPreviewPayload | null>(null);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState<string>();
  const [pageCount, setPageCount] = useState(0);
  const [pageNumber, setPageNumber] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [availableWidth, setAvailableWidth] = useState(0);
  const [sourceTarget, setSourceTarget] =
    useState<LatexSyncSourceToPdfPayload>();
  const [document, setDocument] = useState<PDFDocumentProxy>();

  const pageHostRef = useRef<HTMLDivElement>(null);
  const scope = useRef<string | undefined>(undefined);
  const requestRef = useRef(0);
  const syncRequestRef = useRef(0);
  const goTo = useCallback((page: number, y = 0) => {
    const host = pageHostRef.current;
    const node = host?.children[page - 1] as HTMLElement | undefined;
    if (!host || !node) return;
    host.scrollTop =
      node.offsetTop -
      12 +
      Math.max(0, y * node.clientHeight - host.clientHeight / 3);
    setPageNumber(page);
  }, []);
  const refreshAnchor = useRef(0);

  const refresh = useCallback(
    async (draft?: Uint8Array, chapter?: string) => {
      const requestId = ++requestRef.current;
      syncRequestRef.current += 1;
      setLoading(true);
      setError(undefined);
      try {
        const next: LatexPdfPreviewPayload =
          draft && mainFile
            ? {
                status: "ready",
                data: draft,
                revision: "draft",
                mainFile,
                compiledAt: new Date().toISOString(),
                stale: true,
              }
            : await window.wordhub.invoke("latex.readPdf", { projectId });
        if (requestRef.current !== requestId) return;
        if (scope.current !== chapter) {
          refreshAnchor.current = 0;
          setPageNumber(1);
          pageHostRef.current?.scrollTo(0, 0);
        }
        scope.current = chapter;
        setExportNotice(undefined);
        const edit = draft ? session.store.getState().edit : undefined;
        if (edit) edits.set(next, edit);
        setArtifact((previous) => {
          if (
            edit ||
            previous?.status !== "ready" ||
            next.status !== "ready" ||
            previous.mainFile !== next.mainFile
          )
            return next;
          if (
            previous.revision === next.revision &&
            previous.stale === next.stale &&
            previous.lastFailure === next.lastFailure &&
            (next.revision !== "draft" ||
              (previous.data.length === next.data.length &&
                previous.data.every(
                  (byte, index) => byte === next.data[index],
                )))
          )
            return previous;
          return next;
        });
        setSourceTarget(undefined);
      } catch (cause) {
        if (requestRef.current === requestId) setError(cleanIpcError(cause));
      } finally {
        if (requestRef.current === requestId) setLoading(false);
      }
    },
    [projectId, mainFile, session, edits],
  );

  useEffect(() => {
    void refresh();
    return () => {
      requestRef.current += 1;
    };
  }, [refresh]);

  useEffect(() => {
    refreshRef.current = refresh;
    return () => {
      if (refreshRef.current === refresh) refreshRef.current = null;
    };
  }, [refresh, refreshRef]);

  useEffect(() => {
    const host = pageHostRef.current;
    if (!host) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry?.contentRect.width) setAvailableWidth(entry.contentRect.width);
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (artifact?.status !== "ready") {
      setDocument(undefined);
      setPageCount(0);
      return;
    }
    let disposed = false;
    let displayed: PDFDocumentProxy | undefined;
    const edit = edits.get(artifact);
    const loadingTask = getDocument({ data: artifact.data.slice() });
    void loadingTask.promise
      .then((next) => {
        displayed = next;
        if (disposed) {
          void next.destroy();
          return;
        }
        if (edit) frames.set(next, edit);
        setDocument(next);
        setPageCount(next.numPages);
        setPageNumber((p) => Math.min(p, next.numPages));
      })
      .catch((cause: unknown) => {
        if (!disposed) {
          session.clear(edit);
          setError(cleanIpcError(cause));
        }
      });
    return () => {
      disposed = true;
      // 新 PDF 就绪前保留当前文档；它由下面的文档生命周期在替换后销毁。
      if (!displayed) void loadingTask.destroy();
    };
  }, [artifact, frames, edits, session]);

  // 文档被替换或预览卸载时才销毁。若在加载新 PDF 期间提前销毁旧文档，
  // 页面组件向旧文档调用 getPage 会同步抛错并卸载整个 React 树。
  useEffect(() => {
    if (!document) return;
    return () => {
      void document.destroy();
    };
  }, [document]);

  useEffect(() => {
    if (scope.current && sourceJump) {
      onJumpComplete(sourceJump);
      return;
    }
    if (!sourceJump || artifact?.status !== "ready" || !artifact.mainFile)
      return;
    const requestId = ++syncRequestRef.current;
    setError(undefined);
    void window.wordhub
      .invoke("latex.syncSourceToPdf", {
        projectId,
        mainFile: artifact.mainFile,
        relativePath: sourceJump.relativePath,
        line: sourceJump.line,
      })
      .then((target) => {
        if (syncRequestRef.current !== requestId) return;
        if (target) {
          setSourceTarget(target);
          const el = pageHostRef.current?.children[target.page - 1] as
            | HTMLElement
            | undefined;
          goTo(target.page, target.y / Number(el?.dataset.height || 842));
        }
        onJumpComplete(sourceJump);
      })
      .catch((cause: unknown) => {
        if (syncRequestRef.current === requestId) {
          setError(cleanIpcError(cause));
          onJumpComplete(sourceJump);
        }
      });
    return () => {
      if (syncRequestRef.current === requestId) syncRequestRef.current += 1;
    };
  }, [goTo, artifact, onJumpComplete, projectId, sourceJump]);

  useLayoutEffect(() => {
    const host = pageHostRef.current;
    if (!host) return;
    const restore = () => {
      if (host.clientHeight)
        host.scrollTop = refreshAnchor.current * host.scrollHeight;
    };
    restore();
    const observer = new ResizeObserver(restore);
    observer.observe(host);
    return () => observer.disconnect();
  }, [availableWidth, zoom, pageCount]);

  const handlePdfClick = useCallback(
    (
      event: MouseEvent<HTMLCanvasElement>,
      page: number,
      geometry: { width: number; height: number },
    ) => {
      const canvas = event.currentTarget;

      if (scope.current || artifact?.status !== "ready" || !artifact.mainFile)
        return;
      const bounds = canvas.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const x = ((event.clientX - bounds.left) / bounds.width) * geometry.width;
      const y =
        ((event.clientY - bounds.top) / bounds.height) * geometry.height;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const requestId = ++syncRequestRef.current;
      void window.wordhub
        .invoke("latex.syncPdfToSource", {
          projectId,
          mainFile: artifact.mainFile,
          page,
          x,
          y,
        })
        .then((location: LatexSyncPdfToSourcePayload | null) => {
          if (syncRequestRef.current !== requestId || !location) return;
          onJumpToSource({
            relativePath: location.relativePath,
            line: location.line,
          });
        })
        .catch((cause: unknown) => {
          if (syncRequestRef.current === requestId)
            setError(cleanIpcError(cause));
        });
    },
    [artifact, onJumpToSource, projectId],
  );

  const status = error
    ? "error"
    : artifact?.status === "ready"
      ? artifact.revision === "draft"
        ? "draft"
        : artifact.stale
          ? "stale"
          : "ready"
      : loading
        ? "loading"
        : "empty";

  const statusText = error
    ? t(
        artifact?.status === "ready"
          ? m("PDF 加载失败，保留上次结果：{error}")
          : m("PDF 加载失败：{error}"),
        { error: tm(error) },
      )
    : artifact?.status === "ready"
      ? artifact.revision === "draft"
        ? scope.current
          ? t("本章草稿 · {chapter} · 局部页码", { chapter: scope.current })
          : t("草稿预览 · 目录和引用以完整编译为准")
        : artifact.stale
          ? artifact.mainFile === mainFile
            ? t("上次编译未成功，显示 {mainFile} 的上次成功结果", {
                mainFile: artifact.mainFile,
              })
            : t(
                "当前主文件为 {mainFile}，上次编译未成功，保留 {shown} 的成功结果",
                {
                  mainFile: mainFile ?? t("未设置"),
                  shown: artifact.mainFile,
                },
              )
          : artifact.mainFile === mainFile
            ? t("来自 {mainFile}", { mainFile: artifact.mainFile })
            : t("当前主文件为 {mainFile}，显示上次成功的 {shown}", {
                mainFile: mainFile ?? t("未设置"),
                shown: artifact.mainFile,
              })
      : loading
        ? t("正在读取 PDF…")
        : artifact?.status === "unavailable"
          ? tm(artifact.message)
          : t("编译成功后将显示 PDF");
  const unsaved = useUnsavedLatex(projectId);
  const exportable =
    artifact?.status === "ready" &&
    !artifact.stale &&
    !unsaved &&
    artifact.mainFile === mainFile;

  return (
    <section
      className="latex-pdf-preview"
      data-testid="latex-pdf-preview"
      data-revision={
        artifact?.status === "ready" ? artifact.revision : undefined
      }
      data-main-file={
        artifact?.status === "ready" ? artifact.mainFile : undefined
      }
      aria-label={t("PDF 预览")}
    >
      <header className="latex-pdf-head">
        <div className="latex-pdf-toolbar" aria-label={t("PDF 控件")}>
          <button
            className="btn"
            type="button"
            aria-label={t("上一页")}
            title={t("上一页")}
            disabled={pageNumber <= 1}
            onClick={() => goTo(pageNumber - 1)}
          >
            <ChevronLeft size={15} aria-hidden="true" />
          </button>
          <span className="latex-pdf-page-count">
            {pageCount ? `${pageNumber} / ${pageCount}` : "– / –"}
          </span>
          <button
            className="btn"
            type="button"
            aria-label={t("下一页")}
            title={t("下一页")}
            disabled={pageNumber >= pageCount}
            onClick={() => goTo(pageNumber + 1)}
          >
            <ChevronRight size={15} aria-hidden="true" />
          </button>
          <span className="latex-pdf-toolbar-spacer" />
          <button
            className="btn"
            type="button"
            aria-label={t("缩小")}
            title={t("缩小")}
            disabled={zoom <= 0.6}
            onClick={() => setZoom((value) => Math.max(0.6, value - 0.1))}
          >
            <ZoomOut size={15} aria-hidden="true" />
          </button>
          <span className="latex-pdf-zoom">{Math.round(zoom * 100)}%</span>
          <button
            className="btn"
            type="button"
            aria-label={t("放大")}
            title={t("放大")}
            disabled={zoom >= 1.6}
            onClick={() => setZoom((value) => Math.min(1.6, value + 0.1))}
          >
            <ZoomIn size={15} aria-hidden="true" />
          </button>
        </div>

        <div className="latex-pdf-head-actions">
          <button
            className="btn"
            type="button"
            disabled={loading || exporting || !exportable}
            title={
              exportable
                ? t("导出当前 PDF")
                : t("请先保存全部源码并重新编译当前主文件")
            }
            onClick={() => {
              if (!exportable) return;
              setExporting(true);
              setExportNotice(undefined);
              void window.wordhub
                .invoke("latex.exportPdf", {
                  projectId,
                  revision: artifact.revision,
                })
                .then((result) => {
                  if (!result.canceled)
                    setExportNotice(
                      t("PDF 已导出：{path}", { path: result.path }),
                    );
                })
                .catch((cause: unknown) => setError(cleanIpcError(cause)))
                .finally(() => setExporting(false));
            }}
            aria-label={t("导出 PDF")}
            data-testid="latex-export-pdf"
          >
            <Download size={15} />
          </button>
          <button
            className="btn"
            type="button"
            aria-label={t("刷新 PDF")}
            title={t("刷新 PDF")}
            disabled={loading}
            onClick={() => void refresh()}
            data-testid="latex-pdf-refresh"
          >
            <RefreshCw size={15} aria-hidden="true" />
          </button>
        </div>
      </header>
      <InstantPreview
        session={session}
        host={pageHostRef}
        index={index}
        path={selectedPath}
      />
      {exportNotice && (
        <p className="latex-pdf-export-notice" role="status">
          {exportNotice}
        </p>
      )}
      <p
        className={`latex-pdf-status${status === "stale" || status === "error" ? " is-alert" : ""}`}
        role={status === "stale" || status === "error" ? "alert" : "status"}
        data-testid="latex-pdf-status"
        hidden={
          status === "ready" &&
          artifact?.status === "ready" &&
          artifact.mainFile === mainFile
        }
        data-status={status}
      >
        {statusText}
      </p>
      <div
        className="latex-pdf-page-host"
        ref={pageHostRef}
        data-testid="sync-pdf-surface"
        onScroll={(event) => {
          const host = event.currentTarget;
          if (!host.clientHeight) return;
          refreshAnchor.current = host.scrollTop / host.scrollHeight;
          const probe = host.scrollTop + Math.min(host.clientHeight / 3, 180);
          let lo = 0,
            hi = host.children.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if ((host.children[mid] as HTMLElement).offsetTop <= probe)
              lo = mid + 1;
            else hi = mid;
          }
          setPageNumber(Math.max(1, lo));
        }}
      >
        {document &&
          availableWidth > 0 &&
          Array.from({ length: pageCount }, (_, i) => (
            <PdfPage
              key={i}
              pdf={document}
              index={index}
              session={session}
              edit={frames.get(document)}
              current={pageNumber === i + 1}
              number={i + 1}
              width={availableWidth}
              zoom={zoom}
              target={sourceTarget?.page === i + 1 ? sourceTarget : undefined}
              onClick={handlePdfClick}
              onError={setError}
            />
          ))}
      </div>
    </section>
  );
}

// Preserve page space during scrolling, releasing distant canvas backing stores.
function PdfPage({
  index,
  session,
  edit,
  current,
  pdf,
  number,
  width,
  zoom,
  target,
  onClick,
  onError,
}: {
  pdf: PDFDocumentProxy;
  index: PageIndex;
  session: PreviewSession;
  edit?: LineEdit;
  current: boolean;
  number: number;
  width: number;
  zoom: number;
  target?: LatexSyncSourceToPdfPayload;
  onClick: (
    event: MouseEvent<HTMLCanvasElement>,
    page: number,
    geometry: { width: number; height: number },
  ) => void;
  onError: (message: string) => void;
}) {
  const isCurrent = useRef(current);
  isCurrent.current = current;
  const holder = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const [size, setSize] = useState({ width: 595, height: 842 });
  const scale = Math.min(width / size.width, 1.35) * zoom;
  useEffect(() => {
    const node = holder.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(Boolean(entry?.isIntersecting)),
      { root: node.parentElement, rootMargin: "450px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    let disposed = false;
    let task: RenderTask | undefined;
    let loading: Promise<Awaited<ReturnType<PDFDocumentProxy["getPage"]>>>;
    try {
      loading = pdf.getPage(number);
    } catch {
      // 文档已销毁时 getPage 同步抛错；新文档就绪后会重新渲染此页。
      return;
    }
    void loading
      .then((page) => {
        const canvas = window.document.createElement("canvas");
        if (disposed || !canvasRef.current) return;
        const geometry = page.getViewport({ scale: 1 });
        setSize({ width: geometry.width, height: geometry.height });
        const viewport = page.getViewport({ scale });
        const ratio = Math.min(2, Math.max(1.5, window.devicePixelRatio));
        canvas.width = Math.ceil(viewport.width * ratio);
        canvas.height = Math.ceil(viewport.height * ratio);
        const context = canvas.getContext("2d");
        if (!context) throw new Error(m("无法初始化 PDF 画布"));
        task = page.render({
          canvas,
          canvasContext: context,
          viewport,
          transform: [ratio, 0, 0, ratio, 0, 0],
        });
        return task.promise.then(() => {
          const output = canvasRef.current;
          const node = holder.current;
          if (disposed || !output || !node) return;
          // Commit only completed frames. PDF.js may spend several frames drawing fonts.
          output.width = canvas.width;
          output.height = canvas.height;
          output.getContext("2d")?.drawImage(canvas, 0, 0);
          if (isCurrent.current) session.clear(edit);
          return page
            .getTextContent()
            .then((content) => {
              if (!disposed)
                index.set(number, {
                  node,
                  scale,
                  rows: pdfRows(content.items, geometry.height),
                });
            })
            .catch(() => {
              /* Scanned pages can still use the excerpt. */
            });
        });
      })
      .catch((cause) => {
        if (!disposed) {
          session.clear(edit);
          onError(cleanIpcError(cause));
        }
      });
    return () => {
      disposed = true;
      index.delete(number);
      task?.cancel();
    };
  }, [visible, number, pdf, scale, onError, index, session, edit]);
  return (
    <div
      ref={holder}
      className="latex-pdf-page"
      data-height={size.height}
      style={{ width: size.width * scale, height: size.height * scale }}
    >
      {visible && (
        <canvas
          ref={canvasRef}
          className="latex-pdf-canvas"
          data-testid="latex-pdf-canvas"
          aria-label={t("第 {number} 页", { number })}
          onClick={(event) => onClick(event, number, size)}
        />
      )}
      {target && (
        <span
          className="latex-pdf-sync-target"
          aria-hidden="true"
          style={{ left: target.x * scale, top: target.y * scale }}
        />
      )}
    </div>
  );
}
