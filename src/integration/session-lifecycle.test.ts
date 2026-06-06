/**
 * Session lifecycle integration: start -> ingest -> destroy; instance
 * conflict; orphan recovery; the verified leave-no-trace close.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removalRanges, type MarkerHit } from "../cleanup/cleanup-verify.js";
import { ERROR_CODES, LIMITS, MARKER_TOKEN } from "../constants.js";
import { IngestPipeline, startIngestListener, type IngestListener } from "../ingest/ingest.js";
import { createServer } from "../server.js";
import { SessionManager } from "../session/session-manager.js";
import { locksDir, sessionsDir } from "../session/state-dir.js";

let stateRoot: string;
let ingest: IngestListener;
let manager: SessionManager;
let client: Client;

beforeEach(async () => {
  stateRoot = mkdtempSync(join(tmpdir(), "session-lifecycle-test-"));
  manager = new SessionManager({ stateRoot });
  ingest = await startIngestListener(
    new IngestPipeline({
      getActiveSessionId: () => manager.activeSessionId,
      getStore: () => manager.activeStore,
    }),
  );
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createServer({ manager, ingestPort: () => ingest.port });
  client = new Client({ name: "lifecycle-test", version: "0.0.0" });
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

function parseText<T>(result: unknown): T {
  const content = (result as { content: Array<{ type: string; text: string }> }).content;
  return JSON.parse(content[0]!.text) as T;
}

describe("session lifecycle over MCP", () => {
  it("start_session creates the db and returns the full envelope; end_session removes every file", async () => {
    const started = await client.callTool({
      name: "start_session",
      arguments: { goal: "find the bug", workspace_root: ws("e2e") },
    });
    expect(started.isError).toBeFalsy();
    const envelope = parseText<{
      data: { session_id: string; port: number; workspace_root: string };
      truncated: boolean;
      total: number;
    }>(started);

    // envelope carries session ID, ingestion port, echoed workspace root
    expect(envelope.truncated).toBe(false);
    expect(envelope.total).toBe(1);
    expect(envelope.data.session_id).toBeTruthy();
    expect(envelope.data.port).toBe(ingest.port);
    expect(envelope.data.workspace_root).toBe(ws("e2e"));

    // ingestion listener is bound to localhost on that exact port
    const addr = ingest.server.address();
    expect(addr).toMatchObject({ address: "127.0.0.1", port: ingest.port });

    const dbPath = join(sessionsDir(stateRoot), `${envelope.data.session_id}.db`);
    expect(existsSync(dbPath)).toBe(true);

    // destructive end -- db closed, unlinked, no sidecars, no shadow data
    const ended = await client.callTool({ name: "end_session", arguments: {} });
    expect(ended.isError).toBeFalsy();
    expect(readdirSync(sessionsDir(stateRoot))).toEqual([]);
    expect(readdirSync(locksDir(stateRoot))).toEqual([]);
  });

  it("second instance targeting the same workspace_root fails with INSTANCE_CONFLICT naming the holder", async () => {
    const child = spawn("sleep", ["30"]);
    await new Promise((r) => child.once("spawn", r));
    try {
      mkdirSync(locksDir(stateRoot), { recursive: true });
      writeFileSync(
        join(locksDir(stateRoot), manager.lockName(ws("contested"))),
        JSON.stringify({ pid: child.pid, workspace_root: ws("contested") }),
      );

      const result = await client.callTool({
        name: "start_session",
        arguments: { goal: "goal", workspace_root: ws("contested") },
      });
      expect(result.isError).toBe(true);
      const error = parseText<{ code: string; hint: string }>(result);
      expect(error.code).toBe(ERROR_CODES.INSTANCE_CONFLICT);
      expect(error.hint).toContain(String(child.pid));
    } finally {
      child.kill();
    }
  });

  it("orphan recovery: crash → surface → block → dispose → clean start", async () => {
    // simulate a crashed previous process: session db exists, lock points at a dead PID
    const dead = spawn("true");
    await new Promise((r) => dead.once("exit", r));
    const { EvidenceStore } = await import("../evidence/evidence-store.js");
    EvidenceStore.create(sessionsDir(stateRoot), "s-crashed", "the lost investigation");
    mkdirSync(locksDir(stateRoot), { recursive: true });
    writeFileSync(
      join(locksDir(stateRoot), manager.lockName(ws("crashed"))),
      JSON.stringify({ pid: dead.pid, workspace_root: ws("crashed"), session_id: "s-crashed" }),
    );

    // blocked with STALE_SESSION_EXISTS, hint names the orphan
    const blocked = await client.callTool({
      name: "start_session",
      arguments: { goal: "new hunt", workspace_root: ws("new") },
    });
    expect(blocked.isError).toBe(true);
    const error = parseText<{ code: string; hint: string }>(blocked);
    expect(error.code).toBe(ERROR_CODES.STALE_SESSION_EXISTS);
    expect(error.hint).toContain("s-crashed");

    // explicit disposal → orphan gone (db + sidecars + dead lock), new session starts clean
    const started = await client.callTool({
      name: "start_session",
      arguments: { goal: "new hunt", workspace_root: ws("new"), stale: "dispose" },
    });
    expect(started.isError).toBeFalsy();
    const envelope = parseText<{ data: { session_id: string } }>(started);
    expect(envelope.data.session_id).not.toBe("s-crashed"); // never resumed
    const residue = readdirSync(sessionsDir(stateRoot)).filter((f) => f.startsWith("s-crashed"));
    expect(residue).toEqual([]);

    await client.callTool({ name: "end_session", arguments: {} });
  });

  it("start_session rejects a relative workspace_root at the schema boundary", async () => {
    const result = await client.callTool({
      name: "start_session",
      arguments: { goal: "goal", workspace_root: "relative/path" },
    });
    expect(result.isError).toBe(true);
    const content = result.content as Array<{ type: string; text: string }>;
    expect(content[0]!.text).toMatch(/absolute/i); // zod refine message surfaces
  });
});

describe("verified close over MCP (the leave-no-trace loop)", () => {
  const begin = (id: string) => `// ${MARKER_TOKEN}-begin ${id}`;
  const end = (id: string) => `// ${MARKER_TOKEN}-end ${id}`;

  interface VerifyData {
    clean: boolean;
    markers: MarkerHit[];
    orphans: MarkerHit[];
    files_scanned: number;
  }
  interface EndData {
    session_id: string;
    destroyed: boolean;
    override?: { residual_count: number | null; locations: MarkerHit[] };
  }

  /** The mechanical removal procedure, agent-side: bottom-up inclusive deletion. */
  function applyRemoval(root: string, ranges: ReturnType<typeof removalRanges>): void {
    const byFile = new Map<string, ReturnType<typeof removalRanges>>();
    for (const r of ranges) {
      const list = byFile.get(r.file) ?? [];
      list.push(r);
      byFile.set(r.file, list);
    }
    for (const [file, fileRanges] of byFile) {
      fileRanges.sort((a, b) => b.start_line - a.start_line);
      const lines = readFileSync(join(root, file), "utf8").split("\n");
      for (const r of fileRanges) lines.splice(r.start_line - 1, r.end_line - r.start_line + 1);
      writeFileSync(join(root, file), lines.join("\n"));
    }
  }

  it("verify -> refused close -> remove -> verify clean -> destroyed", async () => {
    const root = ws("loop");
    spawnSync("git", ["init", "-q", root]); // exercise the scan's git path
    writeFileSync(
      join(root, "svc.ts"),
      `${begin("p1")}\nfetch("http://127.0.0.1:9/e").catch(() => {});\n${end("p1")}\nrest();\n`,
    );

    await client.callTool({
      name: "start_session",
      arguments: { goal: "leave no trace", workspace_root: root },
    });

    // server-side scan returns exact locations
    const verify1 = await client.callTool({ name: "verify_cleanup", arguments: {} });
    expect(verify1.isError).toBeFalsy();
    const v1 = parseText<{ data: VerifyData; total: number; truncated: boolean }>(verify1);
    expect(v1.data.clean).toBe(false);
    expect(v1.data.markers).toEqual([
      { file: "svc.ts", line: 1, kind: "begin", probe_id: "p1" },
      { file: "svc.ts", line: 3, kind: "end", probe_id: "p1" },
    ]);
    expect(v1.total).toBe(2);

    // close refused with MARKERS_REMAIN
    const refused = await client.callTool({ name: "end_session", arguments: {} });
    expect(refused.isError).toBe(true);
    const err = parseText<{ code: string; hint: string }>(refused);
    expect(err.code).toBe(ERROR_CODES.MARKERS_REMAIN);
    expect(err.hint).toContain("verify_cleanup");

    // refusal keeps the session alive: a query tool still works, lock still held
    const runs = await client.callTool({ name: "list_runs", arguments: {} });
    expect(runs.isError).toBeFalsy();
    expect(readdirSync(locksDir(stateRoot)).length).toBe(1);

    // remove per the mechanical procedure, driven ONLY by the server's reported markers
    applyRemoval(root, removalRanges({ markers: v1.data.markers }));

    const verify2 = await client.callTool({ name: "verify_cleanup", arguments: {} });
    const v2 = parseText<{ data: VerifyData }>(verify2);
    expect(v2.data.clean).toBe(true);
    expect(v2.data.markers).toEqual([]);
    expect(v2.data.orphans).toEqual([]);

    // gate passes: destroyed, db gone, lock gone, no override report
    const ended = await client.callTool({ name: "end_session", arguments: {} });
    expect(ended.isError).toBeFalsy();
    const endData = parseText<{ data: EndData }>(ended);
    expect(endData.data.destroyed).toBe(true);
    expect(endData.data.override).toBeUndefined();
    expect(readdirSync(sessionsDir(stateRoot))).toEqual([]);
    expect(readdirSync(locksDir(stateRoot))).toEqual([]);
  });

  it("override leg: destroys despite residuals and reports them — visible, never silent", async () => {
    const root = ws("override");
    writeFileSync(join(root, "a.ts"), `${begin("p1")}\nstmt();\n${end("p1")}\n`);

    const started = parseText<{ data: { session_id: string } }>(
      await client.callTool({
        name: "start_session",
        arguments: { goal: "g", workspace_root: root },
      }),
    );

    const ended = await client.callTool({ name: "end_session", arguments: { override: true } });
    expect(ended.isError).toBeFalsy();
    const endData = parseText<{ data: EndData }>(ended);
    expect(endData.data.destroyed).toBe(true);
    expect(endData.data.override).toMatchObject({ residual_count: 2 });
    expect(endData.data.override!.locations).toHaveLength(2);

    // destruction honored DESPITE the override: the db file is GONE
    const dbPath = join(sessionsDir(stateRoot), `${started.data.session_id}.db`);
    expect(existsSync(dbPath)).toBe(false);
    expect(readdirSync(sessionsDir(stateRoot))).toEqual([]);
    expect(readdirSync(locksDir(stateRoot))).toEqual([]);
  });

  it("bounded envelope: hits beyond MAX_QUERY_EVENTS are clamped with truncated and the true total", async () => {
    const root = ws("flood");
    const lines: string[] = [];
    const pairCount = LIMITS.MAX_QUERY_EVENTS / 2 + 1; // 251 pairs = 502 hits > 500 cap
    for (let i = 0; i < pairCount; i++) lines.push(begin(`p${i}`), "stmt();", end(`p${i}`));
    writeFileSync(join(root, "many.ts"), lines.join("\n"));

    await client.callTool({
      name: "start_session",
      arguments: { goal: "g", workspace_root: root },
    });

    const verify = await client.callTool({ name: "verify_cleanup", arguments: {} });
    const v = parseText<{ data: VerifyData; total: number; truncated: boolean }>(verify);
    expect(v.total).toBe(pairCount * 2); // the TRUE hit count
    expect(v.truncated).toBe(true);
    expect(v.data.markers).toHaveLength(LIMITS.MAX_QUERY_EVENTS);
    expect(v.data.clean).toBe(false);

    // override locations are bounded by the same cap
    const ended = parseText<{ data: EndData }>(
      await client.callTool({ name: "end_session", arguments: { override: true } }),
    );
    expect(ended.data.override!.residual_count).toBe(pairCount * 2);
    expect(ended.data.override!.locations).toHaveLength(LIMITS.MAX_QUERY_EVENTS);
  });
});
