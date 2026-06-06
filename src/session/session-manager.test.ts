import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ERROR_CODES, MARKER_TOKEN } from "../constants.js";
import { SessionManager, TypedToolError, TRANSITIONS } from "./session-manager.js";
import { locksDir, sessionsDir } from "./state-dir.js";

let stateRoot: string;

beforeEach(() => {
  stateRoot = mkdtempSync(join(tmpdir(), "session-manager-test-"));
});

afterEach(() => {
  rmSync(stateRoot, { recursive: true, force: true });
});

function manager(): SessionManager {
  return new SessionManager({ stateRoot });
}

/** A REAL workspace dir — the close gate scans it; a missing dir fails closed. */
function ws(name: string): string {
  const root = join(stateRoot, name);
  mkdirSync(root, { recursive: true });
  return root;
}

describe("state machine transition table", () => {
  it("allows every legal edge", () => {
    expect(TRANSITIONS["idle"]).toEqual(expect.arrayContaining(["instrumented", "destroyed"]));
    expect(TRANSITIONS["instrumented"]).toEqual(expect.arrayContaining(["run", "destroyed"]));
    expect(TRANSITIONS["run"]).toEqual(expect.arrayContaining(["run", "analyzing", "destroyed"]));
    expect(TRANSITIONS["analyzing"]).toEqual(
      expect.arrayContaining(["run", "cleanup-verify", "destroyed"]),
    );
    expect(TRANSITIONS["cleanup-verify"]).toEqual(expect.arrayContaining(["destroyed"]));
    expect(TRANSITIONS["destroyed"]).toEqual([]);
  });

  it("throws a typed { code, message, hint } error on every illegal edge", () => {
    const m = manager();
    m.startSession("goal", ws("legal"));
    // active session starts at idle; idle -> analyzing is illegal
    try {
      m.transition("analyzing");
      expect.unreachable("transition should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(TypedToolError);
      const e = err as TypedToolError;
      expect(e.code).toBe(ERROR_CODES.INVALID_STATE);
      expect(e.hint).toBeTruthy();
    }
    m.endSession();
  });
});

describe("session lifecycle", () => {
  it("startSession creates the db; endSession removes every file and releases the lock", () => {
    const m = manager();
    const { sessionId } = m.startSession("find the bug", ws("lifecycle"));
    expect(sessionId).toBeTruthy();
    expect(existsSync(join(sessionsDir(stateRoot), `${sessionId}.db`))).toBe(true);
    expect(readdirSync(locksDir(stateRoot)).length).toBe(1);

    m.endSession();
    expect(readdirSync(sessionsDir(stateRoot))).toEqual([]); // nothing remains
    expect(readdirSync(locksDir(stateRoot))).toEqual([]);
  });

  it("one active session at a time (v1)", () => {
    const m = manager();
    m.startSession("goal", ws("single"));
    expect(() => m.startSession("again", ws("other"))).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.SESSION_ALREADY_ACTIVE }),
    );
    m.endSession();
  });

  it("endSession with no active session is a typed NO_ACTIVE_SESSION error", () => {
    expect(() => manager().endSession()).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.NO_ACTIVE_SESSION }),
    );
  });
});

describe("run lifecycle", () => {
  it("startRun mints r<n> with server-owned started; closeRun sets ended; counter increments", () => {
    const m = manager();
    m.startSession("goal", ws("runs"));

    const before = Date.now();
    const r1 = m.startRun();
    expect(r1.runId).toBe("r1");
    expect(m.activeRunId).toBe("r1");
    expect(m.state).toEqual({ kind: "run", n: 1 });

    const closed = m.closeRun();
    expect(closed.runId).toBe("r1");
    expect(closed.started).toBeGreaterThanOrEqual(before);
    expect(closed.ended).toBeGreaterThanOrEqual(closed.started);
    expect(m.activeRunId).toBeNull();
    expect(m.state).toEqual({ kind: "analyzing" });

    const r2 = m.startRun();
    expect(r2.runId).toBe("r2"); // counter continues
    m.closeRun();
    m.endSession();
  });

  it("first startRun from idle implies instrumentation (idle -> instrumented -> run)", () => {
    const m = manager();
    m.startSession("goal", ws("implied"));
    expect(m.state).toEqual({ kind: "idle" });
    m.startRun();
    expect(m.state).toEqual({ kind: "run", n: 1 });
    m.closeRun();
    m.endSession();
  });

  it("second startRun while a run is open is INVALID_STATE; closeRun without a run is NO_ACTIVE_RUN", () => {
    const m = manager();
    m.startSession("goal", ws("guard"));
    m.startRun();
    expect(() => m.startRun()).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.INVALID_STATE }),
    );
    m.closeRun();
    expect(() => m.closeRun()).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.NO_ACTIVE_RUN }),
    );
    m.endSession();
  });

  it("abortRun removes the run and leaves the machine in analyzing", () => {
    const m = manager();
    m.startSession("goal", ws("abort"));
    const { runId } = m.startRun();
    m.abortRun();
    expect(m.activeRunId).toBeNull();
    expect(m.state).toEqual({ kind: "analyzing" });
    // aborted run row is gone
    expect(m.activeStore!.readRuns().map((r) => r.id)).not.toContain(runId);
    m.endSession();
  });
});

