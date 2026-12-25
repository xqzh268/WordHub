import type { PreviewSession } from "../state/instant-preview";
import { createPortal } from "react-dom";
import { StreamLanguage } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import type { LatexDiagnosticLocationPayload } from "@wordhub/contracts";
import { basicSetup } from "codemirror";
import { RefreshCw, Save, LocateFixed } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  attachSource,
  editSource,
  isSourceDirty,
  loadSource,
  saveSource,
  useSourceBuffer,
} from "../state/latex-source";
import { t, tm } from "../../i18n";

const latexLanguage = StreamLanguage.define(stex);

const editorTheme = EditorView.theme({
  "&": {
    backgroundColor: "var(--paper)",
    color: "var(--ink-1)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { font: "var(--type-code)" },
  ".cm-content": { padding: "12px 0", caretColor: "var(--ink-1)" },
  ".cm-line": { padding: "0 12px" },
  ".cm-gutters": {
    backgroundColor: "transparent",
    border: "0",
    color: "var(--ink-3)",
  },
  ".cm-activeLine, .cm-activeLineGutter": {
    backgroundColor: "color-mix(in srgb, var(--soft) 60%, transparent)",
  },
});

type SourceProps = {
  session: PreviewSession;
  projectId: string;
  path: string;
  onJumpToPdf: (location: LatexDiagnosticLocationPayload) => void;
  sourceJump?: LatexDiagnosticLocationPayload;
  onJumpComplete: (location: LatexDiagnosticLocationPayload) => void;
};

function SourceCodeMirror({
  session,
  initialText,
  onCursor,
  path,
  projectId,
  sourceKey,
  readOnly,
  sourceJump,
  onJumpToPdf,
  onJumpComplete,
}: SourceProps & {
  initialText: string;
  onCursor: (cursor: { line: number; column: number }) => void;
  sourceKey: string;
  readOnly: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(null);
  const openingText = useRef(initialText);
  const readOnlyMode = useMemo(() => new Compartment(), []);

  useLayoutEffect(() => {
    if (!host.current) return;
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: openingText.current,
        extensions: [
          keymap.of([
            {
              key: "Mod-s",
              run: () => {
                void saveSource(sourceKey, projectId, path);
                return true;
              },
            },
          ]),
          basicSetup,
          EditorView.lineWrapping,
          latexLanguage,
          editorTheme,
          readOnlyMode.of(EditorState.readOnly.of(false)),
          EditorView.contentAttributes.of({
            "aria-label": t("LaTeX 源码编辑器"),
            spellcheck: "false",
          }),
          EditorView.updateListener.of((update) => {
            if (update.selectionSet || update.docChanged) {
              const head = update.state.selection.main.head;
              const line = update.state.doc.lineAt(head);
              onCursor({ line: line.number, column: head - line.from + 1 });
            }
            if (update.docChanged) {
              session.change(
                path,
                update.startState.doc,
                update.state.doc,
                update.state.selection.main.head,
              );
              editSource(sourceKey, update.state.doc.toString());
            }
          }),
          EditorView.domEventHandlers({
            click: (event, editor) => {
              if (editor.state.readOnly) return false;
              const position = editor.posAtCoords({
                x: event.clientX,
                y: event.clientY,
              });
              if (position === null) return false;
              onJumpToPdf({
                relativePath: path,
                line: editor.state.doc.lineAt(position).number,
              });
              return false;
            },
          }),
        ],
      }),
    });
    view.current = editor;
    onCursor({ line: 1, column: 1 });
    return () => {
      view.current = null;
      session.clear(session.store.getState().edit);
      editor.destroy();
    };
  }, [
    session,
    onCursor,
    onJumpToPdf,
    path,
    projectId,
    readOnlyMode,
    sourceKey,
  ]);

  useLayoutEffect(() => {
    view.current?.dispatch({
      effects: readOnlyMode.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    });
  }, [readOnly, readOnlyMode]);

  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor || !sourceJump || readOnly) return;
    const { doc } = editor.state;
    const position = doc.line(Math.min(sourceJump.line, doc.lines)).from;
    editor.dispatch({
      selection: { anchor: position },
      effects: EditorView.scrollIntoView(position, { y: "center" }),
    });
    editor.focus();
    onJumpComplete(sourceJump);
  }, [onJumpComplete, readOnly, sourceJump]);

  return <div className="latex-editor" data-testid="latex-editor" ref={host} />;
}

