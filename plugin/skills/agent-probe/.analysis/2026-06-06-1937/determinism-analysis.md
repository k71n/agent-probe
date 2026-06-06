# L2 Quality Scan — Determinism & Intelligence Placement

**Target:** `/home/catalinm/Work/debugger/plugin/skills/agent-probe`
**Scanned:** `SKILL.md` (125 lines). No `references/`, no `scripts/`, no root prompt files.
**Pre-pass:** `execution-deps-prepass.json` — 0 issues, single stage (`.decision-log`), no sequential patterns, no dependency graph to optimize.

## Existing scripts inventory

None. The skill ships as a single `SKILL.md` plus `.decision-log.md`. By hard requirement this skill is host-agnostic (Claude Code, Cursor, Codex) and CANNOT carry scripts, subagents, or host-specific tooling — every operation routes through the 9 agent-probe MCP tools or plain file edits. Per scan rules, script opportunities that would break portability are explicitly non-findings here.

## Assessment

Intelligence placement is correct and, in the load-bearing spot, exemplary. The one operation in this skill that is genuinely deterministic and dangerous to do by hand — locating probe markers for removal — is already pushed to the server (`verify_cleanup` scans `workspace_root` and returns exact file+line), and the skill explicitly orders the LLM to "trust this list, not your memory." Everything the prompt keeps for the LLM is judgment work: framing a falsifiable hypothesis, choosing the minimal discriminating probe set, reading payload deltas, and narrating the causal verdict. There is no determinism leak into the LLM and no distribution work to redistribute — the loop is inherently a single interactive thread (the user reproduces the bug between tool calls), so subagent fan-out and batching are structurally inapplicable. The pre-pass confirms a clean dependency picture.

## Script findings

None actionable. The candidates considered and dismissed:

- **Marker deletion arithmetic** (`SKILL.md:55` — "delete each begin→end range INCLUSIVE … working bottom-up so earlier line numbers stay valid"). This is mechanical range deletion that a script could do perfectly. **Non-finding by constraint:** a removal script would have to ship with the skill and run on three hosts with no script runtime guarantee, breaking the portability invariant. The design already mitigates the LLM-tax/error risk the right way — the *locating* (the part prone to hallucinated line numbers) is server-side via `verify_cleanup`, and the loop re-scans after every edit pass (`:56`) so any miscount self-corrects rather than silently persisting. The residual LLM work is just applying edits, which is the file-edit primitive the skill is allowed to use.
- **Epoch-ms / wire-shape construction** (`SKILL.md:90,97,118`). Deterministic per language, but these are emitted as probe code *inside the user's app*, not work the skill performs — there is no script boundary to move them across. Correctly handled as one-liner literals per language.
- **Event-contract validation** (the v1 table, `:102-118`). Validating posted events against the schema is deterministic, but it already lives server-side (rejected events come back as `warnings`, `:123`). No LLM validation to extract.

## Distribution findings

None. Examined every distribution pattern from the scan checklist:

- **Sequential independent operations / batching** — The loop is intentionally serial and gated on a human action (the user reproduces the bug between `start_run` and `end_run`). The one place batching IS prescribed is already correct: "Plan ALL probes before touching any file, then place them in one editing pass" (`:25`) and "One reproduction per run … Never ask them to reproduce again because you forgot a probe" (`:32`). This is the right batching instruction for an interactive loop.
- **Parent-reads-then-delegates / implicit-read trap** — No subagent delegation exists, so the trap cannot fire. Subagents are also barred by the host-agnostic constraint (Cursor/Codex have no equivalent), so absence is correct, not a gap. No "review/acknowledge/summarize" language that would bloat a parent before a delegation — there is no delegation.
- **Subagent prompts without return format** — N/A (no subagents).
- **Validation placed after expensive work** — Fail-fast is correctly ordered: `start_session` surfaces `STALE_SESSION_EXISTS` before any probing (`:24`); `verify_cleanup` gates `end_session` via `MARKERS_REMAIN` (`:58`). Cheap checks run first.
- **Resources loaded as a single block on every activation** — There are no reference files; the whole skill is one scannable file (125 lines, under the single-purpose ceiling). Nothing to load selectively.

## Aggregate token savings

Effectively zero recoverable. The skill already places the only deterministic, high-tax operation (marker location across the whole workspace) on the server rather than the LLM. Moving the remaining mechanical step (range deletion) into a script would save a small, bounded amount of edit-planning tokens per cleanup but is forbidden by the portability constraint and is already de-risked by the server re-scan loop. No pre-pass opportunity exists — there are no raw files for the LLM to read that a script could pre-digest into compact JSON; the server tools already return structured results (`diff_runs`, `get_span` with `truncated`/`total`).

## Strengths worth preserving

- **Server-side determinism for the dangerous step.** `verify_cleanup` doing the workspace scan and returning exact file+line, with the explicit "trust this list, not your memory" (`:54`), is textbook intelligence placement — the byte-for-byte-removal guarantee depends on it, and it removes the highest-tax scan from the LLM entirely.
- **Re-scan-until-clean loop** (`:56`) makes the LLM's mechanical edit step self-correcting instead of one-shot, which is exactly why a removal script isn't worth the portability cost.
- **Fail-fast ordering** of stale-session and marker-residual gates.
- **Plan-then-place / one-reproduction-per-run** batching is the correct efficiency instruction for a human-gated interactive loop — it minimizes the number of expensive (user-driven) reproductions.
- **"Don't re-verify what the server already verified"** (`:122`) — explicitly bars the LLM from re-doing deterministic state inspection (PIDs, ports) the server already settled. This is a determinism-leak prevention written directly into the standing disciplines.
- **`⟨token⟩` indirection** (`:64`) is a load-bearing portability invariant (keeps the file from tripping the server's own cleanup scanner when installed inside a workspace), not a determinism artifact — correctly out of scope as a finding.
