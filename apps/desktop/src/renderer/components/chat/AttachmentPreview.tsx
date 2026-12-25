import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  FileText,
  Image as ImageIcon,
  Loader2,
  ZoomIn,
  ZoomOut,
  X,
} from "lucide-react";
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist/build/pdf.mjs";
import type {
  PDFDocumentProxy,
  RenderTask,
} from "pdfjs-dist/types/src/display/api";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  dataUrlToBytes,
  formatAttachmentSize,
  loadAttachmentPreview,
  type AttachmentPreviewData,
} from "../../lib/attachments";
import { cleanIpcError } from "../../lib/errors";
import type { RenderableAttachment } from "../../state/types";
import { m, t, tm } from "../../../i18n";

GlobalWorkerOptions.workerSrc = workerUrl;

function PdfPage({ pdf, number }: { pdf: PDFDocumentProxy; number: number }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const [size, setSize] = useState<{ width: number; height: number }>();

  useEffect(() => {
    const node = wrapRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(Boolean(entry?.isIntersecting)),
      {
        root: node.closest(".attachment-modal-body"),
        rootMargin: "480px 0px",
      },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let disposed = false;
    let task: RenderTask | undefined;
    void (async () => {
      try {
        const page = await pdf.getPage(number);
        if (disposed) return;
        const geometry = page.getViewport({ scale: 1 });
        const host = wrapRef.current;
        const available = Math.min(
          900,
          Math.max(320, (host?.clientWidth || 760) - 2),
        );
        const scale = Math.max(0.35, Math.min(1.5, available / geometry.width));
        const viewport = page.getViewport({ scale });
        const ratio = Math.min(2, Math.max(1.25, window.devicePixelRatio || 1));
        const canvas = document.createElement("canvas");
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
        await task.promise;
        if (disposed) return;
        const output = canvasRef.current;
        if (!output) return;
        output.width = canvas.width;
        output.height = canvas.height;
        output.style.width = `${Math.floor(viewport.width)}px`;
        output.style.height = `${Math.floor(viewport.height)}px`;
        output.getContext("2d")?.drawImage(canvas, 0, 0);
        setSize({
          width: Math.floor(viewport.width),
          height: Math.floor(viewport.height),
        });
      } catch {
        // 页面取消渲染或文档已销毁时保留占位；关闭预览时统一释放。
      }
    })();
    return () => {
      disposed = true;
      task?.cancel();
    };
  }, [visible, pdf, number]);

  return (
    <div
      ref={wrapRef}
      className="attachment-pdf-page"
      style={size ? { width: size.width, minHeight: size.height } : undefined}
      data-page={number}
    >
      <canvas
        ref={canvasRef}
        aria-label={t("PDF 第 {number} 页", { number })}
      />
    </div>
  );
}

function PdfAttachmentPreview({ dataUrl }: { dataUrl: string }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [pageCount, setPageCount] = useState(0);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let disposed = false;
    let loaded: PDFDocumentProxy | undefined;
    let loadingTask: ReturnType<typeof getDocument> | undefined;
    try {
      loadingTask = getDocument({ data: dataUrlToBytes(dataUrl) });
    } catch (cause) {
      setError(cleanIpcError(cause));
      return;
    }
    void loadingTask.promise
      .then((document) => {
        loaded = document;
        if (disposed) {
          void document.destroy();
          return;
        }
        setPdf(document);
        setPageCount(document.numPages);
      })
      .catch((cause: unknown) => {
        if (!disposed) setError(cleanIpcError(cause));
      });
    return () => {
      disposed = true;
      if (loaded) void loaded.destroy();
      else void loadingTask?.destroy();
    };
  }, [dataUrl]);

  if (error)
    return (
      <div className="attachment-preview-note error" role="alert">
        <AlertTriangle size={20} strokeWidth={1.6} />
        <p>{t("PDF 预览失败：{error}", { error: tm(error) })}</p>
      </div>
    );
  if (!pdf)
    return (
      <div className="attachment-preview-loading" role="status">
        <Loader2 size={18} className="spin" />
        <span>{t("正在渲染 PDF…")}</span>
      </div>
    );
  return (
    <div className="attachment-pdf-pages" data-testid="attachment-preview-pdf">
      {Array.from({ length: pageCount }, (_, index) => (
        <PdfPage key={index} pdf={pdf} number={index + 1} />
      ))}
    </div>
  );
}

