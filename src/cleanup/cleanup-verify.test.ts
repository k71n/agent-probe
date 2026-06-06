/**
 * Probe Marker scan — line-based detection, sequential pairing
 * with orphan reporting, git-faithful enumeration with fallback walk, and
 * the exactly-N proof. Marker strings are built from MARKER_TOKEN (never
 * hardcoded) — single-sourcing is the invariant.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pairHits, removalRanges, scanText, scanWorkspace, type ScanResult } from "./cleanup-verify.js";
import { MARKER_TOKEN } from "../constants.js";

/** Own-line marker comment lines, built from the one true token. */
const begin = (id: string, leader = "//") => `${leader} ${MARKER_TOKEN}-begin ${id}`;
const end = (id: string, leader = "//") => `${leader} ${MARKER_TOKEN}-end ${id}`;

/** Canonical probe shape: own-line comment pair around a complete statement. */
const probe = (id: string, leader = "//") =>
  [
    begin(id, leader),
    'fetch("http://127.0.0.1:7381/event", { method: "POST", body: "{}" }).catch(() => {});',
    end(id, leader),
  ].join("\n");

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cleanup-verify-test-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("scanText: line-based, comment-leader-agnostic detection", () => {
  it("finds // markers with exact file and 1-based line", () => {
    const text = `const a = 1;\n${probe("p1")}\nconst b = 2;\n`;
    const hits = scanText(text, "src/a.ts");
    expect(hits).toEqual([
      { file: "src/a.ts", line: 2, kind: "begin", probe_id: "p1" },
      { file: "src/a.ts", line: 4, kind: "end", probe_id: "p1" },
    ]);
  });

  it("finds # markers (Python)", () => {
    const hits = scanText(`x = 1\n${begin("py1", "#")}\nrequests.post(...)\n${end("py1", "#")}\n`, "app.py");
    expect(hits).toEqual([
      { file: "app.py", line: 2, kind: "begin", probe_id: "py1" },
      { file: "app.py", line: 4, kind: "end", probe_id: "py1" },
    ]);
  });

  it("finds -- (SQL), ; (ini/lisp), and * (block-body) markers", () => {
    for (const leader of ["--", ";", "*"]) {
      const hits = scanText(`${begin("x1", leader)}\n${end("x1", leader)}\n`, "f");
      expect(hits.map((h) => h.kind)).toEqual(["begin", "end"]);
      expect(hits.map((h) => h.probe_id)).toEqual(["x1", "x1"]);
    }
  });

  it("extracts the probe id from <!-- --> without swallowing the closer", () => {
    const hits = scanText(
      `<!-- ${MARKER_TOKEN}-begin p7 -->\n<div></div>\n<!-- ${MARKER_TOKEN}-end p7 -->\n`,
      "index.html",
    );
    expect(hits.map((h) => h.probe_id)).toEqual(["p7", "p7"]);
  });

  it("strips a closer glued directly onto the probe id", () => {
    const hits = scanText(`<!--${MARKER_TOKEN}-begin p7-->\n<!--${MARKER_TOKEN}-end p7-->\n`, "x.html");
    expect(hits.map((h) => h.probe_id)).toEqual(["p7", "p7"]);
    const block = scanText(`/* ${MARKER_TOKEN}-begin c1*/\n/* ${MARKER_TOKEN}-end c1*/\n`, "x.css");
    expect(block.map((h) => h.probe_id)).toEqual(["c1", "c1"]);
  });

  it("tolerates CRLF line endings with correct line numbers", () => {
    const hits = scanText(`${begin("p1")}\r\nstmt();\r\n${end("p1")}\r\n`, "a.ts");
    expect(hits.map((h) => h.line)).toEqual([1, 3]);
    expect(hits.map((h) => h.probe_id)).toEqual(["p1", "p1"]);
  });

  it("returns zero hits for a clean file", () => {
    expect(scanText("const a = 1;\nfetch(url).catch(() => {});\n", "clean.ts")).toEqual([]);
  });
});

