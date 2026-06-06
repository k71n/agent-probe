import { describe, expect, it } from "vitest";
import { parseProbeEvent } from "./contract.js";

const valid = {
  session_id: "s-1",
  probe_id: "p7",
  service: "web",
  file: "form.ts",
  line: 42,
  ts_probe: 1780000000000,
  payload: { categoryId: null },
};

describe("Probe Event contract v1", () => {
  it("parses a conformant event, mapping snake_case wire to camelCase code", () => {
    const event = parseProbeEvent(valid);
    expect(event).toEqual({
      sessionId: "s-1",
      probeId: "p7",
      service: "web",
      file: "form.ts",
      line: 42,
      tsProbe: 1780000000000,
      payload: { categoryId: null },
    });
  });

  it("accepts optional trace_id/parent_id (W3C headroom)", () => {
    const event = parseProbeEvent({ ...valid, trace_id: "t1", parent_id: "sp1" });
    expect(event.traceId).toBe("t1");
    expect(event.parentId).toBe("sp1");
  });

  it("rejects events missing required fields", () => {
    for (const field of ["session_id", "probe_id", "service", "file", "line", "ts_probe", "payload"]) {
      const broken: Record<string, unknown> = { ...valid };
      delete broken[field];
      expect(() => parseProbeEvent(broken), `missing ${field}`).toThrow();
    }
  });

  it("rejects wrong-typed fields", () => {
    expect(() => parseProbeEvent({ ...valid, line: "42" })).toThrow();
    expect(() => parseProbeEvent({ ...valid, ts_probe: "now" })).toThrow();
    expect(() => parseProbeEvent({ ...valid, session_id: 7 })).toThrow();
  });

  it("ignores unknown extra keys (agent-written probes in any language may add them)", () => {
    const event = parseProbeEvent({ ...valid, extra_field: "ignored" });
    expect(event.probeId).toBe("p7");
    expect("extraField" in event).toBe(false);
  });

  it("accepts any JSON value as payload, including null and primitives", () => {
    expect(parseProbeEvent({ ...valid, payload: null }).payload).toBe(null);
    expect(parseProbeEvent({ ...valid, payload: "text" }).payload).toBe("text");
    expect(parseProbeEvent({ ...valid, payload: [1, 2] }).payload).toEqual([1, 2]);
  });
});
