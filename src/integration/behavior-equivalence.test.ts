/**
 * Non-perturbation proof.
 *
 * The instrumented golden-demo flow produces application-visible
 * outputs that are deep-equal with the Ingestion Server running vs stopped
 * — probes never block, retry, or surface an error ("behavior with
 * the Ingestion Server stopped is indistinguishable from running").
 * Equivalence is proven on OUTPUTS, never on timing (timing assertions
 * flake in CI; the residual timing caveat is a documented Known Limitation
 * in the README).
 *
 * Also proven: selective trace_id/parent_id correlation
 * exercised end-to-end against an async-heavy staged bug (deferred-commit
 * read-your-write race), proving the W3C headroom flows through ingestion
 * and queries with zero schema changes.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removalRanges, type MarkerHit } from "../cleanup/cleanup-verify.js";
import { IngestPipeline, startIngestListener, type IngestListener } from "../ingest/ingest.js";
import { createServer } from "../server.js";
import { SessionManager } from "../session/session-manager.js";
import { locksDir, sessionsDir } from "../session/state-dir.js";
import { applyRemoval, instrument, makeDemoCopy, spawnDemo } from "./golden-demo.fixture.js";

const ITERATIONS = 5; // deterministic demo: more iterations are CI time, not confidence

let stateRoot: string;
let demoRoot: string;
let ingest: IngestListener;
let manager: SessionManager;
let client: Client;
let demoChild: ChildProcess | undefined;

beforeEach(async () => {
  stateRoot = mkdtempSync(join(tmpdir(), "behavior-eq-state-"));
  demoRoot = makeDemoCopy();
  manager = new SessionManager({ stateRoot });
  ingest = await startIngestListener(
    new IngestPipeline({
      getActiveSessionId: () => manager.activeSessionId,
      getStore: () => manager.activeStore,
      getActiveRunId: () => manager.activeRunId,
    }),
  );
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createServer({ manager, ingestPort: () => ingest.port });
  client = new Client({ name: "behavior-eq-test", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
});

afterEach(async () => {
  demoChild?.kill();
  demoChild = undefined;
  // the DOWN-state leg closes the listener mid-test; double-close rejects
  await ingest.close().catch(() => undefined);
  rmSync(stateRoot, { recursive: true, force: true });
  rmSync(demoRoot, { recursive: true, force: true });
});

function parseText<T>(result: unknown): T {
  const content = (result as { content: Array<{ type: string; text: string }> }).content;
  return JSON.parse(content[0]!.text) as T;
}

interface ShapedEvent {
  probe_id: string;
  ts_probe: number;
  trace_id?: string;
  parent_id?: string;
  payload: unknown;
}

async function waitForProbeEvents(probe: string, count: number): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const span = await client.callTool({ name: "get_span", arguments: { probe } });
    const { total } = parseText<{ total: number }>(span);
    if (total >= count) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`probe ${probe} never reached ${count} event(s)`);
}

/** Run the cleanup ritual to a verified clean destroy (never override). */
async function verifiedClose(): Promise<void> {
  const verify1 = parseText<{ data: { clean: boolean; markers: MarkerHit[] } }>(
    await client.callTool({ name: "verify_cleanup", arguments: {} }),
  );
  if (!verify1.data.clean) {
    applyRemoval(demoRoot, removalRanges({ markers: verify1.data.markers }));
  }
  const verify2 = parseText<{ data: { clean: boolean } }>(
    await client.callTool({ name: "verify_cleanup", arguments: {} }),
  );
  expect(verify2.data.clean).toBe(true);

  const ended = parseText<{ data: { destroyed: boolean; override?: unknown } }>(
    await client.callTool({ name: "end_session", arguments: {} }),
  );
  expect(ended.data.destroyed).toBe(true);
  expect(ended.data.override).toBeUndefined();

  const porcelain = spawnSync("git", ["-C", demoRoot, "status", "--porcelain"], {
    encoding: "utf8",
  });
  expect(porcelain.stdout).toBe("");
  expect(readdirSync(sessionsDir(stateRoot))).toEqual([]);
  expect(readdirSync(locksDir(stateRoot))).toEqual([]);
}

