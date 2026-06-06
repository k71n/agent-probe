# BMad Quality Analysis: agent-probe

**Analyzed:** 2026-06-06T19:37:00Z | **Path:** /home/catalinm/Work/debugger/plugin/skills/agent-probe
**Interactive report:** quality-report.html

## Assessment

**Excellent** — agent-probe is a tightly-built, host-agnostic Agent Skill that knows exactly what it is and refuses to be anything else: a single 125-line SKILL.md driving an evidence-based, leave-no-trace debugging loop over the agent-probe MCP server. Its primary strength is disciplined intelligence placement — the one dangerous deterministic step (locating probe markers for removal) is pushed to the server, and every constraint is justified by the failure it prevents. Its primary opportunity is that the leave-no-trace promise is wired only into the happy-path Phase 6, so an abandoned or declined investigation can leave probes on disk; a single standing "any-exit-routes-through-cleanup" rule is the highest-leverage addition.

There are no critical, high, or medium defects. All findings below are opportunities. Every scanner-flagged "high" maps to a confirmed false positive against this skill's deliberate contract (see False Positives & Notes).

## Opportunities

### 1. Leave-no-trace is only wired to the happy path (high — 2 observations)

Probes hit disk in Phase 2, but cleanup (Phase 6) is reached only when the loop completes normally. A declined reproduction, an abandoned session, a "stop for now," or the user wandering off after the verdict all leave probes behind — directly violating the skill's core identity. There are no exit hooks in BMad skills to catch this automatically, so it must be an explicit standing instruction. **Fix:** Add a standing rule — if the investigation ends for any reason (solved, abandoned, declined, or course-changed), run cleanup before stopping; never leave a session's probes on disk because the loop didn't finish normally.

**Observations:**
- No guaranteed-cleanup path on abnormal loop exit — SKILL.md:52 (enhancement)
- User declines or cannot reproduce mid-loop, leaving probes already placed — SKILL.md:30 (enhancement)

### 2. Reasons forward from evidence, never backward from absence (medium — 1 observation)

The skill is excellent at "the events say X" but silent on "there are no events" — the most common real first-run outcome (repro didn't hit the probed path, server wasn't restarted so probes never loaded, a stale build is running). With no guidance, the agent will either stare at an empty `diff_runs` or hallucinate a verdict. **Fix:** Add one line to Analyze — an empty or thinner-than-predicted run means the probes didn't fire, not that the bug didn't happen; verify the path was exercised and the server restarted, then re-arm. Don't reason from absence.

**Observations:**
- No empty-run / zero-events guidance in Phase 4 — SKILL.md:36 (enhancement)

### 3. Graceful degradation is half-built for elicitation-poor hosts (medium — 2 observations)

Phase 3 already degrades run-closing when host confirmation is absent — proof the author considered elicitation-poor hosts. But `STALE_SESSION_EXISTS` (Phase 2) and `end_session` `override: true` (Phase 6) are written as ask-the-user gates with no named fallback; on a host lacking a structured elicitation channel these destructive decisions have no defined safe path. Pairing this, Phase 1 could open with a "tell me what you've already seen" dump. **Fix:** State that on hosts without an elicitation affordance the stale-session and override gates fall back to a plain inline question (never an unattended auto-decision), and add an adaptive open-floor beat to Phase 1.

**Observations:**
- Stale-session and override gates lack a no-elicitation fallback — SKILL.md:22 (enhancement)
- Phase 1 lacks an open-floor "what have you already seen" beat — SKILL.md:18 (enhancement)

### 4. Minor coverage and exit-path polish (low — 3 observations)

A cluster of low-value completeness gaps, each cheap to add and none blocking correct operation. **Fix:** Add a one-clause bow-out when probing is the wrong tool, an optional "keep probes armed to confirm your fix?" offer before cleanup, and a short Go probe example.

**Observations:**
- No named exit when probing is the wrong tool (static/compile question) — SKILL.md:18 (enhancement)
- No re-run-after-fix option before teardown — SKILL.md:44 (enhancement)
- Go named in leader table and epoch-ms list but lacks a full probe example — SKILL.md:62 (enhancement)

## Strengths

- **Every constraint is justified by the failure it prevents.** The "each rule exists because something breaks without it" framing stops a future LLM from optimizing away load-bearing constraints. Preserve this rationale-by-consequence style.
- **Server-side determinism for the dangerous step.** `verify_cleanup` scans the workspace and returns exact file+line, with the explicit "trust this list, not your memory" — textbook intelligence placement; the byte-for-byte-removal guarantee depends on it.
- **The hypothesis-to-verdict arc.** Phase 1 demands a falsifiable hypothesis so Phase 5 can land ("overturned is the better story") — judgment-enabling framing, and a clean pipeline where every phase consumes a prior phase's output.
- **Zero customization surface is the disciplined answer.** No `customize.toml` is correct twice over: the resolver is absent on Cursor/Codex, and every liftable value is a failure-prevention invariant. Variance is absorbed at runtime by the interactive loop.
- **Self-protecting token handling.** The marker-token indirection keeps the on-disk file from tripping the server's own `verify_cleanup` scan when installed inside a workspace, documented inline. Do not expose it as configurable.

