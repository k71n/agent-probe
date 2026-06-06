/**
 * Shared golden-demo fixture. NOT a test file — vitest's include glob (only *.test.ts files)
 * ignores it, and tsconfig.build.json excludes src/integration, so it
 * ships nowhere.
 *
 * Deliberately dumb: every function takes explicit args, holds no module
 * state, and knows nothing about the vitest lifecycle — callers own
 * beforeEach/afterEach (including killing the spawned child).
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { removalRanges } from "../cleanup/cleanup-verify.js";
import { MARKER_TOKEN } from "../constants.js";

export const DEMO_SRC = join(import.meta.dirname, "..", "..", "examples", "golden-demo");

/**
 * Pristine tmp copy of the demo with its own git repo — the byte-equality
 * oracle: after probe removal, `git status --porcelain`
 * must be empty. Caller removes the directory in afterEach.
 */
export function makeDemoCopy(): string {
  const root = mkdtempSync(join(tmpdir(), "golden-demo-ws-"));
  cpSync(DEMO_SRC, root, { recursive: true });
  spawnSync("git", ["init", "-q", root]);
  spawnSync("git", ["-C", root, "add", "-A"]);
  spawnSync("git", [
    "-C", root,
    "-c", "user.name=fixture",
    "-c", "user.email=fixture@test",
    "commit", "-qm", "pristine",
  ]);
  return root;
}

/**
 * Instrument per the playbook's conventions: own-line marker pair, unique
 * probe id, a self-contained fire-and-forget fetch one-liner with the real
 * session_id and ingest port baked in as literals, INSERTED as whole new
 * lines (never editing existing ones).
 *
 * `extraFields` is appended verbatim into the event literal — the
 * correlation tests use it for selective `trace_id`/`parent_id` fields.
 */
export function instrument(
  file: string,
  anchor: string,
  probeId: string,
  payloadExpr: string,
  port: number,
  sessionId: string,
  extraFields?: string,
): void {
  const lines = readFileSync(file, "utf8").split("\n");
  const idx = lines.findIndex((l) => l.includes(anchor));
  if (idx === -1) throw new Error(`probe anchor not found: ${anchor}`);
  const fetchLine = idx + 3; // 1-based line the probe statement lands on
  const extra = extraFields === undefined ? "" : `, ${extraFields}`;
  lines.splice(
    idx + 1,
    0,
    `    // ${MARKER_TOKEN}-begin ${probeId}`,
    `    fetch("http://127.0.0.1:${port}/events", { method: "POST", body: JSON.stringify({ session_id: "${sessionId}", probe_id: "${probeId}", service: "api", file: "api/server.mjs", line: ${fetchLine}, ts_probe: Date.now(), payload: ${payloadExpr}${extra} }) }).catch(() => {});`,
    `    // ${MARKER_TOKEN}-end ${probeId}`,
  );
  writeFileSync(file, lines.join("\n"));
}

/**
 * Spawn the (instrumented) demo backend on an ephemeral port (PORT=0; the
 * demo logs the actual bound port) and poll /health until ready. Caller
 * kills the child — pass or fail, no zombies.
 */
export async function spawnDemo(cwd: string): Promise<{ child: ChildProcess; port: number }> {
  const child = spawn(process.execPath, ["api/server.mjs"], {
    cwd,
    env: { ...process.env, PORT: "0" },
  });
  const port = await new Promise<number>((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("timeout waiting for demo port")), 10_000);
    child.stdout!.on("data", (d: Buffer) => {
      buf += String(d);
      const m = /127\.0\.0\.1:(\d+)/.exec(buf);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`demo exited before binding: ${code}`));
    });
  });
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      if (res.ok) return { child, port };
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("demo api never became healthy");
}

/** The mechanical removal procedure, agent-side: bottom-up inclusive whole-line deletion. */
export function applyRemoval(root: string, ranges: ReturnType<typeof removalRanges>): void {
  const byFile = new Map<string, ReturnType<typeof removalRanges>>();
  for (const r of ranges) {
    const list = byFile.get(r.file) ?? [];
    list.push(r);
    byFile.set(r.file, list);
  }
  for (const [file, fileRanges] of byFile) {
    fileRanges.sort((a, b) => b.start_line - a.start_line);
    const lines = readFileSync(join(root, file), "utf8").split("\n");
    for (const r of fileRanges) lines.splice(r.start_line - 1, r.end_line - r.start_line + 1);
    writeFileSync(join(root, file), lines.join("\n"));
  }
}