describe("behavior equivalence: ingestion server up vs down", () => {
  /**
   * One iteration of the golden flow; returns every application-visible
   * output: HTTP statuses + full response bodies. The demo is deterministic
   * by design, so no canonicalization is needed — ids restart at 1 with
   * each fresh child.
   */
  async function goldenFlow(port: number): Promise<unknown[]> {
    const post = await fetch(`http://127.0.0.1:${port}/entries`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "buy milk", category: "work" }),
    });
    const postBody: unknown = await post.json();
    const filtered = await fetch(`http://127.0.0.1:${port}/entries?category=work`);
    const filteredBody: unknown = await filtered.json();
    const unfiltered = await fetch(`http://127.0.0.1:${port}/entries`);
    const unfilteredBody: unknown = await unfiltered.json();
    return [post.status, postBody, filtered.status, filteredBody, unfiltered.status, unfilteredBody];
  }

  it("instrumented outputs are indistinguishable with the listener stopped; probes follow the no-retry idiom", async () => {
    const started = parseText<{ data: { session_id: string; port: number } }>(
      await client.callTool({
        name: "start_session",
        arguments: { goal: "prove probing changes nothing", workspace_root: demoRoot },
      }),
    );
    const apiFile = join(demoRoot, "api", "server.mjs");
    instrument(
      apiFile,
      "entries.push(entry);",
      "p-write",
      "{ title: entry.title, categoryId: entry.categoryId }",
      started.data.port,
      started.data.session_id,
    );
    instrument(
      apiFile,
      "const result = category === null",
      "p-read",
      "{ category: category, count: result.length }",
      started.data.port,
      started.data.session_id,
    );

    // Made structural: every inserted probe statement IS the skill idiom
    // idiom — fire-and-forget, error-swallowed, single line, no retry. The
    // idiom is the mechanism; asserting it asserts the no-block/no-retry claim.
    const probeLines = readFileSync(apiFile, "utf8")
      .split("\n")
      .filter((l) => l.includes("/events"));
    expect(probeLines).toHaveLength(2);
    for (const line of probeLines) {
      expect(line).toContain(".catch(() => {});");
      expect(line).not.toMatch(/\bawait\b/);
      expect(line).not.toMatch(/retry|setInterval|for\s*\(|while\s*\(/);
    }

    // UP state: listener running, N iterations against a fresh child
    const upStderr: Buffer[] = [];
    const up = await spawnDemo(demoRoot);
    demoChild = up.child;
    demoChild.stderr!.on("data", (d: Buffer) => upStderr.push(d));
    const upOutputs: unknown[][] = [];
    for (let i = 0; i < ITERATIONS; i++) upOutputs.push(await goldenFlow(up.port));
    demoChild.kill();
    demoChild = undefined;

    // DOWN state: the Ingestion Server is genuinely stopped; the session and
    // probes still exist. Probes now hit a closed port (ECONNREFUSED) and the
    // .catch absorbs it. Fresh child = identical starting state.
    await ingest.close();
    const downStderr: Buffer[] = [];
    const down = await spawnDemo(demoRoot);
    demoChild = down.child;
    demoChild.stderr!.on("data", (d: Buffer) => downStderr.push(d));
    const downOutputs: unknown[][] = [];
    for (let i = 0; i < ITERATIONS; i++) downOutputs.push(await goldenFlow(down.port));

    // application-visible outputs are indistinguishable (the events
    // themselves live only in the store — not an application-visible output).
    expect(downOutputs).toEqual(upOutputs);
    // no probe surfaced an error to the application in either state
    expect(Buffer.concat(upStderr).toString()).toBe("");
    expect(Buffer.concat(downStderr).toString()).toBe("");
    // (no wall-clock assertions by design: reaching here without the vitest
    // timeout firing is the "no probe blocks" tripwire)

    demoChild.kill();
    demoChild = undefined;
    // verify_cleanup scans server-side (filesystem only) — no listener needed
    await verifiedClose();
  }, 60_000);
});