describe("pairHits: sequential per-probe-id pairing, orphans reported", () => {
  it("pairs begin/end and reports no orphans", () => {
    const hits = scanText(probe("p1"), "a.ts");
    const { paired, orphans } = pairHits(hits);
    expect(paired).toHaveLength(2);
    expect(orphans).toEqual([]);
  });

  it("flags an orphaned begin", () => {
    const { paired, orphans } = pairHits(scanText(`${begin("p1")}\nstmt();\n`, "a.ts"));
    expect(paired).toEqual([]);
    expect(orphans).toEqual([{ file: "a.ts", line: 1, kind: "begin", probe_id: "p1" }]);
  });

  it("flags an orphaned end", () => {
    const { paired, orphans } = pairHits(scanText(`stmt();\n${end("p9")}\n`, "a.ts"));
    expect(paired).toEqual([]);
    expect(orphans).toEqual([{ file: "a.ts", line: 2, kind: "end", probe_id: "p9" }]);
  });

  it("does not pair across mismatched probe ids", () => {
    const { paired, orphans } = pairHits(scanText(`${begin("p1")}\n${end("p2")}\n`, "a.ts"));
    expect(paired).toEqual([]);
    expect(orphans).toHaveLength(2);
  });

  it("keeps interleaved distinct probe ids paired", () => {
    const text = `${begin("p1")}\n${begin("p2")}\nstmt();\n${end("p1")}\n${end("p2")}\n`;
    const { paired, orphans } = pairHits(scanText(text, "a.ts"));
    expect(paired).toHaveLength(4);
    expect(orphans).toEqual([]);
  });

  it("does not pair across files", () => {
    const hits = [...scanText(begin("p1"), "a.ts"), ...scanText(end("p1"), "b.ts")];
    const { paired, orphans } = pairHits(hits);
    expect(paired).toEqual([]);
    expect(orphans).toHaveLength(2);
  });
});

/** Write a file under root, creating parent dirs. */
function plant(rel: string, content: string | Buffer): void {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function git(...args: string[]): void {
  const res = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  expect(res.status).toBe(0);
}

describe("scanWorkspace: fallback walk (non-git workspace)", () => {
  it("finds all text-file markers minus the hard skip-list", () => {
    plant("src/a.ts", probe("p1"));
    plant("deep/nested/b.py", probe("p2", "#"));
    plant("node_modules/pkg/index.js", probe("nm1"));
    plant("src/node_modules/pkg/x.js", probe("nm2"));
    plant(".git/config", probe("g1")); // bogus .git also forces the fallback path
    const result = scanWorkspace(root);
    expect(result.markers.map((m) => m.probe_id).sort()).toEqual(["p1", "p1", "p2", "p2"]);
    expect(result.orphans).toEqual([]);
  });

  it("reports exact relative file and line", () => {
    plant("src/a.ts", `const x = 1;\n${probe("p1")}\n`);
    const { markers } = scanWorkspace(root);
    expect(markers).toEqual([
      { file: join("src", "a.ts"), line: 2, kind: "begin", probe_id: "p1" },
      { file: join("src", "a.ts"), line: 4, kind: "end", probe_id: "p1" },
    ]);
  });

  it("skips binaries by NUL sniff and counts only scanned text files", () => {
    plant("a.ts", probe("p1"));
    plant("blob.bin", Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from(probe("bin1"))]));
    const result = scanWorkspace(root);
    expect(result.markers.map((m) => m.probe_id)).toEqual(["p1", "p1"]);
    expect(result.files_scanned).toBe(1);
  });

  it("does not follow directory symlinks (no cycles, no double-count)", () => {
    plant("real/a.ts", probe("p1"));
    symlinkSync(root, join(root, "loop"), "dir");
    const result = scanWorkspace(root);
    expect(result.markers).toHaveLength(2);
  });

  it("returns the empty result for an empty workspace", () => {
    expect(scanWorkspace(root)).toEqual({ markers: [], orphans: [], files_scanned: 0 });
  });
});

describe("scanWorkspace: git enumeration (tracked + untracked-but-not-gitignored)", () => {
  beforeEach(() => {
    git("init", "-q");
  });

  it("scans tracked and untracked files but never gitignored ones", () => {
    plant("tracked.ts", probe("pT"));
    plant("ignored.ts", probe("pI"));
    plant("dist/out.js", probe("pD"));
    plant(".gitignore", "ignored.ts\ndist/\n");
    plant("untracked.ts", probe("pU"));
    git("add", "tracked.ts", ".gitignore");
    const { markers, orphans } = scanWorkspace(root);
    expect(markers.map((m) => m.probe_id).sort()).toEqual(["pT", "pT", "pU", "pU"]);
    expect(orphans).toEqual([]);
  });

  it("skips index entries deleted from disk without erroring", () => {
    plant("ghost.ts", probe("pG"));
    plant("kept.ts", probe("pK"));
    git("add", "ghost.ts", "kept.ts");
    rmSync(join(root, "ghost.ts"));
    const { markers } = scanWorkspace(root);
    expect(markers.map((m) => m.probe_id)).toEqual(["pK", "pK"]);
  });

  it("applies skip-list and binary sniff to git output too", () => {
    plant("a.ts", probe("p1"));
    plant("node_modules/pkg/x.js", probe("nm1"));
    plant("blob.bin", Buffer.concat([Buffer.from([0]), Buffer.from(probe("bin1"))]));
    git("add", "-f", "a.ts", "node_modules/pkg/x.js", "blob.bin");
    const { markers } = scanWorkspace(root);
    expect(markers.map((m) => m.probe_id)).toEqual(["p1", "p1"]);
  });
});

