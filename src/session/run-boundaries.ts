/**
 * Run-boundary elicitation ladder:
 *
 *   elicitation (host supports it)  ->  one blocking tool call spans the
 *                                       whole reproduction; user's confirm
 *                                       closes the run server-side
 *   end_run tool (always registered) -> universal fallback
 *
 * Outcome semantics (binding):
 *   accept           -> run closed (server-owned ended)
 *   decline / cancel -> run aborted; its events become unattributed
 *   timeout / error  -> run STAYS OPEN; agent informed; end_run closes it
 * Events are never silently discarded.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ELICIT_TIMEOUT_MS } from "../constants.js";
import { log } from "../logger.js";
import type { SessionManager } from "./session-manager.js";

/**
 * Capability detection: client
 * capabilities advertise elicitation support; checked at call time.
 */
export function clientSupportsElicitation(server: McpServer): boolean {
  return Boolean(server.server.getClientCapabilities()?.elicitation);
}

export type RunOutcome =
  | { kind: "closed"; runId: string; started: number; ended: number }
  | { kind: "aborted"; runId: string }
  | { kind: "open"; runId: string; reason: "no_elicitation" | "elicitation_timeout" | "elicitation_failed" };

export interface LadderDeps {
  server: McpServer;
  manager: SessionManager;
  /** Optional run tag, persisted at start. */
  tag?: string;
  /** Injectable for tests; defaults to the generous constants value. */
  elicitTimeoutMs?: number;
}

/** Open a run and walk the ladder. Never throws for ladder outcomes. */
export async function armRun(deps: LadderDeps): Promise<RunOutcome> {
  const { runId, n } = deps.manager.startRun(deps.tag);

  if (!clientSupportsElicitation(deps.server)) {
    // fallback rung: run stays open; end_run closes it when the user says "done"
    return { kind: "open", runId, reason: "no_elicitation" };
  }

  try {
    const result = await deps.server.server.elicitInput(
      {
        message: `Run #${n} armed — click through the flow, confirm here when done.`,
        requestedSchema: {
          type: "object",
          properties: {
            done: { type: "boolean", description: "Confirm the run is complete" },
          },
        },
      },
      { timeout: deps.elicitTimeoutMs ?? ELICIT_TIMEOUT_MS },
    );

    if (result.action === "accept") {
      const closed = deps.manager.closeRun();
      return { kind: "closed", ...closed };
    }
    // decline or cancel: abort — events become unattributed, never discarded
    const { runId: aborted } = deps.manager.abortRun();
    log.warn("run-boundaries", `run ${aborted} ${result.action}d by user; aborted`);
    return { kind: "aborted", runId: aborted };
  } catch (err) {
    // timeout or transport failure: the run stays open; end_run closes it
    const reason =
      err instanceof Error && /timeout|timed out/i.test(err.message)
        ? ("elicitation_timeout" as const)
        : ("elicitation_failed" as const);
    log.warn("run-boundaries", `elicitation for ${runId} failed (${reason}); run stays open`);
    return { kind: "open", runId, reason };
  }
}