describe("async-heavy bug + selective traceparent headroom", () => {
  it("trace_id/parent_id flow through ingestion and queries; correlation orders the async chain", async () => {
    const traceId = "trace-async-0001"; // one trace_id per logical request, generated by the test-as-agent
    const started = parseText<{ data: { session_id: string; port: number } }>(
      await client.callTool({
        name: "start_session",
        arguments: { goal: "why does the entry appear only sometimes?", workspace_root: demoRoot },
      }),
    );
    const sid = started.data.session_id;
    const apiFile = join(demoRoot, "api", "server.mjs");

    // selective correlation: the async chain (accept -> deferred commit)
    // carries the trace; the read probe carries nothing — correlation goes
    // where causality matters, nowhere else
    instrument(
      apiFile,
      "const pending = { id: nextId++",
      "p-accept",
      "{ title: pending.title, id: pending.id }",
      started.data.port,
      sid,
      `trace_id: "${traceId}"`,
    );
    instrument(
      apiFile,
      "entries.push(pending);",
      "p-commit",
      "{ id: pending.id, committed: entries.length }",
      started.data.port,
      sid,
      `trace_id: "${traceId}", parent_id: "p-accept"`,
    );
    instrument(
      apiFile,
      "const result = category === null",
      "p-read",
      "{ category: category, count: result.length }",
      started.data.port,
      sid,
    );

    const spawned = await spawnDemo(demoRoot);
    demoChild = spawned.child;
    const apiPort = spawned.port;

    const run = parseText<{ data: { run_id: string } }>(
      await client.callTool({ name: "start_run", arguments: { tag: "async-race" } }),
    );

    // the race, observed: POST returns 200, an immediate read sees nothing…
    const post = await fetch(`http://127.0.0.1:${apiPort}/entries-async`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "async note", category: "work" }),
    });
    expect(post.status).toBe(200);
    const immediate = (await (await fetch(`http://127.0.0.1:${apiPort}/entries`)).json()) as unknown[];
    expect(immediate).toEqual([]); // read-your-write race

    // …and a later read sees the committed entry
    let delayed: unknown[] = [];
    for (let i = 0; i < 100; i++) {
      delayed = (await (await fetch(`http://127.0.0.1:${apiPort}/entries`)).json()) as unknown[];
      if (delayed.length > 0) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(delayed).toHaveLength(1);

    await waitForProbeEvents("p-accept", 1);
    await waitForProbeEvents("p-commit", 1);
    await client.callTool({ name: "end_run", arguments: {} });

    // headroom through get_timeline: fields arrive EXACTLY as sent
    const timeline = parseText<{ data: { events: ShapedEvent[] } }>(
      await client.callTool({ name: "get_timeline", arguments: { run: run.data.run_id } }),
    );
    const accept = timeline.data.events.find((e) => e.probe_id === "p-accept")!;
    const commit = timeline.data.events.find((e) => e.probe_id === "p-commit")!;
    expect(accept.trace_id).toBe(traceId);
    expect(accept).not.toHaveProperty("parent_id"); // omitted when not sent — never null
    expect(commit.trace_id).toBe(traceId);
    expect(commit.parent_id).toBe("p-accept"); // selective parent link

    // …and the un-correlated read probes carry neither field
    const reads = timeline.data.events.filter((e) => e.probe_id === "p-read");
    expect(reads.length).toBeGreaterThanOrEqual(2);
    for (const read of reads) {
      expect(read).not.toHaveProperty("trace_id");
      expect(read).not.toHaveProperty("parent_id");
    }

    // headroom through get_span too (both query tools, zero schema changes)
    const span = parseText<{ data: { events: ShapedEvent[] } }>(
      await client.callTool({ name: "get_span", arguments: { probe: "p-commit" } }),
    );
    expect(span.data.events[0]).toMatchObject({ trace_id: traceId, parent_id: "p-accept" });

    // correlation proof: client-side trace filter (no trace_id query filter
    // exists, and none gets added — the 9-tool surface is frozen); the chain
    // orders accept -> commit with the race's empty read between them
    const chain = timeline.data.events
      .filter((e) => e.trace_id === traceId)
      .sort((a, b) => a.ts_probe - b.ts_probe);
    expect(chain.map((e) => e.probe_id)).toEqual(["p-accept", "p-commit"]);
    const emptyRead = reads.find((e) => (e.payload as { count: number }).count === 0)!;
    expect(emptyRead.ts_probe).toBeGreaterThanOrEqual(accept.ts_probe);
    expect(emptyRead.ts_probe).toBeLessThanOrEqual(commit.ts_probe);

    demoChild.kill();
    demoChild = undefined;
    await verifiedClose();
  }, 60_000);
});
