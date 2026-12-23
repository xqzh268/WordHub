import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import type { ImageContent } from "@earendil-works/pi-ai";
import {
  CHAT_ATTACHMENT_IMAGE_MIMES,
  CHAT_ATTACHMENT_LIMITS,
  type ChatAttachment,
  attachmentIdFromPath,
  detectAttachmentImageMime,
  isDocxAttachment,
  isPdfAttachment,
  isSafeAttachmentPath,
  isTextAttachment,
  sanitizeChatAttachments,
} from "@wordhub/contracts";
import { estimateTokens, sliceHead } from "./context/builder.js";
import { parseReferenceFile } from "./references/parse/index.js";

const MAX_TOTAL_INLINE_IMAGE_BYTES = 12 * 1024 * 1024;

const formatAttachmentSize = (bytes: number): string =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** 生成事件载荷里的附件字段；没有合法附件时不写入该字段，保持历史事件兼容。 */
export function attachmentEventPayload(
  raw: readonly ChatAttachment[] | undefined,
): { attachments?: ChatAttachment[] } {
  const attachments = sanitizeChatAttachments(raw);
  return attachments.length ? { attachments } : {};
}

export type RuntimeAttachmentFile = {
  absolutePath: string;
  id: string;
  storedName: string;
};

async function assertNotSymlink(target: string) {
  let stats: Awaited<ReturnType<typeof lstat>>;
  try {
    stats = await lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new Error("附件不存在或已被移除");
    throw error;
  }
  if (stats.isSymbolicLink()) throw new Error("附件路径不能是符号链接");
  return stats;
}

/** 解析并校验项目 .wordhub/attachments 内的附件路径，阻止目录穿越与符号链接。 */
export async function resolveRuntimeAttachment(
  projectRoot: string,
  relativePath: string,
): Promise<RuntimeAttachmentFile> {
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
  await assertNotSymlink(attachmentsRoot);
  const idDirectory = path.join(attachmentsRoot, id);
  await assertNotSymlink(idDirectory);
  const stats = await assertNotSymlink(target);
  if (!stats.isFile()) throw new Error("附件不存在");
  return { absolutePath: target, id, storedName };
}

async function readAttachmentBytes(
  projectRoot: string,
  attachment: ChatAttachment,
): Promise<{ bytes: Buffer; storedName: string }> {
  const resolved = await resolveRuntimeAttachment(projectRoot, attachment.path);
  const stats = await lstat(resolved.absolutePath);
  if (stats.size > CHAT_ATTACHMENT_LIMITS.maxFileBytes)
    throw new Error("附件超过大小上限");
  return {
    bytes: await readFile(resolved.absolutePath),
    storedName: resolved.storedName,
  };
}

function parseNameFor(
  name: string,
  storedName: string,
  extension: "pdf" | "docx",
): string {
  const candidate = /\.[^./\\]+$/u.test(name) ? name : storedName;
  return /\.[^./\\]+$/u.test(candidate)
    ? candidate
    : `${candidate}.${extension}`;
}

function parsedFullText(
  parsed: Awaited<ReturnType<typeof parseReferenceFile>>,
): string {
  return parsed.chapters
    .map((chapter) =>
      chapter.title && chapter.title !== parsed.title
        ? `${chapter.title}\n${chapter.text}`
        : chapter.text,
    )
    .join("\n\n")
    .trim();
}

export async function extractAttachmentText(
  projectRoot: string,
  relativePath: string,
): Promise<{ text: string; truncated?: boolean }> {
  const resolved = await resolveRuntimeAttachment(projectRoot, relativePath);
  const stats = await lstat(resolved.absolutePath);
  if (stats.size > CHAT_ATTACHMENT_LIMITS.maxFileBytes)
    throw new Error("文件超过解析大小上限");
  const bytes = await readFile(resolved.absolutePath);
  const parsed = await parseReferenceFile(bytes, resolved.storedName);
  const full = parsedFullText(parsed);
  const truncated = full.length > CHAT_ATTACHMENT_LIMITS.previewTextChars;
  return {
    text: truncated
      ? full.slice(0, CHAT_ATTACHMENT_LIMITS.previewTextChars)
      : full,
    ...(truncated ? { truncated: true } : {}),
  };
}

export type UserAttachmentInjection = {
  block: string;
  images: ImageContent[];
  names: string[];
  textChars: number;
  truncated?: boolean;
};

