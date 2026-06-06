/**
 * Explicit tool registration — the ONE place tools are declared (no
 * auto-loading). The surface is COMPLETE at 9 of 9 frozen tools:
 * verify_cleanup was the last; no further tool may ever be added
 * without a deliberate design amendment.
 *
 * Strict layering: tools -> SessionManager -> EvidenceStore. Tools never
 * touch SQL.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { LIMITS, PLAYBOOK_URI, type ErrorCode } from "./constants.js";
import { diffRuns } from "./evidence/diff.js";
import { getSpan, getTimeline, type SpanFilters } from "./evidence/query.js";
import { armRun } from "./session/run-boundaries.js";
import { TypedToolError, type SessionManager } from "./session/session-manager.js";

/** Every tool error is this shape; codes only from ERROR_CODES. */
export interface ToolError {
  code: ErrorCode;
  message: string;
  hint: string;
}

/** Every successful tool response keeps this envelope — even single-item ones. */
export interface Envelope<T> {
  data: T;
  truncated: boolean;
  total: number;
  warnings?: string[];
}

export interface ToolDeps {
  manager: SessionManager;
  /** Current ingestion port (per-process, echoed so probes can bake it in). */
  ingestPort: () => number;
  /**
   * Pending ingestion rejections/drops (ring buffer, drain-on-read).
   * Surfaced on EVERY successful envelope — silence is betrayal.
   */
  drainWarnings?: () => string[];
  /** Elicitation wait override for tests (defaults to ELICIT_TIMEOUT_MS). */
  elicitTimeoutMs?: number;
}

function errorResult(error: ToolError) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: JSON.stringify(error) }],
  };
}

/** Serialize TypedToolError as the standard error shape; rethrow the rest. */
function asToolError(err: unknown) {
  if (err instanceof TypedToolError) {
    return errorResult({ code: err.code, message: err.message, hint: err.hint });
  }
  throw err;
}

