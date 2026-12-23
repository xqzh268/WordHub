import { readFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_MANUSCRIPT_DIR, manuscriptGlob } from "@wordhub/academic";
import {
  DEFAULT_PROJECT_KIND,
  isProjectKind,
  type ProjectKind,
} from "@wordhub/contracts";
import { loadAcademicConfig } from "../academic/config.js";
import { AgentRegistry } from "../agents/registry.js";
import type { ProjectService } from "../projects/service.js";
import type {
  AgentDefinition,
  ContextWindowSource,
  ModelCatalogEntry,
  ModelConfig,
  ModelRef,
  ProviderConfig,
  ReasoningLevel,
} from "../types.js";
import {
  automaticContext,
  buildCatalogModels,
  catalogEntry,
  CONTEXT_WINDOW_SOURCES,
  customConfig,
  defaultApiForPreset,
  defaultBaseUrlForPreset,
  healCatalogEntry,
  healContextSource,
  isUserDefined,
  listPresets,
  normalizeHttpBaseUrl,
  presetConfig,
  presetModels,
  createRuntimeModels,
  REASONING_LEVELS,
  type CustomProviderInput,
} from "./providers.js";
import { loadModelConfig, ModelResolver } from "./resolver.js";

export type UpdateProviderInput = {
  id: string;
  baseUrl?: string | null;
  extraModels?: CustomProviderInput["models"];
  visibleModels?: string[] | null;
  pinnedModels?: string[];
};

export type SetModelContextInput = {
  provider: string;
  model: string;
  /** null 表示恢复自动：目录值，没有则用默认值。 */
  contextWindow: number | null;
  source?: ContextWindowSource;
};

const MAX_CONTEXT_WINDOW = 100_000_000;

/** DeepSeek是默认服务商，始终存在，不能删除。 */
export const DEFAULT_PROVIDER = "deepseek";

export function liveModels() {
  return createRuntimeModels();
}
export function builtinModelConfig(): ModelConfig {
  const models = liveModels();
  const entries = ["deepseek-v4-pro", "deepseek-flash"].map((id) => {
    const model = models.getModel(DEFAULT_PROVIDER, id);
    if (!model) throw new Error(`Pi未提供内置模型${id}`);
    return catalogEntry(model);
  });
  return {
    schemaVersion: 1,
    defaults: { provider: "deepseek", id: "deepseek-flash", reasoning: "low" },
    providers: [
      {
        id: DEFAULT_PROVIDER,
        label: "DeepSeek",
        kind: "builtin",
        enabled: true,
        models: entries,
      },
    ],
  };
}
export type BuiltinAgentRoots = string | Record<ProjectKind, string>;

const normalizeFolder = (folder: string): string =>
  process.platform === "win32"
    ? path.resolve(folder).toLowerCase()
    : path.resolve(folder);

/** 目录更新后模型可能不再支持Agent保存的档位：就近取可用档位（先向上再向下），不让运行直接失败。 */
function withSupportedReasoning(config: ModelConfig, ref: ModelRef): ModelRef {
  const model = config.providers
    .find((item) => item.id === ref.provider)
    ?.models.find((item) => item.id === ref.id);
  const supported = model?.supportedReasoning;
  if (
    !model?.supportsReasoning ||
    !supported?.length ||
    supported.includes(ref.reasoning)
  )
    return ref;
  const index = REASONING_LEVELS.indexOf(ref.reasoning);
  const reasoning = [
    ...REASONING_LEVELS.slice(index + 1),
    ...REASONING_LEVELS.slice(0, Math.max(0, index)).reverse(),
  ].find((level) => supported.includes(level));
  return reasoning ? { ...ref, reasoning } : ref;
}

