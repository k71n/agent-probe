# Enhancement Analysis — agent-probe (L4 scanner)

Advisory only. Nothing below is broken. Everything is opportunity. Scope held to enhancement lane — no structure/efficiency/customization findings.

## Skill understanding

A host-agnostic Agent Skill that drives the agent-probe MCP server through an evidence-based, leave-no-trace debugging loop: frame a falsifiable hypothesis, place temporary probes at a data boundary, have the USER reproduce the bug, analyze captured runtime events across services, deliver a timeline-cited verdict, and remove every probe so `git diff` is clean. Primary user: a developer chasing a runtime bug that is invisible from static code (cross-service silent failures). Key assumptions: the user owns and drives the app (agent never starts/stops services or browser), the loop is fast (minutes, user is waiting), and the skill is explicitly invoked only — never auto-triggered, by the author's deliberate decision.

## User journeys

**First-timer ("debug with agent-probe", first time).** The opening paragraph sets the companion-not-operator stance immediately, and the six-phase narration with one-line-per-phase framing means they always know where they are. Bright spot: the Verdict example ("the entry was never lost — it was invisible") models the aha-moment payoff so the agent will reproduce it. Friction: a first-timer who has never seen a probe has no sense of *what the agent will write into their files* until it appears. The companion stance promises "leave no trace," but trust is earned by showing, not promising — see Finding E1.

**Expert who knows what they want.** Hands the agent a precise hypothesis ("the categoryId is null on read") and a file boundary. The skill serves them well — "don't second-guess the invocation" and "run the loop on whatever they want" keep it from re-interrogating. Bright spot: minimal-discriminating-set guidance (2–4 probes, not a probe per function) matches how an expert already thinks. Mild friction: an expert wanting to re-run after a code fix to confirm the bug is gone has no named "I fixed it, re-probe the same boundary" path — see Finding E5.

**Confused user (invoked by accident / vague intent).** Phase 1 ("a goal no probe evidence could settle isn't a goal yet; keep asking") is the right guard rail and will convert a vague complaint into a falsifiable goal or surface that probing is the wrong tool. Bright spot: this is genuine intent-before-ingestion. Gap: the skill never names the exit — what the agent should say when the question is *not* a runtime/cross-service question (e.g. "why won't this compile") and probes can't help. It will keep asking instead of bowing out. See Finding E2.

**Edge-case user — multi-language codebase.** Strong coverage. The comment-leader table (`//`, `#`, `--`, `<!-- -->`), per-language probe examples (TS/shell/Python), and per-language epoch-ms one-liners mean a Python-API + TS-web + shell-worker stack is handled without the agent improvising. Bright spot: this is the best-served edge case in the file. Minor gap: Go is named in the leader table and the epoch-ms line but has no full probe example — the only language named without one. Low-opportunity (the LLM can adapt the TS example), noted in E6.

**Edge-case user — run with zero events.** Real and unaddressed. The user reproduces, but no probe fires (probe on a code path the repro never hit, server never restarted to load probes, wrong build running). `diff_runs` / `get_timeline` return empty. The skill tells the agent to "stop the moment the evidence answers the goal" but never the inverse: what an empty run *means* and the cheap next move. See Finding E3 (highest-value finding).

**Hostile environment — host lacks elicitation/confirmation.** Partially handled and the most load-bearing graceful-degradation case. Phase 3 already branches: "with host confirmation support the run closes itself; otherwise it returns `status: 'open'` and you call `end_run` when the user says done." That is real degradation for run-closing. But `STALE_SESSION_EXISTS` (Phase 2) and `override: true` on `end_session` (Phase 6) are both written as *ask-the-user* gates — on a host with no elicitation channel, "ask the user" may have no structured affordance. The skill should say these fall back to a plain inline question, never an unattended auto-decision (disposing a stale session or force-ending with residual markers without consent is destructive). See Finding E4.

**Orphaned session after a crash.** Covered well: `STALE_SESSION_EXISTS` → ask `dispose`/`keep`. Bright spot: the skill correctly treats this as the user's call, not an auto-cleanup. The only enhancement is the elicitation-fallback wording above (E4).

**User declines the reproduction.** Unaddressed. Phase 3 assumes the user reproduces on cue. If they say "I can't reproduce it right now" or "it only happens in prod," the agent is mid-loop with probes already on disk and no guidance. The dangerous outcome: probes left in files because the loop never reached Phase 6. See Finding E1/E7 — a decline must route straight to cleanup, never leave traces.

**The automator (headless / another agent).** Correctly out of scope. The loop's value IS the interactive reproduction — the USER drives the app. Confirmed non-finding per the brief and the decision log ("Headless: not supported"). No phantom headless path should be added. (See Headless assessment.)

## Headless assessment

**Level: Fundamentally interactive.** The core value is the human-in-the-loop reproduction: the user runs, restarts, and clicks through their own app while the agent places and reads probes. No parameter can replace "the user reproduces the bug," and the agent is explicitly forbidden from driving services or the browser. This is not a HITL-only build that *could* take a flag — it is structurally interactive, and a headless mode would be impossible, not merely absent. Flag and move on; do not add a headless path or a JSON return contract. The decision log already records this as a deliberate user decision.

One adjacent note (not a headless request): the *one* place a pre-supplied input helps is Phase 1, when the invoking user already states a precise hypothesis and boundary. The skill already honors this ("don't second-guess the invocation"). No change needed.

## Facilitative patterns check

