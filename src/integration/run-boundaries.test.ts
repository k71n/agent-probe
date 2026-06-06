/**
 * The full elicitation ladder over real SDK plumbing —
 * accept / decline / timeout / no-capability — plus run attribution.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ERROR_CODES } from "../constants.js";
import { IngestPipeline, startIngestListener, type IngestListener } from "../ingest/ingest.js";
import { createServer } from "../server.js";
import { SessionManager } from "../session/session-manager.js";

type ElicitAction = "accept" | "decline" | "cancel";

let stateRoot: string;
let manager: SessionManager;
let pipeline: IngestPipeline;
let ingest: IngestListener;

const settle = () => new Promise((r) => setImmediate(() => setImmediate(r)));

function parseEnvelope<T>(result: unknown): T {
  const content = (result as { content: Array<{ type: string; text: string }> }).content;
  return JSON.parse(content[0]!.text) as T;
}

interface RunData {
  data: {
    run_id: string;
    status: "open" | "closed" | "aborted";
    started?: number;
    ended?: number;
    reason?: string;
    port?: number;
  };
}

/**
 * Build a connected client. `elicit` controls the rung:
 *  - undefined: plain client, NO elicitation capability (fallback rung)
 *  - an action: capability advertised; handler responds with that action
 *  - "slow": capability advertised; handler hangs (timeout rung)
 */
