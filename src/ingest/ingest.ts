/**
 * Ingestion — POST /events on 127.0.0.1:ephemeral, started at process
 * startup (listener lifecycle is per-process; Validation Issue #2).
 *
 * Non-perturbation is the soul of this module: the server responds 202 BEFORE any
 * validation work, never applies backpressure, and a malformed/oversized/
 * over-cap event NEVER becomes an application-visible error.
 *
 * Pipeline: body -> [202] -> JSON.parse -> contract validate -> caps ->
 * buffer -> flush once per event-loop tick in ONE transaction.
 * Rejections/drops go to an in-memory ring buffer (last 50; NOT a DB
 * table -- rejections fire precisely when no session DB exists) and
 * surface via `warnings` on tool responses + one stderr line each.
 *
 * Bind-level localhost: host hardcoded; remote connections are
 * refused by the kernel, not middleware. No auth, no TLS -- by design.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { parseProbeEvent } from "./contract.js";
import { LIMITS } from "../constants.js";
import type { EventInsert, EvidenceStore } from "../evidence/evidence-store.js";
import { log } from "../logger.js";

const RING_CAPACITY = 50;

/** In-memory rejection/drop ring buffer (last 50), drained via warnings. */
class RingBuffer {
  private entries: string[] = [];

  push(message: string): void {
    this.entries.push(message);
    if (this.entries.length > RING_CAPACITY) this.entries.shift();
  }

  /** Drain-on-read: each warning is delivered to the agent exactly once. */
  drain(): string[] {
    const out = this.entries;
    this.entries = [];
    return out;
  }

  get size(): number {
    return this.entries.length;
  }
}

export interface IngestLimits {
  maxPayloadBytes: number;
  maxEventsPerSession: number;
}

export interface PipelineDeps {
  getActiveSessionId: () => string | null;
  getStore: () => EvidenceStore | null;
  /** Open run for attribution; null = unattributed. */
  getActiveRunId?: () => string | null;
  limits?: IngestLimits;
}

export class IngestPipeline {
  private readonly ring = new RingBuffer();
  readonly limits: IngestLimits;
  private buffer: EventInsert[] = [];
  private flushScheduled = false;
  /** In-memory event counter for the cap; sessions never resume, so 0 at start is sound. */
  private counted = { sessionId: null as string | null, n: 0 };

  constructor(private readonly deps: PipelineDeps) {
    this.limits = deps.limits ?? {
      maxPayloadBytes: LIMITS.MAX_PAYLOAD_BYTES,
      maxEventsPerSession: LIMITS.MAX_EVENTS_PER_SESSION,
    };
  }

  /** Validation + buffering. Runs AFTER the 202 was dispatched. */
  process(rawBody: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return this.reject("dropped malformed event (invalid JSON)");
    }

    let event;
    try {
      event = parseProbeEvent(parsed);
    } catch {
      const probeId =
        typeof parsed === "object" && parsed !== null && "probe_id" in parsed
          ? String((parsed as Record<string, unknown>).probe_id)
          : "unknown";
      return this.reject(`dropped nonconformant event (probe_id=${probeId})`);
    }

    const activeId = this.deps.getActiveSessionId();
    if (activeId === null) {
      return this.reject(`rejected event (probe_id=${event.probeId}): no active session`);
    }
    if (event.sessionId !== activeId) {
      // probes bake in dead session IDs after a restart -- observable, never silent
      return this.reject(
        `rejected event (probe_id=${event.probeId}): session_id ${event.sessionId} is not the active session`,
      );
    }

    if (this.counted.sessionId !== activeId) this.counted = { sessionId: activeId, n: 0 };
    if (this.counted.n >= this.limits.maxEventsPerSession) {
      return this.reject(
        `dropped event (probe_id=${event.probeId}): session at MAX_EVENTS_PER_SESSION cap`,
      );
    }

