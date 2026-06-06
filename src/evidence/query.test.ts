import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ERROR_CODES } from "../constants.js";
import { EvidenceStore, type EventInsert } from "./evidence-store.js";
import { compareEvents, getSpan, getTimeline } from "./query.js";
import type { TypedToolError } from "../session/session-manager.js";

let dir: string;
let store: EvidenceStore;

function evt(over: Partial<EventInsert>): EventInsert {
  return {
    runId: null,
    probeId: "p",
    service: "web",
    file: "a.ts",
    line: 1,
    tsProbe: 0,
    tsServer: 0,
    payloadText: "{}",
    ...over,
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "query-test-"));
  store = EvidenceStore.create(dir, "s-q", "goal");
});

afterEach(() => {
  store.destroy();
  rmSync(dir, { recursive: true, force: true });
});

describe("compareEvents — THE ordering comparator", () => {
  const e = (ts_probe: number, seq: number) => ({ ts_probe, seq });

  it("orders by ts_probe primarily, regardless of seq", () => {
    expect(compareEvents(e(100, 9), e(200, 1))).toBeLessThan(0);
    expect(compareEvents(e(200, 1), e(100, 9))).toBeGreaterThan(0);
  });

  it("breaks ts ties by seq", () => {
    expect(compareEvents(e(100, 1), e(100, 2))).toBeLessThan(0);
    expect(compareEvents(e(100, 2), e(100, 1))).toBeGreaterThan(0);
    expect(compareEvents(e(100, 1), e(100, 1))).toBe(0);
  });
});

describe("store queryEvents (bounded, run-filtered)", () => {
  it("WHERE run_id IS NULL for unattributed — the classic bug test", () => {
    store.insertRun("r1", 50);
    store.insertEvents([
      evt({ runId: "r1", probeId: "p-run", tsProbe: 100 }),
      evt({ runId: null, probeId: "p-free", tsProbe: 110 }),
    ]);
    const unattributed = store.queryEvents({ run: null, limit: 10 });
    expect(unattributed.rows.map((r) => r.probe_id)).toEqual(["p-free"]);
    const attributed = store.queryEvents({ run: "r1", limit: 10 });
    expect(attributed.rows.map((r) => r.probe_id)).toEqual(["p-run"]);
  });

  it("SQL ordering agrees with compareEvents (shuffled inserts incl. ties)", () => {
    store.insertEvents([
      evt({ probeId: "a", tsProbe: 300 }),
      evt({ probeId: "b", tsProbe: 100 }),
      evt({ probeId: "c", tsProbe: 200 }),
      evt({ probeId: "d", tsProbe: 100 }), // ts tie with b; seq decides
    ]);
    const { rows } = store.queryEvents({ run: null, limit: 10 });
    const resorted = [...rows].sort(compareEvents);
    expect(rows).toEqual(resorted);
    expect(rows.map((r) => r.probe_id)).toEqual(["b", "d", "c", "a"]);
  });

  it("bounds results with a true total", () => {
    store.insertEvents([1, 2, 3, 4, 5].map((i) => evt({ probeId: `p${i}`, tsProbe: i * 10 })));
    const { rows, total } = store.queryEvents({ run: null, limit: 2 });
    expect(rows).toHaveLength(2);
    expect(total).toBe(5);
  });
});

