/**
 * Workspace marker scan — server-side truth.
 *
 * Finds Probe Markers (`<MARKER_TOKEN>-begin <probe-id>` … `-end <probe-id>`
 * own-line comment pairs) by reading the workspace filesystem ONLY — never
 * agent-reported state. Detection is intentionally dumb: substring/regex per
 * line, no AST, no language detection. Grep-equivalence is the contract.
 *
 * This module knows nothing of SessionManager/MCP/SQL. Probe removal
 * and verify_cleanup (+ the MARKERS_REMAIN gate) build on these exact
 * locations.
 */
import { spawnSync } from "node:child_process";
import { type Dirent, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { MARKER_TOKEN } from "../constants.js";
import { log } from "../logger.js";

/** One marker occurrence at an exact location. Envelope-ready plain data. */
export interface MarkerHit {
  /** Path relative to the scanned root. */
  file: string;
  /** 1-based. */
  line: number;
  kind: "begin" | "end";
  probe_id: string;
}

const escaped = MARKER_TOKEN.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * Matches the token pattern anywhere on a line, regardless of comment
 * leader (`//`, `#`, `--`, `<!--`, `;`, `*` …) — the convention must hold
 * for any language with line comments. Own-line placement is for
 * formatter resilience, not detection.
 */
const MARKER_RE = new RegExp(`${escaped}-(begin|end)[ \\t]+(\\S+)`);

/** Trailing comment closers glued to the id (`p7-->` → `p7`) are not part of it. */
function cleanProbeId(raw: string): string {
  return raw.replace(/(?:-->|\*\/)+$/, "");
}

/** Scan one file's text for marker lines. CRLF-tolerant; lines are 1-based. */
export function scanText(text: string, file: string): MarkerHit[] {
  const hits: MarkerHit[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = MARKER_RE.exec(lines[i]!);
    if (!m) continue;
    const probe_id = cleanProbeId(m[2]!);
    if (probe_id === "") continue; // closer-only "id" is not a marker
    hits.push({ file, line: i + 1, kind: m[1] as "begin" | "end", probe_id });
  }
  return hits;
}

/**
 * Sequential per-file, per-probe-id pairing (nesting is not part of the
 * convention). A begin without a later end for the same probe_id in the
 * same file — or vice versa — is an ORPHAN, reported distinctly, never
 * absorbed ("none orphaned").
 */
export function pairHits(hits: MarkerHit[]): { paired: MarkerHit[]; orphans: MarkerHit[] } {
  const paired: MarkerHit[] = [];
  const orphans: MarkerHit[] = [];

  const byFile = new Map<string, MarkerHit[]>();
  for (const hit of hits) {
    const list = byFile.get(hit.file) ?? [];
    list.push(hit);
    byFile.set(hit.file, list);
  }

  for (const fileHits of byFile.values()) {
    fileHits.sort((a, b) => a.line - b.line);
    /** FIFO of begins awaiting their end, per probe_id. */
    const pending = new Map<string, MarkerHit[]>();
    for (const hit of fileHits) {
      if (hit.kind === "begin") {
        const queue = pending.get(hit.probe_id) ?? [];
        queue.push(hit);
        pending.set(hit.probe_id, queue);
      } else {
        const queue = pending.get(hit.probe_id);
        const open = queue?.shift();
        if (open) paired.push(open, hit);
        else orphans.push(hit);
      }
    }
    for (const queue of pending.values()) orphans.push(...queue);
  }

  const byLocation = (a: MarkerHit, b: MarkerHit) =>
    a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1;
  paired.sort(byLocation);
  orphans.sort(byLocation);
  return { paired, orphans };
}

/** One probe's whole-line deletion range, begin through end INCLUSIVE. */
export interface RemovalRange {
  /** Path relative to the scanned root (same convention as MarkerHit). */
  file: string;
  /** 1-based, inclusive. */
  start_line: number;
  /** 1-based, inclusive. */
  end_line: number;
}

/**
 * Derive deletion ranges from a scan — read-only; the server NEVER writes
 * to workspace files. Removal is the AGENT's job (trust separation:
 * remover = agent, verifier = server); this helper only turns paired
 * markers into the ranges the agent deletes.
 *
 * The mechanical removal procedure (raw material for the playbook):
 *   1. Scan the workspace (`scanWorkspace`).
 *   2. Per file, sort ranges by `start_line` DESCENDING and delete
 *      bottom-up, so earlier line numbers stay valid — deleting [10–12]
 *      shifts every later line up by 3, so a range recorded at [20–22]
 *      would otherwise now live at [17–19]. This ordering rule is THE
 *      gotcha of line-based removal. (Cross-file order is irrelevant —
 *      ranges never span files.)
 *   3. Delete whole lines, never blank them.
 *   4. Re-scan to confirm zero markers — locations from a scan taken
 *      BEFORE any deletion are stale; re-scan-then-remove is the loop
 *      invariant, and removal is repeatable until clean.
 *
 * Orphans are NOT ranges — they surface as orphans for the agent to
 * resolve, never as guessed deletions.
 */
export function removalRanges(scan: Pick<ScanResult, "markers">): RemovalRange[] {
  const ranges: RemovalRange[] = [];
  /** markers holds only paired hits; re-walk them begin→end per file/probe_id. */
  const pending = new Map<string, MarkerHit[]>();
  const keyOf = (h: MarkerHit) => `${h.file}\0${h.probe_id}`;
  for (const hit of scan.markers) {
    if (hit.kind === "begin") {
      const queue = pending.get(keyOf(hit)) ?? [];
      queue.push(hit);
      pending.set(keyOf(hit), queue);
    } else {
      const open = pending.get(keyOf(hit))?.shift();
      if (open) ranges.push({ file: hit.file, start_line: open.line, end_line: hit.line });
    }
  }
  return ranges.sort((a, b) =>
    a.file === b.file ? a.start_line - b.start_line : a.file < b.file ? -1 : 1,
  );
}

/** Full scan output. Plain data, envelope-ready for verify_cleanup. */
export interface ScanResult {
  /** Paired begin/end hits (a clean workspace yields []). */
  markers: MarkerHit[];
  /** Unpaired hits — reported distinctly, never absorbed into the count. */
  orphans: MarkerHit[];
  /** Text files actually scanned (binaries and skip-listed paths excluded). */
  files_scanned: number;
}

/** Hard skip-list (binding): node_modules/ and .git/ at any depth. */
function skipListed(rel: string): boolean {
  return rel.split(/[\\/]/).some((seg) => seg === "node_modules" || seg === ".git");
}

/** git's own heuristic: a NUL byte in the first 8 KiB means binary. */
function isBinary(buf: Buffer): boolean {
  return buf.subarray(0, 8192).includes(0);
}

/**
 * Primary enumeration: tracked + untracked-but-not-gitignored, exactly as
 * the spec words it, in one git command. Returns null on any failure (no
 * repo, no git binary, non-zero exit) so the caller falls back. Local-only
 * subprocess — no egress concern.
 */
function listFilesGit(root: string): string[] | null {
  let res: ReturnType<typeof spawnSync>;
  try {
    res = spawnSync("git", ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return null;
  }
  if (res.error || res.status !== 0 || typeof res.stdout !== "string") return null;
  return res.stdout
    .split("\0")
    .filter(Boolean)
    .map((p) => p.split("/").join(sep));
}

/**
 * Fallback enumeration: recursive walk. Cannot honor .gitignore (no parser,
 * by design), so build output may be over-scanned; that is accepted
 * v1 behavior, reported honestly rather than smoothed over. Symlinks are
 * never followed (cycle/escape guard via withFileTypes lstat semantics).
 */
function listFilesWalk(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      log.warn("cleanup-verify", `unreadable directory skipped: ${relative(root, dir)}`);
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") continue;
        walk(full);
      } else if (entry.isFile()) {
        out.push(relative(root, full));
      }
    }
  };
  walk(root);
  return out;
}