    let payloadText = JSON.stringify(event.payload);
    if (Buffer.byteLength(payloadText) > this.limits.maxPayloadBytes) {
      payloadText = Buffer.from(payloadText)
        .subarray(0, this.limits.maxPayloadBytes)
        .toString();
      // event KEPT; truncated text may no longer parse as JSON -- documented
      this.warnOnly(`truncated oversized payload (probe_id=${event.probeId}); event kept`);
    }

    const insert: EventInsert = {
      // attribution at acceptance time: in-run events carry the run_id,
      // outside events stay NULL = unattributed
      runId: this.deps.getActiveRunId?.() ?? null,
      probeId: event.probeId,
      service: event.service,
      file: event.file,
      line: event.line,
      tsProbe: event.tsProbe,
      tsServer: Date.now(), // assigned at acceptance
      payloadText,
    };
    if (event.traceId !== undefined) insert.traceId = event.traceId;
    if (event.parentId !== undefined) insert.parentId = event.parentId;

    this.buffer.push(insert);
    this.counted.n += 1;
    this.scheduleFlush();
  }

  /** Once per event-loop tick, one transaction. */
  private scheduleFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    setImmediate(() => {
      this.flushScheduled = false;
      this.flush();
    });
  }

  private flush(): void {
    if (this.buffer.length === 0) return;
    const batch = this.buffer;
    this.buffer = [];
    const store = this.deps.getStore();
    if (store === null || this.deps.getActiveSessionId() !== this.counted.sessionId) {
      this.ring.push(`dropped ${batch.length} buffered event(s): session ended before flush`);
      log.warn("ingest", `dropped ${batch.length} buffered event(s): session ended before flush`);
      return;
    }
    store.insertEvents(batch);
  }

  private reject(message: string): void {
    this.ring.push(message);
    log.warn("ingest", message);
  }

  /** Body exceeded the listener read cap; cannot be kept without unbounded buffering. */
  rejectOversizedBody(bytes: number): void {
    this.reject(`dropped event: request body ${bytes} bytes exceeds the read cap`);
  }

  private warnOnly(message: string): void {
    this.ring.push(message);
    log.warn("ingest", message);
  }

  /** Surfaced via `warnings` on every tool response. */
  drainWarnings(): string[] {
    return this.ring.drain();
  }

  /**
   * Stage a warning from outside the ingest path (e.g. the startup stale-
   * session scan) onto the same observability channel.
   */
  pushWarning(message: string): void {
    this.ring.push(message);
  }
}

export interface IngestListener {
  port: number;
  server: Server;
  close(): Promise<void>;
}

export async function startIngestListener(pipeline: IngestPipeline): Promise<IngestListener> {
  // generous read cap: payloads up to ~2x the payload cap still parse and get
  // truncate-kept; beyond it we cannot keep a valid event without unbounded
  // buffering, so the body is dropped (with warning). 202 is sent regardless.
  const readCap = pipeline.limits.maxPayloadBytes * 2 + 4096;

  const server = createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/events") {
      res.statusCode = 404;
      res.end();
      return;
    }

    const chunks: Buffer[] = [];
    let received = 0;
    let overCap = false;
    req.on("data", (chunk: Buffer) => {
      received += chunk.length;
      if (received > readCap) {
        overCap = true;
        chunks.length = 0; // stop buffering; memory guard
      } else if (!overCap) {
        chunks.push(chunk);
      }
    });
    req.on("end", () => {
      // 202 FIRST -- a probe never waits on validation
      res.statusCode = 202;
      res.end();
      setImmediate(() => {
        if (overCap) {
          pipeline.rejectOversizedBody(received);
          return;
        }
        pipeline.process(Buffer.concat(chunks).toString());
      });
    });
    req.on("error", () => {
      /* client vanished mid-request (fire-and-forget near unload) -- never an error */
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  log.info("ingest", `listening on 127.0.0.1:${address.port}`);

  return {
    port: address.port,
    server,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}