describe("exactly-N proof", () => {
  it("reports exactly N pairs for N live probes, zero orphans", () => {
    plant("svc-a/handler.ts", `${probe("p1")}\nmore();\n${probe("p2")}\n`);
    plant("svc-b/worker.py", probe("p3", "#"));
    const { markers, orphans } = scanWorkspace(root);
    expect(markers.filter((m) => m.kind === "begin")).toHaveLength(3);
    expect(markers.filter((m) => m.kind === "end")).toHaveLength(3);
    expect(orphans).toEqual([]);
  });

  it("never silently absorbs an orphan into the count", () => {
    plant("svc-a/handler.ts", `${probe("p1")}\n${probe("p2")}\n`);
    plant("svc-a/leftover.ts", `${begin("p9")}\nstmt();\n`);
    const { markers, orphans } = scanWorkspace(root);
    expect(markers.filter((m) => m.kind === "begin")).toHaveLength(2);
    expect(orphans).toEqual([{ file: join("svc-a", "leftover.ts"), line: 1, kind: "begin", probe_id: "p9" }]);
  });
});

describe("removalRanges: paired ranges, derived read-only", () => {
  /** Build a ScanResult from raw text fixtures without touching the filesystem. */
  function scanOf(files: Record<string, string>): ScanResult {
    const all = Object.entries(files).flatMap(([file, text]) => scanText(text, file));
    const { paired, orphans } = pairHits(all);
    return { markers: paired, orphans, files_scanned: Object.keys(files).length };
  }

  it("derives one inclusive range per pair across multiple files", () => {
    const scan = scanOf({ "a.ts": probe("p1"), "b.py": `x = 1\n${probe("p2", "#")}\n` });
    expect(removalRanges(scan)).toEqual([
      { file: "a.ts", start_line: 1, end_line: 3 },
      { file: "b.py", start_line: 2, end_line: 4 },
    ]);
  });

  it("derives two ranges for two probes in one file", () => {
    const scan = scanOf({ "a.ts": `${probe("p1")}\nmiddle();\n${probe("p2")}\n` });
    expect(removalRanges(scan)).toEqual([
      { file: "a.ts", start_line: 1, end_line: 3 },
      { file: "a.ts", start_line: 5, end_line: 7 },
    ]);
  });

  it("yields one inclusive range for a multi-line probe statement", () => {
    const text = [begin("p1"), "fetch(url, {", '  method: "POST",', "}).catch(() => {});", end("p1")].join("\n");
    const scan = scanOf({ "a.ts": text });
    expect(removalRanges(scan)).toEqual([{ file: "a.ts", start_line: 1, end_line: 5 }]);
  });

  it("never turns an orphan into a range", () => {
    const scan = scanOf({ "a.ts": `${probe("p1")}\n${begin("p9")}\nstmt();\n` });
    expect(scan.orphans).toHaveLength(1);
    expect(removalRanges(scan)).toEqual([{ file: "a.ts", start_line: 1, end_line: 3 }]);
  });
});

describe("formatter resilience", () => {
  /**
   * Canonical probe in context: own-line comment pair around a single long
   * fetch statement that Prettier WILL reflow across lines. The markers
   * survive because Prettier never merges own-line comments into code lines
   * — that research finding is WHY the convention is own-line pairs.
   */
  const fixture = [
    "function handler(req: Request, res: Response) {",
    `  ${begin("fmt1")}`,
    `  fetch("http://127.0.0.1:7381/event", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ probe_id: "fmt1", payload: { branchTaken: req.headers.authorization ? "authed" : "anonymous", cacheState: res.locals.cacheState } }) }).catch(() => {});`,
    `  ${end("fmt1")}`,
    '  res.send("ok");',
    "}",
  ].join("\n");

  it("survives Prettier reflow: pairs still detected, same count, still paired", async () => {
    const prettier = await import("prettier");
    const formatted = await prettier.format(fixture, { parser: "typescript" });
    // The formatter genuinely reflowed the long statement across lines.
    expect(formatted.split("\n").length).toBeGreaterThan(fixture.split("\n").length);
    const { paired, orphans } = pairHits(scanText(formatted, "a.ts"));
    expect(paired.map((h) => `${h.kind} ${h.probe_id}`)).toEqual(["begin fmt1", "end fmt1"]);
    expect(orphans).toEqual([]);
  });

  it("survives ESLint-fix-style churn (manual-transform leg: indent shift, quote/semicolon churn)", () => {
    // The repo's flat config has no fixable rules, so `--fix` would be a
    // no-op; apply the representative transforms directly instead.
    const transformed = fixture
      .split("\n")
      .map((l) => `    ${l.replace(/"/g, "'")}`)
      .join("\n")
      .replace(/;$/gm, "");
    const { paired, orphans } = pairHits(scanText(transformed, "a.ts"));
    expect(paired.map((h) => `${h.kind} ${h.probe_id}`)).toEqual(["begin fmt1", "end fmt1"]);
    expect(orphans).toEqual([]);
  });
});
