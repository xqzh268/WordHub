import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  DEFAULT_PROJECT_KIND,
  type CommandPayloads,
  isProjectKind,
  type ProjectKind,
} from "@wordhub/contracts";
import {
  ControlledFileWriter,
  WordHubStore,
  createId,
  type ProjectRecord,
  replaceFile,
} from "@wordhub/store";

type ProjectInput = {
  name: string;
  folderPath: string;
  projectId?: string;
  kind?: ProjectKind;
};
type ProjectDescriptor = { projectId?: string; kind?: unknown };
type IndexedProject = Omit<ProjectRecord, "kind"> & { kind?: unknown };

/** 注册表仅用来发现项目；数据库与链接文件夹描述符保留项目身份。 */
export class ProjectService {
  private readonly projects = new Map<string, ProjectRecord>();
  private readonly stores = new Map<string, WordHubStore>();
  private readonly recovery = new Map<string, Promise<WordHubStore>>();
  private createQueue: Promise<void> = Promise.resolve();
  constructor(readonly storageRoot: string) {}
  async init(): Promise<void> {
    await mkdir(path.join(this.storageRoot, "projects"), { recursive: true });
    const records = await readFile(
      path.join(this.storageRoot, "projects.json"),
      "utf8",
    )
      .then((text) => JSON.parse(text) as IndexedProject[])
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
    // 启动时完成运行与写盘恢复，普通读取不重复清扫正在进行的写入。
    for (const record of records) {
      const store = await this.store(record.id);
      const project = store.getProject(record.id);
      this.projects.set(record.id, {
        ...record,
        ...project,
        kind:
          project?.kind ??
          (isProjectKind(record.kind) ? record.kind : DEFAULT_PROJECT_KIND),
        updatedAt: record.updatedAt,
      });
    }
  }
  private open(id: string): WordHubStore {
    if (!/^[a-zA-Z0-9_-]+$/u.test(id)) throw new Error("项目ID无效");
    let store = this.stores.get(id);
    if (!store) {
      store = new WordHubStore(path.join(this.storageRoot, "projects", id));
      store.recoverInterruptedRuns();
      this.stores.set(id, store);
    }
    return store;
  }
  async store(id: string): Promise<WordHubStore> {
    let recovering = this.recovery.get(id);
    if (!recovering) {
      const store = this.open(id);
      recovering = (async () => {
        const project = store.getProject(id);
        if (project)
          await new ControlledFileWriter(store, id, project.folderPath, {
            allowBible: true,
          }).recover();
        return store;
      })();
      this.recovery.set(id, recovering);
    }
    return recovering;
  }
  ordered() {
    return Array.from(this.projects.values());
  }
  private async saveIndex(records: ProjectRecord[]) {
    await this.saveJson(path.join(this.storageRoot, "projects.json"), records);
    this.projects.clear();
    for (const item of records) this.projects.set(item.id, item);
    return records;
  }
  manage(change: CommandPayloads["project.manage"]) {
    const result = this.createQueue.then(async () => {
      if (change.action === "order") {
        const ids = change.ids;
        if (
          !Array.isArray(ids) ||
          ids.length !== this.projects.size ||
          new Set(ids).size !== ids.length ||
          ids.some((id) => !this.projects.has(id))
        )
          throw new Error("项目列表已变化，请重新展开");
        return this.saveIndex(ids.map((id) => this.projects.get(id)!));
      }
      const item = this.projects.get(change.id);
      if (!item) throw new Error("项目不存在");
      if (change.action === "remove")
        return this.saveIndex(this.ordered().filter((p) => p.id !== item.id));
      if (
        change.action !== "edit" ||
        !isProjectKind(change.kind) ||
        typeof change.name !== "string" ||
        !change.name.trim() ||
        change.name.length > 128
      )
        throw new Error("项目名称或类型无效");
      const next = { ...item, name: change.name.trim(), kind: change.kind };
      const store = await this.store(item.id);
      const file = path.join(item.folderPath, ".wordhub/project.json");
      const descriptor = JSON.parse(await readFile(file, "utf8"));
      if (descriptor.projectId !== item.id)
        throw new Error("项目标识已变化，请检查文件夹");
      await this.saveJson(file, {
        ...descriptor,
        kind: next.kind,
        name: next.name,
      });
      try {
        store.updateProjectDetails(item.id, next.name, next.kind);
        return await this.saveIndex(
          this.ordered().map((p) => (p.id === item.id ? next : p)),
        );
      } catch (error) {
        await this.saveJson(file, descriptor);
        store.updateProjectDetails(item.id, item.name, item.kind);
        throw error;
      }
    });
    this.createQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  recent(): ProjectRecord[] {
    return [...this.projects.values()].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
  }
  switchTo(id: string) {
    const result = this.createQueue.then(async () => {
      const project = this.projects.get(id);
      if (!project) throw new Error("项目未登记，请刷新列表");
      const descriptor = await readFile(
        path.join(project.folderPath, ".wordhub/project.json"),
        "utf8",
      )
        .then((text) => JSON.parse(text) as ProjectDescriptor)
        .catch(() => null);
      if (descriptor?.projectId !== id)
        throw new Error("项目目录不可用或项目标识已变化，请检查原目录");
      const store = await this.store(id);
      const session = store.listSessions(id)[0];
      if (!store.getProject(id) || !session)
        throw new Error("项目或会话数据不可用");
      return this.recordOpen(project, session.id);
    });
    this.createQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  create(input: ProjectInput): Promise<ProjectRecord & { sessionId: string }> {
    // 同一文件夹的并发链接共享身份，并按顺序写回最近项目列表。
    const result = this.createQueue.then(() => this.link(input));
    this.createQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  private async link(
    input: ProjectInput,
  ): Promise<ProjectRecord & { sessionId: string }> {
    if (input.kind !== undefined && !isProjectKind(input.kind))
      throw new Error("无效的项目类型");
    await mkdir(input.folderPath, { recursive: true });
    const normalize = (folder: string) =>
      process.platform === "win32"
        ? path.resolve(folder).toLowerCase()
        : path.resolve(folder);
    const descriptor: ProjectDescriptor = await readFile(
      path.join(input.folderPath, ".wordhub/project.json"),
      "utf8",
    )
      .then((text) => JSON.parse(text) as ProjectDescriptor)
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return {};
        throw error;
      });
    if (descriptor.kind !== undefined && !isProjectKind(descriptor.kind))
      throw new Error("项目文件中包含不支持的项目类型");
    const indexed = this.recent().find(
      (record) => normalize(record.folderPath) === normalize(input.folderPath),
    );
    const persistedId = indexed?.id ?? descriptor.projectId ?? input.projectId;
    const id = persistedId ?? createId("project");
    const existingStore =
      persistedId === undefined ? undefined : await this.store(id);
    const persisted = existingStore?.getProject(id);
    if (
      persisted &&
      normalize(persisted.folderPath) !== normalize(input.folderPath)
    )
      throw new Error("项目描述符指向另一文件夹，不能复用");
    const folderPath = persisted?.folderPath ?? path.resolve(input.folderPath);
    const kind =
      persisted?.kind ??
      descriptor.kind ??
      indexed?.kind ??
      (descriptor.projectId ? DEFAULT_PROJECT_KIND : input.kind) ??
      DEFAULT_PROJECT_KIND;
    // 先保存项目身份，后续任一步骤重试时仍能沿用原 ID 和类型。
    await this.saveJson(path.join(folderPath, ".wordhub/project.json"), {
      schemaVersion: 1,
      projectId: id,
      kind,
      linkedFolder: folderPath,
      storage: "appData/WordHub/projects",
    });
    const store = existingStore ?? (await this.store(id));
    const project =
      persisted ??
      store.createProject({ id, name: input.name, folderPath, kind });
    const session =
      store.listSessions(id)[0] ??
      store.createSession({ projectId: id, title: "新会话" });
    return this.recordOpen(project, session.id);
  }
  private async recordOpen(project: ProjectRecord, sessionId: string) {
    const { id } = project;
    const recent = this.recent();
    // 即使连续打开项目落在同一毫秒，重新打开的项目也应排在最前。
    const latestTimestamp = Date.parse(recent[0]?.updatedAt ?? "") || 0;
    const updatedAt = new Date(
      Math.max(Date.now(), latestTimestamp + 1),
    ).toISOString();
    const opened = { ...project, updatedAt };
    await this.saveIndex(
      this.projects.has(id)
        ? this.ordered().map((p) => (p.id === id ? opened : p))
        : [opened, ...this.ordered()],
    );
    return { ...opened, sessionId };
  }
  async ensure(input: {
    projectId?: string;
    projectPath?: string;
    sessionId?: string;
  }): Promise<{
    store: WordHubStore;
    projectId: string;
    projectPath: string;
    sessionId: string;
    kind: ProjectKind;
  }> {
    let id = input.projectId;
    if (!id)
      id = (
        await this.create({
          name: input.projectPath
            ? path.basename(input.projectPath)
            : "未命名项目",
          folderPath:
            input.projectPath ??
            path.join(this.storageRoot, "ephemeral-folder"),
          projectId: input.projectPath ? undefined : "ephemeral",
        })
      ).id;
    const store = await this.store(id);
    const project = store.getProject(id);
    if (!project) throw new Error("项目不存在");
    const sessionId =
      input.sessionId &&
      store.listSessions(id).some((session) => session.id === input.sessionId)
        ? input.sessionId
        : (store.listSessions(id)[0]?.id ??
          store.createSession({ projectId: id, title: "新会话" }).id);
    return {
      store,
      projectId: id,
      projectPath: project.folderPath,
      sessionId,
      kind: project.kind,
    };
  }
  async saveJson(file: string, value: unknown): Promise<void> {
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(value, null, 2), "utf8");
    await replaceFile(temporary, file);
  }
  close(): void {
    for (const store of this.stores.values()) store.close();
    this.stores.clear();
  }
}
