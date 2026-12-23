import { randomBytes } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readFile,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import {
  CHAT_ATTACHMENT_IMAGE_MIMES,
  CHAT_ATTACHMENT_LIMITS,
  type ChatAttachment,
  type ChatAttachmentKind,
  attachmentExtension,
  attachmentIdFromPath,
  attachmentMimeFromName,
  detectAttachmentImageMime,
  isDocxAttachment,
  isKnownUnsupportedImage,
  isPdfAttachment,
  isSafeAttachmentPath,
  isSupportedImageExtension,
  isTextAttachment,
  normalizeAttachmentMime,
} from "@wordhub/contracts";

const SUPPORTED_IMAGE = new Set<string>(CHAT_ATTACHMENT_IMAGE_MIMES);

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu;

const stripControlChars = (value: string): string =>
  Array.from(value, (ch) => (ch.codePointAt(0)! < 0x20 ? "" : ch)).join("");

export function sanitizeAttachmentStoredName(rawName: string): {
  displayName: string;
  storedName: string;
} {
  const baseName = stripControlChars(rawName.split(/[\\/]/u).at(-1) ?? "");
  const trimmed = baseName.trim();
  const displayName =
    Array.from(trimmed).slice(0, 160).join("").trim() || "附件";
  let safe = displayName
    .replace(/[<>:"/\\|?*]/gu, "_")
    .replace(/\s+/gu, " ")
    .replace(/^[.\s]+|[.\s]+$/gu, "");
  if (!safe) safe = "file";
  const extension = attachmentExtension(safe);
  let stem = extension ? safe.slice(0, -(extension.length + 1)) : safe;
  stem = Array.from(stem)
    .slice(0, 80)
    .join("")
    .replace(/[.\s]+$/gu, "");
  if (!stem) stem = "file";
  const ext = extension
    ? Array.from(extension)
        .slice(0, 16)
        .join("")
        .replace(/[^a-z0-9]/gu, "")
    : "";
  let storedName = ext ? `${stem}.${ext}` : stem;
  if (WINDOWS_RESERVED.test(storedName)) {
    stem = `_${stem}`;
    storedName = ext ? `${stem}.${ext}` : stem;
  }
  return { displayName, storedName };
}

function isValidBase64(compact: string): boolean {
  if (compact.length === 0) return true;
  if (compact.length % 4 !== 0) return false;
  const padding = compact.endsWith("==") ? 2 : compact.endsWith("=") ? 1 : 0;
  const bodyLength = compact.length - padding;
  if (bodyLength === 0) return false;
  for (let index = 0; index < bodyLength; index += 1) {
    const code = compact.charCodeAt(index);
    const valid =
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 43 ||
      code === 47;
    if (!valid) return false;
  }
  return true;
}

function decodeBase64(raw: unknown): Buffer {
  if (typeof raw !== "string") throw new Error("附件内容格式无效");
  const compact = raw.replace(/\s+/gu, "");
  if (!isValidBase64(compact)) throw new Error("附件内容不是有效的 Base64");
  const approximateBytes = Math.floor((compact.length * 3) / 4);
  if (approximateBytes > CHAT_ATTACHMENT_LIMITS.maxFileBytes + 3)
    throw new Error(
      `单个文件不能超过 ${Math.round(CHAT_ATTACHMENT_LIMITS.maxFileBytes / (1024 * 1024))} MB`,
    );
  return Buffer.from(compact, "base64");
}

function isSupportedImageMime(mime: string): boolean {
  return SUPPORTED_IMAGE.has(mime);
}

export type SaveAttachmentInput = {
  name: string;
  mime?: string;
  dataBase64: string;
};

export async function saveAttachmentFile(
  projectRoot: string,
  input: SaveAttachmentInput,
): Promise<ChatAttachment> {
  const root = path.resolve(projectRoot);
  const { displayName, storedName } = sanitizeAttachmentStoredName(
    String(input.name ?? ""),
  );
  const buffer = decodeBase64(input.dataBase64);
  const detectedImage = detectAttachmentImageMime(buffer);
  const suppliedMime = normalizeAttachmentMime(input.mime);

  let kind: ChatAttachmentKind;
  let mime: string;
  if (detectedImage) {
    if (buffer.length === 0)
      throw new Error(`无法识别的图片文件：${displayName}`);
    if (buffer.length > CHAT_ATTACHMENT_LIMITS.maxImageBytes)
      throw new Error(
        `图片 ${displayName} 超过 ${Math.round(CHAT_ATTACHMENT_LIMITS.maxImageBytes / (1024 * 1024))} MB 上限`,
      );
    kind = "image";
    mime = detectedImage;
  } else {
    if (isKnownUnsupportedImage(displayName, suppliedMime))
      throw new Error(
        `暂不支持该图片格式：${displayName}（支持 PNG、JPEG、WebP、GIF）`,
      );
    if (
      isSupportedImageExtension(displayName) ||
      isSupportedImageMime(suppliedMime)
    )
      throw new Error(
        `无法识别的图片文件：${displayName}（文件内容与图片格式不符或已损坏）`,
      );
    if (buffer.length > CHAT_ATTACHMENT_LIMITS.maxFileBytes)
      throw new Error(
        `文件 ${displayName} 超过 ${Math.round(CHAT_ATTACHMENT_LIMITS.maxFileBytes / (1024 * 1024))} MB 上限`,
      );
    kind = "file";
    mime =
      suppliedMime ||
      attachmentMimeFromName(displayName) ||
      "application/octet-stream";
  }

  const id = `att_${Date.now().toString(36)}_${randomBytes(6).toString("hex")}`;
  const directory = path.join(root, ".wordhub", "attachments", id);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, storedName), buffer);
  return {
    id,
    kind,
    name: displayName,
    mime,
    size: buffer.length,
    path: `.wordhub/attachments/${id}/${storedName}`,
  };
}