export function registerTools(server: McpServer, deps: ToolDeps): void {
  function okResult<T>(data: T, total = 1, truncated = false) {
    const envelope: Envelope<T> = { data, truncated, total };
    const warnings = deps.drainWarnings?.() ?? [];
    if (warnings.length > 0) envelope.warnings = warnings;
    return { content: [{ type: "text" as const, text: JSON.stringify(envelope) }] };
  }

  server.registerTool(
    "start_session",
    {
      description: "Start a Debug Session scoped to a stated goal.",
      inputSchema: {
        goal: z.string().describe("What this debug session is trying to find out"),
        workspace_root: z
          .string()
          .refine(isAbsolute, "workspace_root must be an absolute path")
          .describe("Absolute path to the workspace being debugged"),
        stale: z
          .enum(["dispose", "keep"])
          .optional()
          .describe(
            "Decision about stale sessions (required if STALE_SESSION_EXISTS was returned; ask the user first): dispose deletes them, keep proceeds once",
          ),
      },
    },
    async ({ goal, workspace_root, stale }) => {
      try {
        const { sessionId, workspaceRoot } = deps.manager.startSession(goal, workspace_root, stale);
        return okResult({
          session_id: sessionId,
          port: deps.ingestPort(),
          workspace_root: workspaceRoot,
          // Discoverability: hosts don't reliably surface resource lists,
          // so the pull-once playbook URI rides the start_session response.
          playbook: PLAYBOOK_URI,
        });
      } catch (err) {
        return asToolError(err);
      }
    },
  );

  server.registerTool(
    "start_run",
    {
      description:
        "Arm a Run: the user reproduces the flow while probe events are attributed to it. " +
        "With elicitation support this call waits for the user's confirm and returns the closed run; " +
        "otherwise the run stays open and end_run closes it.",
      inputSchema: {
        tag: z.string().min(1).optional().describe('Run tag, e.g. "buggy" or "clean"'),
      },
    },
    async ({ tag }) => {
      try {
        const outcome = await armRun({
          server,
          manager: deps.manager,
          ...(tag !== undefined ? { tag } : {}),
          ...(deps.elicitTimeoutMs !== undefined ? { elicitTimeoutMs: deps.elicitTimeoutMs } : {}),
        });
        const port = deps.ingestPort();
        switch (outcome.kind) {
          case "closed":
            return okResult({
              run_id: outcome.runId,
              status: "closed" as const,
              started: outcome.started,
              ended: outcome.ended,
              port,
            });
          case "aborted":
            return okResult({
              run_id: outcome.runId,
              status: "aborted" as const,
              note: "User declined; the run's events are now unattributed.",
              port,
            });
          case "open":
            return okResult({
              run_id: outcome.runId,
              status: "open" as const,
              ...(outcome.reason !== "no_elicitation" ? { reason: outcome.reason } : {}),
              note: "Run is open; call end_run when the user says the reproduction is done.",
              port,
            });
        }
      } catch (err) {
        return asToolError(err);
      }
    },
  );

  server.registerTool(
    "end_run",
    {
      description: "Close the open Run with a server-owned end boundary.",
      inputSchema: {
        tag: z.string().min(1).optional().describe('Run tag, e.g. "buggy" or "clean" (overwrites a tag set at start)'),
      },
    },
    async ({ tag }) => {
      try {
        const closed = deps.manager.closeRun(tag);
        return okResult({
          run_id: closed.runId,
          status: "closed" as const,
          started: closed.started,
          ended: closed.ended,
        });
      } catch (err) {
        return asToolError(err);
      }
    },
  );

  server.registerTool(
    "list_runs",
    {
      description: "List every Run in the session with tag, boundaries, and event count.",
      inputSchema: {},
    },
    async () => {
      try {
        const runs = deps.manager.listRuns().map((r) => ({
          run_id: r.id,
          tag: r.tag,
          started: r.started,
          ended: r.ended,
          event_count: r.event_count,
        }));
        return okResult({ runs }, runs.length);
      } catch (err) {
        return asToolError(err);
      }
    },
  );

  server.registerTool(
    "get_timeline",
    {
      description:
        "Time-ordered Timeline of all probe events across all services for a Run.",
      inputSchema: {
        run: z.string().describe('Run ID (see list_runs) or "unattributed"'),
        limit: z.number().int().positive().optional().describe("Max events to return (clamped server-side)"),
      },
    },
    async ({ run, limit }) => {
      try {
        const { events, truncated, total } = getTimeline(deps.manager.requireStore(), run, limit);
        return okResult({ events }, total, truncated);
      } catch (err) {
        return asToolError(err);
      }
    },
  );

  server.registerTool(
    "get_span",
    {
      description:
        "Bounded span of probe events by any combination of run, probe, service, and time range.",
      inputSchema: {
        run: z.string().optional().describe('Run ID (see list_runs) or "unattributed"'),
        probe: z.string().optional().describe("Probe ID to match"),
        service: z.string().optional().describe("Service name to match"),
        from: z.number().int().optional().describe("Inclusive lower bound on ts_probe (epoch ms)"),
        to: z.number().int().optional().describe("Inclusive upper bound on ts_probe (epoch ms)"),
        limit: z.number().int().positive().optional().describe("Max events to return (clamped server-side)"),
      },
    },
    async ({ run, probe, service, from, to, limit }) => {
      try {
        const filters: SpanFilters = {};
        if (run !== undefined) filters.run = run;
        if (probe !== undefined) filters.probe = probe;
        if (service !== undefined) filters.service = service;
        if (from !== undefined) filters.from = from;
        if (to !== undefined) filters.to = to;
        if (limit !== undefined) filters.limit = limit;
        const { events, truncated, total } = getSpan(deps.manager.requireStore(), filters);
        return okResult({ events }, total, truncated);
      } catch (err) {
        return asToolError(err);
      }
    },
  );

  server.registerTool(
    "diff_runs",
    {
      description:
        "Structured account of differences between two Runs: presence/absence, ordering changes, payload deltas.",
      inputSchema: {
        a: z.string().describe("First run ID (e.g. the clean run)"),
        b: z.string().describe("Second run ID (e.g. the buggy run)"),
      },
    },
    async ({ a, b }) => {
      try {
        const { data, total, truncated } = diffRuns(deps.manager.requireStore(), a, b);
        return okResult(data, total, truncated);
      } catch (err) {
        return asToolError(err);
      }
    },
  );

  server.registerTool(
    "verify_cleanup",
    {
      description:
        "Server-side scan of the session workspace for residual probe markers; returns exact locations.",
      inputSchema: {},
    },
    async () => {
      try {
        const scan = deps.manager.verifyCleanup();
        const total = scan.markers.length + scan.orphans.length;
        const markers = scan.markers.slice(0, LIMITS.MAX_QUERY_EVENTS);
        const orphans = scan.orphans.slice(0, LIMITS.MAX_QUERY_EVENTS);
        const truncated =
          markers.length < scan.markers.length || orphans.length < scan.orphans.length;
        return okResult(
          { clean: total === 0, markers, orphans, files_scanned: scan.files_scanned },
          total,
          truncated,
        );
      } catch (err) {
        return asToolError(err);
      }
    },
  );

  server.registerTool(
    "end_session",
    {
      description:
        "End the active Debug Session destructively: all stored probe events are deleted. " +
        "Refused with MARKERS_REMAIN while probe markers remain in the workspace.",
      inputSchema: {
        override: z
          .boolean()
          .optional()
          .describe(
            "Close despite residual probe markers. Requires the user's explicit choice — ask first; the override is reported in the result.",
          ),
      },
    },
    async ({ override }) => {
      try {
        const sessionId = deps.manager.activeSessionId;
        const result = deps.manager.endSession(override ?? false);
        return okResult({
          session_id: sessionId,
          destroyed: true,
          ...(result.override !== undefined ? { override: result.override } : {}),
        });
      } catch (err) {
        return asToolError(err);
      }
    },
  );
}