describe("PID lockfile (multi-instance protection)", () => {
  it("start_session fails with INSTANCE_CONFLICT when a LIVE process holds the lock", async () => {
    // a real live process: a sleeping child
    const child = spawn("sleep", ["30"]);
    await new Promise((r) => child.once("spawn", r));
    try {
      const m = manager();
      mkdirSync(locksDir(stateRoot), { recursive: true });
      writeFileSync(
        join(locksDir(stateRoot), m.lockName(ws("conflict"))),
        JSON.stringify({ pid: child.pid, workspace_root: ws("conflict") }),
      );
      try {
        m.startSession("goal", ws("conflict"));
        expect.unreachable("should have thrown INSTANCE_CONFLICT");
      } catch (err) {
        const e = err as TypedToolError;
        expect(e.code).toBe(ERROR_CODES.INSTANCE_CONFLICT);
        expect(e.hint).toContain(String(child.pid)); // hint names the holder
      }
    } finally {
      child.kill();
    }
  });

  it("reaps a stale lock (dead PID) and proceeds", async () => {
    // a real dead PID: spawn a child and wait for it to exit
    const child = spawn("true");
    await new Promise((r) => child.once("exit", r));
    const m = manager();
    mkdirSync(locksDir(stateRoot), { recursive: true });
    writeFileSync(
      join(locksDir(stateRoot), m.lockName(ws("reap"))),
      JSON.stringify({ pid: child.pid, workspace_root: ws("reap") }),
    );

    const { sessionId } = m.startSession("goal", ws("reap")); // must not throw
    expect(sessionId).toBeTruthy();
    m.endSession();
  });
});