## Detailed Analysis

### Architecture

A coherent, production-ready single-file host-agnostic skill. Prose is dense, judgment-enabling, and nearly waste-free (0 waste patterns detected). Workflow type (`simple-workflow`) matches structure: one linear six-phase loop inline in 125 lines, no carved references, no orphan routes. Frontmatter carries only `name` + `description` — exactly the portability contract — with a conservative "Do not trigger on your own" clause appropriate for an invoked-only skill. Description maps one-to-one to behavior. The only near-redundancy (tool-prefix caveat stated twice, SKILL.md:12) is cheap multi-host insurance — borderline keep, no action needed.

### Determinism & Distribution

Intelligence placement is correct and, in the load-bearing spot, exemplary. The one genuinely deterministic, dangerous operation (locating probe markers) is pushed to the server; everything kept for the LLM is judgment work (framing the hypothesis, choosing the minimal discriminating probe set, reading payload deltas, narrating the verdict). Fail-fast ordering is correct (stale-session and marker-residual gates run before expensive work). No determinism leak, and no distribution work to redistribute — the loop is a single human-gated interactive thread, so subagent fan-out and batching are structurally inapplicable; the one prescribed batch ("plan ALL probes, place in one pass; one reproduction per run") is the correct efficiency instruction. **Token savings: effectively zero recoverable** — a removal script is forbidden by the host-agnostic constraint and already de-risked by the server re-scan loop.

### Customization Surface

**Posture: correctly opted out (no customize.toml).** Zero surface is the disciplined answer, not an oversight, for two independently-sufficient reasons: the resolver is absent on two of three target hosts, and every liftable value is a failure-prevention invariant whose swappability would undermine leave-no-trace. No abuse possible (nothing declared). Fork pressure is low and any fork would be a legitimately different skill. The near-universal `persistent_facts` default is correctly declined — its value is conditional on being customizable at all, and the skill deliberately pushes per-use variance into the conversation, not into config. No changes recommended.

### User Experience

Nothing is broken; all findings are opportunity. First-timers get an immediate companion-not-operator stance and a modeled aha payoff but no preview of what gets written into their files. Experts are served well by minimal-discriminating-set guidance and "don't second-guess the invocation." Confused users hit a solid falsifiable-goal guard rail but no named bow-out. The multi-language edge case is the best-served in the file. The empty-run and abnormal-exit cases are the real gaps. **Headless: fundamentally interactive** — the core value is the human reproducing the bug; a headless mode would be impossible, not merely absent. Do not add a headless path; this is a deliberate, recorded decision.

## False Positives & Notes

These were flagged by scanners but are confirmed correct against this skill's deliberate contract — do not "fix" them:

- **`.decision-log.md` at skill root (path-standards, HIGH).** Confirmed false positive. The Decision-Log Workspace pattern (folder-artifact case) mandates the log as a peer of SKILL.md, not under `references/`. The scanner has no rule for the DLW pattern and flags any non-SKILL.md root file.
- **Missing `## Overview` and `## On Activation` (workflow-integrity, HIGH x2).** Overview content is present as an unheaded lede (lines 6–12); On Activation is a config-resolution convention with nothing to resolve for an invoked-only, host-agnostic, config-free skill.
- **No scripts / subagents / customize.toml.** Deliberately host-agnostic (Claude Code, Cursor, Codex); these are unavailable across all hosts, so their absence is a correctness invariant.
- **Marker `⟨token⟩` indirection (SKILL.md:64).** Load-bearing, not obfuscation — a literal token on disk would trip the server's `verify_cleanup` scan when installed inside a workspace and jam `end_session`. Must not be flagged or exposed as configurable.

## Recommendations

1. Add a standing rule that any end of investigation routes through cleanup before stopping (resolves 2; low effort).
2. Add empty-run guidance to Analyze — re-arm rather than reason from absence (resolves 1; low effort).
3. Finish graceful degradation — name the inline-question fallback for stale-session/override gates and open Phase 1 with a "what have you already seen" dump (resolves 2; low effort).
4. Add minor coverage polish — wrong-tool bow-out, confirm-the-fix re-run, Go probe example (resolves 3; low effort).
