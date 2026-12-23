import type { CommandResults } from "@wordhub/contracts";
import { Plus, RefreshCw, Search } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { cleanIpcError } from "../../lib/errors";
import { apiProtocolLabel, formatContextWindow } from "../../lib/models";
import { remoteModelToInput } from "./model-draft";
import type { CustomInput, RemoteModel } from "./types";

type Scan = CommandResults["settings.scanCcSwitch"];
type Candidate = Scan["candidates"][number];
type ImportResult =
  CommandResults["settings.importCcSwitch"]["results"][number];

const APP_LABELS: Record<string, string> = {
  claude: "Claude Code",
  "claude-desktop": "Claude Desktop",
  codex: "Codex",
  dsh: "DSH",
  gemini: "Gemini CLI",
  grokbuild: "Grok Build",
};
const appLabel = (app: string) => APP_LABELS[app] ?? app;

/** 单次最多渲染的模型数；网关动辄上百个，其余靠搜索定位。 */
const MAX_VISIBLE_MODELS = 150;

/** 一个候选在界面上的编辑状态，取消勾选后保留，重新勾选可继续。 */
type Draft = {
  checked: boolean;
  picked: string[];
  manual: string[];
  remote: RemoteModel[];
  fetching: boolean;
  error: string;
};

const createDraft = (candidate: Candidate): Draft => ({
  checked: false,
  picked: candidate.models,
  manual: [],
  remote: [],
  fetching: false,
  error: "",
});

