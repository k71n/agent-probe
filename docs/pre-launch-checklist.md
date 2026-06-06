# Pre-Launch Checklist — agent-probe v0.1.0

Every human-owned act, each with its procedure and done-criterion. The
artifacts are authored; these acts are yours, Catalinm. Work top-down.

## 1. Final name confirmed — ✅ DONE (2026-06-06)

Decided 2026-06-06: package name and `MARKER_TOKEN` are
**`agent-probe`**. The launch-coherence test
(`src/launch-coherence.test.ts`) pins `package.json name === TOOL_NAME ===
MARKER_TOKEN` permanently.

- Residual sub-step: check name availability before first publish —
  `agent-probe` was rejected as too similar to an existing package; the published name is the scoped `@k71n/agent-probe` (scoped names skip the similarity check). Tool/bin/markers stay `agent-probe`.
- Done when: availability confirmed (or a scope/rename decision made and the
  suite re-run — the rename is mechanical via `src/constants.ts` +
  `package.json`).

## 2. Record the 3-minute demo

- Procedure: follow `docs/demo-script.md` beat for beat (it is timed). Fresh
  clone, rehearse once, record.
- Then: replace `<!-- DEMO_RECORDING_URL -->` in `README.md` with the
  published URL and delete the "recording coming with launch" line.
- Done when: the README link plays the recording and the recording stays
  ≤ 3:15.

## 3. Verify Cursor elicitation

- Procedure: add the MCP entry to Cursor (`.cursor/mcp.json` block from the
  README), open any project, ask the agent to start a debug session and a
  run, and observe whether Cursor surfaces the `start_run` confirmation
  prompt.
- EITHER outcome is fine — the elicitation ladder hedges both:
  with elicitation, `start_run` waits for your confirm; without it, the run
  returns `status: "open"` and the agent calls `end_run`.
- Done when: the observed branch is recorded here:
  - [ ] Cursor surfaces elicitation prompts: YES / NO (circle one, date: ____)

## 4. Re-verify landscape novelty

- Procedure: search, at minimum:
  - "LLM debugging MCP server probes"
  - "AI agent inserts removes instrumentation local debugging"
  - "leave no trace debugging LLM agent"
  - "MCP runtime evidence debugging tool"
  plus a scan of the MCP server registries/awesome lists for debuggers.
- Rule: findings change the README's COMPARATIVE framing only. The phrasing
  already never claims "first" or "only" — if a near-identical tool exists,
  sharpen the comparison; do not remove the wedge.
- Done when: search run on launch week, outcome noted here: ____________

## 5. npmjs.com Trusted Publisher configuration (one-time)

- Procedure:
  1. npmjs.com → sign in → profile menu → **Packages**.
  2. If `@k71n/agent-probe` does not exist yet: trusted publishing can create it
     on first publish IF your account allows it; otherwise bootstrap with a
     one-time manual `npm publish` from a built checkout (`npm login` first),
     then continue.
  3. Package page → **Settings** → **Trusted Publisher** → GitHub Actions:
     - Organization or user: (your GitHub user)
     - Repository: (this repo's name)
     - Workflow filename: `release.yml`
     - Environment: leave empty (none configured)
  4. Save. No NPM_TOKEN secret is needed anywhere — do not create one.
- Done when: the Trusted Publisher entry shows repo + `release.yml`.

## 6. Tag, release, and verify on a fresh machine

- Procedure:
  1. Push the repo to GitHub (`main`), if not already pushed.
  2. `git tag v0.1.0 && git push origin v0.1.0`.
  3. Watch the `release` workflow: typecheck → test → lint → build →
     pack-install smoke → publish. All steps must be green.
  4. On a machine or container that has NEVER built this repo:
     `npx @k71n/agent-probe@0.1.0` — it should start and idle (stdio MCP server
     awaiting a client; Ctrl-C exits). Then add the MCP entry to a host and
     run the golden demo loop once for real.
- Done when: the npm package page shows 0.1.0 with provenance, and the fresh
  `npx` run + one full demo loop both succeed.
