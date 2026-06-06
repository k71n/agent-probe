/**
 * Ingest contract integration: conformance + malformed-drop
 * + warnings observability + second-language (curl) proof, over MCP + real HTTP.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);

/** Run real curl; FAIL LOUDLY if curl is missing — a silent skip would fake the second-language coverage. */
async function curl(args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync("curl", args);
    return stdout;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(
        "curl is not installed — the second-language proof REQUIRES it. Install curl and re-run.",
      );
    }
    throw err;
  }
}
import { IngestPipeline, startIngestListener, type IngestListener } from "../ingest/ingest.js";
import { createServer } from "../server.js";
import { SessionManager } from "../session/session-manager.js";

let stateRoot: string;
let manager: SessionManager;
let pipeline: IngestPipeline;
let ingest: IngestListener;
let client: Client;

const settle = () => new Promise((r) => setImmediate(() => setImmediate(r)));

function parseEnvelope<T>(result: unknown): T {
  const content = (result as { content: Array<{ type: string; text: string }> }).content;
  return JSON.parse(content[0]!.text) as T;
}

interface StartData {
  data: { session_id: string; port: number; workspace_root: string };
  warnings?: string[];
}

async function startSession(): Promise<StartData> {
  const result = await client.callTool({
    name: "start_session",
    arguments: { goal: "ingest contract test", workspace_root: ws("contract") },
  });
  expect(result.isError).toBeFalsy();
  return parseEnvelope<StartData>(result);
}

function postEvent(port: number, body: string) {
  return fetch(`http://127.0.0.1:${port}/events`, { method: "POST", body });
}