/**
 * Scan a workspace for Probe Markers. Every call is a fresh full scan —
 * no caching, no watching (sessions are short-lived; correctness over
 * speed). Unreadable files are skipped with a warning, never thrown:
 * over-reporting beats silence, but a scan must not die mid-workspace.
 */
export function scanWorkspace(root: string): ScanResult {
  const files = listFilesGit(root) ?? listFilesWalk(root);
  const markers: MarkerHit[] = [];
  const orphans: MarkerHit[] = [];
  let filesScanned = 0;

  for (const rel of files) {
    if (skipListed(rel)) continue;
    const full = join(root, rel);
    try {
      // lstat: a deleted-but-tracked index entry or a symlink is skipped here.
      if (!lstatSync(full).isFile()) continue;
    } catch {
      continue;
    }
    let buf: Buffer;
    try {
      buf = readFileSync(full); // one read serves sniff + scan
    } catch {
      log.warn("cleanup-verify", `unreadable file skipped: ${rel}`);
      continue;
    }
    if (isBinary(buf)) continue;
    filesScanned++;
    const { paired, orphans: fileOrphans } = pairHits(scanText(buf.toString("utf8"), rel));
    markers.push(...paired);
    orphans.push(...fileOrphans);
  }

  return { markers, orphans, files_scanned: filesScanned };
}
