import type { CommandResults, ProjectKind } from "@wordhub/contracts";
import {
  Check,
  ChevronDown,
  Plus,
  GripVertical,
  Ellipsis,
  Trash2,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { cleanIpcError } from "../lib/errors";
import { useWorkbench } from "../state/store";
import { t, tm } from "../../i18n";
import { projectTitle } from "../lib/names";

export function ProjectControls() {
  const project = useWorkbench((s) => s.project);
  const openProject = useWorkbench((s) => s.openProject);
  const running = useWorkbench((s) => !!s.activeRunId);
  const [projects, setProjects] =
    useState<CommandResults["project.listRecent"]["projects"]>();
  const listId = useId();
  type Item = CommandResults["project.listRecent"]["projects"][number];
  const [editing, setEditing] = useState<Item>();
  const management = useRef<HTMLDialogElement>(null);
  const [removing, setRemoving] = useState(false);
  const [drag, setDrag] = useState<string>();
  const [over, setOver] = useState<string>();
  async function move(id: string, index: number) {
    setDrag(undefined);
    setOver(undefined);
    if (!projects || choosingFolder || index < 0 || index >= projects.length)
      return;
    const ids = projects.map((p) => p.id);
    const from = ids.indexOf(id);
    if (from < 0 || from === index) return;
    ids.splice(from, 1);
    ids.splice(index, 0, id);
    setChoosingFolder(true);
    try {
      setProjects(
        (
          await window.wordhub.invoke("project.manage", {
            action: "order",
            ids,
          })
        ).projects,
      );
    } catch (cause) {
      setError({ message: cleanIpcError(cause) });
    } finally {
      setChoosingFolder(false);
    }
  }
  async function manage() {
    if (!editing || running || choosingFolder) return;
    setChoosingFolder(true);
    setError(undefined);
    try {
      const { projects: next } = await window.wordhub.invoke(
        "project.manage",
        removing
          ? { action: "remove", id: editing.id }
          : {
              action: "edit",
              id: editing.id,
              name: editing.name.trim(),
              kind: editing.kind,
            },
      );
      setProjects(next);
      if (editing.id === project.id) {
        if (removing) {
          const initial = useWorkbench.getInitialState();
          useWorkbench.setState({
            project: initial.project,
            sessions: initial.sessions,
            activeSessionId: initial.activeSessionId,
            paper: null,
            academicConfig: null,
            chapters: [],
            activeChapter: null,
            customAgents: [],
            facts: [],
            summaries: [],
            finalized: [],
            aliases: [],
            knowledge: [],
            paperEditing: false,
          });
          for (const candidate of next) {
            try {
              if (await openProject({ projectId: candidate.id })) break;
            } catch {}
          }
        } else await openProject({ projectId: editing.id });
      }
      management.current?.close();
      setEditing(undefined);
    } catch (cause) {
      setError({ message: cleanIpcError(cause) });
    } finally {
      setChoosingFolder(false);
    }
  }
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
      {project.folder || projects?.length ? (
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
            title={[project.folder, projects ? t("收起项目") : t("切换项目")]
              .filter(Boolean)
              .join("\n")}
          >
            <span className="project-name">{projectTitle(project.name)}</span>
            <ChevronDown size={15} strokeWidth={1.5} aria-hidden="true" />
          </button>
          {projects && (
            <ul
              id={listId}
              className="project-options"
              aria-label={t("所有项目")}
            >
              {projects.map((item, index) => (
                <li
                  key={item.id}
                  className="project-row"
                  data-over={over === item.id}
                  onDragOver={(e) => {
                    if (drag) {
                      e.preventDefault();
                      setOver(item.id);
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (drag) void move(drag, index);
                  }}
                >
                  <button
                    type="button"
                    className="project-grip"
                    draggable={!choosingFolder}
                    title={t("拖动排序")}
                    aria-label={t("排序 {name}", {
                      name: projectTitle(item.name),
                    })}
                    onDragStart={(e) => {
                      e.dataTransfer.setData("text/plain", item.id);
                      e.dataTransfer.effectAllowed = "move";
                      setDrag(item.id);
                    }}
                    onDragEnd={() => {
                      setDrag(undefined);
                      setOver(undefined);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                        e.preventDefault();
                        void move(
                          item.id,
                          index + (e.key === "ArrowUp" ? -1 : 1),
                        );
                      }
                    }}
                  >
                    <GripVertical size={14} />
                  </button>
                  <button
                    type="button"
                    className="project-option"
                    data-testid="project-option"
                    aria-current={item.id === project.id ? "true" : undefined}
                    title={running ? t("请先结束当前任务") : item.folderPath}
                    disabled={choosingFolder || running}
                    onClick={() => void open({ projectId: item.id })}
                  >
                    <span className="project-option-name">
                      {projectTitle(item.name)}
                    </span>
                    <small>
                      {item.kind === "academic" ? t("学术") : t("小说")}
                    </small>
                    {item.id === project.id && (
                      <Check size={14} aria-hidden="true" />
                    )}
                  </button>
                  <button
                    type="button"
                    title={t("管理项目")}
                    aria-label={t("管理 {name}", {
                      name: projectTitle(item.name),
                    })}
                    className="project-manage"
                    disabled={running || choosingFolder}
                    onClick={() => {
                      setError(undefined);
                      setEditing(item);
                      setRemoving(false);
                      management.current?.showModal();
                    }}
                  >
                    <Ellipsis size={16} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : null}
      <dialog
        ref={management}
        className="project-kind-dialog"
        aria-label={t("管理项目")}
        onCancel={(e) => {
          if (choosingFolder) e.preventDefault();
        }}
        onClose={() => setEditing(undefined)}
      >
        {editing && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void manage();
            }}
          >
            <h2>{removing ? t("从列表中删除项目？") : t("管理项目")}</h2>
            <p className="project-location">{editing.folderPath}</p>
            {removing ? (
              <p>
                {t("仅从项目列表移除「{name}」。磁盘文件和历史会话会保留。", {
                  name: editing.name,
                })}
              </p>
            ) : (
              <>
                <label>
                  {t("项目名称")}
                  <input
                    className="text-input"
                    required
                    maxLength={128}
                    value={editing.name}
                    onChange={(e) =>
                      setEditing({ ...editing, name: e.target.value })
                    }
                  />
                </label>
                <label>
                  {t("写作类型")}
                  <select
                    className="text-input"
                    value={editing.kind}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        kind:
                          e.target.value === "academic" ? "academic" : "novel",
                      })
                    }
                  >
                    <option value="novel">{t("小说写作")}</option>
                    <option value="academic">{t("学术写作")}</option>
                  </select>
                </label>
                {projects?.find((p) => p.id === editing.id)?.kind !==
                  editing.kind && (
                  <p>
                    {t("切换后使用新类型的工作台和 Agent，保留原文件和会话。")}
                  </p>
                )}
              </>
            )}
            {error && (
              <p role="alert" className="project-error">
                {tm(error.message)}
              </p>
            )}
            <div className="project-kind-actions">
              {!removing && (
                <button
                  type="button"
                  className="btn btn-danger project-remove"
                  disabled={choosingFolder}
                  onClick={() => setRemoving(true)}
                >
                  <Trash2 size={14} />
                  {t("删除项目")}
                </button>
              )}
              <button
                type="button"
                className="btn"
                disabled={choosingFolder}
                onClick={() => management.current?.close()}
              >
                {t("取消")}
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={choosingFolder || running || !editing.name.trim()}
              >
                {removing ? t("确认移除") : t("保存")}
              </button>
            </div>
          </form>
        )}
      </dialog>
      <button
        type="button"
        className="btn project-new"
        data-testid="new-project"
        disabled={choosingFolder || running}
        onClick={() => {
          setKind("novel");
          setProjects(undefined);
          setError(undefined);
          dialog.current?.showModal();
        }}
      >
        <Plus size={15} strokeWidth={1.5} aria-hidden="true" />
        {t("新建项目")}
      </button>
      {error && !error.kind && (
        <p className="project-error" role="alert">
          {tm(error.message)}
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
          <h2 id={titleId}>{t("新建项目")}</h2>
          <label htmlFor={kindId}>{t("项目类型")}</label>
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
            <option value="novel">{t("小说写作")}</option>
            <option value="academic">{t("学术写作")}</option>
          </select>
          {error?.kind && (
            <p className="project-error" role="alert">
              {tm(error.message)}
            </p>
          )}
          <div className="project-kind-actions">
            <button
              type="button"
              className="btn"
              disabled={choosingFolder}
              onClick={() => dialog.current?.close()}
            >
              {t("取消")}
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={choosingFolder}
              data-testid="new-project-choose-folder"
            >
              {choosingFolder ? t("正在选择…") : t("选择文件夹")}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
