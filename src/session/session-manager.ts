/**
 * Session state machine — owns the store lifecycle.
 *
 * Explicit union type + transition table: idle -> instrumented -> run(n) ->
 * analyzing -> cleanup-verify -> destroyed. Illegal transitions throw typed
 * errors. No boolean flags standing in for states.
 *
 * Crash-only design: no state outside the SQLite file; sudden death leaves
 * only the orphan .db (stale-session scan/disposal owns recovery).
 */
import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scanWorkspace, type MarkerHit, type ScanResult } from "../cleanup/cleanup-verify.js";
import { ERROR_CODES, LIMITS, type ErrorCode } from "../constants.js";
import { EvidenceStore, removeSessionFiles } from "../evidence/evidence-store.js";
import { log } from "../logger.js";
import { locksDir, resolveStateRoot, sessionsDir } from "./state-dir.js";

/** Thrown by manager operations; tools serialize it as { code, message, hint }. */
export class TypedToolError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly hint: string,
  ) {
    super(message);
    this.name = "TypedToolError";
  }
}

/** Clean close = {}. An overridden close carries the residual evidence (visible, never silent). */
export interface EndSessionResult {
  override?: {
    /** Token hits left behind (markers + orphans); null = unknown (root was unscannable). */
    residual_count: number | null;
    /** Bounded at LIMITS.MAX_QUERY_EVENTS. */
    locations: MarkerHit[];
  };
}

export type SessionStateKind =
  | "idle"
  | "instrumented"
  | "run"
  | "analyzing"
  | "cleanup-verify"
  | "destroyed";

export type SessionState =
  | { kind: "idle" }
  | { kind: "instrumented" }
  | { kind: "run"; n: number }
  | { kind: "analyzing" }
  | { kind: "cleanup-verify" }
  | { kind: "destroyed" };

/**
 * The full transition table, defined once. `destroyed` is reachable from
 * every active state — the MARKERS_REMAIN gate sits in front of it
 * (seam: endSession), not in this table.
 */
export const TRANSITIONS: Record<SessionStateKind, SessionStateKind[]> = {
  idle: ["instrumented", "destroyed"],
  instrumented: ["run", "destroyed"],
  run: ["run", "analyzing", "destroyed"],
  analyzing: ["run", "cleanup-verify", "destroyed"],
  "cleanup-verify": ["destroyed"],
  destroyed: [],
};

interface LockContent {
  pid: number;
  workspace_root: string;
  /** Completes the chain session file -> lockfile -> PID liveness. */
  session_id?: string;
}

/** A session file unclaimed by any live process — disposal-only, never resumable. */
export interface OrphanInfo {
  sessionId: string;
  path: string;
  goal?: string;
  created?: number;
}

/** Explicit decision about stale sessions when starting anew. */
export type StaleDecision = "dispose" | "keep";

interface ActiveSession {
  id: string;
  goal: string;
  workspaceRoot: string;
  store: EvidenceStore;
  state: SessionState;
  lockPath: string;
  /** Open run, if any (server-owned boundary timestamps). */
  currentRun: { id: string; started: number } | null;
  /** Total runs ever opened in this session — survives run -> analyzing -> run. */
  runCount: number;
}

export class SessionManager {
  private readonly stateRoot: string;
  private active: ActiveSession | null = null;

  constructor(opts: { stateRoot?: string } = {}) {
    this.stateRoot = opts.stateRoot ?? resolveStateRoot();
  }

  get activeSessionId(): string | null {
    return this.active?.id ?? null;
  }

  /** Store of the active session (ingest writes only through the store). */
  get activeStore(): EvidenceStore | null {
    return this.active?.store ?? null;
  }

  get state(): SessionState | null {
    return this.active?.state ?? null;
  }

  /** Deterministic lock filename per workspace_root (exposed for tests and orphan disposal). */
  lockName(workspaceRoot: string): string {
    return `${createHash("sha256").update(workspaceRoot).digest("hex").slice(0, 16)}.lock`;
  }

