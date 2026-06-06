# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-06-06

### Changed

- **The guidance channel is now a plugin, not an MCP resource.** The
  debugging workflow ships as an Agent Skill
  (`plugin/skills/agent-probe/SKILL.md`) packaged with the MCP server config
  as an installable plugin (Claude Code marketplace; Cursor/Codex via skill
  copy + MCP config — see `plugin/README.md`). The skill is explicitly
  invoked as a command, never auto-triggered, and is host-agnostic (open
  Agent Skills format, bare tool names).
- The skill is a facilitation upgrade over the old playbook: six narrated
  phases (Frame → Instrument → Capture → Analyze → Verdict → Leave no
  trace), with an explicit up-front hypothesis and a verdict that
  reconstructs the bug's causal story from cited probe payloads.
- Marker examples in the skill spell the token indirectly (`⟨token⟩`) so a
  skill installed inside a workspace can never trip `verify_cleanup` /
  `MARKERS_REMAIN` — pinned by tests and a CI self-scan gate.

### Removed

- The `playbook://probes` MCP resource, the `playbook` field on the
  `start_session` response, the bundled prose templates (`assets/`), and the
  build-time injection step (`build-playbook.mjs`). The server is pure
  capability: 9 tools, nothing else. Hosts without skill support can still
  drive the bare tools, but conventions now live in the plugin skill.

## [0.1.2] - 2026-06-06

### Changed

- `INSTANCE_CONFLICT` hint no longer invites the agent to act on the holder
  process — it now states the PID was already verified alive by the server
  and directs the agent to hand the resolution to the user.
- Playbook + Agent Skill: explicit ban on inspecting process state, PIDs, or
  ports ("not even to double-check") — facts reported in tool errors are
  pre-verified; agents act on hints, never re-verify them.

## [0.1.1] - 2026-06-06

### Changed

- Playbook: the agent's role is now explicit — it is the debugging
  *companion*, not the operator. It places/removes probes and analyzes
  evidence; the user runs, restarts, and exercises the app. The agent never
  starts, stops, or polls the user's processes — it says what's needed
  (e.g. "restart the backend to load the probes") and waits.
- Playbook: new "Tempo & communication" section — plan all probes before
  editing, instrument in one pass (2–4 probes at one data boundary), one
  reproduction per run with exact user instructions, stop analyzing the
  moment the evidence answers, narrate each phase in one line. Field
  feedback from the first real session: the loop should feel like minutes,
  not a project.
- Agent Skill: matching companion-role, tempo, and narration disciplines.

## [0.1.0] - 2026-06-06

### Added

- MCP server with the complete 9-tool debugging surface: `start_session`,
  `start_run`, `end_run`, `list_runs`, `get_timeline`, `get_span`,
  `diff_runs`, `verify_cleanup`, `end_session`.
- Fire-and-forget probe ingestion over localhost HTTP (`POST /events`,
  202-before-validate, never blocks or perturbs the app under investigation).
- Runs as first-class evidence boundaries: tagging, listing, cross-service
  timelines, bounded span retrieval, and structured run diffing.
- Probe Marker convention (own-line comment pairs) with server-side workspace
  scanning, mechanical removal support, and the verified leave-no-trace close:
  `end_session` refuses while markers remain; overrides are explicit, user-owned,
  and always reported.
- Probe Playbook bundled as a pull-once MCP resource (`playbook://probes`),
  plus an optional Agent Skill for skill-capable hosts (additive, never
  required).
- Golden demo app (`examples/golden-demo/`) staging the classic
  "form saves but the list never updates" bug, with an end-to-end integration
  proof of the full loop and a behavior-equivalence proof (server up
  vs down: indistinguishable application outputs).
- Per-session SQLite evidence store (built-in `node:sqlite`, Node >= 22.13),
  destroyed on session close. Zero runtime dependencies beyond the MCP SDK
  and zod; no network egress, ever.
