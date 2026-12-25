import { createPreview } from "../state/instant-preview";
import { Group, Panel, Separator } from "react-resizable-panels";
import type { LatexLayout } from "./AcademicWorkspace";
import type {
  LatexDiagnosticLocationPayload,
  LatexFilesPayload,
} from "@wordhub/contracts";
import { FileCode2, FileImage, Pin, FolderOpen, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cleanIpcError } from "../lib/errors";
import { refreshAfterAgentWrite } from "../state/latex-source";
import { LatexCompilePanel } from "./LatexCompilePanel";
import { LatexPdfPreview } from "./LatexPdfPreview";
import { LatexSourceEditor } from "./LatexSourceEditor";
import { t, tm } from "../../i18n";

const textExtensions = new Set([
  ".tex",
  ".ltx",
  ".bib",
  ".sty",
  ".cls",
  ".bst",
  ".def",
  ".bbx",
  ".cbx",
  ".dtx",
  ".ins",
  ".gls",
  ".acn",
  ".ist",
]);

function isTextFile(path: string): boolean {
  const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
  return textExtensions.has(extension);
}

export function LatexWorkspace({
  projectId,
  tools,
  layout,
  choose,
}: {
  projectId: string;
  tools: HTMLDivElement | null;
  layout: LatexLayout;
  choose: (layout: LatexLayout) => void;
}) {
  const [session] = useState(createPreview);
  const [files, setFiles] = useState<LatexFilesPayload>();
  const [tree, setTree] = useState(false);
  const [status, setStatus] = useState<HTMLDivElement | null>(null);
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  const [selectedPath, setSelectedPath] = useState<string>();
  const [sourceJump, setSourceJump] =
    useState<LatexDiagnosticLocationPayload>();
  const [pdfSourceJump, setPdfSourceJump] =
    useState<LatexDiagnosticLocationPayload>();
  const [error, setError] = useState<string>();
  const [updatingFiles, setUpdatingFiles] = useState(false);
  const request = useRef<symbol | null>(null);
  const pdfPreviewRef = useRef<
    ((draft?: Uint8Array, chapter?: string) => Promise<void>) | null
  >(null);
  const [agentRevision, bumpAgent] = useState(0);
  const sourcePaths = useMemo(
    () =>
      new Set(
        files?.files
          .filter((file) => isTextFile(file.path))
          .map((file) => file.path),
      ),
    [files],
  );

  const updateFiles = useCallback(
    async (load: () => Promise<LatexFilesPayload>) => {
      if (request.current) return;
      const id = Symbol();
      request.current = id;
      setUpdatingFiles(true);
      setError(undefined);
      try {
        const next = await load();
        if (request.current !== id) return;
        setFiles(next);
        setSelectedPath(
          (path) =>
            path ??
            next.files.find((file) => file.path === next.mainFile)?.path ??
            next.files.find((file) => isTextFile(file.path))?.path,
        );
      } catch (cause) {
        if (request.current === id) setError(cleanIpcError(cause));
      } finally {
        if (request.current === id) {
          request.current = null;
          setUpdatingFiles(false);
        }
      }
    },
    [],
  );

  const refresh = useCallback(
    () =>
      updateFiles(() => window.wordhub.invoke("latex.files", { projectId })),
    [projectId, updateFiles],
  );

  useEffect(() => {
    void refresh();
    return () => {
      request.current = null;
    };
  }, [refresh]);

  useEffect(
    () =>
      window.wordhub?.subscribe((event) => {
        if (event.type !== "run.event") return;
        const message = event.payload as {
          type?: string;
          format?: string;
          projectId?: string;
          path?: string;
        };
        if (
          message.type === "file.updated" &&
          message.format === "latex" &&
          message.projectId === projectId &&
          typeof message.path === "string"
        ) {
          refreshAfterAgentWrite(projectId, message.path);
          bumpAgent((v) => v + 1);
        }
      }),
    [projectId],
  );

  const mainFile = files?.files.find(
    (file) => file.path === files.mainFile,
  )?.path;
  const maySetMain =
    selectedPath &&
    selectedPath !== mainFile &&
    selectedPath.toLowerCase().endsWith(".tex") &&
    files?.files.some((file) => file.path === selectedPath);

  const setMain = () => {
    if (!files || !selectedPath || !maySetMain) return;
    void updateFiles(async () => {
      const next = await window.wordhub.invoke("latex.setMainFile", {
        projectId,
        mainFile: selectedPath,
      });
      return { ...files, mainFile: next.mainFile };
    });
  };

  const jumpToSource = (location: LatexDiagnosticLocationPayload) => {
    if (layout === "read" || layout === "review")
      choose(layout === "read" ? "focus" : "collaborate");
    setTree(false);
    setSelectedPath(location.relativePath);
    setSourceJump({ ...location });
  };

  const finishJump = useCallback((location: LatexDiagnosticLocationPayload) => {
    setSourceJump((current) => (current === location ? undefined : current));
  }, []);

  const jumpToPdf = useCallback((location: LatexDiagnosticLocationPayload) => {
    setPdfSourceJump({ ...location });
  }, []);

  const finishPdfJump = useCallback(
    (location: LatexDiagnosticLocationPayload) => {
      setPdfSourceJump((current) =>
        current === location ? undefined : current,
      );
    },
    [],
  );

  return (
    <>
      <LatexCompilePanel
        session={session}
        tools={tools}
        setStatus={setStatus}
        projectId={projectId}
        mainFile={mainFile}
        updatingFiles={updatingFiles}
        sourcePaths={sourcePaths}
        onJumpToSource={jumpToSource}
        agentRevision={agentRevision}
        selectedPath={selectedPath}
        onCompileComplete={(draft, chapter) =>
          void pdfPreviewRef.current?.(draft, chapter)
        }
      />
      <Group orientation="horizontal" className="latex-editor-preview-layout">
        <Panel minSize="25%" defaultSize="51%">
          <section
            className={tree ? "latex-workspace" : "latex-workspace tree-hidden"}
            data-testid="latex-workspace"
          >
            <aside className="latex-file-tree" aria-label={t("LaTeX 文件树")}>
              <div className="latex-file-tree-head">
                <strong>{t("项目文件")}</strong>
                <button
                  className="btn"
                  title={t("刷新目录")}
                  aria-label={t("刷新目录")}
                  disabled={updatingFiles}
                  onClick={() => void refresh()}
                  type="button"
                >
                  <RefreshCw size={14} />
                </button>
              </div>
              {files?.files.map((file) => (
                <button
                  className={`latex-file-item${selectedPath === file.path ? " active" : ""}`}
                  key={file.path}
                  aria-current={selectedPath === file.path ? "true" : undefined}
                  onClick={() => {
                    setSourceJump(undefined);
                    setSelectedPath(file.path);
                    setTree(false);
                  }}
                  type="button"
                >
                  {isTextFile(file.path) ? (
                    <FileCode2 size={15} />
                  ) : (
                    <FileImage size={15} />
                  )}
                  <span>{file.path}</span>
                  {files.mainFile === file.path && <small>{t("主文件")}</small>}
                </button>
              ))}
              {files && !files.files.length && (
                <p className="section-note">
                  {t("项目中还没有可打开的 LaTeX 文件。")}
                </p>
              )}
            </aside>
            <div className="latex-editor-panel">
              <div className="latex-editor-head">
                <button
                  className="btn"
                  type="button"
                  data-testid="latex-tree"
                  title={tree ? t("收起目录") : t("项目文件")}
                  aria-label={t("项目文件")}
                  aria-expanded={tree}
                  onClick={() => setTree(!tree)}
                >
                  <FolderOpen size={16} />
                </button>
                <strong title={selectedPath}>
                  {selectedPath?.split("/").pop() ?? t("选择文件")}
                </strong>
                {maySetMain && (
                  <button
                    className="btn"
                    type="button"
                    title={t("设为主文件")}
                    aria-label={t("设为主文件")}
                    data-testid="latex-set-main"
                    disabled={updatingFiles}
                    onClick={setMain}
                  >
                    <Pin size={14} aria-hidden="true" />
                  </button>
                )}
                <div ref={setActions} className="latex-editor-actions" />
              </div>
              {selectedPath && isTextFile(selectedPath) ? (
                <LatexSourceEditor
                  session={session}
                  actions={actions}
                  status={status}
                  revealPdf={() => {
                    if (layout === "edit") choose("focus");
                  }}
                  key={selectedPath}
                  projectId={projectId}
                  path={selectedPath}
                  onJumpToPdf={jumpToPdf}
                  sourceJump={
                    sourceJump?.relativePath === selectedPath
                      ? sourceJump
                      : undefined
                  }
                  onJumpComplete={finishJump}
                />
              ) : (
                <div className="latex-editor-empty">
                  {selectedPath
                    ? t("此处仅支持编辑源码文件。")
                    : t("选择一个源码文件。")}
                </div>
              )}
              {error && (
                <p className="project-error" role="alert">
                  {tm(error)}
                </p>
              )}
            </div>
          </section>
        </Panel>
        <Separator className="sep" />
        <Panel minSize="25%">
          <LatexPdfPreview
            session={session}
            selectedPath={selectedPath}
            projectId={projectId}
            mainFile={mainFile}
            sourceJump={pdfSourceJump}
            onJumpComplete={finishPdfJump}
            onJumpToSource={jumpToSource}
            refreshRef={pdfPreviewRef}
          />
        </Panel>
      </Group>
    </>
  );
}