export function LatexSourceEditor({
  session,
  actions,
  status,
  revealPdf,
  projectId,
  path,
  onJumpToPdf,
  sourceJump,
  onJumpComplete,
}: SourceProps & {
  actions: HTMLDivElement | null;
  status: HTMLDivElement | null;
  revealPdf: () => void;
}) {
  const [cursor, setCursor] = useState({ line: 1, column: 1 });
  const sourceKey = JSON.stringify([projectId, path]);
  const buffer = useSourceBuffer(sourceKey);
  const [confirmReload, setConfirmReload] = useState(false);

  useEffect(
    () => attachSource(sourceKey, projectId, path),
    [sourceKey, projectId, path],
  );

  const document = buffer?.document;
  const dirty = isSourceDirty(buffer);
  const loading = buffer?.operation === "loading";
  const saving = buffer?.operation === "saving";
  const conflict = buffer?.conflict;
  const saveStatus = saving
    ? "saving"
    : conflict
      ? "conflict"
      : dirty
        ? "dirty"
        : "saved";
  const saveMessage = {
    saving: t("保存中…"),
    conflict: t("保存冲突"),
    dirty: t("未保存"),
    saved: t("已保存"),
  }[saveStatus];

  const reload = () => {
    setConfirmReload(false);
    void loadSource(sourceKey, projectId, path);
  };

  return (
    <>
      {status &&
        document &&
        createPortal(
          <>
            <span
              className="latex-save-status"
              role="status"
              data-testid="latex-save-status"
              data-status={saveStatus}
            >
              {saveMessage}
            </span>
            <span>
              {t("行 {line} · 列 {column}", {
                line: cursor.line,
                column: cursor.column,
              })}
            </span>
            <span>UTF-8</span>
          </>,
          status,
        )}
      {actions &&
        createPortal(
          <>
            <button
              className="btn"
              type="button"
              data-testid="sync-source-button"
              disabled={!document || loading || saving || confirmReload}
              title={t("跳到 PDF")}
              aria-label={t("跳到 PDF")}
              onClick={() => {
                revealPdf();
                onJumpToPdf({ relativePath: path, line: cursor.line });
              }}
            >
              <LocateFixed size={15} />
            </button>
            {document && (
              <>
                {dirty && <span className="dirty-dot" title={t("未保存")} />}{" "}
                <button
                  className="btn"
                  title={t("保存 (Ctrl+S)")}
                  aria-label={t("保存")}
                  type="button"
                  data-testid="latex-save"
                  disabled={
                    !dirty ||
                    Boolean(conflict) ||
                    saving ||
                    loading ||
                    confirmReload
                  }
                  onClick={() => void saveSource(sourceKey, projectId, path)}
                >
                  <Save size={14} aria-hidden="true" />
                </button>
              </>
            )}
            <button
              className="btn"
              type="button"
              title={t("重新加载")}
              aria-label={t("重新加载")}
              data-testid="latex-reload"
              disabled={saving || loading || confirmReload}
              onClick={() => (dirty ? setConfirmReload(true) : reload())}
            >
              <RefreshCw size={14} aria-hidden="true" />
            </button>
          </>,
          actions,
        )}
      {conflict && (
        <p
          className="latex-editor-notice"
          role="alert"
          data-testid="latex-save-conflict"
        >
          {t("磁盘上的文件已有更改，当前草稿已保留。可以复制草稿后重新加载。")}
        </p>
      )}
      {confirmReload && (
        <div className="latex-editor-notice latex-reload-notice">
          <p>{t("重新加载会放弃此文件的未保存更改。")}</p>
          <button
            className="btn"
            type="button"
            onClick={() => setConfirmReload(false)}
          >
            {t("取消")}
          </button>
          <button
            className="btn"
            type="button"
            data-testid="latex-reload-confirm"
            onClick={reload}
          >
            {t("放弃更改并重新加载")}
          </button>
        </div>
      )}
      {buffer?.error && (
        <p className="project-error latex-editor-notice" role="alert">
          {tm(buffer.error)}
        </p>
      )}
      {document ? (
        <SourceCodeMirror
          session={session}
          onCursor={setCursor}
          key={document.version}
          initialText={document.text}
          path={path}
          projectId={projectId}
          sourceKey={sourceKey}
          readOnly={loading || confirmReload}
          onJumpToPdf={onJumpToPdf}
          sourceJump={sourceJump}
          onJumpComplete={onJumpComplete}
        />
      ) : (
        <div className="latex-editor-empty">
          {buffer?.error ? t("无法打开源码文件。") : t("正在读取源码…")}
        </div>
      )}
    </>
  );
}
