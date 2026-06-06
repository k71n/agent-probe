/**
 * MCP server setup. stdout is sacred — it carries stdio MCP framing and
 * nothing else; all diagnostics go through the stderr logger.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { TOOL_NAME } from "./constants.js";
import { IngestPipeline, startIngestListener } from "./ingest/ingest.js";
import { log } from "./logger.js";
import { clientSupportsElicitation } from "./session/run-boundaries.js";
import { SessionManager } from "./session/session-manager.js";
import { registerTools, type ToolDeps } from "./tools.js";

const SERVER_VERSION = "0.2.0";

/**
 * The server is pure capability: 9 tools, nothing else. Conventions, the
 * wire contract, and the debugging workflow ship as the plugin's Agent
 * Skill — guidance the host loads, never content the server serves (the
 * playbook:// resource died in 0.2.0).
 */
export function createServer(deps: ToolDeps): McpServer {
  const server = new McpServer({ name: TOOL_NAME, version: SERVER_VERSION });
  registerTools(server, deps);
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
