import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { log } from "./logger.js";

describe("logger stdout purity", () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;
  let stdoutSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.DEBUG;
  });

  it("never writes to stdout for any level", () => {
    process.env.DEBUG = "1";
    log.debug("test", "a debug line");
    log.info("test", "an info line");
    log.warn("test", "a warn line");
    log.error("test", "an error line");
    expect(stdoutSpy).not.toHaveBeenCalled();
    expect(stderrSpy).toHaveBeenCalledTimes(4);
  });

  it("formats as [level] component: message", () => {
    log.warn("ingest", "dropped malformed event probe_id=p7");
    expect(stderrSpy).toHaveBeenCalledWith(
      "[warn] ingest: dropped malformed event probe_id=p7\n",
    );
  });

  it("gates debug behind the DEBUG env var", () => {
    log.debug("test", "hidden");
    expect(stderrSpy).not.toHaveBeenCalled();

    process.env.DEBUG = "1";
    log.debug("test", "visible");
    expect(stderrSpy).toHaveBeenCalledWith("[debug] test: visible\n");
  });
});
