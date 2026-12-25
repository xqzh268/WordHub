import type { CommandResults } from "@wordhub/contracts";
import { Brain, Check, ChevronDown, Pin, Search } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { formatContextWindow, formatModelPrice } from "../lib/models";
import { t } from "../../i18n";

export type PickerProvider =
  CommandResults["settings.models"]["providers"][number];
export type PickerModel = PickerProvider["models"][number];

type PopoverRect = {
  left: number;
  width: number;
  top?: number;
  bottom?: number;
  maxHeight: number;
};

export function ModelPicker({
  providers,
  value,
  onChange,
  ariaLabel,
  placeholder = t("选择模型…"),
  compact = false,
  disabled = false,
  dataTestId,
}: {
  providers: PickerProvider[];
  value?: string;
  onChange: (providerId: string, modelId: string) => void;
  ariaLabel: string;
  placeholder?: string;
  compact?: boolean;
  disabled?: boolean;
  dataTestId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [onlyConfigured, setOnlyConfigured] = useState(false);
  const [expandedHidden, setExpandedHidden] = useState<Set<string>>(
    () => new Set(),
  );
  const [rect, setRect] = useState<PopoverRect | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const selectedParts = useMemo(() => {
    if (!value) return null;
    const slash = value.indexOf("/");
    if (slash < 1) return null;
    return {
      providerId: value.slice(0, slash),
      modelId: value.slice(slash + 1),
    };
  }, [value]);

  const currentProvider = useMemo(
    () =>
      selectedParts
        ? providers.find((p) => p.id === selectedParts.providerId)
        : undefined,
    [providers, selectedParts],
  );
  const currentModel = useMemo(
    () =>
      selectedParts && currentProvider
        ? currentProvider.models.find((m) => m.id === selectedParts.modelId)
        : undefined,
    [currentProvider, selectedParts],
  );

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const width = Math.min(
      Math.max(360, box.width),
      Math.max(280, window.innerWidth - 24),
    );
    const left = Math.max(
      12,
      Math.min(box.left, window.innerWidth - width - 12),
    );
    const spaceBelow = window.innerHeight - box.bottom - 12;
    const spaceAbove = box.top - 12;
    if (spaceBelow < 280 && spaceAbove > spaceBelow) {
      setRect({
        left,
        width,
        bottom: window.innerHeight - box.top + 6,
        maxHeight: Math.max(180, Math.min(430, spaceAbove)),
      });
    } else {
      setRect({
        left,
        width,
        top: box.bottom + 6,
        maxHeight: Math.max(180, Math.min(430, spaceBelow)),
      });
    }
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const raf = requestAnimationFrame(() => searchInputRef.current?.focus());
    const onResizeOrScroll = () => updatePosition();
    window.addEventListener("resize", onResizeOrScroll);
    window.addEventListener("scroll", onResizeOrScroll, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResizeOrScroll);
      window.removeEventListener("scroll", onResizeOrScroll, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        (target && triggerRef.current?.contains(target)) ||
        (target && popoverRef.current?.contains(target))
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const query = search.trim().toLowerCase();
  const activeProviders = useMemo(
    () =>
      providers.filter(
        (provider) =>
          !onlyConfigured || (provider.auth?.configured ?? true) === true,
      ),
    [providers, onlyConfigured],
  );

  const pinnedEntries = useMemo(() => {
    const hits: Array<{ provider: PickerProvider; model: PickerModel }> = [];
    for (const provider of activeProviders) {
      for (const model of provider.models) {
        if (!model.pinned) continue;
        if (model.visible === false && !query) continue;
        if (
          query &&
          !`${provider.label} ${provider.id} ${model.label} ${model.id}`
            .toLowerCase()
            .includes(query)
        ) {
          continue;
        }
        hits.push({ provider, model });
      }
    }
    return hits;
  }, [activeProviders, query]);

  const providerGroups = useMemo(() => {
    return activeProviders
      .map((provider) => {
        const matchesModel = (model: PickerModel) =>
          !query ||
          `${provider.label} ${provider.id} ${model.label} ${model.id}`
            .toLowerCase()
            .includes(query);

        if (query) {
          return {
            provider,
            shown: provider.models.filter(matchesModel),
            hiddenCount: 0,
          };
        }

        const expanded = expandedHidden.has(provider.id);
        const visibleOrSelected = provider.models.filter(
          (model) =>
            model.visible !== false || `${provider.id}/${model.id}` === value,
        );
        const hidden = provider.models.filter(
          (model) =>
            model.visible === false && `${provider.id}/${model.id}` !== value,
        );
        return {
          provider,
          shown: expanded
            ? [...visibleOrSelected, ...hidden]
            : visibleOrSelected,
          hiddenCount: expanded ? 0 : hidden.length,
        };
      })
      .filter((group) => group.shown.length > 0 || group.hiddenCount > 0);
  }, [activeProviders, expandedHidden, query, value]);

  const unconfigured = currentProvider?.auth?.configured === false;

  const choose = (providerId: string, modelId: string) => {
    onChange(providerId, modelId);
    setOpen(false);
  };

  const renderOption = (
    provider: PickerProvider,
    model: PickerModel,
    keyPrefix: string,
  ) => {
    const full = `${provider.id}/${model.id}`;
    const selected = full === value;
    const ctx = formatContextWindow(model.contextWindow);
    const price = formatModelPrice(model.pricing, model.pricingSource);
    return (
      <button
        key={`${keyPrefix}:${full}`}
        type="button"
        role="option"
        aria-selected={selected}
        data-model-value={full}
        className={`mp-option ${selected ? "is-selected" : ""}`}
        onClick={() => choose(provider.id, model.id)}
      >
        <span className="mp-option-main">
          <span className="mp-option-title">
            {keyPrefix === "pinned" && (
              <span className="mp-provider-chip">{provider.label}</span>
            )}
            <strong>{model.label}</strong>
            {model.pinned && (
              <Pin size={11} className="mp-pin-icon" aria-label={t("已置顶")} />
            )}
            {model.visible === false && (
              <span className="mp-tag-hidden">{t("已隐藏")}</span>
            )}
          </span>
          {selected && <Check size={14} className="mp-check" />}
        </span>
        <span className="mp-option-meta">
          <code className="mono">{model.id}</code>
          <span className="mp-meta-right">
            {ctx && <span>{ctx}</span>}
            {price && (
              <span
                className={
                  model.pricingSource === "unknown" ? "mp-price-unknown" : ""
                }
              >
                {price}
              </span>
            )}
            {model.supportsReasoning && (
              <span className="mp-reason-badge" title={t("支持思考模式")}>
                <Brain size={11} />
                {t("思考")}
              </span>
            )}
          </span>
        </span>
      </button>
    );
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`model-picker-trigger ${compact ? "is-compact" : ""} ${unconfigured ? "is-unconfigured" : ""}`}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        data-testid={dataTestId}
        data-value={value ?? ""}
        disabled={disabled}
        onClick={() => {
          setSearch("");
          setOpen((current) => !current);
        }}
      >
        {currentModel && currentProvider ? (
          <span className="mp-trigger-body">
            <span className="mp-provider-tag">{currentProvider.label}</span>
            <span className="mp-model-name" title={currentModel.id}>
              {currentModel.label}
            </span>
            {!compact && currentModel.contextWindow > 0 && (
              <span className="mp-cap mono">
                {formatContextWindow(currentModel.contextWindow)}
              </span>
            )}
            {!compact && currentModel.supportsReasoning && (
              <Brain
                size={12}
                className="mp-trigger-brain"
                aria-label={t("支持思考")}
              />
            )}
            {unconfigured && (
              <span
                className="mp-warn-pill"
                title={t("该服务商尚未配置 API 密钥，运行时会失败")}
              >
                {t("未配密钥")}
              </span>
            )}
          </span>
        ) : value ? (
          <span className="mp-trigger-body">
            <span className="mp-model-name mono">{value}</span>
          </span>
        ) : (
          <span className="mp-placeholder">{placeholder}</span>
        )}
        <ChevronDown size={14} className="mp-caret" aria-hidden="true" />
      </button>

      {open &&
        rect &&
        createPortal(
          <div
            ref={popoverRef}
            className="model-picker-popover selectable"
            data-testid="model-picker-popover"
            style={{
              left: rect.left,
              width: rect.width,
              maxHeight: rect.maxHeight,
              ...(rect.top !== undefined ? { top: rect.top } : {}),
              ...(rect.bottom !== undefined ? { bottom: rect.bottom } : {}),
            }}
          >
            <div className="mp-search-bar">
              <div className="mp-search-input-wrap">
                <Search size={14} className="mp-search-icon" />
                <input
                  ref={searchInputRef}
                  className="text-input mp-search-input"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={t("搜索服务商、模型名称或 ID…")}
                  aria-label={t("搜索可选模型")}
                />
              </div>
              <label className="toggle-row mp-auth-filter">
                <input
                  type="checkbox"
                  checked={onlyConfigured}
                  onChange={(event) => setOnlyConfigured(event.target.checked)}
                />
                <span>{t("仅已配密钥")}</span>
              </label>
            </div>

            <div className="mp-list" role="listbox" aria-label={ariaLabel}>
              {pinnedEntries.length > 0 && (
                <div className="mp-group" data-testid="mp-group-pinned">
                  <div className="mp-group-head">
                    <span>
                      <Pin size={11} style={{ marginRight: 4 }} />
                      {t("常用模型")}
                    </span>
                    <span>{pinnedEntries.length}</span>
                  </div>
                  {pinnedEntries.map(({ provider, model }) =>
                    renderOption(provider, model, "pinned"),
                  )}
                </div>
              )}

              {providerGroups.map(({ provider, shown, hiddenCount }) => {
                const authed = provider.auth?.configured;
                return (
                  <div
                    className="mp-group"
                    key={provider.id}
                    data-testid={`mp-group-${provider.id}`}
                  >
                    <div className="mp-group-head">
                      <span>{provider.label}</span>
                      {provider.auth && (
                        <span
                          className={`mp-group-auth ${authed ? "is-ok" : "is-warn"}`}
                        >
                          {authed ? t("密钥就绪") : t("未配密钥")}
                        </span>
                      )}
                    </div>
                    {shown.map((model) =>
                      renderOption(provider, model, `grp-${provider.id}`),
                    )}
                    {hiddenCount > 0 && (
                      <button
                        type="button"
                        className="mp-expand-hidden"
                        onClick={() =>
                          setExpandedHidden((current) => {
                            const next = new Set(current);
                            next.add(provider.id);
                            return next;
                          })
                        }
                      >
                        {t("展开其余 {n} 个隐藏模型", {
                          n: hiddenCount,
                        })}
                      </button>
                    )}
                  </div>
                );
              })}

              {pinnedEntries.length === 0 && providerGroups.length === 0 && (
                <p className="mp-empty">
                  {t("没有匹配当前筛选条件的可用模型。")}
                </p>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
