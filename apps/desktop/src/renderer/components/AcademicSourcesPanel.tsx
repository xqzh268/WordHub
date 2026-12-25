import type { CommandResults } from "@wordhub/contracts";
import { DEFAULT_MANUSCRIPT_DIR } from "@wordhub/academic";
import {
  FileCode2,
  FileText,
  Folder,
  FolderPlus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { cleanIpcError } from "../lib/errors";
import { useWorkbench } from "../state/store";
import { t, tm } from "../../i18n";
import { joinList } from "../../i18n/format";

type TreeResult = CommandResults["academic.workspaceTree"];
type SearchResult = CommandResults["academic.workspaceSearch"];
type ReadResult = CommandResults["academic.workspaceRead"];
type InspectTemplateResult = CommandResults["academic.inspectTemplate"];

export function AcademicSourcesPanel({ onClose }: { onClose: () => void }) {
  const projectId = useWorkbench((s) => s.project.id);
  const academicConfig = useWorkbench((s) => s.academicConfig);
  const updateAcademicConfig = useWorkbench((s) => s.updateAcademicConfig);
  const chooseAcademicMount = useWorkbench((s) => s.chooseAcademicMount);
  const removeAcademicMount = useWorkbench((s) => s.removeAcademicMount);
  const chooseAcademicTemplate = useWorkbench((s) => s.chooseAcademicTemplate);
  const clearAcademicTemplate = useWorkbench((s) => s.clearAcademicTemplate);

  const manuscriptDir = academicConfig?.manuscriptDir ?? DEFAULT_MANUSCRIPT_DIR;
  const mounts = academicConfig?.mounts ?? [];
  const templatePath = academicConfig?.templatePath;

  const [dirInput, setDirInput] = useState(manuscriptDir);
  const [savingDir, setSavingDir] = useState(false);
  const [mounting, setMounting] = useState(false);
  const [choosingTemplate, setChoosingTemplate] = useState(false);
  const [templateInfo, setTemplateInfo] =
    useState<InspectTemplateResult | null>(null);
  const [error, setError] = useState("");
  // 目录读取的错误单独存放：刷新目录成功时，不能清掉“移除失败”之类的操作错误。
  const [treeError, setTreeError] = useState("");

  const [activeRoot, setActiveRoot] = useState<string>("project");
  const [basePath, setBasePath] = useState<string>("");
  const [tree, setTree] = useState<TreeResult | null>(null);
  const [loadingTree, setLoadingTree] = useState(false);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResult, setSearchResult] = useState<SearchResult | null>(null);
  const [searching, setSearching] = useState(false);

  const [preview, setPreview] = useState<ReadResult | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  useEffect(() => {
    setDirInput(manuscriptDir);
  }, [manuscriptDir]);

  useEffect(() => {
    if (
      activeRoot !== "project" &&
      !mounts.some((mount) => `mount:${mount.id}` === activeRoot)
    ) {
      setActiveRoot("project");
      setBasePath("");
    }
  }, [activeRoot, mounts]);

  const loadTree = useCallback(
    async (targetRoot: string, targetPath: string) => {
      if (!projectId || !window.wordhub) return;
      setLoadingTree(true);
      try {
        const result = await window.wordhub.invoke("academic.workspaceTree", {
          projectId,
          root: targetRoot,
          ...(targetPath ? { path: targetPath } : {}),
          maxDepth: 2,
          maxEntries: 120,
        });
        setTree(result);
        setTreeError("");
      } catch (cause) {
        setTree(null);
        setTreeError(cleanIpcError(cause));
      } finally {
        setLoadingTree(false);
      }
    },
    [projectId],
  );

  useEffect(() => {
    void loadTree(activeRoot, basePath);
  }, [loadTree, activeRoot, basePath, mounts]);

  useEffect(() => {
    if (!projectId || !window.wordhub) return;
    if (!templatePath) {
      setTemplateInfo({ configured: false });
      return;
    }
    let canceled = false;
    void window.wordhub
      .invoke("academic.inspectTemplate", { projectId })
      .then((result) => {
        if (!canceled) setTemplateInfo(result);
      })
      .catch(() => {
        if (!canceled) setTemplateInfo(null);
      });
    return () => {
      canceled = true;
    };
  }, [projectId, templatePath]);

  const handleSaveManuscriptDir = async (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    if (!projectId || savingDir) return;
    setSavingDir(true);
    setError("");
    try {
      await updateAcademicConfig({ manuscriptDir: dirInput });
    } catch (cause) {
      setError(cleanIpcError(cause));
    } finally {
      setSavingDir(false);
    }
  };

  const handleAddMount = async () => {
    if (!projectId || mounting) return;
    setMounting(true);
    setError("");
    try {
      await chooseAcademicMount();
    } catch (cause) {
      setError(cleanIpcError(cause));
    } finally {
      setMounting(false);
    }
  };

  const handleRemoveMount = async (mountId: string) => {
    setError("");
    try {
      await removeAcademicMount(mountId);
    } catch (cause) {
      setError(cleanIpcError(cause));
    }
  };

  const handleChooseTemplate = async () => {
    if (!projectId || choosingTemplate) return;
    setChoosingTemplate(true);
    setError("");
    try {
      await chooseAcademicTemplate();
    } catch (cause) {
      setError(cleanIpcError(cause));
    } finally {
      setChoosingTemplate(false);
    }
  };

  const handleClearTemplate = async () => {
    setError("");
    try {
      await clearAcademicTemplate();
    } catch (cause) {
      setError(cleanIpcError(cause));
    }
  };

  const openFile = async (
    filePath: string,
    root: string,
    startLine = 1,
    append = false,
  ) => {
    if (!projectId || !window.wordhub) return;
    setLoadingPreview(true);
    setError("");
    try {
      const result = await window.wordhub.invoke("academic.workspaceRead", {
        projectId,
        root,
        path: filePath,
        startLine,
      });
      setPreview((current) =>
        append && current && !result.binary && !current.binary
          ? {
              ...result,
              startLine: current.startLine,
              content: [current.content, result.content]
                .filter(Boolean)
                .join("\n"),
              numberedContent: [current.numberedContent, result.numberedContent]
                .filter(Boolean)
                .join("\n"),
            }
          : result,
      );
    } catch (cause) {
      setError(cleanIpcError(cause));
    } finally {
      setLoadingPreview(false);
    }
  };

  const runSearch = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!projectId || !window.wordhub) return;
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchResult(null);
      return;
    }
    setSearching(true);
    setError("");
    try {
      const result = await window.wordhub.invoke("academic.workspaceSearch", {
        projectId,
        query: trimmed,
        root: "all",
        maxResults: 40,
      });
      setSearchResult(result);
    } catch (cause) {
      setError(cleanIpcError(cause));
    } finally {
      setSearching(false);
    }
  };

  const parentDir = basePath.includes("/")
    ? basePath.slice(0, basePath.lastIndexOf("/"))
    : "";

  return (
    <section
      className="academic-sources-panel"
      aria-label={t("工作区代码仓与只读挂载配置")}
      data-testid="academic-sources-panel"
    >
      <div className="academic-sources-head">
        <div>
          <strong>{t("方式 C · 代码仓与只读外部目录")}</strong>
          <span>
            {t(
              "代码仓与挂载目录仅支持只读检索引用；所有写作修订仅落在受控文稿目录。",
            )}
          </span>
        </div>
        <button
          type="button"
          className="btn"
          onClick={onClose}
          aria-label={t("收起工作区与挂载面板")}
          data-testid="academic-sources-close"
        >
          <X size={13} strokeWidth={1.7} />
          <span>{t("收起")}</span>
        </button>
      </div>

      {(error || treeError) && (
        <p className="academic-sources-error" role="alert">
          {tm(error || treeError || "")}
        </p>
      )}

      <div className="academic-sources-grid">
        <div className="academic-sources-config">
          <form
            className="academic-dir-form"
            onSubmit={handleSaveManuscriptDir}
          >
            <label htmlFor="academic-manuscript-dir-input">
              {t("受控文稿目录（仅此处可写）")}
            </label>
            <div className="academic-dir-input-row">
              <input
                id="academic-manuscript-dir-input"
                type="text"
                className="text-input mono"
                data-testid="academic-manuscript-dir-input"
                value={dirInput}
                onChange={(event) => setDirInput(event.target.value)}
                placeholder={t("例如 manuscript 或 thesis/drafts")}
                disabled={savingDir}
              />
              <button
                type="submit"
                className="btn"
                data-testid="academic-manuscript-dir-save"
                disabled={savingDir || !dirInput.trim()}
              >
                {savingDir ? t("保存中…") : t("保存")}
              </button>
            </div>
          </form>

          <div className="academic-mounts-block">
            <div className="academic-mounts-head">
              <span>{t("外部只读挂载目录（{n}）", { n: mounts.length })}</span>
              <button
                type="button"
                className="btn"
                data-testid="academic-add-mount"
                onClick={() => void handleAddMount()}
                disabled={mounting}
              >
                <FolderPlus size={13} strokeWidth={1.7} />
                <span>{mounting ? t("挂载中…") : t("挂载只读目录")}</span>
              </button>
            </div>
            {mounts.length === 0 ? (
              <p className="academic-sources-empty">
                {t(
                  "尚未挂载外部目录。可直接打开代码仓作为当前项目，或在此挂载外部代码/实验数据目录。",
                )}
              </p>
            ) : (
              <ul className="academic-mounts-list">
                {mounts.map((mount) => (
                  <li
                    key={mount.id}
                    className="academic-mount-item"
                    data-testid="academic-mount-item"
                  >
                    <div className="academic-mount-meta">
                      <div className="academic-mount-title">
                        <strong>{mount.label}</strong>
                        <span className="academic-readonly-badge">
                          {t("只读")}
                        </span>
                        <code>mount:{mount.id}</code>
                      </div>
                      <span className="academic-mount-path" title={mount.path}>
                        {mount.path}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn"
                      data-testid={`academic-remove-mount-${mount.id}`}
                      onClick={() => void handleRemoveMount(mount.id)}
                      title={t("移除挂载 {label}", { label: mount.label })}
                    >
                      <Trash2 size={12} strokeWidth={1.7} />
                      <span>{t("移除")}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div
            className="academic-mounts-block"
            data-testid="academic-template-section"
          >
            <div className="academic-mounts-head">
              <span>{t("Word 模板（.docx）")}</span>
              <button
                type="button"
                className="btn"
                data-testid="academic-choose-template"
                onClick={() => void handleChooseTemplate()}
                disabled={choosingTemplate}
              >
                <FileText size={13} strokeWidth={1.7} />
                <span>
                  {choosingTemplate ? t("解析中…") : t("选择 Word 模板")}
                </span>
              </button>
            </div>
            {!templatePath ? (
              <p className="academic-sources-empty">
                {t(
                  "未绑定 Word 模板。绑定学校/期刊 .docx 模板后，导出时保留封面、页眉页脚、页边距、标题样式与目录域，并导出为新文件。",
                )}
              </p>
            ) : (
              <div className="academic-template-card">
                <div className="academic-mount-item">
                  <div className="academic-mount-meta">
                    <div className="academic-mount-title">
                      <strong data-testid="academic-template-name">
                        {templateInfo?.inspection?.fileName ??
                          templatePath.split(/[\\/]/).pop() ??
                          templatePath}
                      </strong>
                      <span className="academic-readonly-badge">
                        {t("不改动原件")}
                      </span>
                    </div>
                    <span className="academic-mount-path" title={templatePath}>
                      {templatePath}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    data-testid="academic-clear-template"
                    onClick={() => void handleClearTemplate()}
                    title={t("清除已绑定的 Word 模板")}
                  >
                    <Trash2 size={12} strokeWidth={1.7} />
                    <span>{t("清除")}</span>
                  </button>
                </div>
                {templateInfo?.error ? (
                  <p className="academic-sources-error" role="alert">
                    {t("模板读取失败：{error}", {
                      error: tm(templateInfo.error),
                    })}
                  </p>
                ) : (
                  templateInfo?.inspection && (
                    <div
                      className="academic-template-summary"
                      data-testid="academic-template-summary"
                    >
                      <span>
                        {t(
                          "样式：H1={h1}，正文={body} · 页眉 {headers} / 页脚 {footers} · {toc}",
                          {
                            h1:
                              templateInfo.inspection.headingStyles.h1 ??
                              t("无"),
                            body: templateInfo.inspection.bodyStyleId,
                            headers: templateInfo.inspection.headerCount,
                            footers: templateInfo.inspection.footerCount,
                            toc: templateInfo.inspection.hasToc
                              ? t("含目录域")
                              : t("无目录域"),
                          },
                        )}
                      </span>
                      {templateInfo.inspection.sections.length > 0 && (
                        <span>
                          {t("骨架节：{sections}", {
                            sections:
                              joinList(
                                templateInfo.inspection.sections
                                  .filter((s) => s.level === 1)
                                  .map((s) => s.title),
                              ) || t("已检测到标题样式"),
                          })}
                        </span>
                      )}
                    </div>
                  )
                )}
              </div>
            )}
          </div>
        </div>

        <div className="academic-sources-browser">
          <div className="academic-browser-controls">
            <select
              className="academic-root-select"
              data-testid="academic-workspace-root-select"
              aria-label={t("选择浏览根目录")}
              value={activeRoot}
              onChange={(event) => {
                setActiveRoot(event.target.value);
                setBasePath("");
              }}
            >
              <option value="project">{t("当前项目仓（project）")}</option>
              {mounts.map((mount) => (
                <option key={mount.id} value={`mount:${mount.id}`}>
                  {t("{label}（mount:{id}）", {
                    label: mount.label,
                    id: mount.id,
                  })}
                </option>
              ))}
            </select>
            <form className="academic-search-form" onSubmit={runSearch}>
              <input
                type="search"
                className="text-input mono"
                data-testid="academic-workspace-search-input"
                value={searchQuery}
                onChange={(event) => {
                  const next = event.target.value;
                  setSearchQuery(next);
                  if (!next.trim()) setSearchResult(null);
                }}
                placeholder={t("搜索代码或实验数据关键词…")}
              />
              <button
                type="submit"
                className="btn"
                data-testid="academic-workspace-search-btn"
                disabled={searching || !searchQuery.trim()}
              >
                <Search size={12} strokeWidth={1.7} />
                <span>{t("搜索")}</span>
              </button>
            </form>
          </div>

          <div className="academic-browser-columns">
            <div
              className="academic-tree-box"
              data-testid="academic-workspace-tree"
            >
              {searchResult ? (
                <div>
                  <div className="academic-tree-bar">
                    <span>
                      {t("搜索“{query}”命中 {n} 条", {
                        query: searchResult.query,
                        n: searchResult.matches.length,
                      })}
                    </span>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setSearchResult(null)}
                    >
                      {t("返回目录")}
                    </button>
                  </div>
                  {searchResult.matches.length === 0 ? (
                    <p className="academic-sources-empty">
                      {t("没有匹配结果。")}
                    </p>
                  ) : (
                    <ul>
                      {searchResult.matches.map((hit, idx) => (
                        <li key={`${hit.citationPath}:${hit.line}:${idx}`}>
                          <button
                            type="button"
                            className="academic-tree-entry"
                            onClick={() =>
                              void openFile(
                                hit.path,
                                hit.root,
                                Math.max(1, hit.line - 20),
                              )
                            }
                          >
                            <FileCode2 size={13} strokeWidth={1.6} />
                            <span className="academic-entry-name">
                              {hit.citationPath}:{hit.line}
                            </span>
                            <small>{hit.text}</small>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : (
                <>
                  {basePath && (
                    <div className="academic-tree-bar">
                      <span className="mono">{basePath}/</span>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => setBasePath(parentDir)}
                      >
                        {t("上一级")}
                      </button>
                    </div>
                  )}
                  {loadingTree ? (
                    <p className="academic-sources-empty">
                      {t("正在读取目录…")}
                    </p>
                  ) : !tree || tree.entries.length === 0 ? (
                    <p className="academic-sources-empty">
                      {t("该目录下没有可显示的代码或资料文件。")}
                    </p>
                  ) : (
                    <ul>
                      {tree.entries.map((entry) => (
                        <li key={`${entry.root}:${entry.path}`}>
                          <button
                            type="button"
                            className="academic-tree-entry"
                            data-testid="academic-workspace-entry"
                            data-path={entry.citationPath}
                            data-kind={entry.kind}
                            onClick={() => {
                              if (entry.kind === "directory") {
                                setBasePath(entry.path);
                              } else {
                                void openFile(entry.path, entry.root, 1);
                              }
                            }}
                          >
                            {entry.kind === "directory" ? (
                              <Folder size={13} strokeWidth={1.6} />
                            ) : (
                              <FileCode2 size={13} strokeWidth={1.6} />
                            )}
                            <span className="academic-entry-name">
                              {entry.path}
                            </span>
                            <small>
                              {entry.kind === "directory"
                                ? t("目录‹文件夹›")
                                : entry.size !== undefined
                                  ? `${Math.max(1, Math.ceil(entry.size / 1024))} KB`
                                  : ""}
                            </small>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>

            <div
              className="academic-preview-box"
              data-testid="academic-workspace-preview"
            >
              {loadingPreview && !preview ? (
                <p className="academic-sources-empty">
                  {t("正在加载文件内容…")}
                </p>
              ) : !preview ? (
                <p className="academic-sources-empty">
                  {t(
                    "点击左侧文件或搜索结果，只读查看源码或实验数据内容（带行号）。",
                  )}
                </p>
              ) : (
                <>
                  <div className="academic-preview-head">
                    <code title={preview.citationPath}>
                      {preview.citationPath}
                    </code>
                    <span>
                      {preview.binary
                        ? t("二进制文件")
                        : t("{from}–{to} / {n} 行", {
                            n: preview.totalLines,
                            from: preview.startLine,
                            to: preview.endLine,
                          })}
                    </span>
                  </div>
                  {preview.notice && (
                    <p className="academic-preview-notice">
                      {tm(preview.notice)}
                    </p>
                  )}
                  {!preview.binary && (
                    <pre className="academic-preview-code mono">
                      {preview.numberedContent}
                    </pre>
                  )}
                  {preview.hasMore && (
                    <button
                      type="button"
                      className="btn academic-preview-more"
                      disabled={loadingPreview}
                      onClick={() =>
                        void openFile(
                          preview.path,
                          preview.root,
                          preview.endLine + 1,
                          true,
                        )
                      }
                    >
                      {loadingPreview ? t("加载中…") : t("继续读取更多行")}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
