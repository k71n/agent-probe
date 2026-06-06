/**
 * Launch name coherence (finalized 2026-06-06):
 * the published package is the SCOPED @k71n/agent-probe (npm rejected the
 * bare name as too similar to an existing package); the scope exists only
 * on npm. Everywhere else — TOOL_NAME, MARKER_TOKEN, the bin, state dirs,
 * the Agent Skill name — the tool is the unscoped name, and all of those
 * must agree. The one launch check a machine can own forever, so a machine
 * owns it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MARKER_TOKEN, TOOL_NAME } from "./constants.js";

const pkg = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8"),
) as { name: string; bin: Record<string, string> };

describe("launch name coherence", () => {
  it("package name is TOOL_NAME under the @k71n scope", () => {
    expect(pkg.name).toBe(`@k71n/${TOOL_NAME}`);
  });

  it("MARKER_TOKEN === TOOL_NAME (markers and skill never carry the scope)", () => {
    expect(MARKER_TOKEN).toBe(TOOL_NAME);
    // the skill-name contract forbids @ and / — the unscoped name must satisfy it
    expect(TOOL_NAME).toMatch(/^[a-z0-9-]{1,64}$/);
  });

  it("bin key is the unscoped name and points at the built entry", () => {
    expect(Object.keys(pkg.bin)).toEqual([TOOL_NAME]);
    expect(pkg.bin[TOOL_NAME]).toBe("dist/index.js");
  });
});
