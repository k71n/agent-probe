/**
 * Launch name coherence (finalized 2026-06-06):
 * the published package name, TOOL_NAME, and MARKER_TOKEN must agree, and
 * the bin entry must match. The one launch check a machine can own forever,
 * so a machine owns it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MARKER_TOKEN, TOOL_NAME } from "./constants.js";

const pkg = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8"),
) as { name: string; bin: Record<string, string> };

describe("launch name coherence", () => {
  it("package name === TOOL_NAME === MARKER_TOKEN", () => {
    expect(pkg.name).toBe(TOOL_NAME);
    expect(MARKER_TOKEN).toBe(TOOL_NAME);
  });

  it("bin key matches the package name and points at the built entry", () => {
    expect(Object.keys(pkg.bin)).toEqual([TOOL_NAME]);
    expect(pkg.bin[TOOL_NAME]).toBe("dist/index.js");
  });
});
