/**
 * Orphan detection (ownership model), safe inspection,
 * STALE_SESSION_EXISTS gate, explicit disposal, resume refusal.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ERROR_CODES } from "../constants.js";
import { EvidenceStore } from "../evidence/evidence-store.js";
import { SessionManager, type TypedToolError } from "./session-manager.js";
import { locksDir, sessionsDir } from "./state-dir.js";

let stateRoot: string;

beforeEach(() => {
  stateRoot = mkdtempSync(join(tmpdir(), "stale-sessions-test-"));
});

afterEach(() => {
  rmSync(stateRoot, { recursive: true, force: true });
});

/** A REAL workspace dir — the close gate scans it on endSession. */
function ws(name: string): string {
  const root = join(stateRoot, name);
  mkdirSync(root, { recursive: true });
  return root;
}

function manager(): SessionManager {
  return new SessionManager({ stateRoot });
}

/** A genuinely dead PID, from a child that already exited. */
async function deadPid(): Promise<number> {
  const child = spawn("true");
  await new Promise((r) => child.once("exit", r));
  return child.pid!;
}

/** A live PID held by a sleeping child; caller must kill it. */
async function livePid(): Promise<{ pid: number; kill: () => void }> {
  const child = spawn("sleep", ["30"]);
  await new Promise((r) => child.once("spawn", r));
  return { pid: child.pid!, kill: () => child.kill() };
}

/** Plant an abandoned session db (simulated crash: created, never destroyed). */
function plantOrphan(id: string, goal = "old goal"): string {
  EvidenceStore.create(sessionsDir(stateRoot), id, goal);
  return join(sessionsDir(stateRoot), `${id}.db`);
}

function plantLock(m: SessionManager, workspaceRoot: string, pid: number, sessionId: string): void {
  mkdirSync(locksDir(stateRoot), { recursive: true });
  writeFileSync(
    join(locksDir(stateRoot), m.lockName(workspaceRoot)),
    JSON.stringify({ pid, workspace_root: workspaceRoot, session_id: sessionId }),
  );
}

describe("orphan detection (ownership model)", () => {
  it("flags an unclaimed session file as an orphan", () => {
    plantOrphan("s-unclaimed");
    const orphans = manager().scanOrphans();
    expect(orphans.map((o) => o.sessionId)).toEqual(["s-unclaimed"]);
  });

  it("NEVER flags a session claimed by a live process (cross-workspace protection)", async () => {
    const live = await livePid();
    try {
      const m = manager();
      plantOrphan("s-other-live");
      plantLock(m, ws("other-project"), live.pid, "s-other-live");
      expect(m.scanOrphans()).toEqual([]); // claimed by a living instance -- untouchable
    } finally {
      live.kill();
    }
  });

  it("flags a session whose claiming lock has a dead PID", async () => {
    const m = manager();
    plantOrphan("s-dead-claim");
    plantLock(m, ws("dead"), await deadPid(), "s-dead-claim");
    expect(m.scanOrphans().map((o) => o.sessionId)).toEqual(["s-dead-claim"]);
  });

  it("inspects orphans safely: goal surfaces; corrupt files are disposable orphans, never a crash", () => {
    plantOrphan("s-readable", "the forgotten investigation");
    mkdirSync(sessionsDir(stateRoot), { recursive: true });
    writeFileSync(join(sessionsDir(stateRoot), "s-corrupt.db"), "not a sqlite file at all");

    const orphans = manager().scanOrphans();
    expect(orphans).toHaveLength(2);
    const readable = orphans.find((o) => o.sessionId === "s-readable")!;
    expect(readable.goal).toBe("the forgotten investigation");
    const corrupt = orphans.find((o) => o.sessionId === "s-corrupt")!;
    expect(corrupt.goal).toBeUndefined(); // partial info, still surfaced
  });
});

describe("STALE_SESSION_EXISTS gate and explicit disposal", () => {
  it("start_session blocks with STALE_SESSION_EXISTS; hint names the orphan and the resolving call", () => {
    plantOrphan("s-blocking", "old hunt");
    try {
      manager().startSession("new goal", ws("new"));
      expect.unreachable("should have thrown STALE_SESSION_EXISTS");
    } catch (err) {
      const e = err as TypedToolError;
      expect(e.code).toBe(ERROR_CODES.STALE_SESSION_EXISTS);
      expect(e.hint).toContain("s-blocking");
      expect(e.hint).toContain("dispose");
      expect(e.message).toContain("old hunt"); // the goal lets the user decide
    }
  });

  it('stale: "dispose" deletes all orphan files (db + sidecars + dead lock), then starts clean', async () => {
    const m = manager();
    plantOrphan("s-doomed"); // store left open -> -wal sidecar exists
    plantLock(m, ws("doomed"), await deadPid(), "s-doomed");

    const { sessionId } = m.startSession("new goal", ws("new"), "dispose");
    expect(sessionId).toBeTruthy();

    const residue = readdirSync(sessionsDir(stateRoot)).filter((f) => f.startsWith("s-doomed"));
    expect(residue).toEqual([]); // zero residual files, sidecars included
    expect(readdirSync(locksDir(stateRoot))).toHaveLength(1); // only the new session's lock
    m.endSession();
  });

  it('stale: "keep" proceeds once, leaving the orphan to surface again next time', () => {
    const orphanPath = plantOrphan("s-kept");
    const m = manager();
    const { sessionId } = m.startSession("new goal", ws("keep"), "keep");
    expect(existsSync(orphanPath)).toBe(true); // untouched
    m.endSession();

    // surfaces again on the next start
    expect(() => manager().startSession("again", ws("keep2"))).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.STALE_SESSION_EXISTS }),
    );
    expect(sessionId).not.toBe("s-kept");
  });

  it("resume refusal is structural: a new session never adopts an orphan's ID or file", () => {
    const orphanPath = plantOrphan("s-no-resume");
    const m = manager();
    const { sessionId } = m.startSession("goal", ws("fresh"), "keep");
    expect(sessionId).not.toBe("s-no-resume");
    expect(join(sessionsDir(stateRoot), `${sessionId}.db`)).not.toBe(orphanPath);
    m.endSession();
  });

  it("the active session's own file is never reported as an orphan", () => {
    const m = manager();
    m.startSession("goal", ws("self"));
    expect(m.scanOrphans()).toEqual([]); // own live lock claims it
    m.endSession();
  });
});
