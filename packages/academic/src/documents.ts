// 学术项目的文稿目录规则；运行时与渲染进程共用，与小说 chapters/ 严格隔离。
export const DEFAULT_MANUSCRIPT_DIR = "manuscript";

const DOCUMENT_EXTENSIONS = "(?:md|markdown|txt)";
const EXTENSIONS = new RegExp(`\\.${DOCUMENT_EXTENSIONS}$`, "iu");
const INVALID_CHARS = /[:*?"<>|]/u;
const WINDOWS_DRIVE = /^[a-zA-Z]:/u;
const hasControlChar = (value: string): boolean =>
  Array.from(value).some((char) => (char.codePointAt(0) ?? 0) < 32);
const RESERVED_ROOT_SEGMENTS = new Set([
  ".wordhub",
  ".git",
  ".hg",
  ".svn",
  "node_modules",
]);

export const normalizeDocumentPath = (value: string): string =>
  value.replaceAll("\\", "/");

/** 校验并规范化学术项目的文稿相对目录（如 `manuscript`、`docs/thesis`）。 */
export function validateManuscriptDir(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) throw new Error("文稿目录不能为空");
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\") ||
    WINDOWS_DRIVE.test(trimmed)
  )
    throw new Error(`文稿目录必须是项目内相对路径：${input}`);
  if (INVALID_CHARS.test(trimmed) || hasControlChar(trimmed))
    throw new Error(`文稿目录包含非法字符：${input}`);
  const normalized = normalizeDocumentPath(trimmed).replace(/\/+$/u, "");
  if (!normalized) throw new Error("文稿目录不能为空");
  if (normalized.length > 120)
    throw new Error("文稿目录路径过长（最多 120 个字符）");
  const segments = normalized.split("/");
  if (segments.length > 4) throw new Error("文稿目录层级过深（最多 4 层）");
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..")
      throw new Error(`文稿目录不允许包含相对跳转或空段：${input}`);
    if (segment.startsWith("."))
      throw new Error(`文稿目录不允许使用隐藏目录：${input}`);
  }
  const first = segments[0]?.toLowerCase() ?? "";
  if (RESERVED_ROOT_SEGMENTS.has(first))
    throw new Error(`文稿目录不能指向系统或依赖目录：${input}`);
  return segments.join("/");
}

export function documentPathPrefix(dir = DEFAULT_MANUSCRIPT_DIR): string {
  return `${validateManuscriptDir(dir)}/`;
}

export function manuscriptGlob(dir = DEFAULT_MANUSCRIPT_DIR): string {
  return `${documentPathPrefix(dir)}**`;
}

export function isDocumentPath(
  value: string,
  dir = DEFAULT_MANUSCRIPT_DIR,
): boolean {
  const prefix = documentPathPrefix(dir).toLowerCase();
  return normalizeDocumentPath(value).toLowerCase().startsWith(prefix);
}

/** 纸面只允许编辑文稿目录下一级 Markdown 文件，防止覆盖代码或穿越目录。 */
export function isEditableDocumentPath(
  relativePath: string,
  dir = DEFAULT_MANUSCRIPT_DIR,
): boolean {
  const prefix = documentPathPrefix(dir);
  const normalized = normalizeDocumentPath(relativePath);
  if (!normalized.toLowerCase().startsWith(prefix.toLowerCase())) return false;
  if (normalized.includes("..")) return false;
  const name = normalized.slice(prefix.length);
  return /^[^/]+\.(?:md|markdown)$/iu.test(name) && !name.startsWith(".");
}

export function isDocumentFileName(name: string): boolean {
  return (
    EXTENSIONS.test(name) && !name.startsWith(".") && !name.endsWith(".tmp")
  );
}

export function documentPathLabel(
  relativePath: string,
  dir = DEFAULT_MANUSCRIPT_DIR,
): string {
  const prefix = documentPathPrefix(dir);
  const normalized = normalizeDocumentPath(relativePath);
  const name = normalized.toLowerCase().startsWith(prefix.toLowerCase())
    ? normalized.slice(prefix.length)
    : normalized;
  return name.replace(/\.[^.]+$/u, "");
}

const ENGLISH_SECTION =
  /^(?:please\s+)?(?:write|draft)\b.{0,24}?\b(?:(?:chapter|section)\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)|abstract|introduction|related work|background|methods?|methodology|system design|experiments?|results|discussion|conclusions?)\b/iu;

/** 学术工作流接受写章节/绪论/引言/方法/实验/权利要求/立项依据等请求，中英文都认。 */
export function isSectionWritingRequest(prompt: string): boolean {
  return (
    /(写|撰写|起草|生成).{0,12}(第?[一二三四五六七八九十\d]+[章节部分]|摘要|绪论|引言|相关工作|研究现状|方法|系统设计|实验|结果|讨论|结论|权利要求|说明书|技术方案|立项依据|研究内容|研究基础|研究方案)/u.test(
      prompt,
    ) || ENGLISH_SECTION.test(prompt.trim())
  );
}
