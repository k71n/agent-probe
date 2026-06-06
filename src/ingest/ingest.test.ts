import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IngestPipeline, startIngestListener, type IngestListener } from "./ingest.js";
import { SessionManager } from "../session/session-manager.js";

let stateRoot: string;
let manager: SessionManager;
let pipeline: IngestPipeline;
let listener: IngestListener;

function makePipeline(limits?: { maxPayloadBytes: number; maxEventsPerSession: number }) {
  return new IngestPipeline({
    getActiveSessionId: () => manager.activeSessionId,
    getStore: () => manager.activeStore,
    getActiveRunId: () => manager.activeRunId,
    ...(limits ? { limits } : {}),
  });
}

function validEvent(sessionId: string, probeId = "p1", service = "web") {
  return JSON.stringify({
    session_id: sessionId,
    probe_id: probeId,
    service,
    file: "a.ts",
    line: 1,
    ts_probe: Date.now(),
    payload: { ok: true },
  });
}

const nextTick = () => new Promise((r) => setImmediate(() => setImmediate(r)));

/** A REAL workspace dir — the close gate scans it on endSession. */
function ws(name: string): string {
  const root = join(stateRoot, name);
  mkdirSync(root, { recursive: true });
  return root;
}


beforeEach(() => {
  stateRoot = mkdtempSync(join(tmpdir(), "ingest-test-"));
  manager = new SessionManager({ stateRoot });
});

afterEach(async () => {
  if (listener) await listener.close();
  rmSync(stateRoot, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("pipeline validation and attribution", () => {
  it("stores conformant events from two services together with ts_server + monotonic seq", async () => {
    const { sessionId } = manager.startSession("goal", ws("ingest"));
    pipeline = makePipeline();
    pipeline.process(validEvent(sessionId, "p1", "web"));
    pipeline.process(validEvent(sessionId, "p2", "api"));
    await nextTick();

    const rows = manager.activeStore!.readEvents();
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.service)).toEqual(["web", "api"]);
    expect(rows[0]!.seq).toBeLessThan(rows[1]!.seq);
    expect(rows[0]!.ts_server).toBeGreaterThan(0);
    expect(rows[0]!.run_id).toBeNull();
    manager.endSession();
  });

  it("flushes events arriving in the same tick in ONE insertEvents call (single transaction)", async () => {
    const { sessionId } = manager.startSession("goal", ws("batch"));
    const spy = vi.spyOn(manager.activeStore!, "insertEvents");
    pipeline = makePipeline();
    pipeline.process(validEvent(sessionId, "p1"));
    pipeline.process(validEvent(sessionId, "p2"));
    pipeline.process(validEvent(sessionId, "p3"));
    await nextTick();

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![0]).toHaveLength(3);
    manager.endSession();
  });

  it("drops malformed events into the ring buffer, never throwing", async () => {
    manager.startSession("goal", ws("malformed"));
    pipeline = makePipeline();
    expect(() => pipeline.process("{not json")).not.toThrow();
    expect(() => pipeline.process('{"probe_id":"p9"}')).not.toThrow(); // nonconformant
    await nextTick();

    expect(manager.activeStore!.countEvents()).toBe(0);
    const warnings = pipeline.drainWarnings();
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("malformed");
    expect(warnings[1]).toContain("p9");
    expect(pipeline.drainWarnings()).toEqual([]); // drain-on-read
    manager.endSession();
  });

  it("attributes events to the open run; outside events stay unattributed", async () => {
    const { sessionId } = manager.startSession("goal", ws("attribution"));
    pipeline = makePipeline();

    pipeline.process(validEvent(sessionId, "p-before")); // before any run
    const { runId } = manager.startRun();
    pipeline.process(validEvent(sessionId, "p-during")); // in-run
    manager.closeRun();
    pipeline.process(validEvent(sessionId, "p-after")); // after
    await nextTick();

    const byProbe = new Map(manager.activeStore!.readEvents().map((e) => [e.probe_id, e.run_id]));
    expect(byProbe.get("p-before")).toBeNull();
    expect(byProbe.get("p-during")).toBe(runId);
    expect(byProbe.get("p-after")).toBeNull();
    manager.endSession();
  });

  it("rejects events with no active session, observably", () => {
    pipeline = makePipeline();
    pipeline.process(validEvent("s-nobody", "p1"));
    const warnings = pipeline.drainWarnings();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("no active session");
  });

  it("rejects events whose session_id is not the active session (dead-session probes)", () => {
    manager.startSession("goal", ws("mismatch"));
    pipeline = makePipeline();
    pipeline.process(validEvent("s-dead-id", "p1"));
    expect(pipeline.drainWarnings()[0]).toContain("not the active session");
    manager.endSession();
  });
});

