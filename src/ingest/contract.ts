/**
 * Probe Event contract v1 — FROZEN wire vocabulary.
 * The wire<->code boundary mapping lives HERE and only here:
 * snake_case in, typed camelCase out. No ad-hoc field renaming elsewhere.
 *
 * ## Wire shape (HTTP POST of JSON to http://127.0.0.1:<port>/events)
 *
 * | field      | type    | required | meaning                                    |
 * |------------|---------|----------|--------------------------------------------|
 * | session_id | string  | yes      | active session (from start_session)        |
 * | probe_id   | string  | yes      | this probe's identity (matches its marker) |
 * | service    | string  | yes      | which service emitted it ("web", "api"...) |
 * | file       | string  | yes      | source file the probe lives in             |
 * | line       | int     | yes      | source line                                |
 * | ts_probe   | int     | yes      | epoch MILLISECONDS at emission             |
 * | payload    | JSON    | yes      | any JSON value; stored exactly as received |
 * | trace_id   | string  | no       | W3C-Trace-Context headroom                 |
 * | parent_id  | string  | no       | W3C-Trace-Context headroom                 |
 *
 * The server assigns `ts_server` + monotonic `seq` on ingestion.
 * Optional fields are OMITTED when absent, never null.
 *
 * ## The contract is language-agnostic
 *
 * Anything that can POST JSON to localhost conforms. `Content-Type` is
 * recommended but NOT required — the server parses the raw body as JSON
 * regardless (a shell one-liner sets no headers). No per-language library
 * exists or is needed: the LLM is the SDK.
 *
 * ## Timestamps: epoch milliseconds, a one-liner in every language
 *
 *   JS/TS:   Date.now()
 *   Python:  int(time.time() * 1000)
 *   Shell:   $(date +%s%3N)
 *   Go:      time.Now().UnixMilli()
 *
 * ## JS/TS probe idiom (fire-and-forget)
 *
 * Non-awaited, error-swallowed, NO retries, NO shared logging helpers
 * (probes must stay self-contained one-liners or they aren't removable):
 *
 *   fetch(`http://127.0.0.1:${PORT}/events`, { method: "POST", body: JSON.stringify({ session_id: SID, probe_id: "p7", service: "web", file: "form.ts", line: 42, ts_probe: Date.now(), payload: { categoryId } }) }).catch(() => {});
 *
 * Browser, near page unload, add keepalive so the request survives navigation:
 *
 *   fetch(`http://127.0.0.1:${PORT}/events`, { method: "POST", keepalive: true, body: JSON.stringify({ ... }) }).catch(() => {});
 *
 * `PORT` and `SID` come from the start_session response — bake them in.
 *
 * ## run_id and "unattributed"
 *
 * `run_id` exists only in the store, never on the wire. SQL NULL there is a
 * semantic value: *unattributed* (the event arrived outside any Run).
 * Query tools (`get_timeline`, `get_span`) accept
 * `run: "unattributed"` to retrieve exactly those events.
 *
 * ## Conformance enforcement
 *
 * Unknown extra keys are ignored, not rejected — probes are hand-written
 * by agents in any language; strictness here would break language-agnosticism. Malformed
 * events are dropped server-side (ring buffer + warnings), never propagated
 * as application errors.
 */
import { z } from "zod";

const jsonValue: z.ZodType<unknown> = z.lazy(() =>
  z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(jsonValue), z.record(z.string(), jsonValue)]),
);

export const probeEventWireSchema = z.object({
  session_id: z.string(),
  probe_id: z.string(),
  service: z.string(),
  file: z.string(),
  line: z.number().int(),
  ts_probe: z.number().int(),
  payload: jsonValue,
  trace_id: z.string().optional(),
  parent_id: z.string().optional(),
});

export interface ProbeEvent {
  sessionId: string;
  probeId: string;
  service: string;
  file: string;
  line: number;
  tsProbe: number;
  payload: unknown;
  traceId?: string;
  parentId?: string;
}

/** Parse + map wire->code. Throws ZodError on non-conformant input. */
export function parseProbeEvent(input: unknown): ProbeEvent {
  const wire = probeEventWireSchema.parse(input);
  const event: ProbeEvent = {
    sessionId: wire.session_id,
    probeId: wire.probe_id,
    service: wire.service,
    file: wire.file,
    line: wire.line,
    tsProbe: wire.ts_probe,
    payload: wire.payload,
  };
  if (wire.trace_id !== undefined) event.traceId = wire.trace_id;
  if (wire.parent_id !== undefined) event.parentId = wire.parent_id;
  return event;
}