/** 截断后每个附件至少展示的字数；再少就不足以作答，应提示用户拆分。 */
const MIN_TRUNCATED_CHARS = 1000;

type AttachmentTextEntry = {
  meta: string;
  name: string;
  label: "正文" | "内容";
  emptyText: string;
  full: string;
};

/** 公平分配字数：短文件全留，余量平均给长文件，单个不超过内联上限。 */
function allocateChars(lengths: readonly number[], total: number): number[] {
  const allocated = lengths.map(() => 0);
  let remaining = Math.max(0, total);
  const shortestFirst = lengths
    .map((length, index) => ({ length, index }))
    .sort((a, b) => a.length - b.length);
  shortestFirst.forEach(({ length, index }, position) => {
    const share = Math.floor(remaining / (shortestFirst.length - position));
    const chars = Math.min(
      length,
      share,
      CHAT_ATTACHMENT_LIMITS.inlineTextMaxChars,
    );
    allocated[index] = chars;
    remaining -= chars;
  });
  return allocated;
}

const truncationMark = (full: number, shown: number): string =>
  `（已截断，全文 ${full} 字，仅展示前 ${shown} 字）`;

function composeAttachmentBlock(
  entries: readonly (string | AttachmentTextEntry)[],
  maxBlockTokens: number | undefined,
): { block: string; truncated: boolean } {
  const files = entries.filter((entry) => typeof entry !== "string");
  const lengths = files.map((file) => file.full.length);
  const render = (allocated: readonly number[]) => {
    let fileIndex = 0;
    let truncated = false;
    const lines = entries.map((entry) => {
      if (typeof entry === "string") return entry;
      const text = sliceHead(entry.full, allocated[fileIndex++] ?? 0);
      const cut = text.length < entry.full.length;
      if (cut) truncated = true;
      return `- 文件：${entry.meta}\n--- ${entry.name} ${entry.label}开始${cut ? truncationMark(entry.full.length, text.length) : ""} ---\n${entry.full ? text : entry.emptyText}\n--- ${entry.name} ${entry.label}结束 ---`;
    });
    const block = [
      "【本条消息的用户附件】",
      "以下内容由用户随本次消息附加，正文/图片已直接提供，请结合它们回答。不要尝试用 workspace.read 读取 .wordhub/attachments（工作区工具不开放该目录）。",
      ...lines,
    ].join("\n");
    return { block, truncated };
  };

  const totalLimit = CHAT_ATTACHMENT_LIMITS.inlineTextTotalMaxChars;
  const natural = render(allocateChars(lengths, totalLimit));
  if (
    maxBlockTokens === undefined ||
    estimateTokens(natural.block) <= maxBlockTokens
  )
    return natural;

  // 固定文字按每个文件都带最长截断标记计，保证最终长度不越界。
  const overhead =
    render(lengths.map(() => 0)).block.length +
    lengths.reduce((sum, length) => sum + String(length).length, 0);
  const allocated = allocateChars(
    lengths,
    Math.min(totalLimit, maxBlockTokens * 2 - overhead),
  );
  // 分到的篇幅过少时不悄悄缩水，交给 reserveContextBudget 判断能否放下并报错。
  return allocated.some(
    (chars, index) => chars < lengths[index]! && chars < MIN_TRUNCATED_CHARS,
  )
    ? natural
    : render(allocated);
}

/**
 * 读取用户附件：图片转成多模态图像块，文本/PDF/DOCX 提取正文并限制总字数。
 * maxBlockTokens 限制整个文字块的估算 token；若因此使某个附件不足 1,000 字，
 * 则返回未按该上限压缩的结果，由调用方的总预算检查处理。
 */
