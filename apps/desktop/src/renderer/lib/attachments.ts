import {
  CHAT_ATTACHMENT_IMAGE_MIMES,
  CHAT_ATTACHMENT_LIMITS,
  type CommandResults,
} from "@wordhub/contracts";
import { m, t } from "../../i18n";

export type AttachmentPreviewData = CommandResults["chat.readAttachment"];

export const formatAttachmentSize = (bytes: number): string =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

const IMAGE_EXTENSION_MIMES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

const MAX_IMAGE_DIMENSION = 2048;
const IMAGE_COMPRESS_THRESHOLD_BYTES = 1.5 * 1024 * 1024;
const MAX_FILE_BYTES = CHAT_ATTACHMENT_LIMITS.maxFileBytes;
const MAX_IMAGE_BYTES = CHAT_ATTACHMENT_LIMITS.maxImageBytes;

function supportedImageMime(file: File): string {
  const type = file.type.toLowerCase();
  if ((CHAT_ATTACHMENT_IMAGE_MIMES as readonly string[]).includes(type))
    return type;
  const extension =
    /\.([^./\\]+)$/u.exec(file.name.trim().toLowerCase())?.[1] ?? "";
  return IMAGE_EXTENSION_MIMES[extension] ?? "";
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(m("读取文件内容失败")));
    reader.onload = () =>
      resolve(typeof reader.result === "string" ? reader.result : "");
    reader.readAsDataURL(blob);
  });
}

/** 大图或超大尺寸图片在渲染端缩放/重编码，减少 IPC 与模型输入的体积。 */
async function optimizeImage(
  file: File,
  mime: string,
): Promise<Blob | undefined> {
  if (mime === "image/gif") return undefined;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return undefined;
  }
  try {
    const longest = Math.max(bitmap.width, bitmap.height);
    const scale = Math.min(1, MAX_IMAGE_DIMENSION / longest);
    if (scale === 1 && file.size <= IMAGE_COMPRESS_THRESHOLD_BYTES)
      return undefined;
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return undefined;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(
        resolve,
        mime === "image/png" ? "image/png" : mime,
        mime === "image/png" ? undefined : 0.9,
      ),
    );
    return blob && blob.size < file.size ? blob : undefined;
  } finally {
    bitmap.close();
  }
}

export type PreparedAttachment = {
  name: string;
  mime: string;
  dataBase64: string;
};

export async function prepareAttachmentFile(
  file: File,
): Promise<PreparedAttachment> {
  const name = file.name || t("附件");
  if (file.size > MAX_FILE_BYTES)
    throw new Error(
      m("文件 {name} 超过 {n} MB 上限", {
        name,
        n: Math.round(MAX_FILE_BYTES / (1024 * 1024)),
      }),
    );
  const imageMime = supportedImageMime(file);
  let blob: Blob = file;
  let mime = file.type || imageMime;
  if (imageMime) {
    if (file.size === 0)
      throw new Error(m("无法识别的图片文件：{name}", { name }));
    const optimized = await optimizeImage(file, imageMime);
    if (optimized) {
      blob = optimized;
      mime = optimized.type || imageMime;
    }
    if (blob.size > MAX_IMAGE_BYTES)
      throw new Error(
        m("图片 {name} 超过 {n} MB 上限", {
          name,
          n: Math.round(MAX_IMAGE_BYTES / (1024 * 1024)),
        }),
      );
  }
  const dataUrl = await readBlobAsDataUrl(blob);
  const comma = dataUrl.indexOf(",");
  return {
    name,
    mime,
    dataBase64: comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl,
  };
}

const previewCache = new Map<string, AttachmentPreviewData>();
const previewRequests = new Map<string, Promise<AttachmentPreviewData>>();

const previewKey = (projectId: string, path: string) =>
  `${projectId}\u0000${path}`;

/** 读取附件预览；同一附件的读取请求去重并缓存，供缩略图和预览弹窗共用。 */
export function loadAttachmentPreview(
  projectId: string,
  path: string,
): Promise<AttachmentPreviewData> {
  const key = previewKey(projectId, path);
  const cached = previewCache.get(key);
  if (cached) return Promise.resolve(cached);
  const pending = previewRequests.get(key);
  if (pending) return pending;
  if (!window.wordhub) return Promise.reject(new Error(m("预览通道尚未就绪")));
  const request = window.wordhub
    .invoke("chat.readAttachment", { projectId, path })
    .then((data) => {
      previewCache.set(key, data);
      return data;
    })
    .finally(() => {
      previewRequests.delete(key);
    });
  previewRequests.set(key, request);
  return request;
}

export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(",");
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1)
    bytes[index] = binary.charCodeAt(index);
  return bytes;
}
