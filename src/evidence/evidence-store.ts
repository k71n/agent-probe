/**
 * Evidence Store — the ONLY module that touches SQL. One SQLite file per
 * Debug Session via node:sqlite DatabaseSync; destruction is close +
 * unlink() of the db and any WAL sidecars (residual sidecars are
 * shadow data).
 *
 * Strict layering: tools -> SessionManager -> EvidenceStore. This module
 * knows nothing about MCP.
 */
import { existsSync, mkdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SCHEMA_VERSION } from "../constants.js";

export interface SessionRow {
  id: string;
  goal: string;
  state: string;
  created: number; // epoch ms
}

/** A validated event ready for storage (camelCase; mapping happened in contract.ts). */
export interface EventInsert {
  runId: string | null; // null = unattributed (semantic value)
  probeId: string;
  service: string;
  file: string;
  line: number;
  tsProbe: number;
  tsServer: number;
  traceId?: string;
  parentId?: string;
  /** Payload JSON text, stored exactly as received (possibly truncated by caps). */
  payloadText: string;
}

export interface EventRow {
  seq: number;
  run_id: string | null;
  probe_id: string;
  service: string;
  file: string;
  line: number;
  ts_probe: number;
  ts_server: number;
  trace_id: string | null;
  parent_id: string | null;
  payload: string;
}

export class EvidenceStore {
  private constructor(
    private readonly db: DatabaseSync,
    public readonly path: string,
  ) {}