export async function prepareUserAttachmentInjection(
  projectPath: string,
  rawAttachments: readonly ChatAttachment[] | undefined,
  options: { supportsImages?: boolean; maxBlockTokens?: number } = {},
): Promise<UserAttachmentInjection> {
  const attachments = sanitizeChatAttachments(rawAttachments);
  if (!attachments.length)
    return { block: "", images: [], names: [], textChars: 0 };
  const entries: (string | AttachmentTextEntry)[] = [];
  const images: ImageContent[] = [];
  const names: string[] = [];
  let inlineImageBytes = 0;

  for (const attachment of attachments) {
    names.push(attachment.name);
    const meta = `${attachment.name}（${formatAttachmentSize(attachment.size)}，${attachment.mime}，附件路径 ${attachment.path}）`;
    let resolved: RuntimeAttachmentFile;
    try {
      resolved = await resolveRuntimeAttachment(projectPath, attachment.path);
    } catch (error) {
      entries.push(
        `- ${meta}：${error instanceof Error ? error.message : "无法读取附件"}`,
      );
      continue;
    }
    const stats = await lstat(resolved.absolutePath).catch(() => undefined);
    if (!stats?.isFile()) {
      entries.push(`- ${meta}：附件不存在或已被移除`);
      continue;
    }

    if (attachment.kind === "image") {
      if (options.supportsImages === false) {
        entries.push(
          `- 图片：${meta}：当前模型不支持图片输入，未作为视觉内容发送；请告知用户可换用支持图片的模型，或改为文字描述。`,
        );
        continue;
      }
      if (stats.size > CHAT_ATTACHMENT_LIMITS.inlineImageMaxBytes) {
        entries.push(
          `- 图片：${meta}：图片无法内联（超过 ${Math.round(CHAT_ATTACHMENT_LIMITS.inlineImageMaxBytes / (1024 * 1024))} MB 或格式不受支持），请提示用户压缩或转换后重发。`,
        );
        continue;
      }
      const bytes = await readFile(resolved.absolutePath).catch(
        () => undefined,
      );
      const detected = bytes ? detectAttachmentImageMime(bytes) : undefined;
      const mime =
        detected ??
        ((CHAT_ATTACHMENT_IMAGE_MIMES as readonly string[]).includes(
          attachment.mime,
        )
          ? attachment.mime
          : undefined);
      if (
        !bytes ||
        !mime ||
        bytes.length > CHAT_ATTACHMENT_LIMITS.inlineImageMaxBytes
      ) {
        entries.push(
          `- 图片：${meta}：图片无法内联（超过 ${Math.round(CHAT_ATTACHMENT_LIMITS.inlineImageMaxBytes / (1024 * 1024))} MB 或格式不受支持），请提示用户压缩或转换后重发。`,
        );
        continue;
      }
      if (inlineImageBytes + bytes.length > MAX_TOTAL_INLINE_IMAGE_BYTES) {
        entries.push(
          `- 图片：${meta}：本轮消息内联图片总大小已达上限，未作为视觉输入发送；请提示用户减少图片数量或压缩后重发。`,
        );
        continue;
      }
      inlineImageBytes += bytes.length;
      images.push({
        type: "image",
        data: bytes.toString("base64"),
        mimeType: mime,
      });
      entries.push(
        `- 图片：${meta}：已作为图像输入附在本条消息中，请直接查看图片内容。`,
      );
      continue;
    }

    try {
      const { bytes, storedName } = await readAttachmentBytes(
        projectPath,
        attachment,
      );
      const isPdf = isPdfAttachment(attachment.name, attachment.mime);
      if (isPdf || isDocxAttachment(attachment.name, attachment.mime)) {
        const parsed = await parseReferenceFile(
          bytes,
          parseNameFor(attachment.name, storedName, isPdf ? "pdf" : "docx"),
        );
        entries.push({
          meta,
          name: attachment.name,
          label: "正文",
          emptyText: "（未提取到文字）",
          full: parsedFullText(parsed),
        });
        continue;
      }
      if (isTextAttachment(attachment.name, attachment.mime)) {
        entries.push({
          meta,
          name: attachment.name,
          label: "内容",
          emptyText: "（空文件）",
          full: bytes.toString("utf8").replace(/\r\n/gu, "\n"),
        });
        continue;
      }
      entries.push(
        `- 文件：${meta}：该格式暂不支持内联读取，仅提供文件名与元数据；可请用户转为文本、PDF、DOCX 或图片后重新发送。`,
      );
    } catch (error) {
      entries.push(
        `- 文件：${meta}：读取或解析失败（${error instanceof Error ? error.message : String(error)}），请告知用户该附件内容当前不可用。`,
      );
    }
  }

  const { block, truncated } = composeAttachmentBlock(
    entries,
    options.maxBlockTokens,
  );
  return {
    block,
    images,
    names,
    textChars: block.length,
    ...(truncated ? { truncated: true } : {}),
  };
}