describe("resource caps (injected limits; constants stay strict)", () => {
  it("truncates oversized payloads, KEEPS the event, and warns", async () => {
    const { sessionId } = manager.startSession("goal", ws("trunc"));
    pipeline = makePipeline({ maxPayloadBytes: 16, maxEventsPerSession: 100 });
    pipeline.process(
      JSON.stringify({
        session_id: sessionId,
        probe_id: "p-big",
        service: "web",
        file: "a.ts",
        line: 1,
        ts_probe: Date.now(),
        payload: { big: "x".repeat(100) },
      }),
    );
    await nextTick();

    const rows = manager.activeStore!.readEvents();
    expect(rows).toHaveLength(1); // kept
    expect(Buffer.byteLength(rows[0]!.payload)).toBeLessThanOrEqual(16);
    expect(pipeline.drainWarnings()[0]).toMatch(/truncated.*event kept/);
    manager.endSession();
  });

  it("drops events past MAX_EVENTS_PER_SESSION with warning", async () => {
    const { sessionId } = manager.startSession("goal", ws("cap"));
    pipeline = makePipeline({ maxPayloadBytes: 65536, maxEventsPerSession: 2 });
    pipeline.process(validEvent(sessionId, "p1"));
    pipeline.process(validEvent(sessionId, "p2"));
    pipeline.process(validEvent(sessionId, "p3")); // over cap
    await nextTick();

    expect(manager.activeStore!.countEvents()).toBe(2);
    expect(pipeline.drainWarnings().at(-1)).toContain("MAX_EVENTS_PER_SESSION");
    manager.endSession();
  });

  it("ring buffer keeps only the last 50 rejections", () => {
    pipeline = makePipeline();
    for (let i = 0; i < 60; i++) pipeline.process("{garbage");
    expect(pipeline.drainWarnings()).toHaveLength(50);
  });
});

describe("HTTP listener (the real contract surface)", () => {
  it("responds 202 even to garbage — response is independent of validation", async () => {
    manager.startSession("goal", ws("http"));
    pipeline = makePipeline();
    listener = await startIngestListener(pipeline);

    const res = await fetch(`http://127.0.0.1:${listener.port}/events`, {
      method: "POST",
      body: "this is not json at all",
    });
    expect(res.status).toBe(202);
    await nextTick();
    expect(pipeline.drainWarnings()[0]).toContain("malformed");
    manager.endSession();
  });

  it("ingests a conformant POST end-to-end into the store", async () => {
    const { sessionId } = manager.startSession("goal", ws("http2"));
    pipeline = makePipeline();
    listener = await startIngestListener(pipeline);

    const res = await fetch(`http://127.0.0.1:${listener.port}/events`, {
      method: "POST",
      body: validEvent(sessionId, "p-http"),
    });
    expect(res.status).toBe(202);
    await nextTick();
    expect(manager.activeStore!.countEvents()).toBe(1);
    manager.endSession();
  });

  it("answers 404 on any other route or method", async () => {
    pipeline = makePipeline();
    listener = await startIngestListener(pipeline);
    expect((await fetch(`http://127.0.0.1:${listener.port}/other`, { method: "POST" })).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${listener.port}/events`)).status).toBe(404);
  });

  it("is bound to 127.0.0.1 — bind-level localhost refusal", async () => {
    pipeline = makePipeline();
    listener = await startIngestListener(pipeline);
    expect(listener.server.address()).toMatchObject({ address: "127.0.0.1" });
  });

  it("drops bodies beyond the read cap with a warning, still responding 202", async () => {
    manager.startSession("goal", ws("overcap"));
    pipeline = makePipeline({ maxPayloadBytes: 64, maxEventsPerSession: 100 });
    listener = await startIngestListener(pipeline);

    const res = await fetch(`http://127.0.0.1:${listener.port}/events`, {
      method: "POST",
      body: "x".repeat(64 * 2 + 5000), // beyond readCap = 2*64 + 4096
    });
    expect(res.status).toBe(202);
    await nextTick();
    expect(manager.activeStore!.countEvents()).toBe(0);
    expect(pipeline.drainWarnings()[0]).toContain("read cap");
    manager.endSession();
  });
});