describe("getSpan filters", () => {
  /** Seed: run r1 + unattributed, two services, spread ts_probe values. */
  function seed() {
    store.insertRun("r1", 1);
    store.insertEvents([
      evt({ runId: "r1", probeId: "p1", service: "web", tsProbe: 100 }),
      evt({ runId: "r1", probeId: "p2", service: "api", tsProbe: 200 }),
      evt({ runId: "r1", probeId: "p1", service: "web", tsProbe: 300 }),
      evt({ runId: null, probeId: "p1", service: "web", tsProbe: 400 }),
      evt({ runId: null, probeId: "p3", service: "worker", tsProbe: 500 }),
    ]);
  }

  it("three-way run semantics: absent = ALL (bounded), 'unattributed' = NULLs only, id = that run only", () => {
    seed();
    expect(getSpan(store, {}).events).toHaveLength(5); // no filter -> everything, still bounded
    expect(getSpan(store, { run: "unattributed" }).events.map((e) => e.probe_id)).toEqual(["p1", "p3"]);
    expect(getSpan(store, { run: "r1" }).events).toHaveLength(3);
  });

  it("filters by probe, service, and inclusive time range — alone and combined", () => {
    seed();
    expect(getSpan(store, { probe: "p1" }).events).toHaveLength(3);
    expect(getSpan(store, { service: "api" }).events.map((e) => e.probe_id)).toEqual(["p2"]);
    // inclusive bounds
    expect(getSpan(store, { from: 200, to: 400 }).events.map((e) => e.ts_probe)).toEqual([200, 300, 400]);
    // all combined
    const combined = getSpan(store, { run: "r1", probe: "p1", service: "web", from: 250, to: 350 });
    expect(combined.events.map((e) => e.ts_probe)).toEqual([300]);
  });

  it("empty match is a bounded RESULT, not an error; missing run is RUN_NOT_FOUND", () => {
    seed();
    const empty = getSpan(store, { service: "nope" });
    expect(empty.events).toEqual([]);
    expect(empty.total).toBe(0);
    expect(empty.truncated).toBe(false);

    expect(() => getSpan(store, { run: "r-missing" })).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.RUN_NOT_FOUND }),
    );
  });

  it("the no-filter query still clamps (no unbounded full store) and orders by the comparator", () => {
    seed();
    const result = getSpan(store, { limit: 2 });
    expect(result.events).toHaveLength(2);
    expect(result.truncated).toBe(true);
    expect(result.total).toBe(5);
    expect(result.events.map((e) => e.ts_probe)).toEqual([100, 200]); // comparator order
  });
});

describe("getTimeline shaping", () => {
  it("flags successors whose order rests on seq alone (seq_tied), omitting the field otherwise", () => {
    store.insertRun("r1", 1);
    store.insertEvents([
      evt({ runId: "r1", probeId: "p1", tsProbe: 100 }),
      evt({ runId: "r1", probeId: "p2", tsProbe: 100 }), // tied with predecessor
      evt({ runId: "r1", probeId: "p3", tsProbe: 200 }), // clean
    ]);
    const { events } = getTimeline(store, "r1");
    expect(events.map((e) => e.probe_id)).toEqual(["p1", "p2", "p3"]);
    expect("seq_tied" in events[0]!).toBe(false);
    expect(events[1]!.seq_tied).toBe(true);
    expect("seq_tied" in events[2]!).toBe(false);
  });

  it("parses payload JSON for the agent; unparseable (truncated) payloads fall back to raw string + marker", () => {
    store.insertRun("r1", 1);
    store.insertEvents([
      evt({ runId: "r1", probeId: "p-ok", tsProbe: 100, payloadText: '{"x":1}' }),
      evt({ runId: "r1", probeId: "p-cut", tsProbe: 200, payloadText: '{"x":1,"y"' }), // truncation artifact
    ]);
    const { events } = getTimeline(store, "r1");
    expect(events[0]!.payload).toEqual({ x: 1 });
    expect("payload_truncated" in events[0]!).toBe(false);
    expect(events[1]!.payload).toBe('{"x":1,"y"');
    expect(events[1]!.payload_truncated).toBe(true);
  });

  it('maps run "unattributed" to NULL rows and throws RUN_NOT_FOUND for unknown ids', () => {
    store.insertEvents([evt({ runId: null, probeId: "p-free", tsProbe: 10 })]);
    expect(getTimeline(store, "unattributed").events.map((e) => e.probe_id)).toEqual(["p-free"]);

    try {
      getTimeline(store, "r-bogus");
      expect.unreachable("should have thrown RUN_NOT_FOUND");
    } catch (err) {
      const e = err as TypedToolError;
      expect(e.code).toBe(ERROR_CODES.RUN_NOT_FOUND);
      expect(e.hint).toContain("list_runs");
    }
  });

  it("clamps limits and reports truncation with true total", () => {
    store.insertRun("r1", 1);
    store.insertEvents(
      Array.from({ length: 6 }, (_, i) => evt({ runId: "r1", probeId: `p${i}`, tsProbe: i * 10 })),
    );
    const result = getTimeline(store, "r1", 4);
    expect(result.events).toHaveLength(4);
    expect(result.truncated).toBe(true);
    expect(result.total).toBe(6);

    const all = getTimeline(store, "r1");
    expect(all.truncated).toBe(false);
    expect(all.total).toBe(6);
  });
});
