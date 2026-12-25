import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_PROJECT_KIND,
  type Actor,
  type Event,
  type Hash,
  type ProjectKind,
  type Revision,
} from "@wordhub/contracts";
import { normalizeSearchText, searchPhrase } from "./fts.js";
import type {
  NewEvent,
  ProjectRecord,
  RevisionRecord,
  RunRecord,
  SessionRecord,
  UsageRecord,
  TaskRecord,
  RunSnapshotRecord,
} from "./types.js";

type SqlRow = Record<string, unknown>;
const now = () => new Date().toISOString();
const id = (prefix: string) => `${prefix}_${randomUUID().replaceAll("-", "")}`;
const asString = (value: unknown): string => String(value ?? "");
const searchableText = (event: Event): string =>
  [
    "chat.user_message",
    "run.finished",
    "revision.committed",
    "file.changed_externally",
  ].includes(event.type) && typeof event.payload.text === "string"
    ? event.payload.text
    : "";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, folder_path TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), title TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), session_id TEXT NOT NULL REFERENCES sessions(id),
  status TEXT NOT NULL, prompt TEXT NOT NULL, model TEXT, started_at TEXT NOT NULL, ended_at TEXT, error TEXT
);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), session_id TEXT NOT NULL,
  run_id TEXT NOT NULL, task_id TEXT, seq INTEGER NOT NULL, type TEXT NOT NULL,
  actor_type TEXT NOT NULL, actor_id TEXT NOT NULL, occurred_at TEXT NOT NULL, causation_id TEXT,
  correlation_id TEXT, idempotency_key TEXT, visibility TEXT, refs_json TEXT, payload_json TEXT NOT NULL,
  UNIQUE(project_id, seq), UNIQUE(project_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS events_project_seq ON events(project_id, seq);
CREATE TABLE IF NOT EXISTS usage (
  run_id TEXT PRIMARY KEY, model TEXT, input_tokens INTEGER, output_tokens INTEGER, cost_usd REAL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS revisions (
  id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id), session_id TEXT,
  revision_no INTEGER NOT NULL, parent_revision_id TEXT, status TEXT NOT NULL, content_hash TEXT NOT NULL,
  content_type TEXT, storage_path TEXT NOT NULL, patch_json TEXT, author_json TEXT NOT NULL,
  source_task_id TEXT, source_event_id TEXT, approved_by_event_id TEXT, created_at TEXT NOT NULL,
  UNIQUE(project_id, artifact_id, revision_no)
);
CREATE INDEX IF NOT EXISTS revisions_current ON revisions(project_id, artifact_id, status);
CREATE VIRTUAL TABLE IF NOT EXISTS event_fts USING fts5(event_id UNINDEXED, project_id UNINDEXED, body, tokenize='unicode61');
`;
const TASKS_MIGRATION = `
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), session_id TEXT NOT NULL REFERENCES sessions(id), run_id TEXT NOT NULL,
  kind TEXT NOT NULL, status TEXT NOT NULL, assigned_agent TEXT, dependencies_json TEXT NOT NULL, input_refs_json TEXT, output_refs_json TEXT,
  context_snapshot_id TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 1, budget_json TEXT, checkpoint_json TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tasks_run ON tasks(run_id);