export type ResolvedAttachmentFile = {
  absolutePath: string;
  id: string;
  storedName: string;
};

async function assertNotSymlink(target: string, missingMessage: string) {
  let stats: Awaited<ReturnType<typeof lstat>>;
  try {
    stats = await lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new Error(missingMessage);
    throw error;
  }
  if (stats.isSymbolicLink()) throw new Error("附件路径不能是符号链接");
  return stats;
}

export async function resolveAttachmentFile(
  projectRoot: string,
  relativePath: string,
): Promise<ResolvedAttachmentFile> {
  if (!isSafeAttachmentPath(relativePath)) throw new Error("无效的附件路径");
  const root = path.resolve(projectRoot);
  const attachmentsRoot = path.join(root, ".wordhub", "attachments");
  const parts = relativePath.split("/");
  const target = path.resolve(root, ...parts);
  const relative = path.relative(attachmentsRoot, target);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
    throw new Error("无效的附件路径");
  const id = attachmentIdFromPath(relativePath)!;
  const storedName = parts[3]!;
  await assertNotSymlink(attachmentsRoot, "附件不存在");
  const idDirectory = path.join(attachmentsRoot, id);
  await assertNotSymlink(idDirectory, "附件不存在");
  const stats = await assertNotSymlink(target, "附件不存在");
  if (!stats.isFile()) throw new Error("附件不存在");
  return { absolutePath: target, id, storedName };
}

export type AttachmentPreview = {
  preview: "image" | "pdf" | "text" | "unsupported";
  kind: ChatAttachmentKind;
  mime: string;
  dataUrl?: string;
  text?: string;
  truncated?: boolean;
  note?: string;
};

export async function inspectAttachmentPreview(
  projectRoot: string,
  relativePath: string,
): Promise<AttachmentPreview> {
  const resolved = await resolveAttachmentFile(projectRoot, relativePath);
  const stats = await lstat(resolved.absolutePath);
  if (stats.size > CHAT_ATTACHMENT_LIMITS.maxFileBytes) {
    return {
      preview: "unsupported",
      kind: "file",
      mime: "application/octet-stream",
      note: "文件超过预览大小上限，暂不支持内嵌预览。",
    };
  }
  const bytes = await readFile(resolved.absolutePath);
  const detected = detectAttachmentImageMime(bytes);
  if (detected) {
    const kind: ChatAttachmentKind = "image";
    if (bytes.length > CHAT_ATTACHMENT_LIMITS.maxImageBytes) {
      return {
        preview: "unsupported",
        kind,
        mime: detected,
        note: "图片超过预览大小上限，暂不支持内嵌预览。",
      };
    }
    return {
      preview: "image",
      kind,
      mime: detected,
      dataUrl: `data:${detected};base64,${bytes.toString("base64")}`,
    };
  }
  const mime =
    attachmentMimeFromName(resolved.storedName) || "application/octet-stream";
  if (isPdfAttachment(resolved.storedName, mime)) {
    if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") {
      return {
        preview: "unsupported",
        kind: "file",
        mime: "application/pdf",
        note: "这张 PDF 文件头无效或已损坏，无法预览。",
      };
    }
    if (bytes.length > CHAT_ATTACHMENT_LIMITS.previewPdfBytes) {
      return {
        preview: "unsupported",
        kind: "file",
        mime: "application/pdf",
        note: `PDF 超过 ${Math.round(CHAT_ATTACHMENT_LIMITS.previewPdfBytes / (1024 * 1024))} MB，暂不支持内嵌预览。`,
      };
    }
    return {
      preview: "pdf",
      kind: "file",
      mime: "application/pdf",
      dataUrl: `data:application/pdf;base64,${bytes.toString("base64")}`,
    };
  }
  if (isDocxAttachment(resolved.storedName, mime)) {
    return {
      preview: "unsupported",
      kind: "file",
      mime,
      note: "正在读取 DOCX 正文…",
    };
  }
  if (isTextAttachment(resolved.storedName, mime)) {
    const text = bytes.toString("utf8");
    const truncated = text.length > CHAT_ATTACHMENT_LIMITS.previewTextChars;
    return {
      preview: "text",
      kind: "file",
      mime: mime.startsWith("text/") ? mime : "text/plain",
      text: truncated
        ? text.slice(0, CHAT_ATTACHMENT_LIMITS.previewTextChars)
        : text,
      truncated,
    };
  }
  return {
    preview: "unsupported",
    kind: "file",
    mime,
    note: "此文件格式暂不支持内嵌预览；文件已保存，可被 Agent 作为附件读取。",
  };
}