  startSession(
    goal: string,
    workspaceRoot: string,
    stale?: StaleDecision,
  ): { sessionId: string; workspaceRoot: string } {
    if (this.active) {
      throw new TypedToolError(
        ERROR_CODES.SESSION_ALREADY_ACTIVE,
        `Session ${this.active.id} is already active.`,
        "End the active session with end_session before starting a new one (one active session at a time in v1).",
      );
    }

    // Stale gate: starting anew while stale sessions exist requires an explicit decision
    const orphans = this.scanOrphans();
    if (orphans.length > 0) {
      if (stale === undefined) {
        const listing = orphans
          .map((o) => `${o.sessionId}${o.goal ? ` ("${o.goal}")` : ""}`)
          .join(", ");
        throw new TypedToolError(
          ERROR_CODES.STALE_SESSION_EXISTS,
          `Stale debug session(s) found: ${listing}.`,
          `Stale: ${listing}. Stale sessions can never be resumed - probes bake in a dead ` +
            `session ID and port. Re-call start_session with stale: "dispose" to delete the ` +
            `dead evidence (the normal choice), or stale: "keep" to proceed and leave it ` +
            `(it will surface again).`,
        );
      }
      if (stale === "dispose") this.disposeOrphans(orphans);
      // "keep": proceed once; orphans surface again next time
    }

    // a fresh session ALWAYS mints a new ID and file - no resume path exists
    const sessionId = `s-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const lockPath = this.acquireLock(workspaceRoot, sessionId);
    const store = EvidenceStore.create(sessionsDir(this.stateRoot), sessionId, goal);
    this.active = {
      id: sessionId,
      goal,
      workspaceRoot,
      store,
      state: { kind: "idle" },
      lockPath,
      currentRun: null,
      runCount: 0,
    };
    log.info("session", `started ${sessionId} (workspace ${workspaceRoot})`);
    return { sessionId, workspaceRoot };
  }

  /** Enforce the transition table; illegal edges throw INVALID_STATE. */
  transition(to: SessionStateKind): void {
    const session = this.requireActive();
    const from = session.state.kind;
    if (!TRANSITIONS[from].includes(to)) {
      throw new TypedToolError(
        ERROR_CODES.INVALID_STATE,
        `Illegal transition ${from} -> ${to}.`,
        `Legal next states from ${from}: ${TRANSITIONS[from].join(", ") || "(none)"}.`,
      );
    }
    session.state =
      to === "run"
        ? { kind: "run", n: ++session.runCount }
        : ({ kind: to } as SessionState);
    session.store.updateSessionState(to);
  }

  /**
   * Server-side cleanup verification: scan the workspace
   * RECORDED at start_session and return the scan unmodified — exact
   * locations are the deliverable. Takes NO path argument: accepting one
   * would reintroduce the agent-trust hole this verification exists to close.
   *
   * State bookkeeping: analyzing -> cleanup-verify via the table; already
   * cleanup-verify stays (re-verification after another removal pass is the
   * normal loop); any other active state scans WITHOUT transitioning — the
   * scan is read-only and the endSession gate enforces ordering.
   */
  verifyCleanup(): ScanResult {
    const session = this.requireActive();
    const scan = this.scanRecordedRoot(session);
    if (session.state.kind === "analyzing") this.transition("cleanup-verify");
    return scan;
  }

  /** Fail closed: an unscannable root is markers-UNKNOWN, never markers-zero. */
  private scanRecordedRoot(session: ActiveSession): ScanResult {
    try {
      readdirSync(session.workspaceRoot); // accessibility probe: deleted/unreadable throws
    } catch {
      throw new TypedToolError(
        ERROR_CODES.MARKERS_REMAIN,
        `workspace_root ${session.workspaceRoot} could not be scanned — residual probe markers cannot be ruled out.`,
        "Restore access to the workspace and re-verify with verify_cleanup; or — only after asking the user — re-call end_session with override: true.",
      );
    }
    return scanWorkspace(session.workspaceRoot);
  }

  /**
   * Destructive end: close + unlink the store, release the lock —
   * guarded by the MARKERS_REMAIN gate. The gate counts ANY token
   * occurrence (paired markers AND orphans: the standard is grep-for-token
   * count zero, not zero pairs). `override` is the USER's decision, never
   * the agent's shortcut — it waives VERIFICATION, never DELETION, and is
   * reported back in the result, never silent.
   */
  endSession(override = false): EndSessionResult {
    const session = this.requireActive();

    let hits: MarkerHit[] | null = null; // null = unknown (unscannable root)
    try {
      const scan = this.scanRecordedRoot(session);
      hits = [...scan.markers, ...scan.orphans];
    } catch (err) {
      if (!override) throw err; // fail closed; override is the user's escape hatch
    }
    if (hits !== null && hits.length > 0 && !override) {
      const examples = hits
        .slice(0, 3)
        .map((h) => `${h.file}:${h.line}`)
        .join(", ");
      throw new TypedToolError(
        ERROR_CODES.MARKERS_REMAIN,
        `${hits.length} probe marker(s) remain in ${session.workspaceRoot} (e.g. ${examples}).`,
        "Run verify_cleanup for exact locations, remove the probes (delete marked ranges inclusive, bottom-up), and re-verify; or — only after asking the user — re-call end_session with override: true.",
      );
    }

    // destruction EXACTLY as before the gate (destruction is never weakened by the override)
    session.state = { kind: "destroyed" };
    session.store.destroy();
    if (existsSync(session.lockPath)) unlinkSync(session.lockPath);
    log.info("session", `destroyed ${session.id} (db unlinked)`);
    this.active = null;

    if (hits === null || hits.length > 0) {
      log.warn(
        "session",
        `closed with override: ${hits === null ? "workspace unscannable" : `${hits.length} residual marker(s)`}`,
      );
      return {
        override: {
          residual_count: hits === null ? null : hits.length,
          locations: (hits ?? []).slice(0, LIMITS.MAX_QUERY_EVENTS),
        },
      };
    }
    return {};
  }

  /** ID of the open run, or null (drives ingest attribution). */
  get activeRunId(): string | null {
    return this.active?.currentRun?.id ?? null;
  }

  /**
   * Open a run with a server-owned start boundary. First run from `idle`
   * implies instrumentation happened agent-side: idle -> instrumented -> run
   * in one step (nothing observable marks "instrumented" alone).
   */
  startRun(tag?: string): { runId: string; n: number } {
    const session = this.requireActive();
    if (session.currentRun) {
      throw new TypedToolError(
        ERROR_CODES.INVALID_STATE,
        `Run ${session.currentRun.id} is already open.`,
        "Close it with end_run (or confirm the pending elicitation) before starting another run.",
      );
    }
    if (session.state.kind === "idle") this.transition("instrumented");
    this.transition("run");
    const n = (session.state as { kind: "run"; n: number }).n;
    const runId = `r${n}`;
    const started = Date.now();
    session.store.insertRun(runId, started, tag);
    session.currentRun = { id: runId, started };
    log.info("session", `run ${runId} opened${tag ? ` (tag: ${tag})` : ""}`);
    return { runId, n };
  }

  /** Close the open run with a server-owned end boundary; close-tag overwrites start-tag. */
  closeRun(tag?: string): { runId: string; started: number; ended: number } {
    const session = this.requireActive();
    const run = this.requireRun(session);
    const ended = Date.now();
    session.store.closeRun(run.id, ended, tag);
    session.currentRun = null;
    this.transition("analyzing");
    log.info("session", `run ${run.id} closed`);
    return { runId: run.id, started: run.started, ended };
  }

  /** Every run with tag, boundaries, and event count. */
  listRuns(): Array<{
    id: string;
    tag: string | null;
    started: number;
    ended: number | null;
    event_count: number;
  }> {
    return this.requireActive().store.listRunsWithCounts();
  }

  /** Abort the open run (elicitation declined): row deleted, events unattributed. */
  abortRun(): { runId: string } {
    const session = this.requireActive();
    const run = this.requireRun(session);
    session.store.abortRun(run.id);
    session.currentRun = null;
    this.transition("analyzing");
    log.warn("session", `run ${run.id} aborted; its events are now unattributed`);
    return { runId: run.id };
  }

  private requireRun(session: ActiveSession): { id: string; started: number } {
    if (!session.currentRun) {
      throw new TypedToolError(
        ERROR_CODES.NO_ACTIVE_RUN,
        "No run is currently open.",
        "Open one with start_run.",
      );
    }
    return session.currentRun;
  }

  /**
   * Orphan = a session .db NOT claimed by any lockfile with a live PID.
   * The sessions dir is machine-global: a file claimed by another LIVING
   * instance (different workspace) is NOT stale and must never be touched.
   * A claim by our own PID for a non-active session is stale by definition.
   */
  scanOrphans(): OrphanInfo[] {
    const dir = sessionsDir(this.stateRoot);
    if (!existsSync(dir)) return [];
    const claims = this.readClaims();
    const orphans: OrphanInfo[] = [];

    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".db")) continue; // -wal/-shm sidecars follow their .db
      const sessionId = file.slice(0, -3);
      if (sessionId === this.active?.id) continue; // our own live session

      const claimPid = claims.get(sessionId);
      const claimedByLiveOther =
        claimPid !== undefined && claimPid !== process.pid && isPidAlive(claimPid);
      if (claimedByLiveOther) continue;

      const path = join(dir, file);
      const info = EvidenceStore.inspectSession(path); // null for corrupt = still disposable
      const orphan: OrphanInfo = { sessionId, path };
      if (info?.goal !== undefined) orphan.goal = info.goal;
      if (info?.created !== undefined) orphan.created = info.created;
      orphans.push(orphan);
    }
    return orphans;
  }

  /** Destructive deletion semantics for orphans: db + sidecars + any lock claiming them. */
  private disposeOrphans(orphans: OrphanInfo[]): void {
    const orphanIds = new Set(orphans.map((o) => o.sessionId));
    for (const orphan of orphans) {
      removeSessionFiles(orphan.path);
      log.warn("session", `disposed stale session ${orphan.sessionId}`);
    }
    const lDir = locksDir(this.stateRoot);
    if (!existsSync(lDir)) return;
    for (const file of readdirSync(lDir)) {
      const lock = this.readLock(join(lDir, file));
      if (lock?.session_id !== undefined && orphanIds.has(lock.session_id)) {
        unlinkSync(join(lDir, file));
      }
    }
  }

  /** session_id -> holder PID, from all parseable lockfiles. */
  private readClaims(): Map<string, number> {
    const claims = new Map<string, number>();
    const dir = locksDir(this.stateRoot);
    if (!existsSync(dir)) return claims;
    for (const file of readdirSync(dir)) {
      const lock = this.readLock(join(dir, file));
      if (lock?.session_id !== undefined) claims.set(lock.session_id, lock.pid);
    }
    return claims;
  }

  /** The active session's store, or a typed NO_ACTIVE_SESSION error (query-tool entry point). */
  requireStore(): EvidenceStore {
    return this.requireActive().store;
  }

  private requireActive(): ActiveSession {
    if (!this.active) {
      throw new TypedToolError(
        ERROR_CODES.NO_ACTIVE_SESSION,
        "No active debug session.",
        "Start one with start_session(goal, workspace_root).",
      );
    }
    return this.active;
  }

  /** PID lockfile per workspace_root; stale locks reaped. */
  private acquireLock(workspaceRoot: string, sessionId: string): string {
    const dir = locksDir(this.stateRoot);
    mkdirSync(dir, { recursive: true });
    const lockPath = join(dir, this.lockName(workspaceRoot));

    if (existsSync(lockPath)) {
      const holder = this.readLock(lockPath);
      if (holder && isPidAlive(holder.pid) && holder.pid !== process.pid) {
        throw new TypedToolError(
          ERROR_CODES.INSTANCE_CONFLICT,
          `Another instance is already debugging ${holder.workspace_root}.`,
          `Held by PID ${holder.pid} (already verified alive — do NOT inspect or kill it yourself). ` +
            `Tell the user another session holds this workspace (likely another agent/editor window) ` +
            `and let THEM close it there; then retry. One session per workspace.`,
        );
      }
      // dead PID (or our own) -> stale lock, reap it
      log.warn("session", `reaped stale lock for ${workspaceRoot}`);
      unlinkSync(lockPath);
    }

    const content: LockContent = {
      pid: process.pid,
      workspace_root: workspaceRoot,
      session_id: sessionId,
    };
    writeFileSync(lockPath, JSON.stringify(content));
    return lockPath;
  }

  private readLock(lockPath: string): LockContent | null {
    try {
      return JSON.parse(readFileSync(lockPath, "utf8")) as LockContent;
    } catch {
      return null; // corrupt lock = stale
    }
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