CREATE TABLE IF NOT EXISTS run_snapshots (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), session_id TEXT NOT NULL REFERENCES sessions(id), run_id TEXT NOT NULL,
  sequence INTEGER NOT NULL, messages_json TEXT NOT NULL, system_prompt TEXT, model_json TEXT, pending_tool_calls_json TEXT, created_at TEXT NOT NULL,
  UNIQUE(run_id, sequence)
);
CREATE INDEX IF NOT EXISTS run_snapshots_latest ON run_snapshots(run_id, sequence DESC);
`;

function projectRow(row: SqlRow): ProjectRecord {
  return {
    id: asString(row.id),
    name: asString(row.name),
    folderPath: asString(row.folder_path),
    kind: row.kind as ProjectKind,
    createdAt: asString(row.created_at),
    updatedAt: asString(row.updated_at),
  };
}
function sessionRow(row: SqlRow): SessionRecord {
  return {
    id: asString(row.id),
    projectId: asString(row.project_id),
    title: asString(row.title),
    createdAt: asString(row.created_at),
    updatedAt: asString(row.updated_at),
  };
}
function eventRow(row: SqlRow): Event {
  return {
    schemaVersion: 1,
    id: asString(row.id),
    projectId: asString(row.project_id),
    sessionId: asString(row.session_id),
    runId: asString(row.run_id),
    taskId: row.task_id ? asString(row.task_id) : undefined,
    seq: Number(row.seq),
    type: asString(row.type),
    actor: {
      type: asString(row.actor_type) as Actor["type"],
      id: asString(row.actor_id),
      agentVersion: row.actor_version ? asString(row.actor_version) : undefined,
    },
    occurredAt: asString(row.occurred_at),
    causationId: row.causation_id ? asString(row.causation_id) : undefined,
    correlationId: row.correlation_id
      ? asString(row.correlation_id)
      : undefined,
    idempotencyKey: row.idempotency_key
      ? asString(row.idempotency_key)
      : undefined,
    visibility: row.visibility
      ? (asString(row.visibility) as Event["visibility"])
      : undefined,
    refs: row.refs_json ? JSON.parse(asString(row.refs_json)) : undefined,
    payload: JSON.parse(asString(row.payload_json)),
  };
}
function taskRow(row: SqlRow): TaskRecord {
  return {
    id: asString(row.id),
    projectId: asString(row.project_id),
    sessionId: asString(row.session_id),
    runId: asString(row.run_id),
    kind: asString(row.kind),
    status: asString(row.status) as TaskRecord["status"],
    assignedAgent: row.assigned_agent
      ? asString(row.assigned_agent)
      : undefined,
    dependencies: JSON.parse(asString(row.dependencies_json)),
    inputRefs: row.input_refs_json
      ? JSON.parse(asString(row.input_refs_json))
      : undefined,
    outputRefs: row.output_refs_json
      ? JSON.parse(asString(row.output_refs_json))
      : undefined,
    contextSnapshotId: asString(row.context_snapshot_id),
    attempt: Number(row.attempt),
    maxAttempts: Number(row.max_attempts),
    budget: row.budget_json ? JSON.parse(asString(row.budget_json)) : undefined,
    checkpoint: row.checkpoint_json
      ? JSON.parse(asString(row.checkpoint_json))
      : undefined,
    createdAt: asString(row.created_at),
    updatedAt: asString(row.updated_at),
  };
}
function snapshotRow(row: SqlRow): RunSnapshotRecord {
  return {
    id: asString(row.id),
    projectId: asString(row.project_id),
    sessionId: asString(row.session_id),
    runId: asString(row.run_id),
    sequence: Number(row.sequence),
    messages: JSON.parse(asString(row.messages_json)),
    systemPrompt: row.system_prompt ? asString(row.system_prompt) : undefined,
    model: row.model_json ? JSON.parse(asString(row.model_json)) : undefined,
    pendingToolCalls: row.pending_tool_calls_json
      ? JSON.parse(asString(row.pending_tool_calls_json))
      : undefined,
    createdAt: asString(row.created_at),
  };
}

export class WordHubStore {
  readonly dbPath: string;
  private readonly db: DatabaseSync;

  constructor(readonly storageDir: string) {
    mkdirSync(storageDir, { recursive: true });
    this.dbPath = path.join(storageDir, "wordhub.sqlite");
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(
      "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;",
    );
    const version = Number(
      (this.db.prepare("PRAGMA user_version").get() as SqlRow).user_version ??
        0,
    );
    const migrations = [
      SCHEMA,
      "ALTER TABLE events ADD COLUMN actor_version TEXT;",
      TASKS_MIGRATION,
      "ALTER TABLE projects ADD COLUMN kind TEXT NOT NULL DEFAULT 'novel' CHECK (kind IN ('novel', 'academic'));",
    ];
    if (version > migrations.length)
      throw new Error("数据库版本高于当前应用，拒绝降级打开");
    for (let index = version; index < migrations.length; index++) {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const migration = migrations[index];
        if (!migration) throw new Error(`缺少数据库迁移${index + 1}`);
        this.db.exec(migration);
        this.db.exec(`PRAGMA user_version = ${index + 1};`);
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    }
    if (version < 2) this.rebuildSearchIndex();
  }

  close(): void {
    this.db.close();
  }

  /** 将进程被强杀时仍处于 running 的运行标记为中断，并补一条事实事件。 */
  recoverInterruptedRuns(): Event[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM runs WHERE status IN ('running','waiting_approval') ORDER BY started_at",
      )
      .all() as SqlRow[];
    const events: Event[] = [];
    for (const row of rows) {
      const runId = asString(row.id);
      const terminal = this.listEvents(asString(row.project_id))
        .reverse()
        .find(
          (event) =>
            event.runId === runId &&
            [
              "run.finished",
              "run.error",
              "run.aborted",
              "run.interrupted",
            ].includes(event.type),
        );
      if (terminal) {
        const statuses: Record<string, RunRecord["status"]> = {
          "run.finished": "succeeded",
          "run.error": "failed",
          "run.aborted": "cancelled",
          "run.interrupted": "interrupted",
        };
        const status = statuses[terminal.type];
        if (!status) throw new Error(`未知运行终态：${terminal.type}`);
        this.finishRun(runId, status);
        continue;
      }
      if (asString(row.status) === "waiting_approval") {
        if (this.latestRunSnapshot(runId)) continue;
        events.push(
          this.appendEvent({
            schemaVersion: 1,
            idempotencyKey: `run:${runId}:approval-expired`,
            projectId: asString(row.project_id),
            sessionId: asString(row.session_id),
            runId,
            type: "approval.expired",
            actor: { type: "system", id: "store-recovery" },
            occurredAt: now(),
            visibility: "room",
            payload: { reason: "worker_exit" },
          }),
        );
      }
      events.push(
        this.appendEvent({
          schemaVersion: 1,
          idempotencyKey: `run:${runId}:interrupted`,
          projectId: asString(row.project_id),
          sessionId: asString(row.session_id),
          runId,
          type: "run.interrupted",
          actor: { type: "system", id: "store-recovery" },
          occurredAt: now(),
          visibility: "audit",
          payload: { reason: "worker_exit", recoveredAt: now() },
        }),
      );
      this.finishRun(runId, "interrupted", "后台进程在运行中退出");
    }
    return events;
  }

  createProject(input: {
    id?: string;
    name: string;
    folderPath: string;
    kind?: ProjectKind;
  }): ProjectRecord {
    const timestamp = now();
    const project = {
      id: input.id ?? id("project"),
      name: input.name,
      folderPath: path.resolve(input.folderPath),
      kind: input.kind ?? DEFAULT_PROJECT_KIND,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.db
      .prepare(
        "INSERT INTO projects(id,name,folder_path,kind,created_at,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(folder_path) DO UPDATE SET name=excluded.name,updated_at=excluded.updated_at",
      )
      .run(
        project.id,
        project.name,
        project.folderPath,
        project.kind,
        project.createdAt,
        project.updatedAt,
      );
    const row = this.db
      .prepare("SELECT * FROM projects WHERE folder_path=?")
      .get(project.folderPath) as SqlRow;
    return projectRow(row);
  }
  updateProjectDetails(projectId: string, name: string, kind: ProjectKind) {
    const result = this.db
      .prepare("UPDATE projects SET name=?,kind=? WHERE id=?")
      .run(name, kind, projectId);
    if (!result.changes) throw new Error("项目不存在");
  }
  getProject(projectId: string): ProjectRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM projects WHERE id=?")
      .get(projectId) as SqlRow | undefined;
    return row ? projectRow(row) : undefined;
  }
  listProjects(): ProjectRecord[] {
    return (
      this.db
        .prepare("SELECT * FROM projects ORDER BY updated_at DESC")
        .all() as SqlRow[]
    ).map(projectRow);
  }

  createSession(input: {
    projectId: string;
    id?: string;
    title: string;
  }): SessionRecord {
    const timestamp = now();
    const session = {
      id: input.id ?? id("session"),
      projectId: input.projectId,
      title: input.title,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.db
      .prepare(
        "INSERT INTO sessions(id,project_id,title,created_at,updated_at) VALUES(?,?,?,?,?)",
      )
      .run(
        session.id,
        session.projectId,
        session.title,
        session.createdAt,
        session.updatedAt,
      );
    return session;
  }
  listSessions(projectId: string): SessionRecord[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM sessions WHERE project_id=? ORDER BY updated_at DESC",
        )
        .all(projectId) as SqlRow[]
    ).map(sessionRow);
  }
  renameSession(sessionId: string, title: string): void {
    this.db
      .prepare("UPDATE sessions SET title=?,updated_at=? WHERE id=?")
      .run(title, now(), sessionId);
  }

  startRun(input: {
    projectId: string;
    sessionId: string;
    runId?: string;
    prompt: string;
    model?: string;
  }): RunRecord {
    const run: RunRecord = {
      id: input.runId ?? id("run"),
      projectId: input.projectId,
      sessionId: input.sessionId,
      status: "running",
      prompt: input.prompt,
      model: input.model,
      startedAt: now(),
    };
    this.db
      .prepare(
        "INSERT INTO runs(id,project_id,session_id,status,prompt,model,started_at) VALUES(?,?,?,?,?,?,?)",
      )
      .run(
        run.id,
        run.projectId,
        run.sessionId,
        run.status,
        run.prompt,
        run.model ?? null,
        run.startedAt,
      );
    return run;
  }
  finishRun(runId: string, status: RunRecord["status"], error?: string): void {
    this.db
      .prepare("UPDATE runs SET status=?,ended_at=?,error=? WHERE id=?")
      .run(status, now(), error ?? null, runId);
  }
  resumeRun(runId: string): void {
    this.db
      .prepare(
        "UPDATE runs SET status='running',ended_at=NULL,error=NULL WHERE id=?",
      )
      .run(runId);
  }

  appendEvent(input: NewEvent, beforeInsert?: () => void): Event {
    if (input.idempotencyKey) {
      const existing = this.db
        .prepare(
          "SELECT * FROM events WHERE project_id=? AND idempotency_key=?",
        )
        .get(input.projectId, input.idempotencyKey) as SqlRow | undefined;
      if (existing) return eventRow(existing);
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      // 依赖既有事件的检查与本次写入共用数据库写锁。
      beforeInsert?.();
      const event = this.insertEvent(input);
      this.db.exec("COMMIT");
      return event;
    } catch (error) {
      this.db.exec("ROLLBACK");
      if (input.idempotencyKey) {
        const existing = this.db
          .prepare(
            "SELECT * FROM events WHERE project_id=? AND idempotency_key=?",
          )
          .get(input.projectId, input.idempotencyKey) as SqlRow | undefined;
        if (existing) return eventRow(existing);
      }
      throw error;
    }
  }
  /** 在一个事务里依次写入：任何一条失败，全部不写。 */
  appendEvents(inputs: readonly NewEvent[]): Event[] {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const events = inputs.map((input) => this.insertEvent(input));
      this.db.exec("COMMIT");
      return events;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  /** 调用方负责开启事务。 */
  private insertEvent(input: NewEvent): Event {
    const nextSeq = Number(
      (
        this.db
          .prepare(
            "SELECT COALESCE(MAX(seq),0)+1 AS next_seq FROM events WHERE project_id=?",
          )
          .get(input.projectId) as SqlRow
      ).next_seq,
    );
    const event: Event = {
      ...input,
      id: input.id ?? id("evt"),
      seq: nextSeq,
    };
    this.db
      .prepare(
        "INSERT INTO events(id,project_id,session_id,run_id,task_id,seq,type,actor_type,actor_id,occurred_at,causation_id,correlation_id,idempotency_key,visibility,refs_json,payload_json,actor_version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        event.id,
        event.projectId,
        event.sessionId,
        event.runId,
        event.taskId ?? null,
        event.seq,
        event.type,
        event.actor.type,
        event.actor.id,
        event.occurredAt,
        event.causationId ?? null,
        event.correlationId ?? null,
        event.idempotencyKey ?? null,
        event.visibility ?? null,
        event.refs ? JSON.stringify(event.refs) : null,
        JSON.stringify(event.payload),
        event.actor.agentVersion ?? null,
      );
    this.db
      .prepare("INSERT INTO event_fts(event_id,project_id,body) VALUES(?,?,?)")
      .run(
        event.id,
        event.projectId,
        normalizeSearchText(searchableText(event)),
      );
    return event;
  }
  listEvents(projectId: string, sessionId?: string): Event[] {
    const rows = (
      sessionId
        ? this.db
            .prepare(
              "SELECT * FROM events WHERE project_id=? AND session_id=? ORDER BY seq",
            )
            .all(projectId, sessionId)
        : this.db
            .prepare("SELECT * FROM events WHERE project_id=? ORDER BY seq")
            .all(projectId)
    ) as SqlRow[];
    return rows.map(eventRow);
  }
  /** 全项目里指定类型的事件，按时间先后排列。 */
  listEventsOfTypes(projectId: string, types: readonly string[]): Event[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM events WHERE project_id=? AND type IN (${types.map(() => "?").join(",")}) ORDER BY seq`,
        )
        .all(projectId, ...types) as SqlRow[]
    ).map(eventRow);
  }
  listRunAuditEvents(
    projectId: string,
    runId: string,
    actorId: string,
  ): Event[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM events WHERE project_id=? AND run_id=? AND actor_type='system' AND actor_id=? AND visibility='audit' ORDER BY seq",
      )
      .all(projectId, runId, actorId) as SqlRow[];
    return rows.map(eventRow);
  }
  searchEvents(projectId: string, query: string): Event[] {
    const phrase = searchPhrase(query);
    if (!phrase) return [];
    return (
      this.db
        .prepare(
          "SELECT e.* FROM events e JOIN event_fts f ON f.event_id=e.id WHERE f.project_id=? AND f.body MATCH ? ORDER BY e.seq",
        )
        .all(projectId, phrase) as SqlRow[]
    ).map(eventRow);
  }
  private rebuildSearchIndex(): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec("DELETE FROM event_fts");
      const insert = this.db.prepare(
        "INSERT INTO event_fts(event_id,project_id,body) VALUES(?,?,?)",
      );
      for (const row of this.db
        .prepare("SELECT * FROM events")
        .all() as SqlRow[]) {
        const event = eventRow(row);
        insert.run(
          event.id,
          event.projectId,
          normalizeSearchText(searchableText(event)),
        );
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  listAllRevisions(projectId: string): RevisionRecord[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM revisions WHERE project_id=? ORDER BY revision_no",
        )
        .all(projectId) as SqlRow[]
    ).map((row) => this.revisionRow(row));
  }
  getRun(runId: string): RunRecord | undefined {
    const row = this.db.prepare("SELECT * FROM runs WHERE id=?").get(runId) as
      | SqlRow
      | undefined;
    return row
      ? {
          id: asString(row.id),
          projectId: asString(row.project_id),
          sessionId: asString(row.session_id),
          status: asString(row.status) as RunRecord["status"],
          prompt: asString(row.prompt),
          model: row.model ? asString(row.model) : undefined,
          startedAt: asString(row.started_at),
          endedAt: row.ended_at ? asString(row.ended_at) : undefined,
          error: row.error ? asString(row.error) : undefined,
        }
      : undefined;
  }
  recordUsage(usage: UsageRecord): void {
    this.db
      .prepare(
        "INSERT INTO usage(run_id,model,input_tokens,output_tokens,cost_usd,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(run_id) DO UPDATE SET model=excluded.model,input_tokens=COALESCE(usage.input_tokens,0)+COALESCE(excluded.input_tokens,0),output_tokens=COALESCE(usage.output_tokens,0)+COALESCE(excluded.output_tokens,0),cost_usd=COALESCE(usage.cost_usd,0)+COALESCE(excluded.cost_usd,0)",
      )
      .run(
        usage.runId,
        usage.model ?? null,
        usage.inputTokens ?? null,
        usage.outputTokens ?? null,
        usage.costUsd ?? null,
        usage.createdAt,
      );
  }

  createTask(input: Omit<TaskRecord, "createdAt" | "updatedAt">): TaskRecord {
    const createdAt = now();
    const record = { ...input, createdAt, updatedAt: createdAt };
    this.db
      .prepare(
        "INSERT INTO tasks(id,project_id,session_id,run_id,kind,status,assigned_agent,dependencies_json,input_refs_json,output_refs_json,context_snapshot_id,attempt,max_attempts,budget_json,checkpoint_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        record.id,
        record.projectId,
        record.sessionId,
        record.runId,
        record.kind,
        record.status,
        record.assignedAgent ?? null,
        JSON.stringify(record.dependencies),
        record.inputRefs ? JSON.stringify(record.inputRefs) : null,
        record.outputRefs ? JSON.stringify(record.outputRefs) : null,
        record.contextSnapshotId,
        record.attempt,
        record.maxAttempts,
        record.budget ? JSON.stringify(record.budget) : null,
        record.checkpoint ? JSON.stringify(record.checkpoint) : null,
        record.createdAt,
        record.updatedAt,
      );
    return record;
  }

  updateTask(
    taskId: string,
    patch: Partial<
      Pick<
        TaskRecord,
        "status" | "attempt" | "checkpoint" | "budget" | "outputRefs"
      >
    >,
  ): void {
    const current = this.getTask(taskId);
    if (!current) throw new Error(`任务不存在：${taskId}`);
    const next = { ...current, ...patch, updatedAt: now() };
    this.db
      .prepare(
        "UPDATE tasks SET status=?,attempt=?,checkpoint_json=?,budget_json=?,output_refs_json=?,updated_at=? WHERE id=?",
      )
      .run(
        next.status,
        next.attempt,
        next.checkpoint ? JSON.stringify(next.checkpoint) : null,
        next.budget ? JSON.stringify(next.budget) : null,
        next.outputRefs ? JSON.stringify(next.outputRefs) : null,
        next.updatedAt,
        taskId,
      );
  }

  listTasks(runId: string): TaskRecord[] {
    return (
      this.db
        .prepare("SELECT * FROM tasks WHERE run_id=? ORDER BY created_at,id")
        .all(runId) as SqlRow[]
    ).map(taskRow);
  }
  getTask(taskId: string): TaskRecord | undefined {
    const row = this.db.prepare("SELECT * FROM tasks WHERE id=?").get(taskId) as
      | SqlRow
      | undefined;
    return row ? taskRow(row) : undefined;
  }
  saveRunSnapshot(
    input: Omit<RunSnapshotRecord, "createdAt">,
  ): RunSnapshotRecord {
    const record = { ...input, createdAt: now() };
    this.db
      .prepare(
        "INSERT INTO run_snapshots(id,project_id,session_id,run_id,sequence,messages_json,system_prompt,model_json,pending_tool_calls_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(run_id,sequence) DO UPDATE SET messages_json=excluded.messages_json,system_prompt=excluded.system_prompt,model_json=excluded.model_json,pending_tool_calls_json=excluded.pending_tool_calls_json,created_at=excluded.created_at",
      )
      .run(
        record.id,
        record.projectId,
        record.sessionId,
        record.runId,
        record.sequence,
        JSON.stringify(record.messages),
        record.systemPrompt ?? null,
        record.model ? JSON.stringify(record.model) : null,
        record.pendingToolCalls
          ? JSON.stringify(record.pendingToolCalls)
          : null,
        record.createdAt,
      );
    return record;
  }
  latestRunSnapshot(runId: string): RunSnapshotRecord | undefined {
    const row = this.db
      .prepare(
        "SELECT * FROM run_snapshots WHERE run_id=? ORDER BY sequence DESC LIMIT 1",
      )
      .get(runId) as SqlRow | undefined;
    return row ? snapshotRow(row) : undefined;
  }

  private nextRevision(projectId: string, artifactId: string): number {
    return Number(
      (
        this.db
          .prepare(
            "SELECT COALESCE(MAX(revision_no),0)+1 AS next_no FROM revisions WHERE project_id=? AND artifact_id=?",
          )
          .get(projectId, artifactId) as SqlRow
      ).next_no,
    );
  }
  listRevisions(projectId: string, artifactId: string): RevisionRecord[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM revisions WHERE project_id=? AND artifact_id=? ORDER BY revision_no",
      )
      .all(projectId, artifactId) as SqlRow[];
    return rows.map((row) => this.revisionRow(row));
  }
  addRevision(input: {
    id: string;
    artifactId: string;
    projectId: string;
    sessionId?: string;
    parentRevisionId?: string;
    status: Revision["status"];
    contentHash: Hash;
    contentType?: string;
    snapshotPath: string;
    patch?: Record<string, unknown>;
    author: Actor;
    sourceTaskId?: string;
    sourceEventId?: string;
    approvedByEventId?: string;
    advanceCurrent?: boolean;
  }): RevisionRecord {
    const revision: RevisionRecord = {
      schemaVersion: 1,
      ...input,
      revisionNo: this.nextRevision(input.projectId, input.artifactId),
      storagePath: input.snapshotPath,
      createdAt: now(),
    };
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (input.advanceCurrent ?? input.status === "current") {
        this.db
          .prepare(
            "UPDATE revisions SET status='superseded' WHERE project_id=? AND artifact_id=? AND status='current'",
          )
          .run(input.projectId, input.artifactId);
      }
      const revisionValues = [
        revision.id,
        revision.artifactId,
        revision.projectId,
        revision.sessionId ?? null,
        revision.revisionNo,
        revision.parentRevisionId ?? null,
        revision.status,
        revision.contentHash,
        revision.contentType ?? null,
        revision.storagePath,
        revision.patch ? JSON.stringify(revision.patch) : null,
        JSON.stringify(revision.author),
        revision.sourceTaskId ?? null,
        revision.sourceEventId ?? null,
        revision.approvedByEventId ?? null,
        revision.createdAt,
      ] as Array<string | number | null>;
      this.db
        .prepare(
          "INSERT INTO revisions(id,artifact_id,project_id,session_id,revision_no,parent_revision_id,status,content_hash,content_type,storage_path,patch_json,author_json,source_task_id,source_event_id,approved_by_event_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        )
        .run(...revisionValues);
      this.db.exec("COMMIT");
      return revision;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  promoteRevision(revisionId: string): RevisionRecord {
    const row = this.db
      .prepare("SELECT * FROM revisions WHERE id=?")
      .get(revisionId) as SqlRow | undefined;
    if (!row) throw new Error("待提交的修订不存在");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          "UPDATE revisions SET status='superseded' WHERE project_id=? AND artifact_id=? AND status='current'",
        )
        .run(asString(row.project_id), asString(row.artifact_id));
      this.db
        .prepare(
          "UPDATE revisions SET status='current',patch_json=? WHERE id=?",
        )
        .run(
          JSON.stringify({
            ...(row.patch_json ? JSON.parse(asString(row.patch_json)) : {}),
            phase: "committed",
          }),
          revisionId,
        );
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    const promoted = this.db
      .prepare("SELECT * FROM revisions WHERE id=?")
      .get(revisionId) as SqlRow;
    return this.revisionRow(promoted);
  }

  markRevision(revisionId: string, status: Revision["status"]): void {
    this.db
      .prepare("UPDATE revisions SET status=? WHERE id=?")
      .run(status, revisionId);
  }

  private revisionRow(row: SqlRow): RevisionRecord {
    return {
      schemaVersion: 1,
      id: asString(row.id),
      artifactId: asString(row.artifact_id),
      projectId: asString(row.project_id),
      sessionId: row.session_id ? asString(row.session_id) : undefined,
      revisionNo: Number(row.revision_no),
      parentRevisionId: row.parent_revision_id
        ? asString(row.parent_revision_id)
        : undefined,
      status: asString(row.status) as Revision["status"],
      contentHash: asString(row.content_hash) as Hash,
      contentType: row.content_type ? asString(row.content_type) : undefined,
      storagePath: asString(row.storage_path),
      patch: row.patch_json ? JSON.parse(asString(row.patch_json)) : undefined,
      author: JSON.parse(asString(row.author_json)),
      sourceTaskId: row.source_task_id
        ? asString(row.source_task_id)
        : undefined,
      sourceEventId: row.source_event_id
        ? asString(row.source_event_id)
        : undefined,
      approvedByEventId: row.approved_by_event_id
        ? asString(row.approved_by_event_id)
        : undefined,
      createdAt: asString(row.created_at),
      snapshotPath: asString(row.storage_path),
    };
  }
}

export { id as createId, now as timestamp };
