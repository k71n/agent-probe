import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ERROR_CODES } from "../constants.js";
import { diffRuns } from "./diff.js";
import { EvidenceStore, type EventInsert } from "./evidence-store.js";

let dir: string;
let store: EvidenceStore;

function evt(runId: string, probeId: string, tsProbe: number, payloadText = "{}"): EventInsert {
  return {
    runId,
    probeId,
    service: "web",
    file: `${probeId}.ts`,
    line: 1,
    tsProbe,
    tsServer: tsProbe,
    payloadText,
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "diff-test-"));
  store = EvidenceStore.create(dir, "s-diff", "goal");
  store.insertRun("rA", 1, "clean");
  store.insertRun("rB", 2, "buggy");
});

afterEach(() => {
  store.destroy();
  rmSync(dir, { recursive: true, force: true });
});

describe("diffRuns matching by (probe_id, occurrence_index)", () => {
  it("equal runs produce zero differences", () => {
    store.insertEvents([evt("rA", "p1", 100), evt("rA", "p2", 200)]);
    store.insertEvents([evt("rB", "p1", 1100), evt("rB", "p2", 1200)]);
    const d = diffRuns(store, "rA", "rB");
    expect(d.data.missing_in_a).toEqual([]);
    expect(d.data.missing_in_b).toEqual([]);
    expect(d.data.ordering_changes).toEqual([]);
    expect(d.data.payload_deltas).toEqual([]);
    expect(d.total).toBe(0);
  });

  it("unmatched occurrences become presence/absence (Nth firing pairs with Nth)", () => {
    store.insertEvents([evt("rA", "p1", 100), evt("rA", "p1", 200), evt("rA", "p1", 300)]); // p1 fires 3x
    store.insertEvents([evt("rB", "p1", 1100), evt("rB", "p1", 1200)]); // p1 fires 2x
    store.insertEvents([evt("rB", "p9", 1300)]); // p9 only in B
    const d = diffRuns(store, "rA", "rB");
    expect(d.data.missing_in_b).toEqual([
      expect.objectContaining({ probe_id: "p1", occurrence_index: 2 }),
    ]);
    expect(d.data.missing_in_a).toEqual([
      expect.objectContaining({ probe_id: "p9", occurrence_index: 0 }),
    ]);
    expect(d.total).toBe(2);
  });

  it("detects an ordering inversion over matched pairs", () => {
    // clean: write then read; buggy: read then write
    store.insertEvents([evt("rA", "p-write", 100), evt("rA", "p-read", 200)]);
    store.insertEvents([evt("rB", "p-read", 1100), evt("rB", "p-write", 1200)]);
    const d = diffRuns(store, "rA", "rB");
    expect(d.data.ordering_changes).toHaveLength(1);
    const change = d.data.ordering_changes[0]!;
    expect(change.first.probe_id).toBe("p-write"); // A-order
    expect(change.second.probe_id).toBe("p-read");
    expect("low_confidence" in change).toBe(false); // distinct ts everywhere -> confident
  });

  it("marks inversions involving seq-tied members as low-confidence", () => {
    store.insertEvents([evt("rA", "p1", 100), evt("rA", "p2", 200)]);
    // in B the two events share ts_probe -> their order rests on seq alone
    store.insertEvents([evt("rB", "p2", 1100), evt("rB", "p1", 1100)]);
    const d = diffRuns(store, "rA", "rB");
    expect(d.data.ordering_changes).toHaveLength(1);
    expect(d.data.ordering_changes[0]!.low_confidence).toBe(true);
  });

  it("reports payload deltas for matched pairs only, with both payloads", () => {
    store.insertEvents([evt("rA", "p1", 100, '{"categoryId":"cat-1"}'), evt("rA", "p2", 200)]);
    store.insertEvents([evt("rB", "p1", 1100, '{"categoryId":null}'), evt("rB", "p3", 1200, '"unmatched"')]);
    const d = diffRuns(store, "rA", "rB");
    expect(d.data.payload_deltas).toHaveLength(1);
    const delta = d.data.payload_deltas[0]!;
    expect(delta.probe_id).toBe("p1");
    expect(delta.payload_a).toEqual({ categoryId: "cat-1" });
    expect(delta.payload_b).toEqual({ categoryId: null });
    // p3 is unmatched -> presence/absence, never a payload delta
    expect(d.data.missing_in_a.map((r) => r.probe_id)).toContain("p3");
  });

  it("a === b is a legal, trivially empty diff; missing runs are RUN_NOT_FOUND naming which", () => {
    store.insertEvents([evt("rA", "p1", 100)]);
    expect(diffRuns(store, "rA", "rA").total).toBe(0);

    expect(() => diffRuns(store, "rA", "r-ghost")).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.RUN_NOT_FOUND, message: expect.stringContaining("r-ghost") }),
    );
    expect(() => diffRuns(store, "unattributed", "rA")).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.RUN_NOT_FOUND }),
    );
  });

  it("includes run summaries and references only — never event dumps", () => {
    store.insertEvents([evt("rA", "p1", 100), evt("rB", "p1", 1100)]);
    const d = diffRuns(store, "rA", "rB");
    expect(d.data.run_a).toEqual({ run_id: "rA", tag: "clean", event_count: 1 });
    expect(d.data.run_b).toEqual({ run_id: "rB", tag: "buggy", event_count: 1 });
    expect(JSON.stringify(d.data)).not.toContain('"events"');
  });
});
