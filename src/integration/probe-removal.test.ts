/**
 * Mechanical probe removal — the flow proof.
 *
 * Evidence delivered: scan output alone suffices to locate every probe
 *, inclusive-range removal restores the byte-identical
 * pre-instrumentation state — clean VCS diff, identical runtime behavior
 *, and removal is repeatable until clean, with orphans reported
 * rather than repaired.
 *
 * applyRemoval here is TEST-LOCAL by design: the server never writes to
 * workspace files — applying deletions is the agent's job (trust
 * separation: remover = agent, verifier = server).
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removalRanges, scanWorkspace, type RemovalRange } from "../cleanup/cleanup-verify.js";
import { MARKER_TOKEN } from "../constants.js";

const begin = (id: string) => `// ${MARKER_TOKEN}-begin ${id}`;
const end = (id: string) => `// ${MARKER_TOKEN}-end ${id}`;

/** Canonical single-line probe: complete fire-and-forget statement. */
const probeStatement = (id: string) =>
  `fetch("http://127.0.0.1:9/event", { method: "POST", body: JSON.stringify({ probe_id: "${id}" }) }).catch(() => {});`;

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "probe-removal-test-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function plant(rel: string, content: string): void {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function read(rel: string): string {
  return readFileSync(join(root, rel), "utf8");
}

/**
 * Instrument per the convention: INSERT whole lines (own-line marker pair
 * + probe statement between) after 1-based line `afterLine`. Never edits
 * existing lines — that is what makes inclusive-range removal restore the
 * file byte-for-byte.
 */
function instrument(rel: string, afterLine: number, id: string, statementLines?: string[]): void {
  const lines = read(rel).split("\n");
  lines.splice(afterLine, 0, begin(id), ...(statementLines ?? [probeStatement(id)]), end(id));
  writeFileSync(join(root, rel), lines.join("\n"));
}

/**
 * The agent's side of the contract, test-local: delete the reported line
 * ranges INCLUSIVE, whole lines, bottom-up per file (descending start_line
 * — THE rule that keeps earlier recorded line numbers valid while later
 * lines shift up). Consumes ONLY the ranges — zero knowledge of where the
 * fixture planted probes ("without any other record", structural).
 */
function applyRemoval(ranges: RemovalRange[]): void {
  const byFile = new Map<string, RemovalRange[]>();
  for (const r of ranges) {
    const list = byFile.get(r.file) ?? [];
    list.push(r);
    byFile.set(r.file, list);
  }
  for (const [file, fileRanges] of byFile) {
    fileRanges.sort((a, b) => b.start_line - a.start_line);
    const lines = read(file).split("\n");
    for (const r of fileRanges) lines.splice(r.start_line - 1, r.end_line - r.start_line + 1);
    writeFileSync(join(root, file), lines.join("\n"));
  }
}

/** The standard fixture: multiple files, one with two probes, one multi-line probe. */
function instrumentStandardFixture(): void {
  // src/handler.ts gets TWO probes.
  instrument(join("src", "handler.ts"), 1, "p1");
  instrument(join("src", "handler.ts"), 6, "p2");
  // lib/util.ts gets a multi-line probe, as Prettier would reflow it.
  instrument(join("lib", "util.ts"), 2, "p3", [
    'fetch("http://127.0.0.1:9/event", {',
    '  method: "POST",',
    '  body: JSON.stringify({ probe_id: "p3" }),',
    "}).catch(() => {});",
  ]);
}

function plantStandardFixture(): Record<string, string> {
  const files: Record<string, string> = {
    [join("src", "handler.ts")]: [
      "export function handle(input: string): string {",
      "  const trimmed = input.trim();",
      "  return trimmed.toUpperCase();",
      "}",
      "",
    ].join("\n"),
    [join("lib", "util.ts")]: [
      "export function add(a: number, b: number): number {",
      "  return a + b;",
      "}",
      "",
    ].join("\n"),
  };
  for (const [rel, content] of Object.entries(files)) plant(rel, content);
  return files;
}

describe("sufficiency proof: scan output is the only record", () => {
  it("removal driven solely by scan-derived ranges leaves zero markers, zero orphans", () => {
    plantStandardFixture();
    instrumentStandardFixture();

    const scan = scanWorkspace(root);
    expect(scan.markers.filter((m) => m.kind === "begin")).toHaveLength(3);
    expect(scan.orphans).toEqual([]);

    applyRemoval(removalRanges(scan));

    const after = scanWorkspace(root);
    expect(after.markers).toEqual([]);
    expect(after.orphans).toEqual([]);
  });
});