  /** Create a fresh per-session database with the full v1 schema. */
  static create(dir: string, sessionId: string, goal: string): EvidenceStore {
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${sessionId}.db`);
    const db = new DatabaseSync(path);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec(`
      CREATE TABLE session (
        id      TEXT PRIMARY KEY,
        goal    TEXT NOT NULL,
        state   TEXT NOT NULL,
        created INTEGER NOT NULL
      );
      CREATE TABLE runs (
        id      TEXT PRIMARY KEY,
        tag     TEXT,
        started INTEGER,
        ended   INTEGER
      );
      CREATE TABLE events (
        seq       INTEGER PRIMARY KEY,
        run_id    TEXT,
        probe_id  TEXT NOT NULL,
        service   TEXT NOT NULL,
        file      TEXT NOT NULL,
        line      INTEGER NOT NULL,
        ts_probe  INTEGER NOT NULL,
        ts_server INTEGER NOT NULL,
        trace_id  TEXT,
        parent_id TEXT,
        payload   TEXT NOT NULL
      );
    `);
    db.prepare("INSERT INTO session (id, goal, state, created) VALUES (?, ?, ?, ?)").run(
      sessionId,
      goal,
      "idle",
      Date.now(),
    );
    return new EvidenceStore(db, path);
  }

  readSession(): SessionRow {
    return this.db.prepare("SELECT id, goal, state, created FROM session").get() as unknown as SessionRow;
  }

  /**
   * Safe read-only inspection of a (possibly orphaned/corrupt/foreign) session
   * file — `user_version` exists for exactly this. Never throws:
   * corrupt files return null and are treated as disposable orphans.
   */
  static inspectSession(path: string): { goal?: string; created?: number; userVersion?: number } | null {
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(path, { readOnly: true });
      const userVersion = (db.prepare("PRAGMA user_version").get() as { user_version: number })
        .user_version;
      const row = db.prepare("SELECT goal, created FROM session").get() as
        | { goal: string; created: number }
        | undefined;
      const info: { goal?: string; created?: number; userVersion?: number } = { userVersion };
      if (row?.goal !== undefined) info.goal = row.goal;
      if (row?.created !== undefined) info.created = row.created;
      return info;
    } catch {
      return null;
    } finally {
      try {
        db?.close();
      } catch {
        /* already closed or never opened */
      }
    }
  }

  updateSessionState(state: string): void {
    this.db.prepare("UPDATE session SET state = ?").run(state);
  }

  listTables(): string[] {
    const rows = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as Array<{ name: string }>;
    return rows.map((r) => r.name);
  }

  userVersion(): number {
    return (this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  }

  journalMode(): string {
    return (this.db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode;
  }

  /**
   * Batched insert — one transaction per call (DatabaseSync
   * is synchronous and shares the event loop; the ingest pipeline flushes
   * once per tick). seq is the INTEGER PRIMARY KEY rowid: monotonic, server-assigned.
   */
  insertEvents(events: EventInsert[]): void {
    if (events.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT INTO events (run_id, probe_id, service, file, line, ts_probe, ts_server, trace_id, parent_id, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.db.exec("BEGIN");
    try {
      for (const e of events) {
        stmt.run(
          e.runId,
          e.probeId,
          e.service,
          e.file,
          e.line,
          e.tsProbe,
          e.tsServer,
          e.traceId ?? null,
          e.parentId ?? null,
          e.payloadText,
        );
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  insertRun(id: string, started: number, tag?: string): void {
    this.db
      .prepare("INSERT INTO runs (id, started, tag) VALUES (?, ?, ?)")
      .run(id, started, tag ?? null);
  }

  /** A tag supplied at close OVERWRITES one from start (later decision wins). */
  closeRun(id: string, ended: number, tag?: string): void {
    this.db
      .prepare("UPDATE runs SET ended = ?, tag = COALESCE(?, tag) WHERE id = ?")
      .run(ended, tag ?? null, id);
  }

  /** Every run + per-run event count; zero-event and open runs included. */
  listRunsWithCounts(): Array<{
    id: string;
    tag: string | null;
    started: number;
    ended: number | null;
    event_count: number;
  }> {
    return this.db
      .prepare(
        `SELECT runs.id, runs.tag, runs.started, runs.ended,
                COUNT(events.seq) AS event_count
         FROM runs LEFT JOIN events ON events.run_id = runs.id
         GROUP BY runs.id
         ORDER BY runs.started`,
      )
      .all() as Array<{
      id: string;
      tag: string | null;
      started: number;
      ended: number | null;
      event_count: number;
    }>;
  }

  /**
   * Abort: the run row is removed and its events become
   * unattributed — never silently discarded.
   */
  abortRun(id: string): void {
    this.db.exec("BEGIN");
    try {
      this.db.prepare("UPDATE events SET run_id = NULL WHERE run_id = ?").run(id);
      this.db.prepare("DELETE FROM runs WHERE id = ?").run(id);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  readRuns(): Array<{ id: string; tag: string | null; started: number; ended: number | null }> {
    return this.db.prepare("SELECT id, tag, started, ended FROM runs ORDER BY started").all() as Array<{
      id: string;
      tag: string | null;
      started: number;
      ended: number | null;
    }>;
  }

  runExists(id: string): boolean {
    return (
      this.db.prepare("SELECT 1 AS one FROM runs WHERE id = ?").get(id) !== undefined
    );
  }

  /**
   * Bounded, filtered event query. Run semantics are three-way:
   * key absent = no run filter; null = unattributed (`IS NULL` — SQL NULL
   * never matches `= ?`); string = that run. All filters combinable; the
   * dynamic WHERE stays parameterized (clause list + params built together,
   * values never interpolated). Ordering matches the exported comparator
   * (`ts_probe, seq`). Returns the true total alongside the limited rows.
   */
  queryEvents(opts: {
    run?: string | null;
    probeId?: string;
    service?: string;
    tsFrom?: number;
    tsTo?: number;
    limit: number;
  }): { rows: EventRow[]; total: number } {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if ("run" in opts && opts.run !== undefined) {
      if (opts.run === null) where.push("run_id IS NULL");
      else {
        where.push("run_id = ?");
        params.push(opts.run);
      }
    }
    if (opts.probeId !== undefined) {
      where.push("probe_id = ?");
      params.push(opts.probeId);
    }
    if (opts.service !== undefined) {
      where.push("service = ?");
      params.push(opts.service);
    }
    if (opts.tsFrom !== undefined) {
      where.push("ts_probe >= ?");
      params.push(opts.tsFrom);
    }
    if (opts.tsTo !== undefined) {
      where.push("ts_probe <= ?");
      params.push(opts.tsTo);
    }
    const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";

    const total = (
      this.db.prepare(`SELECT COUNT(*) AS n FROM events ${clause}`).get(...params) as { n: number }
    ).n;
    const rows = this.db
      .prepare(`SELECT * FROM events ${clause} ORDER BY ts_probe, seq LIMIT ?`)
      .all(...params, opts.limit) as unknown as EventRow[];
    return { rows, total };
  }

  countEvents(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number }).n;
  }

  readEvents(): EventRow[] {
    return this.db
      .prepare("SELECT * FROM events ORDER BY seq")
      .all() as unknown as EventRow[];
  }

  /**
   * Destructive end: close the handle, then unlink the db and any
   * -wal/-shm sidecars. The strongest deletion the OS offers.
   */
  destroy(): void {
    this.db.close();
    removeSessionFiles(this.path);
  }
}

/** Shared destructive-deletion semantics (orphan disposal reuses this). */
export function removeSessionFiles(dbPath: string): void {
  for (const p of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    if (existsSync(p)) unlinkSync(p);
  }
}
