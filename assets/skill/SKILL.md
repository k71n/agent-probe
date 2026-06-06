---
name: {{TOOL_NAME}}
description: Drives evidence-based debugging of multi-service applications through the {{TOOL_NAME}} MCP server - places temporary probes, captures runtime evidence across services, compares runs, and verifies clean removal. Use when the user says "debug this", asks why something happens at runtime, or hunts a bug spanning more than one service or process.
---

# {{TOOL_NAME}} — evidence-based multi-service debugging

## When to use (and when not to)

Use this skill when a bug's cause is invisible from the code alone: runtime behavior across services, silent failures, "the write succeeds but the read shows nothing". Do NOT use it for static questions (type errors, syntax, refactoring) or when a single stack trace already explains the failure.

## The session loop

1. `start_session(goal, workspace_root)` — note the returned `session_id` and `port`.
2. Pull the playbook resource `playbook://probes` ONCE — it carries every convention you need.
3. Instrument: place probes in the code, following the playbook's conventions exactly.
4. `start_run(tag)` → the user reproduces the bug → the run closes (user confirmation, or `end_run`). Capture a failing run AND a working comparison run when possible.
5. Analyze: `list_runs`, `get_timeline`, `get_span`, `diff_runs`.
6. Remove every probe, then `verify_cleanup` until it reports clean.
7. `end_session` — destroys all stored evidence.

## Standing disciplines

- You are the companion, not the operator: you place/remove probes and analyze evidence; the USER runs, restarts, and exercises the app. Never touch their processes — tell them what's needed and wait.
- Keep tempo: plan all probes first, instrument in one pass, one reproduction per run, and report the root cause the moment the evidence shows it — the user is waiting.
- Narrate each phase in one line; before arming a run, tell the user exactly what to do.
- A probe is a self-contained fire-and-forget one-liner — no shared helpers, no awaits, no retries.
- Every probe is wrapped in an own-line marker comment pair carrying a unique probe id.
- Probes go ONLY inside `workspace_root` — nothing outside it can ever be verified removed.
- Cleanup is verified, never assumed — re-scan until the server reports clean.
- Ask the user before any `override`, and report it — it destroys evidence while markers remain.

## Authority

The playbook resource (`playbook://probes`) is the source of truth for conventions, the event contract, and removal mechanics — pull it before placing any probe. If anything here seems to conflict with it, the playbook wins.