export function AttachmentPreviewModal({
  projectId,
  attachments,
  index,
  onIndexChange,
  onClose,
}: {
  projectId: string;
  attachments: RenderableAttachment[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
}) {
  const attachment = attachments[index];
  const closeRef = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState<AttachmentPreviewData>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!attachment) return;
    let cancelled = false;
    setPreview(undefined);
    setError(undefined);
    setLoading(true);
    setZoomed(false);
    loadAttachmentPreview(projectId, attachment.path)
      .then((data) => {
        if (!cancelled) setPreview(data);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cleanIpcError(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, attachment?.path]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.key === "ArrowLeft" && attachments.length > 1) {
        event.preventDefault();
        onIndexChange((index - 1 + attachments.length) % attachments.length);
      } else if (event.key === "ArrowRight" && attachments.length > 1) {
        event.preventDefault();
        onIndexChange((index + 1) % attachments.length);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [attachments.length, index, onClose, onIndexChange]);

  if (!attachment) return null;

  const imageUrl =
    preview?.preview === "image"
      ? preview.dataUrl
      : attachment.kind === "image"
        ? attachment.dataUrl
        : undefined;
  const isImage =
    preview?.preview === "image" || (loading && Boolean(imageUrl));

  return createPortal(
    // biome-ignore lint/a11y/noStaticElementInteractions: 点击遮罩空白处关闭预览
    <div
      className="attachment-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="attachment-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("附件预览：{name}", { name: attachment.name })}
        data-testid="attachment-preview-modal"
      >
        <header className="attachment-modal-head">
          <div className="attachment-modal-title">
            {attachment.kind === "image" ? (
              <ImageIcon size={16} strokeWidth={1.6} aria-hidden="true" />
            ) : (
              <FileText size={16} strokeWidth={1.6} aria-hidden="true" />
            )}
            <div>
              <strong title={attachment.name}>{attachment.name}</strong>
              <span>
                {formatAttachmentSize(attachment.size)} · {attachment.mime}
              </span>
            </div>
          </div>
          <div className="attachment-modal-actions">
            {isImage && (
              <button
                className="icon-btn sm"
                onClick={() => setZoomed((value) => !value)}
                aria-label={zoomed ? t("适应窗口") : t("原始大小")}
                title={zoomed ? t("适应窗口") : t("原始大小")}
                data-testid="attachment-preview-zoom"
              >
                {zoomed ? (
                  <ZoomOut size={15} strokeWidth={1.6} />
                ) : (
                  <ZoomIn size={15} strokeWidth={1.6} />
                )}
              </button>
            )}
            {attachments.length > 1 && (
              <>
                <button
                  className="icon-btn sm"
                  aria-label={t("上一个附件")}
                  title={t("上一个附件")}
                  onClick={() =>
                    onIndexChange(
                      (index - 1 + attachments.length) % attachments.length,
                    )
                  }
                >
                  <ChevronLeft size={16} strokeWidth={1.6} />
                </button>
                <span className="attachment-modal-count">
                  {index + 1} / {attachments.length}
                </span>
                <button
                  className="icon-btn sm"
                  aria-label={t("下一个附件")}
                  title={t("下一个附件")}
                  onClick={() =>
                    onIndexChange((index + 1) % attachments.length)
                  }
                >
                  <ChevronRight size={16} strokeWidth={1.6} />
                </button>
              </>
            )}
            <button
              ref={closeRef}
              className="icon-btn sm"
              aria-label={t("关闭预览")}
              title={t("关闭预览 (Esc)")}
              data-testid="attachment-preview-close"
              onClick={onClose}
            >
              <X size={16} strokeWidth={1.6} />
            </button>
          </div>
        </header>
        <div className="attachment-modal-body">
          {error ? (
            <div className="attachment-preview-note error" role="alert">
              <AlertTriangle size={20} strokeWidth={1.6} />
              <p>{tm(error)}</p>
            </div>
          ) : preview?.preview === "image" && preview.dataUrl ? (
            <div
              className={`attachment-image-stage${zoomed ? " is-zoomed" : ""}`}
            >
              <button
                type="button"
                className="attachment-image-button"
                aria-label={zoomed ? t("适应窗口") : t("原始大小")}
                title={zoomed ? t("适应窗口") : t("原始大小")}
                onClick={() => setZoomed((value) => !value)}
              >
                <img
                  src={preview.dataUrl}
                  alt={attachment.name}
                  data-testid="attachment-preview-image"
                />
              </button>
            </div>
          ) : preview?.preview === "pdf" && preview.dataUrl ? (
            <PdfAttachmentPreview dataUrl={preview.dataUrl} />
          ) : preview?.preview === "text" ? (
            <div className="attachment-text-stage">
              {preview.truncated && (
                <p className="attachment-preview-caption">
                  {t("内容较长，仅显示前 {n} 个字符", {
                    n: preview.text?.length ?? 0,
                  })}
                </p>
              )}
              <pre data-testid="attachment-preview-text">
                {preview.text || t("（未提取到文字）")}
              </pre>
            </div>
          ) : preview?.preview === "unsupported" ? (
            <div className="attachment-preview-note">
              <FileText size={24} strokeWidth={1.4} />
              <p>
                {(preview.note && tm(preview.note)) ??
                  t("此文件暂不支持内嵌预览。")}
              </p>
            </div>
          ) : loading && imageUrl ? (
            <div
              className={`attachment-image-stage${zoomed ? " is-zoomed" : ""}`}
            >
              <button
                type="button"
                className="attachment-image-button"
                aria-label={zoomed ? t("适应窗口") : t("原始大小")}
                title={zoomed ? t("适应窗口") : t("原始大小")}
                onClick={() => setZoomed((value) => !value)}
              >
                <img
                  src={imageUrl}
                  alt={attachment.name}
                  data-testid="attachment-preview-image"
                />
              </button>
            </div>
          ) : loading ? (
            <div
              className="attachment-preview-loading"
              role="status"
              data-testid="attachment-preview-loading"
            >
              <Loader2 size={18} className="spin" />
              <span>{t("正在加载预览…")}</span>
            </div>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}
