import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ERROR_CODES } from "./constants.js";
import { createServer } from "./server.js";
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

describe("pure-capability surface (the playbook resource died in 0.2.0)", () => {
  it("the server advertises no resources — guidance lives in the plugin skill", async () => {
    const client = await connectedClient();
    // No resources capability at all, or an empty list — either proves it.
    const caps = client.getServerCapabilities();
    if (caps?.resources !== undefined) {
      const { resources } = await client.listResources();
      expect(resources).toEqual([]);
    } else {
      expect(caps?.resources).toBeUndefined();
    }
  });

  it("start_session returns only session facts — no guidance URIs", async () => {
    const client = await connectedClient();
    const result = await client.callTool({
      name: "start_session",
      arguments: { goal: "g", workspace_root: stateRoot },
    });
    expect(result.isError).toBeFalsy();
    const content = result.content as Array<{ type: string; text: string }>;
    const envelope = JSON.parse(content[0]!.text) as { data: Record<string, unknown> };
    expect(Object.keys(envelope.data).sort()).toEqual(["port", "session_id", "workspace_root"]);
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

  it("no tool DESCRIPTION carries skill content — guidance lives in the plugin skill", async () => {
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