beforeEach(async () => {
  stateRoot = mkdtempSync(join(tmpdir(), "ingest-contract-test-"));
  manager = new SessionManager({ stateRoot });
  pipeline = new IngestPipeline({
    getActiveSessionId: () => manager.activeSessionId,
    getStore: () => manager.activeStore,
  });
  ingest = await startIngestListener(pipeline);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createServer({
    manager,
    ingestPort: () => ingest.port,
    drainWarnings: () => pipeline.drainWarnings(),
  });
  client = new Client({ name: "ingest-contract-test", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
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

describe("ingest contract over MCP + HTTP", () => {
  it("two services' conformant events land in one store, queryable together", async () => {
    const { data } = await startSession();

    const mk = (probeId: string, service: string) =>
      JSON.stringify({
        session_id: data.session_id,
        probe_id: probeId,
        service,
        file: `${service}.ts`,
        line: 10,
        ts_probe: Date.now(),
        payload: { from: service },
      });

    expect((await postEvent(data.port, mk("p-web", "web"))).status).toBe(202);
    expect((await postEvent(data.port, mk("p-api", "api"))).status).toBe(202);
    await settle();

    const rows = manager.activeStore!.readEvents();
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.service))).toEqual(new Set(["web", "api"]));
    expect(rows.every((r) => r.ts_server > 0 && r.seq > 0)).toBe(true);

    await client.callTool({ name: "end_session", arguments: {} });
  });

  it("a malformed event is dropped and surfaces via warnings on the NEXT tool response", async () => {
    const { data } = await startSession();

    expect((await postEvent(data.port, '{"broken": ')).status).toBe(202); // 202 before validation
    await settle();

    const ended = await client.callTool({ name: "end_session", arguments: {} });
    const envelope = parseEnvelope<{ warnings?: string[] }>(ended);
    expect(envelope.warnings).toBeDefined();
    expect(envelope.warnings!.some((w) => w.includes("malformed"))).toBe(true);
  });

  it("a probe hand-written in a second language (curl) ingests with zero server-side changes", async () => {
    const { data } = await startSession();

    // HAND-WRITTEN literal JSON, exactly as a shell user would type it.
    // Deliberately NOT built from contract.ts types or JSON.stringify —
    // if a refactor ever "DRYs" this through JS helpers, the test stops
    // proving the second-language claim. Leave it as a string.
    const literalJson = `{"session_id":"${data.session_id}","probe_id":"p-curl","service":"shell","file":"deploy.sh","line":12,"ts_probe":${Date.now()},"payload":{"step":"after-write"}}`;

    const status = await curl([
      "-s", "-o", "/dev/null", "-w", "%{http_code}",
      "-X", "POST",
      "-H", "Content-Type: application/json",
      "-d", literalJson,
      `http://127.0.0.1:${data.port}/events`,
    ]);
    expect(status).toBe("202");
    await settle();

    const rows = manager.activeStore!.readEvents();
    expect(rows.some((r) => r.probe_id === "p-curl" && r.service === "shell")).toBe(true);

    await client.callTool({ name: "end_session", arguments: {} });
  });

  it("curl WITHOUT a Content-Type header also ingests (header leniency — many languages' one-liners set none)", async () => {
    const { data } = await startSession();

    // curl -d defaults to application/x-www-form-urlencoded; the server must
    // not care — the contract is "POST JSON to localhost", not "POST JSON
    // with correct headers".
    const literalJson = `{"session_id":"${data.session_id}","probe_id":"p-curl-bare","service":"shell","file":"x.sh","line":1,"ts_probe":${Date.now()},"payload":null}`;

    const status = await curl([
      "-s", "-o", "/dev/null", "-w", "%{http_code}",
      "-X", "POST",
      "-d", literalJson,
      `http://127.0.0.1:${data.port}/events`,
    ]);
    expect(status).toBe("202");
    await settle();

    expect(manager.activeStore!.readEvents().some((r) => r.probe_id === "p-curl-bare")).toBe(true);

    await client.callTool({ name: "end_session", arguments: {} });
  });

  it("the documented JS idiom, verbatim, ingests with zero dependencies (global fetch)", async () => {
    const { data } = await startSession();
    const PORT = data.port;

    // VERBATIM copy of the idiom documented in contract.ts — non-awaited,
    // .catch(() => {}), no retries:
    fetch(`http://127.0.0.1:${PORT}/events`, { method: "POST", body: JSON.stringify({ session_id: data.session_id, probe_id: "p-idiom", service: "web", file: "form.ts", line: 42, ts_probe: Date.now(), payload: { categoryId: null } }) }).catch(() => {});

    // fire-and-forget: give the non-awaited call time to land
    await new Promise((r) => setTimeout(r, 100));
    await settle();

    expect(manager.activeStore!.readEvents().some((r) => r.probe_id === "p-idiom")).toBe(true);
    await client.callTool({ name: "end_session", arguments: {} });
  });

  it("the idiom cannot throw even with the server down (closed port)", async () => {
    const PORT = 1; // privileged + certainly closed
    let syncThrow = false;
    let result: unknown = "sentinel";
    try {
      result = await fetch(`http://127.0.0.1:${PORT}/events`, { method: "POST", body: JSON.stringify({ probe_id: "p-down" }) }).catch(() => {});
    } catch {
      syncThrow = true;
    }
    expect(syncThrow).toBe(false); // .catch(() => {}) absorbs everything
    expect(result).toBeUndefined();
  });

  it("an event with no active session is rejected and the rejection is observable", async () => {
    // no session yet -- the listener is up (per-process lifecycle)
    expect(
      (
        await postEvent(
          ingest.port,
          JSON.stringify({
            session_id: "s-ghost",
            probe_id: "p0",
            service: "web",
            file: "a.ts",
            line: 1,
            ts_probe: Date.now(),
            payload: {},
          }),
        )
      ).status,
    ).toBe(202);
    await settle();

    // next interaction surfaces it
    const envelope = await startSession();
    expect(envelope.warnings).toBeDefined();
    expect(envelope.warnings!.some((w) => w.includes("no active session"))).toBe(true);

    await client.callTool({ name: "end_session", arguments: {} });
  });
});
