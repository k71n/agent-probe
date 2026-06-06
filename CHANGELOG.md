# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
