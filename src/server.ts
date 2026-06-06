/**
 * MCP server setup. stdout is sacred — it carries stdio MCP framing and
 * nothing else; all diagnostics go through the stderr logger.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MARKER_TOKEN, PLAYBOOK_URI, TOOL_NAME } from "./constants.js";
import { IngestPipeline, startIngestListener } from "./ingest/ingest.js";
import { log } from "./logger.js";
import { clientSupportsElicitation } from "./session/run-boundaries.js";
import { SessionManager } from "./session/session-manager.js";
import { registerTools, type ToolDeps } from "./tools.js";

const SERVER_VERSION = "0.1.0";

let playbookCache: string | null = null;

/**
 * Load the playbook prose. Built layout first (dist/server.js
 * finds its sibling dist/assets/playbook.md, the build-injected artifact),
 * then the repo template (../assets/playbook.md — dev under tsx/vitest).
 * The {{MARKER_TOKEN}} replacement is ALWAYS applied: idempotent on the
 * injected file, and what makes dev mode serve real tokens (belt and
 * braces with build-playbook.mjs). Loaded lazily at first resource read —
 * never on the ingestion hot path; a missing file is a loud error on read,
 * never a crash at connect. `candidates` is a test seam.
 */
export function loadPlaybook(candidates?: string[]): string {
  if (candidates === undefined && playbookCache !== null) return playbookCache;
  const here = dirname(fileURLToPath(import.meta.url));
  const paths = candidates ?? [
    join(here, "assets", "playbook.md"),
    join(here, "..", "assets", "playbook.md"),
  ];
  for (const path of paths) {
    let raw: string;
    try {
      raw = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    const text = raw.replaceAll("{{MARKER_TOKEN}}", MARKER_TOKEN);
    if (candidates === undefined) playbookCache = text;
    return text;
  }
  log.error("server", `playbook not found (looked in: ${paths.join(", ")})`);
  throw new Error("playbook resource unavailable: assets/playbook.md is missing from this installation");
}

export function createServer(deps: ToolDeps): McpServer {
  const server = new McpServer({ name: TOOL_NAME, version: SERVER_VERSION });
  registerTools(server, deps);
  server.registerResource(
    "playbook",
    PLAYBOOK_URI,
    {
      title: "Probe Playbook",
      description: "Probe conventions, event contract, and strategy — pull once at session start.",
      mimeType: "text/markdown",
    },
    (uri) => ({
      contents: [{ uri: uri.href, mimeType: "text/markdown", text: loadPlaybook() }],
    }),
  );
  return server;
}

// Capability detection lives with the ladder; re-exported for callers.
export { clientSupportsElicitation };

export async function startStdioServer(): Promise<void> {
  // Listener starts at process startup; port is per-process (Validation Issue #2).
  const manager = new SessionManager();
  const pipeline = new IngestPipeline({
    getActiveSessionId: () => manager.activeSessionId,
    getStore: () => manager.activeStore,
    getActiveRunId: () => manager.activeRunId,
  });
  const ingest = await startIngestListener(pipeline);
  const server = createServer({
    manager,
    ingestPort: () => ingest.port,
    drainWarnings: () => pipeline.drainWarnings(),
  });

  // Startup orphan scan: surface stale sessions on stderr now and on
  // the next tool response via the warnings channel.
  for (const orphan of manager.scanOrphans()) {
    const created = orphan.created ? ` created ${new Date(orphan.created).toISOString()}` : "";
    log.warn("session", `stale session found: ${orphan.sessionId}${orphan.goal ? ` ("${orphan.goal}")` : ""}${created}`);
    pipeline.pushWarning(
      `stale session ${orphan.sessionId}${orphan.goal ? ` ("${orphan.goal}")` : ""} exists; start_session will require a stale decision`,
    );
  }

  await server.connect(new StdioServerTransport());
  log.info("server", `${TOOL_NAME} connected over stdio`);
  log.debug(
    "server",
    `client elicitation support: ${clientSupportsElicitation(server)}`,
  );
}