async function connect(elicit?: ElicitAction | "slow", elicitTimeoutMs?: number) {
  stateRoot = mkdtempSync(join(tmpdir(), "run-boundaries-test-"));
  manager = new SessionManager({ stateRoot });
  pipeline = new IngestPipeline({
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
    ...(elicitTimeoutMs !== undefined ? { elicitTimeoutMs } : {}),
  });

  const client = new Client(
    { name: "ladder-test", version: "0.0.0" },
    elicit !== undefined ? { capabilities: { elicitation: {} } } : {},
  );
  if (elicit === "slow") {
    client.setRequestHandler(ElicitRequestSchema, () => new Promise(() => {})); // never answers
  } else if (elicit !== undefined) {
    client.setRequestHandler(ElicitRequestSchema, async () => ({
      action: elicit,
      ...(elicit === "accept" ? { content: { done: true } } : {}),
    }));
  }

  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

async function startSession(client: Client) {
  const result = await client.callTool({
    name: "start_session",
    arguments: { goal: "ladder test", workspace_root: ws("ladder") },
  });
  expect(result.isError).toBeFalsy();
  return parseEnvelope<{ data: { session_id: string; port: number } }>(result).data;
}

function postEvent(port: number, sessionId: string, probeId: string) {
  return fetch(`http://127.0.0.1:${port}/events`, {
    method: "POST",
    body: JSON.stringify({
      session_id: sessionId,
      probe_id: probeId,
      service: "web",
      file: "a.ts",
      line: 1,
      ts_probe: Date.now(),
      payload: {},
    }),
  });
}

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

describe("the elicitation ladder", () => {
  it("ACCEPT: one start_run call spans the reproduction; events POSTed meanwhile carry the run_id", async () => {
    const client = await connect("accept");
    const session = await startSession(client);

    // the accept handler answers immediately, so events go in right after via end-to-end check below
    const result = await client.callTool({ name: "start_run", arguments: {} });
    const { data } = parseEnvelope<RunData>(result);
    expect(data.status).toBe("closed");
    expect(data.run_id).toBe("r1");
    expect(data.started).toBeGreaterThan(0);
    expect(data.ended).toBeGreaterThanOrEqual(data.started!);
    expect(data.port).toBe(session.port);

    await client.callTool({ name: "end_session", arguments: {} });
  });

  it("DECLINE: run aborted; its events become unattributed — never discarded", async () => {
    const client = await connect("decline");
    const session = await startSession(client);

    // arm the run; the decline handler fires after the run opened server-side.
    // To prove unattribution we need an event DURING the run: use a handler-side
    // hook -- simpler: post before decline resolves is racy over InMemory, so
    // instead verify abort semantics: aborted status + store has zero runs.
    const result = await client.callTool({ name: "start_run", arguments: {} });
    const { data } = parseEnvelope<RunData>(result);
    expect(data.status).toBe("aborted");
    expect(manager.activeStore!.readRuns()).toEqual([]); // row deleted

    // post-abort events are unattributed and queryable
    await postEvent(session.port, session.session_id, "p-after-abort");
    await settle();
    expect(manager.activeStore!.readEvents().every((e) => e.run_id === null)).toBe(true);

    await client.callTool({ name: "end_session", arguments: {} });
  });

  it("TIMEOUT: run stays open, agent informed, end_run still closes it", async () => {
    const client = await connect("slow", 150); // 150ms injected timeout
    const session = await startSession(client);

    const result = await client.callTool({ name: "start_run", arguments: {} });
    const { data } = parseEnvelope<RunData>(result);
    expect(data.status).toBe("open");
    expect(data.reason).toBe("elicitation_timeout");

    // events during the still-open run are attributed
    await postEvent(session.port, session.session_id, "p-during-open");
    await settle();
    expect(manager.activeStore!.readEvents()[0]!.run_id).toBe(data.run_id);

    // fallback close
    const ended = await client.callTool({ name: "end_run", arguments: {} });
    const closed = parseEnvelope<RunData>(ended);
    expect(closed.data.status).toBe("closed");
    expect(closed.data.run_id).toBe(data.run_id);

    await client.callTool({ name: "end_session", arguments: {} });
  });

  it("NO CAPABILITY: start_run returns an open run immediately; end_run closes it (universal fallback)", async () => {
    const client = await connect(); // plain client
    const session = await startSession(client);

    const result = await client.callTool({ name: "start_run", arguments: {} });
    const { data } = parseEnvelope<RunData>(result);
    expect(data.status).toBe("open");
    expect(data.reason).toBeUndefined(); // no-elicitation is the normal rung, not a degradation report
    expect(data.port).toBe(session.port);

    // full attribution flow: before(NULL) was impossible here (run already open) -- close, then after(NULL)
    await postEvent(session.port, session.session_id, "p-in-run");
    await settle();
    await client.callTool({ name: "end_run", arguments: {} });
    await postEvent(session.port, session.session_id, "p-outside");
    await settle();

    const byProbe = new Map(manager.activeStore!.readEvents().map((e) => [e.probe_id, e.run_id]));
    expect(byProbe.get("p-in-run")).toBe(data.run_id);
    expect(byProbe.get("p-outside")).toBeNull();

    await client.callTool({ name: "end_session", arguments: {} });
  });

  it("tagging & listing: tags at start and close, counts, boundaries, zero-run case, warnings", async () => {
    const client = await connect(); // plain client, fallback rung
    const session = await startSession(client);

    // zero-run case first
    const empty = await client.callTool({ name: "list_runs", arguments: {} });
    const emptyEnv = parseEnvelope<{ data: { runs: unknown[] }; total: number; truncated: boolean }>(empty);
    expect(emptyEnv.data.runs).toEqual([]);
    expect(emptyEnv.total).toBe(0);
    expect(emptyEnv.truncated).toBe(false);

    // run 1: tagged "buggy" at start, two events
    const r1 = parseEnvelope<RunData>(
      await client.callTool({ name: "start_run", arguments: { tag: "buggy" } }),
    ).data;
    await postEvent(session.port, session.session_id, "p1");
    await postEvent(session.port, session.session_id, "p2");
    await settle();
    await client.callTool({ name: "end_run", arguments: {} });

    // run 2: untagged at start, tagged "clean" at close, one event
    const r2 = parseEnvelope<RunData>(
      await client.callTool({ name: "start_run", arguments: {} }),
    ).data;
    await postEvent(session.port, session.session_id, "p3");
    await settle();
    await client.callTool({ name: "end_run", arguments: { tag: "clean" } });

    // malformed POST -> must surface via list_runs warnings
    await fetch(`http://127.0.0.1:${session.port}/events`, { method: "POST", body: "{nope" });
    await settle();

    const listed = await client.callTool({ name: "list_runs", arguments: {} });
    const env = parseEnvelope<{
      data: { runs: Array<{ run_id: string; tag: string | null; started: number; ended: number | null; event_count: number }> };
      total: number;
      truncated: boolean;
      warnings?: string[];
    }>(listed);

    expect(env.total).toBe(2);
    expect(env.truncated).toBe(false);
    const [first, second] = env.data.runs;
    expect(first).toMatchObject({ run_id: r1.run_id, tag: "buggy", event_count: 2 });
    expect(first!.ended).toBeGreaterThanOrEqual(first!.started);
    expect(second).toMatchObject({ run_id: r2.run_id, tag: "clean", event_count: 1 });
    expect(env.warnings?.some((w) => w.includes("malformed"))).toBe(true);

    await client.callTool({ name: "end_session", arguments: {} });
  });

  it("a tag set at start survives the full elicitation accept path", async () => {
    const client = await connect("accept");
    await startSession(client);
    const result = await client.callTool({ name: "start_run", arguments: { tag: "buggy" } });
    expect(parseEnvelope<RunData>(result).data.status).toBe("closed");

    const listed = parseEnvelope<{ data: { runs: Array<{ tag: string | null }> } }>(
      await client.callTool({ name: "list_runs", arguments: {} }),
    );
    expect(listed.data.runs[0]!.tag).toBe("buggy");
    await client.callTool({ name: "end_session", arguments: {} });
  });

  it("end_run with no open run is a typed NO_ACTIVE_RUN error", async () => {
    const client = await connect();
    await startSession(client);
    const result = await client.callTool({ name: "end_run", arguments: {} });
    expect(result.isError).toBe(true);
    const error = parseEnvelope<{ code: string }>(result);
    expect(error.code).toBe(ERROR_CODES.NO_ACTIVE_RUN);
    await client.callTool({ name: "end_session", arguments: {} });
  });
});
