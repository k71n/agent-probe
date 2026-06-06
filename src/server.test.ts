import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ERROR_CODES, MARKER_TOKEN, PLAYBOOK_URI } from "./constants.js";
import { createServer, loadPlaybook } from "./server.js";
import { SessionManager } from "./session/session-manager.js";

let stateRoot: string;

async function connectedClient() {
  stateRoot = mkdtempSync(join(tmpdir(), "server-test-"));
  const manager = new SessionManager({ stateRoot });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createServer({ manager, ingestPort: () => 51723 });
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return client;
}

afterEach(() => {
  rmSync(stateRoot, { recursive: true, force: true });
});

describe("MCP server skeleton", () => {
  it("completes initialize and answers tools/list", async () => {
    const client = await connectedClient();
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toContain("start_session");
    expect(names).toContain("end_session");
  });

  it("end_session without an active session returns typed NO_ACTIVE_SESSION", async () => {
    const client = await connectedClient();
    const result = await client.callTool({ name: "end_session", arguments: {} });
    expect(result.isError).toBe(true);
    const content = result.content as Array<{ type: string; text: string }>;
    const body = JSON.parse(content[0]!.text) as { code: string; hint: string };
    expect(body.code).toBe(ERROR_CODES.NO_ACTIVE_SESSION);
    expect(body.hint).toBeTruthy();
  });

  it("the frozen 9-tool surface is complete — exactly these, nothing more, ever", async () => {
    const client = await connectedClient();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "start_session",
        "start_run",
        "end_run",
        "list_runs",
        "get_timeline",
        "get_span",
        "diff_runs",
        "verify_cleanup",
        "end_session",
      ].sort(),
    );
  });

  it("verify_cleanup without an active session returns typed NO_ACTIVE_SESSION", async () => {
    const client = await connectedClient();
    const result = await client.callTool({ name: "verify_cleanup", arguments: {} });
    expect(result.isError).toBe(true);
    const content = result.content as Array<{ type: string; text: string }>;
    const body = JSON.parse(content[0]!.text) as { code: string };
    expect(body.code).toBe(ERROR_CODES.NO_ACTIVE_SESSION);
  });
});

describe("playbook resource", () => {
  it("is listed and serves injected, checklist-complete markdown", async () => {
    const client = await connectedClient();
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toContain(PLAYBOOK_URI);

    const read = await client.readResource({ uri: PLAYBOOK_URI });
    const first = read.contents[0] as { mimeType?: string; text: string };
    expect(first.mimeType).toBe("text/markdown");
    // Zero placeholders served — this leg exercises the RUNTIME replacement
    // on the repo template (dev mode); CI gates the built dist artifact.
    expect(first.text).not.toContain("{{MARKER_TOKEN}}");
    // The injected token appears in a marker example…
    expect(first.text).toContain(`${MARKER_TOKEN}-begin`);
    // …and the required content checklist is present (string assertions).
    for (const required of [
      `${MARKER_TOKEN}-end`,
      "ts_probe",
      "catch(() => {})",
      "keepalive",
      "workspace_root",
      "write-path/read-path",
      "bottom-up",
      "verify_cleanup",
      "MARKERS_REMAIN",
      "unattributed",
      "seq_tied",
    ]) {
      expect(first.text).toContain(required);
    }
  });

  it("start_session advertises the playbook URI (pull-once discoverability)", async () => {
    const client = await connectedClient();
    const result = await client.callTool({
      name: "start_session",
      arguments: { goal: "g", workspace_root: stateRoot },
    });
    expect(result.isError).toBeFalsy();
    const content = result.content as Array<{ type: string; text: string }>;
    const envelope = JSON.parse(content[0]!.text) as { data: { playbook?: string } };
    expect(envelope.data.playbook).toBe(PLAYBOOK_URI);
  });

  it("a missing playbook file degrades loudly, never crashes the server", () => {
    expect(() => loadPlaybook(["/nonexistent/playbook.md"])).toThrowError(/playbook/i);
  });
});

describe("context-budget discipline", () => {
  it("the full tools/list stays within the ~9k-token budget", async () => {
    const client = await connectedClient();
    const result = await client.listTools();
    // chars/4 heuristic: crude but stable and dependency-free — this guards
    // against order-of-magnitude drift (a 20k-token surface), not 5% noise.
    expect(JSON.stringify(result).length / 4).toBeLessThanOrEqual(9000);
  });

  it("no tool DESCRIPTION carries playbook content — guidance lives in the pull-once resource", async () => {
    const client = await connectedClient();
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(9);
    // Top-level descriptions only: a schema FIELD description may name its own
    // wire field (get_span's from/to are bounds on ts_probe) — that is
    // parameter naming, not guidance.
    for (const tool of tools) {
      for (const guidance of ["-begin", "catch(() => {})", "ts_probe", "{{"]) {
        expect(tool.description ?? "").not.toContain(guidance);
      }
    }
  });
});
