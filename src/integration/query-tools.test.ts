/**
 * Query tools over MCP (get_timeline + get_span legs).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ERROR_CODES } from "../constants.js";
import { IngestPipeline, startIngestListener, type IngestListener } from "../ingest/ingest.js";
import { createServer } from "../server.js";
import { SessionManager } from "../session/session-manager.js";

let stateRoot: string;
let manager: SessionManager;
let ingest: IngestListener;
let client: Client;
let port: number;
let sessionId: string;

const settle = () => new Promise((r) => setImmediate(() => setImmediate(r)));

function parseEnvelope<T>(result: unknown): T {
  const content = (result as { content: Array<{ type: string; text: string }> }).content;
  return JSON.parse(content[0]!.text) as T;
}

interface TimelineEnvelope {
  data: { events: Array<{ probe_id: string; service: string; run_id: string | null; seq_tied?: true }> };
  truncated: boolean;
  total: number;
}

async function post(probeId: string, service: string, tsProbe: number) {
  const res = await fetch(`http://127.0.0.1:${port}/events`, {
    method: "POST",
    body: JSON.stringify({
      session_id: sessionId,
      probe_id: probeId,
      service,
      file: `${service}.ts`,
      line: 1,
      ts_probe: tsProbe,
      payload: { at: tsProbe },
    }),
  });
  expect(res.status).toBe(202);
}

beforeEach(async () => {
  stateRoot = mkdtempSync(join(tmpdir(), "query-tools-test-"));
  manager = new SessionManager({ stateRoot });
  const pipeline = new IngestPipeline({
    getActiveSessionId: () => manager.activeSessionId,
    getStore: () => manager.activeStore,
    getActiveRunId: () => manager.activeRunId,
  });
  ingest = await startIngestListener(pipeline);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createServer({
    manager,
    ingestPort: () => ingest.port,
    drainWarnings: () => pipeline.drainWarnings(),
  });
  client = new Client({ name: "query-tools-test", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const started = parseEnvelope<{ data: { session_id: string; port: number } }>(
    await client.callTool({
      name: "start_session",
      arguments: { goal: "query test", workspace_root: ws("query") },
    }),
  );
  sessionId = started.data.session_id;
  port = started.data.port;
});

afterEach(async () => {
  await ingest.close();
  rmSync(stateRoot, { recursive: true, force: true });
});

/** A REAL workspace dir — the close gate scans it on end_session. */
function ws(name: string): string {
  const root = join(stateRoot, name);
  mkdirSync(root, { recursive: true });
  return root;
}

