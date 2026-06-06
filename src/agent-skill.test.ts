/**
 * Asset-contract tests for the optional Agent Skill.
 *
 * Lives at src/ top level because it pins a SHIPPED ASSET's contract
 * (assets/skill/SKILL.md), not a runtime module — the domain-folder
 * co-location rule applies to production code, not asset contracts.
 *
 * The skill has no runtime loader: the build injects placeholders and CI
 * greps the dist artifact. These tests mirror the injection in-process
 * (same replaceAll, same constants module the build imports) so the
 * contract is pinned without running the build.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MARKER_TOKEN, PLAYBOOK_URI, TOOL_NAME } from "./constants.js";

const TEMPLATE_PATH = join(import.meta.dirname, "..", "assets", "skill", "SKILL.md");

const template = readFileSync(TEMPLATE_PATH, "utf8");

/** Mirror of build-playbook.mjs's skill injection — keep the two in lockstep. */
const injected = template
  .replaceAll("{{TOOL_NAME}}", TOOL_NAME)
  .replaceAll("{{MARKER_TOKEN}}", MARKER_TOKEN);

/**
 * Hand-rolled frontmatter split (no yaml dependency — runtime deps are
 * frozen at sdk + zod, and a devDep for two scalar keys is waste).
 * Returns the raw frontmatter block and a key→value map.
 */
function parseFrontmatter(doc: string) {
  const lines = doc.split("\n");
  expect(lines[0]).toBe("---");
  const closing = lines.indexOf("---", 1);
  expect(closing).toBeGreaterThan(0);
  const raw = lines.slice(0, closing + 1).join("\n");
  const fields = new Map<string, string>();
  let currentKey: string | null = null;
  for (const line of lines.slice(1, closing)) {
    const match = /^([a-zA-Z-]+):\s*(.*)$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      currentKey = match[1];
      fields.set(currentKey, match[2].trim());
    } else if (currentKey !== null && /^\s+\S/.test(line)) {
      // folded/continued scalar line
      fields.set(currentKey, `${fields.get(currentKey)} ${line.trim()}`.trim());
    }
  }
  const body = lines.slice(closing + 1).join("\n");
  return { raw, fields, body };
}

describe("agent skill frontmatter contract", () => {
  const { raw, fields } = parseFrontmatter(injected);

  it("injected name is a valid skill identifier (lowercase/digits/hyphens, ≤ 64 chars)", () => {
    expect(fields.get("name")).toMatch(/^[a-z0-9-]{1,64}$/);
  });

  it("description is non-empty, ≤ 1024 chars, placeholder-free, and XML-free", () => {
    const description = fields.get("description") ?? "";
    expect(description.length).toBeGreaterThan(0);
    expect(description.length).toBeLessThanOrEqual(1024);
    expect(description).not.toContain("{{");
    expect(description).not.toMatch(/<[a-zA-Z/][^>]*>/);
  });

  it("frontmatter only carries the portable keys (name + description)", () => {
    // Claude-Code-only keys (context, hooks, allowed-tools) would break the
    // open-standard portability that is the point of shipping a skill.
    expect([...fields.keys()].sort()).toEqual(["description", "name"]);
  });

  it("frontmatter stays within the ~150-token progressive-disclosure budget", () => {
    // chars/4 heuristic: crude but stable and dependency-free — this guards
    // against order-of-magnitude drift, not 5% noise. Same heuristic as the
    // tools/list budget test in server.test.ts.
    expect(raw.length / 4).toBeLessThanOrEqual(150);
  });
});

describe("agent skill body contract", () => {
  const { body } = parseFrontmatter(injected);

  it("body stays within the ~5k-token invocation budget", () => {
    expect(body.length / 4).toBeLessThanOrEqual(5000);
  });

  it("body routes to the playbook resource by URI", () => {
    // Assert via the constant, not a string literal — if PLAYBOOK_URI ever
    // changes, the skill must follow, and this test forces it.
    expect(body).toContain(PLAYBOOK_URI);
  });

  it("body carries the authority clause: the playbook wins on conflict", () => {
    expect(body).toMatch(/playbook wins/i);
  });

  it("template carries at least one {{TOOL_NAME}} placeholder (never hardcode)", () => {
    expect(template).toContain("{{TOOL_NAME}}");
  });

  it("injection leaves zero surviving placeholders", () => {
    expect(injected).not.toContain("{{");
  });
});

describe("agent skill never contradicts the playbook (structural)", () => {
  it("body does not duplicate playbook content", () => {
    // The skill is a ROUTER, not a mirror: conventions, the wire contract,
    // the fetch idiom, and removal mechanics live ONLY in the playbook.
    // Each banned string below is a tell that playbook prose was copied in —
    // duplication drifts the first time the playbook is edited, and drift
    // between two guidance channels is exactly the contradiction this guard forbids.
    const { body } = parseFrontmatter(injected);
    for (const banned of ["catch(() => {})", "ts_probe", "ts_server", "keepalive"]) {
      expect(body).not.toContain(banned);
    }
  });
});

describe("MCP resource baseline is sufficient without the skill", () => {
  it("no production source references assets/skill", () => {
    // The skill is additive, never required: the server must run identically
    // with the skill directory deleted. Scan every production .ts under src/
    // (tests excluded — this very file names the path).
    const sources = readdirSync(join(import.meta.dirname), {
      recursive: true,
      encoding: "utf8",
    })
      .filter((p) => p.endsWith(".ts") && !p.endsWith(".test.ts"))
      .map((p) => join(import.meta.dirname, p));
    expect(sources.length).toBeGreaterThan(0);
    for (const file of sources) {
      expect(readFileSync(file, "utf8"), `${file} must not reference assets/skill`).not.toContain(
        "assets/skill",
      );
    }
  });
});
