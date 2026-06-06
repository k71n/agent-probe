/**
 * Query engine: get_timeline and get_span, plus THE
 * ordering comparator — the one definition of "before" in the whole
 * system. diff.ts imports it; nothing else may re-implement ordering.
 *
 * Ordering authority: ts_probe primary (execution truth), seq tiebreaker
 * (one-clock fallback). SQL ORDER BY (ts_probe, seq) is equivalent and
 * tested as such.
 */
import { ERROR_CODES, LIMITS } from "../constants.js";
import type { EventRow, EvidenceStore } from "./evidence-store.js";
import { TypedToolError } from "../session/session-manager.js";

/** THE comparator. ts_probe primary, seq tiebreaker. */
export function compareEvents(
  a: { ts_probe: number; seq: number },
  b: { ts_probe: number; seq: number },
): number {
  if (a.ts_probe !== b.ts_probe) return a.ts_probe - b.ts_probe;
  return a.seq - b.seq;
}

/** Wire shape of a timeline/span event (snake_case; optionals omitted when false). */
export interface ShapedEvent {
  seq: number;
  run_id: string | null;
  probe_id: string;
  service: string;
  file: string;
  line: number;
  ts_probe: number;
  ts_server: number;
  trace_id?: string;
  parent_id?: string;
  /** Parsed JSON value, or the raw string if unparseable (truncated by caps). */
  payload: unknown;
  /** Present when the stored payload text did not parse (ingest truncation). */
  payload_truncated?: true;
  /** Present when this event's order vs its PREDECESSOR rests on seq alone. */
  seq_tied?: true;
}

export interface BoundedEvents {
  events: ShapedEvent[];
  truncated: boolean;
  total: number;
}

/**
 * Payload presentation: parsed JSON for the agent, or the raw string when
 * unparseable (ingest truncation artifacts). Shared by timeline/span shaping
 * and diff payload deltas.
 */
export function parsePayload(text: string): { value: unknown; truncated: boolean } {
  try {
    return { value: JSON.parse(text), truncated: false };
  } catch {
    return { value: text, truncated: true };
  }
}

/**
 * Shape ordered rows for agent consumption: seq_tied flagging (successor-
 * flagged) + payload presentation. The stored payload
 * text is untouched — parsing here is presentation, not re-shaping.
 */
export function shapeEvents(rows: EventRow[]): ShapedEvent[] {
  return rows.map((row, i) => {
    const shaped: ShapedEvent = {
      seq: row.seq,
      run_id: row.run_id,
      probe_id: row.probe_id,
      service: row.service,
      file: row.file,
      line: row.line,
      ts_probe: row.ts_probe,
      ts_server: row.ts_server,
      payload: row.payload,
    };
    if (row.trace_id !== null) shaped.trace_id = row.trace_id;
    if (row.parent_id !== null) shaped.parent_id = row.parent_id;
    const parsed = parsePayload(row.payload);
    shaped.payload = parsed.value;
    if (parsed.truncated) shaped.payload_truncated = true;
    if (i > 0 && rows[i - 1]!.ts_probe === row.ts_probe) shaped.seq_tied = true;
    return shaped;
  });
}

/** Resolve a tool-level `run` param: "unattributed" -> NULL; ids must exist. */
function resolveRun(store: EvidenceStore, run: string): string | null {
  if (run === "unattributed") return null;
  if (!store.runExists(run)) {
    throw new TypedToolError(
      ERROR_CODES.RUN_NOT_FOUND,
      `Run ${run} does not exist.`,
      'Call list_runs to see available runs, or use "unattributed" for events outside any run.',
    );
  }
  return run;
}

/** Timeline for a run (or "unattributed"): comparator-ordered, bounded, honest. */
export function getTimeline(store: EvidenceStore, run: string, limit?: number): BoundedEvents {
  const clamped = Math.min(limit ?? LIMITS.MAX_QUERY_EVENTS, LIMITS.MAX_QUERY_EVENTS);
  const { rows, total } = store.queryEvents({ run: resolveRun(store, run), limit: clamped });
  return { events: shapeEvents(rows), truncated: rows.length < total, total };
}

export interface SpanFilters {
  /** Run ID or "unattributed"; ABSENT means no run filter (≠ unattributed). */
  run?: string;
  probe?: string;
  service?: string;
  /** Inclusive epoch-ms bounds on ts_probe (execution truth). */
  from?: number;
  to?: number;
  limit?: number;
}

/**
 * Bounded span by any combination of run/probe/service/time range.
 * The no-filter call is the maximal query — it still clamps. Empty match
 * is a RESULT; only a missing run id is an error.
 */
export function getSpan(store: EvidenceStore, filters: SpanFilters): BoundedEvents {
  const clamped = Math.min(filters.limit ?? LIMITS.MAX_QUERY_EVENTS, LIMITS.MAX_QUERY_EVENTS);
  const opts: Parameters<EvidenceStore["queryEvents"]>[0] = { limit: clamped };
  if (filters.run !== undefined) opts.run = resolveRun(store, filters.run);
  if (filters.probe !== undefined) opts.probeId = filters.probe;
  if (filters.service !== undefined) opts.service = filters.service;
  if (filters.from !== undefined) opts.tsFrom = filters.from;
  if (filters.to !== undefined) opts.tsTo = filters.to;

  const { rows, total } = store.queryEvents(opts);
  return { events: shapeEvents(rows), truncated: rows.length < total, total };
}