describe("verified close: verifyCleanup + the MARKERS_REMAIN gate", () => {
  const begin = (id: string) => `// ${MARKER_TOKEN}-begin ${id}`;
  const end = (id: string) => `// ${MARKER_TOKEN}-end ${id}`;
  const pair = (id: string) => `${begin(id)}\nfetch("http://127.0.0.1:9/e").catch(() => {});\n${end(id)}\n`;

  function wsWith(name: string, files: Record<string, string>): string {
    const root = ws(name);
    for (const [rel, content] of Object.entries(files)) writeFileSync(join(root, rel), content);
    return root;
  }

  it("verifyCleanup scans the RECORDED root and returns exact locations", () => {
    const m = manager();
    m.startSession("goal", wsWith("verify", { "a.ts": pair("p1") }));
    const scan = m.verifyCleanup();
    expect(scan.markers).toEqual([
      { file: "a.ts", line: 1, kind: "begin", probe_id: "p1" },
      { file: "a.ts", line: 3, kind: "end", probe_id: "p1" },
    ]);
    expect(scan.orphans).toEqual([]);
    m.endSession(true);
  });

  it("verifyCleanup transitions analyzing -> cleanup-verify; a repeat call stays there legally", () => {
    const m = manager();
    m.startSession("goal", ws("verify-state"));
    m.startRun();
    m.closeRun();
    expect(m.state).toEqual({ kind: "analyzing" });
    m.verifyCleanup();
    expect(m.state).toEqual({ kind: "cleanup-verify" });
    m.verifyCleanup(); // re-verification after another removal pass is the normal loop
    expect(m.state).toEqual({ kind: "cleanup-verify" });
    m.endSession();
  });

  it("verifyCleanup in idle scans WITHOUT transitioning", () => {
    const m = manager();
    m.startSession("goal", ws("verify-idle"));
    m.verifyCleanup();
    expect(m.state).toEqual({ kind: "idle" });
    m.endSession();
  });

  it("verifyCleanup with no active session is NO_ACTIVE_SESSION", () => {
    expect(() => manager().verifyCleanup()).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.NO_ACTIVE_SESSION }),
    );
  });

  it("clean close is unchanged: empty result, all files destroyed", () => {
    const m = manager();
    m.startSession("goal", ws("clean-close"));
    const result = m.endSession();
    expect(result).toEqual({});
    expect(readdirSync(sessionsDir(stateRoot))).toEqual([]);
    expect(readdirSync(locksDir(stateRoot))).toEqual([]);
  });

  it("dirty close is refused with MARKERS_REMAIN; session stays alive, lock held, store queryable", () => {
    const m = manager();
    m.startSession("goal", wsWith("dirty", { "a.ts": pair("p1") }));
    try {
      m.endSession();
      expect.unreachable("endSession should have refused");
    } catch (err) {
      const e = err as TypedToolError;
      expect(e.code).toBe(ERROR_CODES.MARKERS_REMAIN);
      expect(e.message).toContain("2"); // hit count
      expect(e.message).toContain("a.ts:1"); // example location
      expect(e.hint).toContain("verify_cleanup");
      expect(e.hint).toContain("override");
    }
    // refusal keeps the session fully alive
    expect(m.activeSessionId).not.toBeNull();
    expect(readdirSync(locksDir(stateRoot)).length).toBe(1);
    expect(m.requireStore().readRuns()).toEqual([]); // store still queryable
    m.endSession(true);
  });

  it("an orphan-only workspace is still refused — grep-count-zero, not zero pairs", () => {
    const m = manager();
    m.startSession("goal", wsWith("orphan", { "a.ts": `${begin("p9")}\nstmt();\n` }));
    expect(() => m.endSession()).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.MARKERS_REMAIN }),
    );
    m.endSession(true);
  });

  it("override still destroys AND returns the residual evidence", () => {
    const m = manager();
    const { sessionId } = m.startSession("goal", wsWith("override", { "a.ts": pair("p1") }));
    const result = m.endSession(true);
    expect(result.override).toBeDefined();
    expect(result.override!.residual_count).toBe(2);
    expect(result.override!.locations).toEqual([
      { file: "a.ts", line: 1, kind: "begin", probe_id: "p1" },
      { file: "a.ts", line: 3, kind: "end", probe_id: "p1" },
    ]);
    // traces never outlive the decision: db gone, lock gone
    expect(existsSync(join(sessionsDir(stateRoot), `${sessionId}.db`))).toBe(false);
    expect(readdirSync(sessionsDir(stateRoot))).toEqual([]);
    expect(readdirSync(locksDir(stateRoot))).toEqual([]);
  });

  it("override on a CLEAN workspace closes silently — nothing was overridden", () => {
    const m = manager();
    m.startSession("goal", ws("clean-override"));
    expect(m.endSession(true)).toEqual({});
  });

  it("an unscannable root fails CLOSED; override remains the escape hatch", () => {
    const m = manager();
    const root = ws("vanishing");
    m.startSession("goal", root);
    rmSync(root, { recursive: true, force: true }); // the workspace vanishes mid-session
    try {
      m.endSession();
      expect.unreachable("endSession should have refused");
    } catch (err) {
      const e = err as TypedToolError;
      expect(e.code).toBe(ERROR_CODES.MARKERS_REMAIN); // closed enum stays closed
      expect(e.message).toMatch(/scan/i);
    }
    expect(m.activeSessionId).not.toBeNull(); // refusal keeps the session
    const result = m.endSession(true);
    expect(result.override).toBeDefined();
    expect(result.override!.residual_count).toBeNull(); // unknown, reported as unknown
    expect(readdirSync(sessionsDir(stateRoot))).toEqual([]);
    expect(readdirSync(locksDir(stateRoot))).toEqual([]);
  });

  it("verifyCleanup also fails closed on an unscannable root", () => {
    const m = manager();
    const root = ws("vanishing-verify");
    m.startSession("goal", root);
    rmSync(root, { recursive: true, force: true });
    expect(() => m.verifyCleanup()).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.MARKERS_REMAIN }),
    );
    m.endSession(true);
  });
});
