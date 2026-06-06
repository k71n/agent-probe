/**
 * Asset-contract tests for the plugin's Agent Skill.
 *
 * Lives at src/ top level because it pins a SHIPPED ASSET's contract
 * (plugin/skills/agent-probe/SKILL.md), not a runtime module — the
 * domain-folder co-location rule applies to production code, not asset
 * contracts.
 *
 * Since 0.2.0 the skill is the ONLY guidance channel (the playbook://
 * resource is gone), so this contract is load-bearing: conventions, the
 * wire contract, and the cleanup ritual must all be present, and the file
 * must never trip the cleanup scanner it teaches agents to satisfy.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scanText } from "./cleanup/cleanup-verify.js";
import { MARKER_TOKEN, TOOL_NAME } from "./constants.js";

const SKILL_PATH = join(
  import.meta.dirname,
  "..",
  "plugin",
  "skills",
  "agent-probe",
  "SKILL.md",
);

const skill = readFileSync(SKILL_PATH, "utf8");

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
  const { raw, fields } = parseFrontmatter(skill);

  it("skill name is the unscoped tool name (launch coherence)", () => {
    expect(fields.get("name")).toBe(TOOL_NAME);
  });

  it("description is non-empty, ≤ 1024 chars, and XML-free", () => {
    const description = fields.get("description") ?? "";
    expect(description.length).toBeGreaterThan(0);
    expect(description.length).toBeLessThanOrEqual(1024);
    expect(description).not.toMatch(/<[a-zA-Z/][^>]*>/);
  });

  it("description forbids organic triggering — the skill is explicitly invoked", () => {
    expect(fields.get("description")).toMatch(/do not trigger on your own/i);
  });

  it("frontmatter only carries the portable keys (name + description)", () => {
    // Host-specific keys (context, hooks, allowed-tools) would break the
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

describe("agent skill body contract — the only guidance channel", () => {
  const { body } = parseFrontmatter(skill);

  it("body stays within the ~5k-token invocation budget", () => {
    expect(body.length / 4).toBeLessThanOrEqual(5000);
  });

  it("carries the full content checklist (string assertions)", () => {
    for (const required of [
      "ts_probe",
      "catch(() => {})",
      "keepalive",
      "workspace_root",
      "bottom-up",
      "verify_cleanup",
      "MARKERS_REMAIN",
      "STALE_SESSION_EXISTS",
      "unattributed",
      "seq_tied",
      "diff_runs",
    ]) {
      expect(body, `skill body must mention ${required}`).toContain(required);
    }
  });

  it("names every one of the 9 tools", () => {
    for (const tool of [
      "start_session",
      "start_run",
      "end_run",
      "list_runs",
      "get_timeline",
      "get_span",
      "diff_runs",
      "verify_cleanup",
      "end_session",
    ]) {
      expect(body).toContain(`\`${tool}\``);
    }
  });

  it("states the marker token literally and explains the ⟨token⟩ indirection", () => {
    // The skill must tell the agent the real token exactly once-or-more in
    // prose…
    expect(body).toContain(`the word \`${MARKER_TOKEN}\``);
    // …while every begin/end example uses the indirection.
    expect(body).toContain("⟨token⟩-begin");
    expect(body).toContain("⟨token⟩-end");
  });

  it("carries no template placeholders (ships verbatim, no build step)", () => {
    expect(skill).not.toContain("{{");
  });
});

describe("the skill never jams the gate it teaches (self-scan)", () => {
  it("SKILL.md produces zero hits under the cleanup scanner", () => {
    // Hosts like Cursor install skills INSIDE the workspace; a literal
    // marker example would make verify_cleanup report it forever and
    // end_session refuse with MARKERS_REMAIN. scanText is the exact
    // production scanner — grep-equivalence is the contract.
    expect(scanText(skill, "SKILL.md")).toEqual([]);
  });

  it("every file shipped in plugin/ produces zero hits under the cleanup scanner", () => {
    const pluginRoot = join(import.meta.dirname, "..", "plugin");
    const files = readdirSync(pluginRoot, { recursive: true, encoding: "utf8" }).filter(
      (p) => !p.includes("node_modules"),
    );
    let scanned = 0;
    for (const rel of files) {
      const full = join(pluginRoot, rel);
      let text: string;
      try {
        text = readFileSync(full, "utf8");
      } catch {
        continue; // directories
      }
      scanned++;
      expect(scanText(text, rel), `${rel} must not match the marker scanner`).toEqual([]);
    }
    expect(scanned).toBeGreaterThan(0);
  });
});

describe("MCP server is self-sufficient without the skill", () => {
  it("no production source references plugin/", () => {
    // The skill is guidance, never a runtime dependency: the server must run
    // identically with the plugin directory deleted. Scan every production
    // .ts under src/ (tests excluded — this very file names the path).
    const sources = readdirSync(join(import.meta.dirname), {
      recursive: true,
      encoding: "utf8",
    })
      .filter((p) => p.endsWith(".ts") && !p.endsWith(".test.ts"))
      .map((p) => join(import.meta.dirname, p));
    expect(sources.length).toBeGreaterThan(0);
    for (const file of sources) {
      expect(readFileSync(file, "utf8"), `${file} must not reference plugin/`).not.toContain(
        "plugin/skills",
      );
    }
  });
});
