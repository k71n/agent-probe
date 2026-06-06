/**
 * Golden demo end-to-end proof: the full loop —
 * instrument → reproduce → analyze → clean up — executed against the real
 * stack with the test playing the AGENT, following the shipped playbook.
 *
 * Fixture discipline: examples/golden-demo/ is copied to a tmp dir and
 * NEVER instrumented in place; the tmp copy gets its own git repo so the
 * final leave-no-trace assertion is `git status --porcelain` === "".
 * (Fixture helpers shared with behavior-equivalence.test.ts.)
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
import { applyRemoval, DEMO_SRC, instrument, makeDemoCopy, spawnDemo } from "./golden-demo.fixture.js";

let stateRoot: string;
let demoRoot: string;
let ingest: IngestListener;
let manager: SessionManager;
let client: Client;
let demoChild: ChildProcess | undefined;

beforeEach(async () => {
  stateRoot = mkdtempSync(join(tmpdir(), "golden-demo-state-"));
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
  client = new Client({ name: "golden-demo-test", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
});

afterEach(async () => {
  demoChild?.kill(); // no zombie processes, pass or fail
  demoChild = undefined;
  await ingest.close();
  rmSync(stateRoot, { recursive: true, force: true });
  rmSync(demoRoot, { recursive: true, force: true });
});

function parseText<T>(result: unknown): T {
  const content = (result as { content: Array<{ type: string; text: string }> }).content;
  return JSON.parse(content[0]!.text) as T;
}

interface ShapedEvent {
  probe_id: string;
  service: string;
  payload: unknown;
}

/** Poll until the store holds `count` events for a probe (fire-and-forget is async). */
async function waitForProbeEvents(probe: string, count: number): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const span = await client.callTool({ name: "get_span", arguments: { probe } });
    const { total } = parseText<{ total: number }>(span);
    if (total >= count) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`probe ${probe} never reached ${count} event(s)`);
}

describe("golden demo stages the silent write/read bug deterministically", () => {
  it("POST returns 200 with categoryId null; filtered read is empty; no errors in either layer", async () => {
    const stderrChunks: Buffer[] = [];
    const spawned = await spawnDemo(demoRoot);
    demoChild = spawned.child;
    const port = spawned.port;
    demoChild.stderr!.on("data", (d: Buffer) => stderrChunks.push(d));

    // run the reproduction twice — same input, same silent failure, every time
    for (let attempt = 0; attempt < 2; attempt++) {
      const post = await fetch(`http://127.0.0.1:${port}/entries`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "buy milk", category: "work" }),
      });
      expect(post.status).toBe(200); // the save "succeeds" — the failure is silent
      const created = (await post.json()) as { title: string; categoryId: unknown };
      expect(created.title).toBe("buy milk");
      expect(created.categoryId).toBeNull(); // written with categoryId: null

      const filtered = await fetch(`http://127.0.0.1:${port}/entries?category=work`);
      expect(filtered.status).toBe(200);
      expect(await filtered.json()).toEqual([]); // the entry never appears

      const unfiltered = await fetch(`http://127.0.0.1:${port}/entries`);
      expect(((await unfiltered.json()) as unknown[]).length).toBe(attempt + 1);
    }

    expect(Buffer.concat(stderrChunks).toString()).toBe(""); // no errors anywhere
  }, 30_000);
});