export function CcSwitchImportPanel({
  encryption,
  onImported,
  onInspect,
}: {
  encryption: boolean;
  /** 至少有一项成功后调用：刷新服务商列表并选中该服务商。 */
  onImported: (providerId: string) => Promise<void>;
  onInspect: (providerId: string) => void;
}) {
  const [scan, setScan] = useState<Scan | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [results, setResults] = useState<ImportResult[]>([]);
  const [scanning, setScanning] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");

  const runScan = useCallback(async () => {
    setScanning(true);
    setError("");
    try {
      setScan(
        (await window.wordhub?.invoke("settings.scanCcSwitch", undefined)) ??
          null,
      );
    } catch (cause) {
      setError(cleanIpcError(cause));
    } finally {
      setScanning(false);
    }
  }, []);

  useEffect(() => {
    void runScan();
  }, [runScan]);

  const candidates = scan?.candidates ?? [];
  const draftOf = (candidate: Candidate) =>
    drafts[candidate.key] ?? createDraft(candidate);
  const patchDraft = (
    candidate: Candidate,
    patch: (draft: Draft) => Partial<Draft>,
  ) =>
    setDrafts((current) => {
      const draft = current[candidate.key] ?? createDraft(candidate);
      return { ...current, [candidate.key]: { ...draft, ...patch(draft) } };
    });

  const selected = candidates.filter((item) => draftOf(item).checked);
  const withoutModels = selected.filter(
    (item) => draftOf(item).picked.length === 0,
  );

  const fetchModels = async (candidate: Candidate) => {
    patchDraft(candidate, () => ({ fetching: true, error: "" }));
    try {
      const result = await window.wordhub?.invoke("settings.ccSwitchModels", {
        key: candidate.key,
      });
      const remote = result?.models ?? [];
      patchDraft(candidate, () => ({
        remote,
        error: remote.length ? "" : "接口返回了空的模型列表，请手动填写模型 ID",
      }));
    } catch (cause) {
      patchDraft(candidate, () => ({ error: cleanIpcError(cause) }));
    } finally {
      patchDraft(candidate, () => ({ fetching: false }));
    }
  };

  const toInput = (candidate: Candidate): CustomInput["models"] => {
    const { picked, remote } = draftOf(candidate);
    return picked.map((id) => {
      const found = remote.find((model) => model.id === id);
      return found ? remoteModelToInput(found) : { id };
    });
  };

  const runImport = async () => {
    setImporting(true);
    setError("");
    setResults([]);
    try {
      const done = await window.wordhub?.invoke("settings.importCcSwitch", {
        items: selected.map((item) => ({
          key: item.key,
          models: toInput(item),
        })),
      });
      const list = done?.results ?? [];
      setResults(list);
      const succeeded = new Set(
        list.filter((item) => item.ok).map((item) => item.key),
      );
      // 成功的取消勾选，失败的留着方便重试。
      setDrafts((current) =>
        Object.fromEntries(
          Object.entries(current).map(([key, draft]) => [
            key,
            succeeded.has(key) ? { ...draft, checked: false } : draft,
          ]),
        ),
      );
      const first = list.find((item) => item.ok)?.provider;
      if (first) {
        await onImported(first);
        await runScan();
      }
    } catch (cause) {
      setError(cleanIpcError(cause));
    } finally {
      setImporting(false);
    }
  };

  const nameOf = (key: string) =>
    candidates.find((item) => item.key === key)?.name ?? key;
  const firstImported = results.find((item) => item.ok)?.provider;

  return (
    <div className="ccs-panel" data-testid="ccs-panel">
      <div className="ccs-source">
        <p className="section-note" style={{ margin: 0 }}>
          只读取 CC Switch
          的配置，不会修改它。密钥导入后由系统安全存储加密保存，界面只显示末四位。
          {scan && (
            <>
              {" "}
              来源：<code className="mono">{scan.path}</code>
            </>
          )}
        </p>
        <button
          type="button"
          className="btn"
          disabled={scanning || importing}
          onClick={() => void runScan()}
        >
          <RefreshCw size={12} className={scanning ? "spin" : ""} />
          <span>{scanning ? "扫描中…" : "重新扫描"}</span>
        </button>
      </div>

      {(error || scan?.error) && (
        <p className="provider-inline-error" role="alert">
          {error || scan?.error}
        </p>
      )}
      {!encryption && (
        <p className="provider-inline-warn">
          当前系统安全存储不可用，无法加密保存密钥，因此不能导入。
        </p>
      )}

      {scan && !scan.found && (
        <div className="ccs-empty" data-testid="ccs-empty">
          <strong>没有找到 CC Switch 的配置</strong>
          <span>
            请确认本机安装过 CC Switch
            并至少打开过一次；它的数据库应位于上面的路径。没有使用 CC Switch
            的话，可以改用「预设服务商目录」或「自定义服务商」添加。
          </span>
        </div>
      )}
      {scan?.found && !scan.error && candidates.length === 0 && (
        <div className="ccs-empty">
          <strong>没有可导入的配置</strong>
          <span>CC Switch 里的配置都被跳过了，原因见下方。</span>
        </div>
      )}

      {candidates.length > 0 && (
        <ul className="ccs-list" role="list">
          {candidates.map((candidate) => (
            <CandidateItem
              key={candidate.key}
              candidate={candidate}
              draft={draftOf(candidate)}
              disabled={importing}
              onPatch={(patch) => patchDraft(candidate, patch)}
              onFetch={() => void fetchModels(candidate)}
            />
          ))}
        </ul>
      )}

      {scan && scan.skipped.length > 0 && (
        <details className="ccs-skipped" data-testid="ccs-skipped">
          <summary>已跳过 {scan.skipped.length} 个配置</summary>
          <ul role="list">
            {scan.skipped.map((item, index) => (
              <li key={`${item.app}-${item.name}-${index}`}>
                <span>
                  {item.name}（{appLabel(item.app)}）
                </span>
                <span>{item.reason}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {candidates.length > 0 && (
        <div className="ccs-footer">
          <button
            type="button"
            className="btn btn-primary"
            data-testid="ccs-import"
            disabled={
              importing ||
              !encryption ||
              selected.length === 0 ||
              withoutModels.length > 0
            }
            onClick={() => void runImport()}
          >
            {importing ? "导入中…" : `导入所选（${selected.length}）`}
          </button>
          {withoutModels.length > 0 && (
            <span className="ccs-hint" role="status">
              请先为{withoutModels.map((item) => `「${item.name}」`).join("")}
              选择至少一个模型
            </span>
          )}
        </div>
      )}

      {results.length > 0 && (
        <div className="ccs-results" role="status">
          <ul role="list">
            {results.map((item) => (
              <li
                key={item.key}
                className={`section-note ${item.ok ? "is-ok" : "is-error"}`}
                style={{ margin: 0 }}
                data-testid={`ccs-result-${item.key}`}
              >
                {nameOf(item.key)}：
                {item.ok
                  ? `${item.updated ? "已更新" : "已导入为"} ${item.provider ?? ""}`
                  : (item.message ?? "导入失败")}
              </li>
            ))}
          </ul>
          {firstImported && (
            <button
              type="button"
              className="btn"
              data-testid="ccs-inspect"
              onClick={() => onInspect(firstImported)}
            >
              查看服务商
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function CandidateItem({
  candidate,
  draft,
  disabled,
  onPatch,
  onFetch,
}: {
  candidate: Candidate;
  draft: Draft;
  disabled: boolean;
  onPatch: (patch: (draft: Draft) => Partial<Draft>) => void;
  onFetch: () => void;
}) {
  const { key } = candidate;
  return (
    <li className="ccs-item" data-testid={`ccs-candidate-${key}`}>
      <label className="ccs-item-head">
        <input
          type="checkbox"
          checked={draft.checked}
          disabled={disabled}
          data-testid={`ccs-check-${key}`}
          aria-label={`导入 ${candidate.name}`}
          onChange={(event) => {
            const { checked } = event.target;
            onPatch(() => ({ checked }));
          }}
        />
        <span className="ccs-item-info">
          <span className="ccs-item-title">
            <strong>{candidate.name}</strong>
            <span className="tag">{appLabel(candidate.app)}</span>
            <span className="tag">{apiProtocolLabel(candidate.api)}</span>
            {candidate.current && <span className="tag">当前使用</span>}
            {candidate.importedAs && (
              <span className="tag" title={`服务商 ${candidate.importedAs}`}>
                已导入
              </span>
            )}
          </span>
          <span className="ccs-item-meta">
            <code className="mono">{candidate.baseUrl}</code>
            <span>
              {candidate.keyTail
                ? `密钥末四位 ${candidate.keyTail}`
                : "密钥已填写"}
            </span>
          </span>
        </span>
      </label>
      {candidate.insecure && (
        <p className="provider-inline-warn">
          该地址使用 http 明文传输，密钥和正文可能被他人截获，请确认网络可信。
        </p>
      )}
      {draft.checked && (
        <ModelChooser
          candidate={candidate}
          draft={draft}
          disabled={disabled}
          onPatch={onPatch}
          onFetch={onFetch}
        />
      )}
    </li>
  );
}

function ModelChooser({
  candidate,
  draft,
  disabled,
  onPatch,
  onFetch,
}: {
  candidate: Candidate;
  draft: Draft;
  disabled: boolean;
  onPatch: (patch: (draft: Draft) => Partial<Draft>) => void;
  onFetch: () => void;
}) {
  const [query, setQuery] = useState("");
  const [manual, setManual] = useState("");
  const { key, name } = candidate;
  const remote = new Map(draft.remote.map((model) => [model.id, model]));
  const ids = [
    ...new Set([...draft.manual, ...candidate.models, ...remote.keys()]),
  ];
  const q = query.trim().toLowerCase();
  const matched = ids.filter((id) =>
    `${id} ${remote.get(id)?.label ?? ""}`.toLowerCase().includes(q),
  );

  const addManual = () => {
    const id = manual.trim();
    if (!id) return;
    onPatch((current) => ({
      manual: ids.includes(id) ? current.manual : [...current.manual, id],
      picked: [...new Set([...current.picked, id])],
    }));
    setManual("");
    setQuery("");
  };

  return (
    <div className="ccs-models">
      <div className="credential-row" style={{ marginTop: 0 }}>
        <button
          type="button"
          className="btn"
          data-testid={`ccs-fetch-${key}`}
          disabled={disabled || draft.fetching}
          onClick={onFetch}
        >
          <RefreshCw size={12} className={draft.fetching ? "spin" : ""} />
          <span>{draft.fetching ? "获取中…" : "获取模型列表"}</span>
        </button>
        <input
          className="text-input mono"
          value={manual}
          disabled={disabled}
          onChange={(event) => setManual(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") addManual();
          }}
          placeholder="手动填写模型 ID"
          aria-label={`为 ${name} 填写模型 ID`}
        />
        <button
          type="button"
          className="btn"
          disabled={disabled || !manual.trim()}
          onClick={addManual}
        >
          <Plus size={12} />
          <span>添加</span>
        </button>
      </div>

      {draft.error && (
        <p className="provider-inline-error" role="alert">
          {draft.error}
        </p>
      )}

      {ids.length > 8 && (
        <div className="mp-search-input-wrap" style={{ flex: "none" }}>
          <Search size={14} className="mp-search-icon" />
          <input
            className="text-input mp-search-input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={`搜索 ${ids.length} 个模型`}
            aria-label={`搜索 ${name} 的模型`}
          />
        </div>
      )}

      {ids.length > 0 && (
        <div className="remote-models-list">
          {matched.slice(0, MAX_VISIBLE_MODELS).map((id) => (
            <label key={id} className="remote-model-option">
              <input
                type="checkbox"
                checked={draft.picked.includes(id)}
                disabled={disabled}
                data-testid={`ccs-model-${key}-${id}`}
                aria-label={`选择模型 ${id}`}
                onChange={(event) => {
                  const { checked } = event.target;
                  onPatch((current) => ({
                    picked: checked
                      ? [...current.picked, id]
                      : current.picked.filter((item) => item !== id),
                  }));
                }}
              />
              <span className="mono">{id}</span>
              <span className="remote-model-meta">
                {[
                  candidate.models.includes(id) ? "配置中" : "",
                  formatContextWindow(remote.get(id)?.contextWindow),
                  remote.get(id)?.reasoning ? "思考" : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </label>
          ))}
          {matched.length === 0 && (
            <p className="section-note" style={{ margin: 0 }}>
              没有匹配的模型。
            </p>
          )}
          {matched.length > MAX_VISIBLE_MODELS && (
            <p className="section-note" style={{ margin: "6px 0 0" }}>
              已展示前 {MAX_VISIBLE_MODELS} 项（共 {matched.length}{" "}
              项匹配），请输入关键词过滤。
            </p>
          )}
        </div>
      )}

      <p className="section-note" style={{ margin: 0 }}>
        已选 {draft.picked.length} 个模型。
        {draft.picked.length === 0
          ? "请获取模型列表后勾选，或手动填写模型 ID。"
          : draft.picked.some((id) => !remote.has(id))
            ? "未从接口获取到的模型按内置目录识别能力；目录也没有的先按不支持思考导入，可稍后编辑。"
            : ""}
        {candidate.importedAs &&
          "该配置已导入过：再次导入会更新地址、协议和密钥，已有模型及其参数保持不变。"}
      </p>
    </div>
  );
}