- **Intent-before-ingestion** — PRESENT and central. Phase 1 forces a falsifiable goal before any file is touched.
- **Open-floor opening** — PARTIAL. Phase 1 turns the complaint into a hypothesis but does not start with an explicit "tell me everything you've already seen — errors, logs, what you tried, which services" dump. For debugging this is high-value: prior observations (an error message, a log line, "it only fails on the second save") sharpen the probe placement before the agent guesses a boundary. See Finding E8.
- **Capture-don't-interrupt** — N/A. Short linear loop, no side-channel insights to park.
- **Graceful degradation** — PARTIAL. Run-closing degrades (host-confirmation branch in Phase 3). Stale-session and override gates do not name their no-elicitation fallback. See E4.
- **Soft-gate elicitation** — N/A to the loop; the natural transition is "evidence answers the goal → verdict → cleanup," which the skill handles.
- **Three-mode architecture** — N/A by design (no Yolo/Headless; interactive only).
- **Dual-output / Parallel review lenses / Decision-Log Workspace** — N/A (no persisted artifact; the skill's own build correctly uses DLW, but the runtime skill produces none).

Most valuable to add: the **empty-run** guidance (E3) and the **decline/abort → guaranteed cleanup** path (E7), then the open-floor opening (E8).

## Findings

**E3 — high-opportunity — Phase 4 (Analyze) / Phase 3 (Capture).** The skill has no answer for a run that captured zero (or far fewer) events than expected. This is one of the most common real outcomes: the repro didn't hit the probed path, the server wasn't restarted so probes never loaded, or a stale build is running. The agent will currently either stare at an empty `diff_runs` or, worse, hallucinate a verdict. Suggestion: one line in Analyze — "If a run is empty or thinner than the hypothesis predicts, the probes didn't fire, not the bug didn't happen: check the probed path was exercised and (server code) that the restart loaded the probes, then re-arm — don't reason from absence." This pairs naturally with the existing `run: "unattributed"` note (events may have fired *outside* the run window).

**E1/E7 — high-opportunity — loop-level / Phase 6.** There is no guaranteed-cleanup guarantee when the loop ends abnormally: user declines the reproduction, abandons mid-flow, says "stop, I'll deal with it later," or the verdict is reached but the user wanders off. Probes are already on disk by Phase 2. The leave-no-trace promise is the skill's identity, yet it is only wired into the happy-path Phase 6. Suggestion: a short standing rule — "If the investigation ends for any reason — solved, abandoned, declined, or the user changes course — run cleanup (Phase 6) before you stop. Never leave a session's probes on disk because the loop didn't finish normally." Note there are no exit hooks in BMad skills, so this MUST be an explicit instruction the agent follows, not a hook.

**E4 — medium-opportunity — Phase 2 and Phase 6 (elicitation fallback).** `STALE_SESSION_EXISTS` resolution and `end_session` `override: true` are both written as user-gated decisions — correct — but the host may lack a structured elicitation channel (one of the explicitly-flagged edge cases). Suggestion: state that when the host has no elicitation affordance, these become a plain inline question in the conversation and the agent waits for a reply — they are never auto-resolved, because disposing a stale session or force-ending over residual markers is destructive. This extends the graceful-degradation the skill already shows for run-closing in Phase 3 to the two other gates.

**E8 — medium-opportunity — Phase 1 (Frame).** Add an open-floor beat before hypothesis-framing: invite the user to dump everything they already have — the error/stack, suspicious log lines, what they already tried, which services are involved, when it does/doesn't happen. In debugging, the user usually arrives with observations that pin the boundary far faster than the agent inferring it cold; the dump replaces a round of guessing. Cheap token-wise, materially sharpens probe placement. Keep it adaptive: a precise expert hypothesis needs no dump and shouldn't be slowed by one.

**E2 — low-opportunity — Phase 1 (Frame).** The skill says "keep asking" until the goal is falsifiable but never names the clean bow-out when probing is the wrong tool (a compile error, a static logic question, a single-process bug a debugger handles better). Suggestion: one clause — "If no probe evidence could settle the question (it's static, not a runtime/cross-boundary behavior), say so plainly and suggest the better tool rather than forcing a probe." Prevents the confused-invocation user from being interrogated into a loop that can't help them.

**E5 — low-opportunity — Verdict→cleanup / re-run.** After the verdict, an expert often wants to fix the code and confirm the bug is gone with the *same* boundary instrumented. The skill goes "straight to cleanup, no lingering" — correct as a default, but it could offer the re-run as a one-line option before tearing down ("want me to keep these probes armed so you can confirm the fix on a clean run, or remove them now?"). The "buggy"+"clean" two-run framing already exists; this just extends it across a fix. Low because the user can simply re-invoke.

**E6 — low-opportunity — probe examples.** Go is the only language named in both the comment-leader table and the epoch-ms list but lacking a full probe example (TS, shell, Python all have one). Adding a 3-line Go example would close the only language gap. Low because the LLM adapts the TS example to Go trivially.

## Top insights

1. **The leave-no-trace promise is only wired to the happy path.** Cleanup lives entirely in Phase 6, reached only when the loop completes normally — but probes hit disk in Phase 2. A declined reproduction, an abandoned session, or a "stop for now" leaves probes behind, directly violating the skill's identity. A single standing rule that *any* end-of-investigation routes through cleanup is the highest-leverage addition (E7), because there are no exit hooks to catch it automatically.

2. **The skill reasons forward from evidence but never backward from absence.** It is excellent at "the events say X" but silent on "there are no events" — the most common real first run (probes didn't load, path not exercised). Naming the empty-run reflex (E3) prevents the two worst failure modes: staring blankly, or inventing a verdict from nothing.

3. **Graceful degradation is half-built and should be finished, not invented.** Phase 3 already degrades run-closing when host confirmation is absent — proof the author thought about elicitation-poor hosts. Extending that same instinct to the stale-session and override gates (E4), and opening Phase 1 with a "tell me what you've already seen" dump (E8), are completions of patterns the skill already gestures at, not new machinery.
