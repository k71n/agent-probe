import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SCHEMA_VERSION } from "../constants.js";
import { EvidenceStore } from "./evidence-store.js";

let dir: string;

function freshDir(): string {
  dir = mkdtempSync(join(tmpdir(), "evidence-store-test-"));
  return dir;
}

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("EvidenceStore", () => {
  it("creates the session db with schema, pragmas, and user_version stamp", () => {
    const store = EvidenceStore.create(freshDir(), "s-test-1", "find the bug");

    expect(store.path).toBe(join(dir, "s-test-1.db"));
    const tables = store.listTables();
    expect(tables).toEqual(expect.arrayContaining(["session", "runs", "events"]));
    expect(store.userVersion()).toBe(SCHEMA_VERSION);
    expect(store.journalMode()).toBe("wal");

    const session = store.readSession();
    expect(session).toMatchObject({ id: "s-test-1", goal: "find the bug", state: "idle" });
    expect(typeof session.created).toBe("number"); // epoch ms

    store.destroy();
  });

  it("destroy() closes and removes the db AND any -wal/-shm sidecars", () => {
    const store = EvidenceStore.create(freshDir(), "s-test-2", "goal");
    // WAL mode produces sidecar files alongside the db while open
    store.updateSessionState("destroyed"); // force a write so -wal exists

    store.destroy();

    expect(readdirSync(dir)).toEqual([]); // zero residual files
  });

  it("persists session state transitions to the state column", () => {
    const store = EvidenceStore.create(freshDir(), "s-test-3", "goal");
    store.updateSessionState("instrumented");
    expect(store.readSession().state).toBe("instrumented");
    store.destroy();
  });

  it("run lifecycle: insertRun/closeRun persist boundaries; abortRun deletes the row and unattributes its events", () => {
    const store = EvidenceStore.create(freshDir(), "s-runs", "goal");
    store.insertRun("r1", 1000);
    store.closeRun("r1", 2000);
    store.insertRun("r2", 3000);
    store.insertEvents([
      { runId: "r2", probeId: "p1", service: "web", file: "a.ts", line: 1, tsProbe: 3100, tsServer: 3101, payloadText: "{}" },
      { runId: null, probeId: "p2", service: "web", file: "a.ts", line: 2, tsProbe: 3200, tsServer: 3201, payloadText: "{}" },
    ]);

    expect(store.readRuns()).toEqual([
      { id: "r1", tag: null, started: 1000, ended: 2000 },
      { id: "r2", tag: null, started: 3000, ended: null },
    ]);

    store.abortRun("r2");
    expect(store.readRuns()).toEqual([{ id: "r1", tag: null, started: 1000, ended: 2000 }]);
    // events never silently discarded -- they become unattributed
    expect(store.readEvents().map((e) => e.run_id)).toEqual([null, null]);
    store.destroy();
  });

  it("tag persistence matrix: at insert, at close, close overwrites, none = NULL", () => {
    const store = EvidenceStore.create(freshDir(), "s-tags", "goal");
    store.insertRun("r1", 100, "buggy"); // tag at start
    store.closeRun("r1", 200);
    store.insertRun("r2", 300); // no tag
    store.closeRun("r2", 400, "clean"); // tag at close
    store.insertRun("r3", 500, "draft"); // tag at start...
    store.closeRun("r3", 600, "final"); // ...overwritten at close
    store.insertRun("r4", 700); // never tagged
    store.closeRun("r4", 800);

    expect(store.readRuns().map((r) => [r.id, r.tag])).toEqual([
      ["r1", "buggy"],
      ["r2", "clean"],
      ["r3", "final"],
      ["r4", null],
    ]);
    store.destroy();
  });

  it("listRunsWithCounts: every run with event count; zero-event and open runs included", () => {
    const store = EvidenceStore.create(freshDir(), "s-counts", "goal");
    store.insertRun("r1", 100, "buggy");
    store.closeRun("r1", 200);
    store.insertRun("r2", 300); // open, zero events
    store.insertEvents([
      { runId: "r1", probeId: "p1", service: "web", file: "a.ts", line: 1, tsProbe: 110, tsServer: 111, payloadText: "{}" },
      { runId: "r1", probeId: "p2", service: "api", file: "b.ts", line: 2, tsProbe: 120, tsServer: 121, payloadText: "{}" },
      { runId: null, probeId: "p3", service: "web", file: "c.ts", line: 3, tsProbe: 130, tsServer: 131, payloadText: "{}" }, // unattributed: not counted in any run
    ]);

    expect(store.listRunsWithCounts()).toEqual([
      { id: "r1", tag: "buggy", started: 100, ended: 200, event_count: 2 },
      { id: "r2", tag: null, started: 300, ended: null, event_count: 0 },
    ]);
    store.destroy();
  });

  it("insertEvents writes a batch in one call with monotonic seq; events from different services are queryable together", () => {
    const store = EvidenceStore.create(freshDir(), "s-test-4", "goal");
    store.insertEvents([
      { runId: null, probeId: "p1", service: "web", file: "a.ts", line: 1, tsProbe: 100, tsServer: 101, payloadText: '{"x":1}' },
      { runId: null, probeId: "p2", service: "api", file: "b.ts", line: 2, tsProbe: 102, tsServer: 103, traceId: "t1", payloadText: '"str"' },
    ]);
    expect(store.countEvents()).toBe(2);
    const rows = store.readEvents();
    expect(rows[0]!.seq).toBeLessThan(rows[1]!.seq); // monotonic
    expect(rows.map((r) => r.service).sort()).toEqual(["api", "web"]);
    expect(rows[0]!.run_id).toBeNull(); // unattributed (no open run)
    expect(rows[1]!.trace_id).toBe("t1");
    expect(rows[0]!.payload).toBe('{"x":1}'); // stored exactly as received
    store.destroy();
  });
});