export async function removeAttachmentFile(
  projectRoot: string,
  relativePath: string,
): Promise<boolean> {
  let resolved: ResolvedAttachmentFile;
  try {
    resolved = await resolveAttachmentFile(projectRoot, relativePath);
  } catch (error) {
    if (error instanceof Error && error.message === "附件不存在") return false;
    throw error;
  }
  try {
    await unlink(resolved.absolutePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  await rmdir(path.dirname(resolved.absolutePath)).catch(() => undefined);
  return true;
}

async function readHead(absolutePath: string, length = 16): Promise<Buffer> {
  const handle = await open(absolutePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** 校验并规范化 run.start 携带的附件；只接受项目附件目录内真实存在的普通文件。 */
export async function normalizeRunAttachments(
  projectRoot: string | undefined,
  raw: unknown,
): Promise<ChatAttachment[]> {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error("附件信息格式无效");
  if (raw.length === 0) return [];
  if (raw.length > CHAT_ATTACHMENT_LIMITS.maxCount)
    throw new Error(
      `每条消息最多添加 ${CHAT_ATTACHMENT_LIMITS.maxCount} 个附件`,
    );
  if (!projectRoot) throw new Error("请先链接项目文件夹后再发送附件");
  const result: ChatAttachment[] = [];
  const seen = new Set<string>();
  let totalBytes = 0;
  for (const entry of raw) {
    if (!entry || typeof entry !== "object")
      throw new Error("附件信息格式无效");
    const value = entry as Record<string, unknown>;
    const relativePath = typeof value.path === "string" ? value.path : "";
    if (!isSafeAttachmentPath(relativePath)) throw new Error("附件路径无效");
    const id = attachmentIdFromPath(relativePath);
    if (!id || id !== value.id) throw new Error("附件信息无效");
    if (seen.has(relativePath)) continue;
    let resolved: ResolvedAttachmentFile;
    try {
      resolved = await resolveAttachmentFile(projectRoot, relativePath);
    } catch {
      throw new Error("附件不存在或已被移除，请重新添加");
    }
    const stats = await lstat(resolved.absolutePath);
    const head = await readHead(resolved.absolutePath);
    const detectedImage = detectAttachmentImageMime(head);
    const claimedKind =
      value.kind === "image" ? "image" : value.kind === "file" ? "file" : null;
    if (!claimedKind) throw new Error("附件信息无效");
    if (claimedKind === "image" && !detectedImage)
      throw new Error("附件信息无效：图片内容无法识别");
    const kind: ChatAttachmentKind = detectedImage ? "image" : "file";
    const maxBytes =
      kind === "image"
        ? CHAT_ATTACHMENT_LIMITS.maxImageBytes
        : CHAT_ATTACHMENT_LIMITS.maxFileBytes;
    if (stats.size > maxBytes) throw new Error("附件超过大小上限");
    const storedName = resolved.storedName;
    const rawName =
      typeof value.name === "string"
        ? (value.name.split(/[\\/]/u).at(-1) ?? "")
        : "";
    const name = stripControlChars(rawName).trim().slice(0, 160) || storedName;
    const mime =
      detectedImage ??
      (normalizeAttachmentMime(value.mime) ||
        attachmentMimeFromName(name) ||
        "application/octet-stream");
    totalBytes += stats.size;
    if (totalBytes > CHAT_ATTACHMENT_LIMITS.maxTotalBytes)
      throw new Error(
        `附件总大小不能超过 ${Math.round(CHAT_ATTACHMENT_LIMITS.maxTotalBytes / (1024 * 1024))} MB`,
      );
    seen.add(relativePath);
    result.push({
      id,
      kind,
      name,
      mime,
      size: stats.size,
      path: relativePath,
    });
  }
  return result;
}