describe("full debugging loop over MCP", () => {
  it("instrument -> two runs -> timeline reveals root cause -> verified cleanup -> destroy, leaving no trace", async () => {
    // 1. start_session scoped to the tmp copy
    const started = parseText<{ data: { session_id: string; port: number } }>(
      await client.callTool({
        name: "start_session",
        arguments: { goal: "why does the saved entry never appear in the list?", workspace_root: demoRoot },
      }),
    );
    const sid = started.data.session_id;

    // 2. probe BOTH sides of the data boundary (playbook strategy):
    //    write path = what was persisted; read path = what was filtered + result count
    const apiFile = join(demoRoot, "api", "server.mjs");
    instrument(
      apiFile,
      "entries.push(entry);",
      "p-write",
      "{ title: entry.title, categoryId: entry.categoryId }",
      started.data.port,
      sid,
    );
    instrument(
      apiFile,
      "const result = category === null",
      "p-read",
      "{ category: category, count: result.length }",
      started.data.port,
      sid,
    );

    // 3. spawn the instrumented backend
    const spawned = await spawnDemo(demoRoot);
    demoChild = spawned.child;
    const apiPort = spawned.port;

    // 4. run "buggy": reproduce the failure — save, then read through the filter
    const buggyRun = parseText<{ data: { run_id: string; status: string } }>(
      await client.callTool({ name: "start_run", arguments: { tag: "buggy" } }),
    );
    expect(buggyRun.data.status).toBe("open"); // no elicitation in this client

    const post = await fetch(`http://127.0.0.1:${apiPort}/entries`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "buy milk", category: "work" }),
    });
    expect(post.status).toBe(200);
    const filtered = (await (await fetch(`http://127.0.0.1:${apiPort}/entries?category=work`)).json()) as unknown[];
    expect(filtered).toEqual([]); // the bug, observed

    await waitForProbeEvents("p-write", 1);
    await waitForProbeEvents("p-read", 1);
    await client.callTool({ name: "end_run", arguments: {} });

    // 5. run "clean": the working comparison — unfiltered read shows the entry
    parseText<{ data: { run_id: string } }>(
      await client.callTool({ name: "start_run", arguments: { tag: "clean" } }),
    );
    const unfiltered = (await (await fetch(`http://127.0.0.1:${apiPort}/entries`)).json()) as unknown[];
    expect(unfiltered.length).toBe(1); // present without the filter

    await waitForProbeEvents("p-read", 2);
    await client.callTool({ name: "end_run", arguments: {} });

    // 6. analysis: list_runs shows both; the buggy timeline carries the root cause
    const runs = parseText<{
      data: { runs: Array<{ run_id: string; tag: string | null; event_count: number }> };
    }>(await client.callTool({ name: "list_runs", arguments: {} }));
    expect(runs.data.runs.map((r) => r.tag)).toEqual(["buggy", "clean"]);

    const buggyId = runs.data.runs[0]!.run_id;
    const cleanId = runs.data.runs[1]!.run_id;

    const buggyTimeline = parseText<{ data: { events: ShapedEvent[] } }>(
      await client.callTool({ name: "get_timeline", arguments: { run: buggyId } }),
    );
    const write = buggyTimeline.data.events.find((e) => e.probe_id === "p-write");
    const read = buggyTimeline.data.events.find((e) => e.probe_id === "p-read");
    // the discriminating fields: persisted categoryId is null…
    expect(write?.payload).toMatchObject({ title: "buy milk", categoryId: null });
    // …while the read filtered on "work" and matched nothing. Root cause revealed.
    expect(read?.payload).toMatchObject({ category: "work", count: 0 });

    const cleanTimeline = parseText<{ data: { events: ShapedEvent[] } }>(
      await client.callTool({ name: "get_timeline", arguments: { run: cleanId } }),
    );
    const cleanRead = cleanTimeline.data.events.find((e) => e.probe_id === "p-read");
    expect(cleanRead?.payload).toMatchObject({ category: null, count: 1 }); // no filter -> present

    // 7. cleanup ritual: server-reported locations -> bottom-up removal -> re-verify
    const verify1 = parseText<{ data: { clean: boolean; markers: MarkerHit[] } }>(
      await client.callTool({ name: "verify_cleanup", arguments: {} }),
    );
    expect(verify1.data.clean).toBe(false);
    expect(verify1.data.markers).toHaveLength(4); // 2 probes x begin+end

    applyRemoval(demoRoot, removalRanges({ markers: verify1.data.markers }));

    const verify2 = parseText<{ data: { clean: boolean; markers: MarkerHit[]; orphans: MarkerHit[] } }>(
      await client.callTool({ name: "verify_cleanup", arguments: {} }),
    );
    expect(verify2.data.clean).toBe(true);
    expect(verify2.data.orphans).toEqual([]);

    demoChild.kill();

    // 8. destroy, then leave-no-trace: byte-identical workspace, no state residue
    const ended = parseText<{ data: { destroyed: boolean; override?: unknown } }>(
      await client.callTool({ name: "end_session", arguments: {} }),
    );
    expect(ended.data.destroyed).toBe(true);
    expect(ended.data.override).toBeUndefined(); // never needed in a correct loop

    const porcelain = spawnSync("git", ["-C", demoRoot, "status", "--porcelain"], {
      encoding: "utf8",
    });
    expect(porcelain.stdout).toBe(""); // byte-identical restoration
    expect(readdirSync(sessionsDir(stateRoot))).toEqual([]); // db gone
    expect(readdirSync(locksDir(stateRoot))).toEqual([]); // lock gone
  }, 60_000);
});

describe("zero instrumentation dependencies in the demo", () => {
  it("demo sources import nothing beyond node: builtins", () => {
    const files = readdirSync(DEMO_SRC, { recursive: true, encoding: "utf8" }).filter((f) =>
      /\.(mjs|js|ts)$/.test(f),
    );
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const source = readFileSync(join(DEMO_SRC, file), "utf8");
      const specifiers = [
        ...source.matchAll(/(?:from|import)\s+["']([^"']+)["']/g),
        ...source.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g),
      ].map((m) => m[1]!);
      for (const spec of specifiers) {
        expect(spec, `${file} imports "${spec}" — demo must stay dependency-free`).toMatch(
          /^node:/,
        );
      }
    }
  });

  it("the demo ships no package manifest (nothing to install, nothing to drift)", () => {
    const files = readdirSync(DEMO_SRC, { recursive: true, encoding: "utf8" });
    expect(files).not.toContain("package.json");
  });
});
