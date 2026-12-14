import type { CommandResults, ProjectKind } from "@wordhub/contracts";
import { Check, ChevronDown, Plus } from "lucide-react";
import { useId, useRef, useState } from "react";
import { cleanIpcError } from "../lib/errors";
import { useWorkbench } from "../state/store";

export function ProjectControls() {
  const project = useWorkbench((s) => s.project);
  const openProject = useWorkbench((s) => s.openProject);
  const running = useWorkbench((s) => !!s.activeRunId);
  const [projects, setProjects] =
    useState<CommandResults["project.listRecent"]["projects"]>();
  const listId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const kindId = useId();
  const [kind, setKind] = useState<ProjectKind>("novel");
  const [choosingFolder, setChoosingFolder] = useState(false);
  const [error, setError] = useState<{ message: string; kind?: ProjectKind }>();
  async function toggleList() {
    setError(undefined);
    if (projects) {
      setProjects(undefined);
      return;
    }
    setChoosingFolder(true);
    try {
      setProjects(
        (await window.wordhub.invoke("project.listRecent", undefined)).projects,
      );
    } catch (cause) {
      setError({ message: cleanIpcError(cause) });
    } finally {
      setChoosingFolder(false);
    }
  }
  async function open(target: { kind: ProjectKind } | { projectId: string }) {
    setChoosingFolder(true);
    setError(undefined);
    try {
      if (
        ("projectId" in target && target.projectId === project.id) ||
        (await openProject(target))
      ) {
        setProjects(undefined);
        dialog.current?.close();
        toggle.current?.focus();
      }
    } catch (cause) {
      setError({
        message: cleanIpcError(cause),
        kind: "kind" in target ? target.kind : undefined,
      });
    } finally {
      setChoosingFolder(false);
    }
  }
  return (
    <div className="project-controls">
      {project.folder && (
        <>
          <button
            type="button"
            className="project-card"
            ref={toggle}
            disabled={choosingFolder}
            onClick={toggleList}
            data-testid="project-card"
            aria-expanded={!!projects}
            aria-controls={projects ? listId : undefined}
            title={projects ? "收起项目" : "切换项目"}
          >
            <span className="project-name">{project.name}</span>
            <ChevronDown size={15} aria-hidden="true" />
            <span className="project-path" title={project.folder}>
              {project.folder}
            </span>
          </button>
          {projects && (
            <ul id={listId} className="project-options" aria-label="所有项目">
              {projects.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="project-option"
                    data-testid="project-option"
                    aria-current={item.id === project.id ? "true" : undefined}
                    title={running ? "请先结束当前任务" : item.folderPath}
                    disabled={choosingFolder || running}
                    onClick={() => void open({ projectId: item.id })}
                  >
                    <span className="project-option-name">{item.name}</span>
                    <small>{item.kind === "academic" ? "学术" : "小说"}</small>
                    {item.id === project.id && (
                      <Check size={14} aria-hidden="true" />
                    )}
                    <span className="project-path">{item.folderPath}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <button
        type="button"
        className="btn project-new"
        data-testid="new-project"
        disabled={choosingFolder}
        onClick={() => {
          setKind("novel");
          setProjects(undefined);
          setError(undefined);
          dialog.current?.showModal();
        }}
      >
        <Plus size={15} strokeWidth={1.5} aria-hidden="true" />
        新建项目
      </button>
      {error && !error.kind && (
        <p className="project-error" role="alert">
          {error.message}
        </p>
      )}

      <dialog
        ref={dialog}
        className="project-kind-dialog"
        data-testid="new-project-dialog"
        aria-labelledby={titleId}
        onCancel={(event) => {
          if (choosingFolder) event.preventDefault();
        }}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void open({ kind });
          }}
        >
          <h2 id={titleId}>新建项目</h2>
          <label htmlFor={kindId}>项目类型</label>
          <select
            id={kindId}
            className="text-input"
            data-testid="new-project-kind"
            value={kind}
            disabled={choosingFolder}
            onChange={(event) =>
              setKind(event.target.value === "academic" ? "academic" : "novel")
            }
          >
            <option value="novel">小说写作</option>
            <option value="academic">学术写作</option>
          </select>
          {error?.kind && (
            <p className="project-error" role="alert">
              {error.message}
            </p>
          )}
          <div className="project-kind-actions">
            <button
              type="button"
              className="btn"
              disabled={choosingFolder}
              onClick={() => dialog.current?.close()}
            >
              取消
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={choosingFolder}
              data-testid="new-project-choose-folder"
            >
              {choosingFolder ? "正在选择…" : "选择文件夹"}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
