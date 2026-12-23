export const CHAT_ATTACHMENT_LIMITS = {
  maxCount: 8,
  maxImageBytes: 10 * 1024 * 1024,
  maxFileBytes: 20 * 1024 * 1024,
  maxTotalBytes: 40 * 1024 * 1024,
  previewTextChars: 200_000,
  previewPdfBytes: 15 * 1024 * 1024,
  inlineImageMaxBytes: 5 * 1024 * 1024,
  inlineTextMaxChars: 12_000,
  inlineTextTotalMaxChars: 24_000,
} as const;

export const CHAT_ATTACHMENT_IMAGE_MIMES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
] as const;

export type ChatAttachmentImageMime =
  (typeof CHAT_ATTACHMENT_IMAGE_MIMES)[number];

export type ChatAttachmentKind = "image" | "file";

export type ChatAttachment = {
  id: string;
  kind: ChatAttachmentKind;
  /** 用户看到的原始文件名（仅作展示，不参与磁盘路径）。 */
  name: string;
  mime: string;
  size: number;
  /** 项目内相对路径：.wordhub/attachments/<id>/<storedName>，统一使用正斜杠。 */
  path: string;
};

const ATTACHMENT_PATH_PATTERN =
  /^\.wordhub\/attachments\/(att_[a-z0-9]+_[a-z0-9]+)\/([^/\\\u0000-\u001f<>:"|?*]+)$/u;

export function attachmentIdFromPath(value: string): string | undefined {
  return ATTACHMENT_PATH_PATTERN.exec(value)?.[1];
}

export function isSafeAttachmentPath(value: string): boolean {
  const match = ATTACHMENT_PATH_PATTERN.exec(value);
  if (!match) return false;
  const name = match[2]!;
  return (
    name !== "." &&
    name !== ".." &&
    !name.startsWith(".") &&
    name.trim() === name &&
    !name.endsWith(".")
  );
}

export function normalizeAttachmentMime(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const mime = raw.split(";")[0]!.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/u.test(
    mime,
  )
    ? mime
    : "";
}

const IMAGE_MIME_BY_EXTENSION: Record<string, ChatAttachmentImageMime> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

const MIME_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  tex: "text/x-tex",
  latex: "text/x-tex",
  bib: "text/x-bibtex",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  yaml: "application/yaml",
  yml: "application/yaml",
  xml: "application/xml",
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  cjs: "text/javascript",
  jsx: "text/javascript",
  ts: "text/typescript",
  tsx: "text/typescript",
  py: "text/x-python",
  ipynb: "application/json",
  c: "text/x-c",
  cc: "text/x-c",
  cpp: "text/x-c",
  h: "text/x-c",
  hpp: "text/x-c",
  java: "text/x-java",
  rs: "text/x-rust",
  go: "text/x-go",
  sh: "text/x-sh",
  bash: "text/x-sh",
  sql: "application/sql",
  r: "text/x-r",
  m: "text/x-matlab",
  ini: "text/plain",
  toml: "application/toml",
  cfg: "text/plain",
  conf: "text/plain",
  log: "text/plain",
  rst: "text/x-rst",
};

export function attachmentExtension(name: string): string {
  const match = /\.([^./\\]+)$/u.exec(name.trim().toLowerCase());
  return match?.[1] ?? "";
}

export function attachmentMimeFromName(name: string): string {
  return MIME_BY_EXTENSION[attachmentExtension(name)] ?? "";
}

export function isSupportedImageExtension(name: string): boolean {
  return attachmentExtension(name) in IMAGE_MIME_BY_EXTENSION;
}

const UNSUPPORTED_IMAGE_EXTENSIONS = new Set([
  "bmp",
  "tif",
  "tiff",
  "avif",
  "heic",
  "heif",
  "ico",
  "psd",
]);

export function isKnownUnsupportedImage(name: string, mime?: string): boolean {
  const ext = attachmentExtension(name);
  if (UNSUPPORTED_IMAGE_EXTENSIONS.has(ext)) return true;
  const normalized = normalizeAttachmentMime(mime);
  return (
    normalized.startsWith("image/") &&
    normalized !== "image/svg+xml" &&
    !(CHAT_ATTACHMENT_IMAGE_MIMES as readonly string[]).includes(normalized)
  );
}

export function detectAttachmentImageMime(
  bytes: Uint8Array,
): ChatAttachmentImageMime | undefined {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  )
    return "image/png";
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  )
    return "image/jpeg";
  if (bytes.length >= 6) {
    const header = String.fromCharCode(...bytes.subarray(0, 6));
    if (header === "GIF87a" || header === "GIF89a") return "image/gif";
  }
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP"
  )
    return "image/webp";
  return undefined;
}

export function isTextAttachment(name: string, mime?: string): boolean {
  const ext = attachmentExtension(name);
  if (ext && ext in MIME_BY_EXTENSION && ext !== "docx" && ext !== "pdf") {
    const resolved = MIME_BY_EXTENSION[ext]!;
    if (resolved.startsWith("image/") && ext !== "svg") return false;
    return true;
  }
  const normalized = normalizeAttachmentMime(mime);
  return (
    normalized.startsWith("text/") ||
    normalized === "application/json" ||
    normalized === "application/xml" ||
    normalized === "application/yaml" ||
    normalized === "application/toml" ||
    normalized === "application/sql" ||
    normalized === "application/javascript"
  );
}

export function isPdfAttachment(name: string, mime?: string): boolean {
  return (
    attachmentExtension(name) === "pdf" ||
    normalizeAttachmentMime(mime) === "application/pdf"
  );
}

export function isDocxAttachment(name: string, mime?: string): boolean {
  return (
    attachmentExtension(name) === "docx" ||
    normalizeAttachmentMime(mime) ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  );
}

/** 过滤不可信的事件/渲染端载荷，只保留格式合法且位于附件目录内的元数据。 */
export function sanitizeChatAttachments(raw: unknown): ChatAttachment[] {
  if (!Array.isArray(raw)) return [];
  const result: ChatAttachment[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const value = item as Record<string, unknown>;
    const relativePath = typeof value.path === "string" ? value.path : "";
    if (!isSafeAttachmentPath(relativePath)) continue;
    const id = attachmentIdFromPath(relativePath);
    if (!id || id !== value.id) continue;
    const kind =
      value.kind === "image" ? "image" : value.kind === "file" ? "file" : null;
    if (!kind) continue;
    const name =
      typeof value.name === "string"
        ? value.name.replace(/[\u0000-\u001f]/gu, "").trim().slice(0, 200)
        : "";
    if (!name) continue;
    const mime =
      normalizeAttachmentMime(value.mime) || "application/octet-stream";
    const size = typeof value.size === "number" ? value.size : Number.NaN;
    const maxBytes =
      kind === "image"
        ? CHAT_ATTACHMENT_LIMITS.maxImageBytes
        : CHAT_ATTACHMENT_LIMITS.maxFileBytes;
    if (!Number.isInteger(size) || size < 0 || size > maxBytes) continue;
    if (seen.has(relativePath)) continue;
    seen.add(relativePath);
    result.push({ id, kind, name, mime, size, path: relativePath });
    if (result.length >= CHAT_ATTACHMENT_LIMITS.maxCount) break;
  }
  return result;
}