describe("get_timeline over MCP", () => {
  it("interleaves two services by ts_probe with a flagged tie; unattributed isolated; bounded with true total", async () => {
    const base = Date.now();

    // unattributed event BEFORE any run
    await post("p-free", "web", base - 50);
    await settle();

    await client.callTool({ name: "start_run", arguments: { tag: "buggy" } });
    await post("p-web-1", "web", base + 10);
    await post("p-api-1", "api", base + 20); // interleaves between web events
    await post("p-web-2", "web", base + 30);
    await post("p-api-tied", "api", base + 30); // deliberate ts tie with p-web-2
    await settle();
    await client.callTool({ name: "end_run", arguments: {} });

    // timeline of the run: correct interleave, tie flagged
    const timeline = parseEnvelope<TimelineEnvelope>(
      await client.callTool({ name: "get_timeline", arguments: { run: "r1" } }),
    );
    expect(timeline.data.events.map((e) => e.probe_id)).toEqual([
      "p-web-1",
      "p-api-1",
      "p-web-2",
      "p-api-tied",
    ]);
    expect(timeline.data.events[3]!.seq_tied).toBe(true); // order vs p-web-2 rests on seq
    expect(timeline.data.events.map((e) => e.service)).toEqual(["web", "api", "web", "api"]);
    expect(timeline.truncated).toBe(false);
    expect(timeline.total).toBe(4);

    // unattributed timeline returns exactly the outside event
    const unattributed = parseEnvelope<TimelineEnvelope>(
      await client.callTool({ name: "get_timeline", arguments: { run: "unattributed" } }),
    );
    expect(unattributed.data.events.map((e) => e.probe_id)).toEqual(["p-free"]);

    // bounded with true total
    const bounded = parseEnvelope<TimelineEnvelope>(
      await client.callTool({ name: "get_timeline", arguments: { run: "r1", limit: 2 } }),
    );
    expect(bounded.data.events).toHaveLength(2);
    expect(bounded.truncated).toBe(true);
    expect(bounded.total).toBe(4);

    await client.callTool({ name: "end_session", arguments: {} });
  });

  it("get_span filter matrix over MCP: run/probe/service/time-range, combined, empty, bounded", async () => {
    const base = 1_780_000_000_000;

    await client.callTool({ name: "start_run", arguments: { tag: "buggy" } });
    await post("p-write", "web", base + 10);
    await post("p-read", "api", base + 20);
    await post("p-write", "web", base + 30);
    await settle();
    await client.callTool({ name: "end_run", arguments: {} });
    await post("p-free", "worker", base + 40); // unattributed
    await settle();

    const span = async (args: Record<string, unknown>) =>
      parseEnvelope<TimelineEnvelope>(
        await client.callTool({ name: "get_span", arguments: args }),
      );

    // by run
    expect((await span({ run: "r1" })).data.events).toHaveLength(3);
    // by probe
    expect((await span({ probe: "p-write" })).data.events).toHaveLength(2);
    // by service
    expect((await span({ service: "api" })).data.events.map((e) => e.probe_id)).toEqual(["p-read"]);
    // time window (inclusive)
    expect((await span({ from: base + 20, to: base + 40 })).data.events).toHaveLength(3);
    // combined: run + service + range
    const combined = await span({ run: "r1", service: "web", from: base + 15, to: base + 35 });
    expect(combined.data.events.map((e) => e.probe_id)).toEqual(["p-write"]);
    // unattributed + probe
    expect((await span({ run: "unattributed", probe: "p-free" })).data.events).toHaveLength(1);
    // no filter at all: legal, bounded, everything
    const all = await span({});
    expect(all.data.events).toHaveLength(4);
    expect(all.total).toBe(4);
    // empty match is a result, not an error
    const empty = await span({ service: "ghost" });
    expect(empty.data.events).toEqual([]);
    expect(empty.total).toBe(0);
    // tiny limit -> truncated with true total
    const bounded = await span({ limit: 1 });
    expect(bounded.data.events).toHaveLength(1);
    expect(bounded.truncated).toBe(true);
    expect(bounded.total).toBe(4);
    // bogus run -> RUN_NOT_FOUND
    const missing = await client.callTool({ name: "get_span", arguments: { run: "r-ghost" } });
    expect(missing.isError).toBe(true);
    expect(parseEnvelope<{ code: string }>(missing).code).toBe(ERROR_CODES.RUN_NOT_FOUND);

    await client.callTool({ name: "end_session", arguments: {} });
  });

  it("wedge proof: clean-vs-buggy diff surfaces the ordering inversion + payload delta — no event dumps", async () => {
    const base = 1_780_000_000_000;
    const postP = async (probeId: string, ts: number, payload: unknown) => {
      const res = await fetch(`http://127.0.0.1:${port}/events`, {
        method: "POST",
        body: JSON.stringify({
          session_id: sessionId, probe_id: probeId, service: "api",
          file: "save.ts", line: 10, ts_probe: ts, payload,
        }),
      });
      expect(res.status).toBe(202);
    };

    // run 1 "clean": write fires before read; categoryId present
    await client.callTool({ name: "start_run", arguments: { tag: "clean" } });
    await postP("p-write", base + 10, { categoryId: "cat-1" });
    await postP("p-read", base + 20, { rows: 1 });
    await settle();
    await client.callTool({ name: "end_run", arguments: {} });

    // run 2 "buggy": read fires BEFORE write; categoryId null (the silent write/read bug class)
    await client.callTool({ name: "start_run", arguments: { tag: "buggy" } });
    await postP("p-read", base + 110, { rows: 1 });
    await postP("p-write", base + 120, { categoryId: null });
    await settle();
    await client.callTool({ name: "end_run", arguments: {} });

    const result = await client.callTool({ name: "diff_runs", arguments: { a: "r1", b: "r2" } });
    expect(result.isError).toBeFalsy();
    const env = parseEnvelope<{
      data: {
        run_a: { run_id: string; tag: string };
        run_b: { run_id: string; tag: string };
        missing_in_a: unknown[];
        missing_in_b: unknown[];
        ordering_changes: Array<{ first: { probe_id: string }; second: { probe_id: string }; low_confidence?: true }>;
        payload_deltas: Array<{ probe_id: string; payload_a: unknown; payload_b: unknown }>;
      };
      total: number;
      truncated: boolean;
    }>(result);

    // the ordering inversion surfaces, confidently (distinct timestamps)
    expect(env.data.ordering_changes).toHaveLength(1);
    expect(env.data.ordering_changes[0]!.first.probe_id).toBe("p-write");
    expect(env.data.ordering_changes[0]!.second.probe_id).toBe("p-read");
    expect(env.data.ordering_changes[0]!.low_confidence).toBeUndefined();

    // exactly one payload delta (the categoryId), nothing spurious
    expect(env.data.payload_deltas).toHaveLength(1);
    expect(env.data.payload_deltas[0]!.probe_id).toBe("p-write");
    expect(env.data.payload_deltas[0]!.payload_a).toEqual({ categoryId: "cat-1" });
    expect(env.data.payload_deltas[0]!.payload_b).toEqual({ categoryId: null });
    expect(env.data.missing_in_a).toEqual([]);
    expect(env.data.missing_in_b).toEqual([]);
    expect(env.total).toBe(2);

    // structured account, never event dumps (no full timelines retrieved)
    expect(JSON.stringify(env.data)).not.toContain('"events"');
    expect(env.data.run_a).toMatchObject({ run_id: "r1", tag: "clean" });
    expect(env.data.run_b).toMatchObject({ run_id: "r2", tag: "buggy" });

    // RUN_NOT_FOUND both directions; a===b empty
    const ghost = await client.callTool({ name: "diff_runs", arguments: { a: "r1", b: "r-ghost" } });
    expect(parseEnvelope<{ code: string }>(ghost).code).toBe(ERROR_CODES.RUN_NOT_FOUND);
    const same = parseEnvelope<{ total: number }>(
      await client.callTool({ name: "diff_runs", arguments: { a: "r1", b: "r1" } }),
    );
    expect(same.total).toBe(0);

    await client.callTool({ name: "end_session", arguments: {} });
  });

  it("nonexistent run -> RUN_NOT_FOUND with a hint mentioning list_runs", async () => {
    const result = await client.callTool({
      name: "get_timeline",
      arguments: { run: "r-bogus" },
    });
    expect(result.isError).toBe(true);
    const error = parseEnvelope<{ code: string; hint: string }>(result);
    expect(error.code).toBe(ERROR_CODES.RUN_NOT_FOUND);
    expect(error.hint).toContain("list_runs");
    await client.callTool({ name: "end_session", arguments: {} });
  });
});