describe("behavior equivalence + clean VCS diff", () => {
  function git(...args: string[]): string {
    const res = spawnSync(
      "git",
      ["-C", root, "-c", "user.name=test", "-c", "user.email=test@test", ...args],
      { encoding: "utf8" },
    );
    expect(res.status).toBe(0);
    return res.stdout;
  }

  it("restores every file byte-for-byte: empty git status against the pre-probe commit", () => {
    const preProbe = plantStandardFixture();
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "pre-probe state");

    instrumentStandardFixture();
    expect(git("status", "--porcelain")).not.toBe(""); // instrumentation is visible…

    applyRemoval(removalRanges(scanWorkspace(root)));

    // …and removal erases it: the literal clean VCS diff (byte-identical
    // restoration; compile-equivalence is tautological — the restored text
    // IS the original that compiled).
    expect(git("status", "--porcelain")).toBe("");
    for (const [rel, original] of Object.entries(preProbe)) {
      expect(read(rel)).toBe(original);
    }
  });

  it("runtime behavior is identical pre-instrumentation, instrumented, and post-removal", () => {
    const script = [
      "const nums = [1, 2, 3, 4];",
      "const doubled = nums.map((n) => n * 2);",
      "console.log(JSON.stringify({ sum: doubled.reduce((a, b) => a + b, 0) }));",
      "",
    ].join("\n");
    plant("script.mjs", script);

    const run = () => {
      const res = spawnSync(process.execPath, [join(root, "script.mjs")], { encoding: "utf8" });
      return { status: res.status, stdout: res.stdout, stderr: res.stderr };
    };

    const before = run();
    expect(before.status).toBe(0);

    // Probe points at a closed port (9, discard) — fire-and-forget absorbs
    // the refused connection: the run errors nowhere.
    instrument("script.mjs", 2, "rt1");
    const instrumented = run();
    expect(instrumented).toEqual(before);

    applyRemoval(removalRanges(scanWorkspace(root)));
    expect(run()).toEqual(before);
    expect(read("script.mjs")).toBe(script);
  });
});

describe("repeatability: removal until clean", () => {
  it("finds a missed pair with exact fresh location and a second pass clears it", () => {
    // Two probes in ONE file: removing the first shifts the second up —
    // the residual's fresh location must differ from its stale one.
    plant("multi.ts", ["statement1();", "statement2();", "statement3();", ""].join("\n"));
    instrument("multi.ts", 1, "pA");
    instrument("multi.ts", 5, "pB");

    const staleScan = scanWorkspace(root);
    const staleRanges = removalRanges(staleScan);
    expect(staleRanges).toHaveLength(2);
    const stalePB = staleRanges.find((r) => r.start_line > staleRanges[0]!.start_line)!;

    // The agent misses one pair (drops the last range) — partial failure.
    applyRemoval(staleRanges.slice(0, -1));

    // Re-scan finds exactly the residual pair, at its EXACT current location…
    const fresh = scanWorkspace(root);
    expect(fresh.markers.map((m) => `${m.kind} ${m.probe_id}`)).toEqual(["begin pB", "end pB"]);
    expect(fresh.orphans).toEqual([]);
    const freshPB = removalRanges(fresh)[0]!;
    expect(freshPB.file).toBe("multi.ts");

    // …which is NOT where the stale scan put it: locations from a previous
    // scan are stale after any removal — re-scan-then-remove is the loop
    // invariant.
    expect(freshPB.start_line).toBeLessThan(stalePB.start_line);

    // Second pass over the FRESH scan → clean.
    applyRemoval(removalRanges(fresh));
    const final = scanWorkspace(root);
    expect(final.markers).toEqual([]);
    expect(final.orphans).toEqual([]);
    expect(read("multi.ts")).toBe(["statement1();", "statement2();", "statement3();", ""].join("\n"));
  });

  it("flags a botched removal (end deleted, begin left) as an orphan — never auto-deleted", () => {
    plant("a.ts", "statement();\n");
    instrument("a.ts", 1, "p1");

    // The realistic agent fumble: the end marker line goes, the begin stays.
    const lines = read("a.ts").split("\n");
    const endIdx = lines.findIndex((l) => l.includes(`${MARKER_TOKEN}-end p1`));
    lines.splice(endIdx, 1);
    writeFileSync(join(root, "a.ts"), lines.join("\n"));

    const scan = scanWorkspace(root);
    expect(scan.markers).toEqual([]);
    expect(scan.orphans).toEqual([{ file: "a.ts", line: 2, kind: "begin", probe_id: "p1" }]);
    // Orphan resolution is the agent's call: the helper derives no range for it.
    expect(removalRanges(scan)).toEqual([]);
  });
});