export class ModelSettings {
  private readonly builtinRoots: Record<ProjectKind, string>;
  constructor(
    private readonly projects: ProjectService,
    builtinRoot: BuiltinAgentRoots,
  ) {
    this.builtinRoots =
      typeof builtinRoot === "string"
        ? { novel: builtinRoot, academic: builtinRoot }
        : builtinRoot;
  }
  /** 默认（小说）内置 Agent 目录，兼容未传项目路径的旧调用方。 */
  get agentRoot(): string {
    return this.builtinRoots.novel;
  }
  async projectKindFor(projectPath?: string): Promise<ProjectKind> {
    if (!projectPath) return DEFAULT_PROJECT_KIND;
    const normalized = normalizeFolder(projectPath);
    const indexed = this.projects
      .recent()
      .find((record) => normalizeFolder(record.folderPath) === normalized);
    if (indexed) return indexed.kind;
    const descriptor = await readFile(
      path.join(projectPath, ".wordhub/project.json"),
      "utf8",
    )
      .then((text) => JSON.parse(text) as { kind?: unknown })
      .catch(() => undefined);
    return isProjectKind(descriptor?.kind)
      ? descriptor.kind
      : DEFAULT_PROJECT_KIND;
  }
  async agentRootFor(projectPath?: string): Promise<string> {
    const kind = await this.projectKindFor(projectPath);
    return this.builtinRoots[kind];
  }
  /** 对 models.json 的读改写逐个进行，避免同时保存时互相覆盖。 */
  private writes: Promise<unknown> = Promise.resolve();
  private queued<T>(task: () => Promise<T>): Promise<T> {
    const result = this.writes.then(task);
    this.writes = result.catch(() => undefined);
    return result;
  }
  private get globalFile(): string {
    return path.join(this.projects.storageRoot, "models.json");
  }
  /**
   * 预设Provider只在文件里记一条，模型清单每次从Pi目录读取并合并用户追加模型。
   * 自定义Provider里价格未知的模型，目录后来收录时在内存里补上价格与档位；
   * 旧配置缺少的上下文来源也只在内存里推断，都不写回文件。
   */
  private hydrate(config: ModelConfig): ModelConfig {
    return {
      ...config,
      providers: config.providers.map((provider) => {
        if (isUserDefined(provider))
          return {
            ...provider,
            models: provider.models.map((model) =>
              healContextSource(healCatalogEntry(model, provider.api)),
            ),
          };
        const base = (
          provider.models.length === 0
            ? presetModels(provider.id)
            : provider.models
        ).map((model): ModelCatalogEntry => {
          const override = provider.contextOverrides?.[model.id];
          return {
            ...model,
            contextWindow: override?.value ?? model.contextWindow,
            contextWindowSource: override?.source ?? "catalog",
          };
        });
        const extras = (provider.extraModels ?? []).map(healContextSource);
        if (extras.length === 0) return { ...provider, models: base };
        const merged = [...base];
        const indexById = new Map(merged.map((m, i) => [m.id, i]));
        for (const extra of extras) {
          const idx = indexById.get(extra.id);
          if (idx !== undefined) merged[idx] = extra;
          else merged.push(extra);
        }
        return { ...provider, models: merged };
      }),
    };
  }
  async config(projectPath?: string): Promise<ModelConfig> {
    const global = await loadModelConfig(this.globalFile, builtinModelConfig());
    return this.hydrate(
      projectPath
        ? await loadModelConfig(
            path.join(projectPath, ".wordhub/models.json"),
            global,
          )
        : global,
    );
  }
  /** 用户自己维护的全局models.json，不含内置默认。 */
  private async userConfig(): Promise<ModelConfig> {
    return readFile(this.globalFile, "utf8")
      .then((text) => JSON.parse(text) as ModelConfig)
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return builtinModelConfig();
        throw error;
      });
  }
  private async saveUserConfig(providers: ProviderConfig[]): Promise<void> {
    const current = await this.userConfig();
    await this.projects.saveJson(this.globalFile, {
      schemaVersion: 1,
      defaults: current.defaults,
      providers,
    });
  }
  async presets() {
    const config = await this.config();
    const added = new Set(config.providers.map((item) => item.id));
    return listPresets().map((preset) => ({
      ...preset,
      added: added.has(preset.id),
    }));
  }
  async addPreset(id: string): Promise<void> {
    return this.queued(async () => {
      const current = await this.userConfig();
      const entry = presetConfig(id);
      await this.saveUserConfig([
        ...current.providers.filter((item) => item.id !== id),
        entry,
      ]);
    });
  }
  /** replace为真时覆盖同ID的自定义Provider（编辑）；预设和默认服务商不能被覆盖。 */
  async addCustom(input: CustomProviderInput, replace = false): Promise<void> {
    return this.queued(async () => {
      const current = await this.userConfig();
      const existing = current.providers.find((item) => item.id === input.id);
      if (input.id === DEFAULT_PROVIDER || (existing && !replace))
        throw new Error(`Provider ID已存在：${input.id}`);
      if (existing && !isUserDefined(existing))
        throw new Error(`${input.id}是预设服务商，不能用自定义配置覆盖`);
      const base = customConfig(input);
      const nextIds = base.models.map((m) => m.id);
      const nextIdSet = new Set(nextIds);
      const oldIdSet = new Set(existing?.models.map((m) => m.id) ?? []);
      const addedIds = nextIds.filter((id) => !oldIdSet.has(id));
      let visibleModels: string[] | undefined;
      if (existing?.visibleModels) {
        const kept = existing.visibleModels.filter((id) => nextIdSet.has(id));
        const mergedVisible = [...new Set([...kept, ...addedIds])];
        if (mergedVisible.length > 0 && mergedVisible.length < nextIds.length) {
          visibleModels = mergedVisible;
        }
      }
      const pinnedModels = existing?.pinnedModels?.filter((id) =>
        nextIdSet.has(id),
      );
      const origin = base.origin ?? existing?.origin;
      const entry: ProviderConfig = {
        ...base,
        ...(origin ? { origin } : {}),
        enabled: existing?.enabled ?? true,
        ...(visibleModels ? { visibleModels } : {}),
        ...(pinnedModels?.length ? { pinnedModels } : {}),
      };
      await this.saveUserConfig(
        existing
          ? current.providers.map((item) =>
              item.id === input.id ? entry : item,
            )
          : [...current.providers, entry],
      );
    });
  }

  /** 更新服务商的配置：支持预设覆写 Base URL / 追加自定义模型，以及任意服务商管理可见性与置顶。 */
  async updateProvider(
    input: UpdateProviderInput,
    projectPath?: string,
  ): Promise<void> {
    return this.queued(async () => {
      const current = await this.userConfig();
      const existing =
        current.providers.find((item) => item.id === input.id) ??
        (input.id === DEFAULT_PROVIDER
          ? builtinModelConfig().providers.find((item) => item.id === input.id)
          : undefined);
      if (!existing) throw new Error(`没有这个服务商：${input.id}`);

      const next: ProviderConfig = { ...existing };
      const beforeBase =
        next.kind === "builtin" && next.models.length === 0
          ? presetModels(next.id)
          : next.models;
      const beforeAllIds = new Set([
        ...beforeBase.map((m) => m.id),
        ...(existing.extraModels ?? []).map((m) => m.id),
      ]);

      if (input.baseUrl !== undefined) {
        if (isUserDefined(next)) {
          throw new Error("自定义服务商请通过编辑配置修改接口地址");
        }
        if (input.baseUrl === null || input.baseUrl.trim() === "") {
          const official = defaultBaseUrlForPreset(next.id);
          if (official) next.baseUrl = official;
          else delete next.baseUrl;
        } else {
          next.baseUrl = normalizeHttpBaseUrl(input.baseUrl);
        }
      }

      if (input.extraModels !== undefined) {
        if (isUserDefined(next)) {
          throw new Error("自定义服务商请通过编辑配置修改模型列表");
        }
        const builtExtras = buildCatalogModels(input.extraModels, {
          api: defaultApiForPreset(next.id),
          provider: next.id,
        });
        const baseCatalogIds = new Set(beforeBase.map((m) => m.id));
        const newExtraIdSet = new Set(builtExtras.map((m) => m.id));
        const removedIds = (existing.extraModels ?? [])
          .map((m) => m.id)
          .filter((id) => !baseCatalogIds.has(id) && !newExtraIdSet.has(id));
        if (removedIds.length > 0) {
          const users = (await this.definitions(projectPath)).definitions
            .filter(
              (def) =>
                def.model.provider === next.id &&
                removedIds.includes(def.model.id),
            )
            .map((def) => def.displayName ?? def.name);
          if (users.length > 0) {
            throw new Error(
              `${users.join("、")}正在使用要删除的模型，请先在“模型分配”里改用其他模型后再删除`,
            );
          }
        }
        if (builtExtras.length > 0) next.extraModels = builtExtras;
        else delete next.extraModels;
      }

      const afterAllIds = [
        ...new Set([
          ...beforeBase.map((m) => m.id),
          ...(next.extraModels ?? []).map((m) => m.id),
        ]),
      ];
      const afterAllIdSet = new Set(afterAllIds);

      if (input.visibleModels === null) {
        delete next.visibleModels;
      } else if (input.visibleModels !== undefined) {
        const clean = [
          ...new Set(
            input.visibleModels
              .map((id) => id.trim())
              .filter((id) => afterAllIdSet.has(id)),
          ),
        ];
        if (clean.length === 0) throw new Error("至少需要保留一个可见模型");
        if (clean.length >= afterAllIds.length) delete next.visibleModels;
        else next.visibleModels = clean;
      } else if (next.visibleModels) {
        const addedExtraIds = (next.extraModels ?? [])
          .map((m) => m.id)
          .filter((id) => !beforeAllIds.has(id));
        const mergedVisible = [
          ...new Set([
            ...next.visibleModels.filter((id) => afterAllIdSet.has(id)),
            ...addedExtraIds,
          ]),
        ];
        if (
          mergedVisible.length === 0 ||
          mergedVisible.length >= afterAllIds.length
        ) {
          delete next.visibleModels;
        } else {
          next.visibleModels = mergedVisible;
        }
      }

      if (input.pinnedModels !== undefined) {
        const cleanPinned = [
          ...new Set(
            input.pinnedModels
              .map((id) => id.trim())
              .filter((id) => afterAllIdSet.has(id)),
          ),
        ];
        if (cleanPinned.length > 0) next.pinnedModels = cleanPinned;
        else delete next.pinnedModels;
      } else if (next.pinnedModels) {
        const cleanPinned = next.pinnedModels.filter((id) =>
          afterAllIdSet.has(id),
        );
        if (cleanPinned.length > 0) next.pinnedModels = cleanPinned;
        else delete next.pinnedModels;
      }

      const updated = current.providers.some((item) => item.id === input.id)
        ? current.providers.map((item) => (item.id === input.id ? next : item))
        : input.id === DEFAULT_PROVIDER
          ? [next, ...current.providers]
          : [...current.providers, next];
      await this.saveUserConfig(updated);
    });
  }
  /** 删除Provider，并清除指向它的逐Agent模型设置。 */
  async removeProvider(id: string, projectPath?: string): Promise<void> {
    return this.queued(async () => {
      if (id === DEFAULT_PROVIDER) throw new Error("默认服务商不能删除");
      const current = await this.userConfig();
      await this.saveUserConfig(
        current.providers.filter((item) => item.id !== id),
      );
      for (const scope of projectPath
        ? [undefined, projectPath]
        : [undefined]) {
        const overrides = await this.overrides(scope);
        const kept = Object.fromEntries(
          Object.entries(overrides).filter(([, ref]) => ref.provider !== id),
        );
        if (Object.keys(kept).length !== Object.keys(overrides).length)
          await this.projects.saveJson(
            scope
              ? path.join(scope, ".wordhub/agent-models.json")
              : path.join(this.projects.storageRoot, "agent-models.json"),
            kept,
          );
      }
    });
  }
  /** 启用或停用服务商；仍有Agent在用时不能停用，避免运行时才报“模型未启用”。 */
  async setEnabled(
    id: string,
    enabled: boolean,
    projectPath?: string,
  ): Promise<void> {
    return this.queued(async () => {
      const current = await this.userConfig();
      const existing =
        current.providers.find((item) => item.id === id) ??
        (id === DEFAULT_PROVIDER
          ? builtinModelConfig().providers.find((item) => item.id === id)
          : undefined);
      if (!existing) throw new Error(`没有这个服务商：${id}`);
      if (!enabled) {
        const users = (await this.definitions(projectPath)).definitions
          .filter((definition) => definition.model.provider === id)
          .map((definition) => definition.displayName ?? definition.name);
        if (users.length > 0)
          throw new Error(
            `${users.join("、")}正在使用该服务商的模型，请先在“模型分配”里改用其他模型再停用`,
          );
      }
      const entry = { ...existing, enabled };
      await this.saveUserConfig(
        current.providers.some((item) => item.id === id)
          ? current.providers.map((item) => (item.id === id ? entry : item))
          : [entry, ...current.providers],
      );
    });
  }
  /** 修改已保存模型的上下文长度。 */
  async setModelContext(input: SetModelContextInput): Promise<void> {
    return this.queued(async () => {
      const { contextWindow, source = "user" } = input;
      if (
        contextWindow !== null &&
        (!Number.isInteger(contextWindow) ||
          contextWindow < 1 ||
          contextWindow > MAX_CONTEXT_WINDOW)
      )
        throw new Error(`上下文长度必须是1到${MAX_CONTEXT_WINDOW}之间的整数`);
      if (!CONTEXT_WINDOW_SOURCES.includes(source))
        throw new Error("上下文来源无效");
      const current = await this.userConfig();
      const existing =
        current.providers.find((item) => item.id === input.provider) ??
        (input.provider === DEFAULT_PROVIDER
          ? builtinModelConfig().providers[0]
          : undefined);
      if (!existing) throw new Error(`没有这个服务商：${input.provider}`);

      const patch = (models: ModelCatalogEntry[] | undefined) =>
        models?.some((item) => item.id === input.model)
          ? models.map((item) =>
              item.id === input.model
                ? {
                    ...item,
                    ...(contextWindow === null
                      ? automaticContext(item.id)
                      : { contextWindow, contextWindowSource: source }),
                  }
                : item,
            )
          : undefined;
      const missing = () =>
        new Error(`服务商${existing.label}没有这个模型：${input.model}`);
      const next: ProviderConfig = { ...existing };
      if (isUserDefined(next)) {
        const models = patch(next.models);
        if (!models) throw missing();
        next.models = models;
      } else {
        const extraModels = patch(next.extraModels);
        if (extraModels) next.extraModels = extraModels;
        else {
          const base = next.models.length ? next.models : presetModels(next.id);
          if (!base.some((item) => item.id === input.model)) throw missing();
          const overrides = { ...next.contextOverrides };
          if (contextWindow === null) delete overrides[input.model];
          else overrides[input.model] = { value: contextWindow, source };
          if (Object.keys(overrides).length > 0)
            next.contextOverrides = overrides;
          else delete next.contextOverrides;
        }
      }
      await this.saveUserConfig(
        current.providers.some((item) => item.id === next.id)
          ? current.providers.map((item) => (item.id === next.id ? next : item))
          : [next, ...current.providers],
      );
    });
  }
  private decorateModels(provider: ProviderConfig) {
    const extraIds = new Set((provider.extraModels ?? []).map((m) => m.id));
    const visibleSet = provider.visibleModels
      ? new Set(provider.visibleModels)
      : undefined;
    const pinnedSet = new Set(provider.pinnedModels ?? []);
    return provider.models.map((model) => ({
      ...model,
      visible: !visibleSet || visibleSet.has(model.id),
      pinned: pinnedSet.has(model.id),
      isExtra: !isUserDefined(provider) && extraIds.has(model.id),
    }));
  }

  /** 已配置的Provider清单（含预设与自定义完整信息），供设置页展示与管理。 */
  async providerList(projectPath?: string) {
    const config = await this.config(projectPath);
    return config.providers.map((provider) => {
      const userDefined = isUserDefined(provider);
      const defaultBaseUrl = userDefined
        ? undefined
        : defaultBaseUrlForPreset(provider.id);
      const models = this.decorateModels(provider);
      return {
        id: provider.id,
        label: provider.label,
        kind: provider.kind,
        enabled: provider.enabled,
        baseUrl: provider.baseUrl ?? defaultBaseUrl,
        defaultBaseUrl,
        api: provider.api ?? defaultApiForPreset(provider.id),
        modelCount: models.length,
        visibleCount: models.filter((m) => m.visible).length,
        removable: provider.id !== DEFAULT_PROVIDER,
        userDefined,
        visibleModels: provider.visibleModels,
        pinnedModels: provider.pinnedModels,
        models,
        ...(provider.origin ? { origin: provider.origin } : {}),
      };
    });
  }
  private async overrides(
    projectPath?: string,
  ): Promise<Record<string, ModelRef>> {
    const file = projectPath
      ? path.join(projectPath, ".wordhub/agent-models.json")
      : path.join(this.projects.storageRoot, "agent-models.json");
    return readFile(file, "utf8")
      .then((text) => JSON.parse(text) as Record<string, ModelRef>)
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return {};
        throw error;
      });
  }
  async definitions(projectPath?: string) {
    const kind = await this.projectKindFor(projectPath);
    const registry = new AgentRegistry(this.builtinRoots[kind]);
    const definitions = await registry.load(projectPath);
    const global = await this.overrides();
    const project = projectPath ? await this.overrides(projectPath) : {};
    const defaultManuscriptGlob = manuscriptGlob(DEFAULT_MANUSCRIPT_DIR);
    const targetManuscriptGlob =
      kind === "academic" && projectPath
        ? manuscriptGlob((await loadAcademicConfig(projectPath)).manuscriptDir)
        : defaultManuscriptGlob;
    const configured = [...definitions.values()].map((definition) => ({
      ...definition,
      writeScopes:
        kind === "academic" &&
        targetManuscriptGlob !== defaultManuscriptGlob &&
        definition.writeScopes?.length
          ? definition.writeScopes.map((scope) =>
              scope === defaultManuscriptGlob ? targetManuscriptGlob : scope,
            )
          : definition.writeScopes,
      model:
        project[definition.name] ?? global[definition.name] ?? definition.model,
    }));
    return {
      definitions: configured,
      errors: [...registry.getErrors().values()],
      warnings: [...registry.getWarnings().values()],
    };
  }
  async resolve(input: {
    agentId?: string;
    projectPath?: string;
    model?: string;
    reasoning?: string;
  }) {
    const config = await this.config(input.projectPath);
    const registry = await this.definitions(input.projectPath);
    const definition = registry.definitions.find(
      (agent) => agent.name === (input.agentId ?? "planner"),
    );
    if (!definition)
      throw new Error(
        `Agent不存在或配置无效：${input.agentId ?? "planner"}；${registry.errors.join("；")}`,
      );
    const message =
      input.model || input.reasoning
        ? {
            id: input.model,
            reasoning: input.reasoning as ReasoningLevel | undefined,
          }
        : undefined;
    const ref = new ModelResolver(config).resolve({
      message,
      // 本次消息另选模型时，保存的档位属于原模型，不在这里换算。
      agent: input.model
        ? definition
        : {
            ...definition,
            model: withSupportedReasoning(config, definition.model),
          },
      global: config.defaults,
    });
    return { definition, ref, config };
  }
  async view(projectPath?: string) {
    const config = await this.config(projectPath);
    const registry = await this.definitions(projectPath);
    const globalOverrides = await this.overrides();
    const projectOverrides = projectPath
      ? await this.overrides(projectPath)
      : {};
    return {
      agents: registry.definitions.map((definition) => ({
        id: definition.name,
        displayName: definition.displayName,
        description: definition.description,
        avatar: definition.avatar,
        model: definition.model,
        modelScope:
          projectPath && definition.name in projectOverrides
            ? ("project" as const)
            : definition.name in globalOverrides
              ? ("global" as const)
              : ("default" as const),
        source: definition.source,
        writeScopes: definition.writeScopes ?? [],
        confirmBeforeWrite: definition.confirmBeforeWrite ?? false,
      })),
      providers: config.providers
        .filter((provider) => provider.enabled)
        .map((provider) => ({
          id: provider.id,
          label: provider.label,
          userDefined: isUserDefined(provider),
          visibleModels: provider.visibleModels,
          pinnedModels: provider.pinnedModels,
          models: this.decorateModels(provider),
        })),
      hasProjectFolder: Boolean(projectPath),
      projectOverrideCount: Object.keys(projectOverrides).length,
      globalOverrideCount: Object.keys(globalOverrides).length,
      errors: registry.errors,
      warnings: registry.warnings,
    };
  }
  async set(
    agentId: string,
    model: ModelRef,
    projectPath?: string,
  ): Promise<void> {
    new ModelResolver(await this.config(projectPath)).assertSupported(model);
    const registry = await this.definitions(projectPath);
    if (!registry.definitions.some((definition) => definition.name === agentId))
      throw new Error("Agent不存在");
    const current = await this.overrides(projectPath);
    current[agentId] = model;
    await this.projects.saveJson(
      projectPath
        ? path.join(projectPath, ".wordhub/agent-models.json")
        : path.join(this.projects.storageRoot, "agent-models.json"),
      current,
    );
  }
  /** 清除单个或全部 Agent 在当前作用域（项目/全局）的模型覆盖，恢复上级默认。 */
  async resetAgentModel(agentId?: string, projectPath?: string): Promise<void> {
    const file = projectPath
      ? path.join(projectPath, ".wordhub/agent-models.json")
      : path.join(this.projects.storageRoot, "agent-models.json");
    const current = await this.overrides(projectPath);
    if (agentId) {
      if (!(agentId in current)) return;
      const next = { ...current };
      delete next[agentId];
      await this.projects.saveJson(file, next);
      return;
    }
    if (Object.keys(current).length === 0) return;
    await this.projects.saveJson(file, {});
  }
}

export type ResolvedAgent = {
  definition: AgentDefinition;
  ref: ModelRef;
  config: ModelConfig;
};
