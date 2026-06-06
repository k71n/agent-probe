# Customization Surface Analysis — agent-probe

**Scanner:** L3 customization-surface economist
**Date:** 2026-06-06
**Target:** `/home/catalinm/Work/debugger/plugin/skills/agent-probe`
**Verdict:** About right. The deliberate no-`customize.toml` choice holds up against the economist's bar. One low-opportunity note, no abuse, no high/medium findings.

---

## Customization posture

**Opted out — no `customize.toml`.** No `assets/`, no `references/`, no `{workflow.X}` references anywhere in SKILL.md. The skill is a single self-contained file (124 lines) carrying the full workflow inline as named phase sections. The surface is intentionally zero.

Two ground truths make this the right shape, both confirmed in `.decision-log.md`:

1. **Host-agnostic distribution.** `customize.toml` resolution (`{project-root}/_bmad/custom/{skill-name}.toml`, base→team→user merge) is a BMad-in-Claude-Code resolver mechanism. This skill installs into Cursor and Codex where no resolver exists (decision log: "SKILL.md is host-agnostic — bare tool names only … Claude-specific bits confined to the plugin manifest"). A declared scalar that silently no-ops in two of three target hosts is worse than no scalar — it advertises a knob that two-thirds of users can't turn.

2. **Every discipline is a failure-prevention invariant, not a preference.** The scanner's opportunity heuristics (lift templates, expose output paths, add hooks) assume the lifted value is *variance the user legitimately owns*. Here the candidate values are *invariants that exist because something breaks when they move*. Making them swappable would advertise that they're safe to swap. That is the inverse of the skill's contract ("leave no trace", "never perturb the app").

The "fixed because every discipline prevents a specific failure" framing is therefore not a rationalization — it is the correct reading of this surface.

---

## Opportunity findings

The scanner's standard lift checklist, run against this skill, mostly returns "no candidate" — and where a candidate technically exists, the deliberate-fixed bar defeats it. Walking each so the absence is on the record:

### O1 — `persistent_facts` default glob — LOW-opportunity (do not adopt)
The principles file calls the BMad default `["file:{project-root}/**/project-context.md"]` "high-value, low-risk; almost every customizable workflow ships it." That recommendation is conditional on *being customizable in the first place*. Adopting it here would force opting into a `customize.toml` whose resolver is absent on Cursor/Codex, contradicting ground truth #1 — to ship a single array that, by the skill's own design, must not steer the loop. `persistent_facts` injects standing project context into a workflow's reasoning; this skill deliberately "runs the loop on whatever they want investigated" and tells the agent "don't second-guess the invocation." A persisted-facts surface is conceptual drift against that. **Recommendation: do not adopt.** This is the rare skill where the near-universal default is correctly declined.

### O2 — hardcoded host/port literals (`127.0.0.1`, `${PORT}`) — NOT a lift candidate
The probe examples hardcode `http://127.0.0.1:${PORT}/events`. The port is *runtime-resolved* — `start_session` returns it and the skill instructs baking it in as a literal per session (Phase 2). This is session state, not configuration; there is no static value to lift. The loopback host is a wire-contract constant, not a preference. Correctly not exposed.

### O3 — marker token (`agent-probe`) — NOT a lift candidate (and would be actively harmful)
The marker token is the single most "configurable-looking" value in the file, and exposing it would be the worst possible move. The token is the contract between the probe comments and the server-side `verify_cleanup` scanner (`cleanup-verify.ts`); the decision log records that the token literal must stay byte-synchronized with `src/constants.ts` (a CI drift-grep is a tracked follow-up). A user-overridable token would desynchronize the skill from the server that scans for it — `verify_cleanup` would report clean while real markers remained, defeating "leave no trace." This belongs in the fixed core, exactly where it is.

### O4 — output destination / `on_complete` hook — NO artifact produced
The workflow produces no persisted artifact (it edits the user's code transiently and removes every trace; the only durable output is the spoken Verdict). There is nothing to route via `*_output_path` and no completion artifact to hook. `on_complete` is inapplicable.

### O5 — template paths — NONE exist
No `assets/`, no loaded templates. The probe code blocks in SKILL.md are illustrative examples the LLM adapts per language, not loaded template files. No `*_template` candidate.

---

## Abuse findings

**None.** Running the trim checklist:

- Boolean toggles: none.
- Identity / communication-style / principles leaking into a `[workflow]` block: N/A (no toml). The companion-role framing ("Act as a debugging companion, not an operator") lives in SKILL.md prose where it belongs, not in an override surface.
- `on_<event>` hook sprawl (4+): none.
- Arrays-of-tables without `code`/`id`, mixed keying, opaque scalar names: N/A.
- Scalar declared in toml but hardcoded in SKILL.md (the silent-no-op trap): impossible here — nothing is declared, so nothing can be shadowed.
- Scalars without explanatory comments: N/A.

A zero-surface skill cannot commit surface-abuse. The only abuse-adjacent risk for an opted-out skill is *under*-exposure forcing forks — addressed below.

---

## The fork-pressure test (the real question for an opted-out skill)

The economist's sharper question: does the absence of a surface force users to fork? A skill that ships too thin pushes every customizing user into a private copy.

**Fork pressure here is low and the forks would be legitimate.** The values a team might want to change are precisely the ones that must not change for the skill to honor its contract (token, fire-and-forget shape, cleanup ritual, own-line markers). A team that wants a *different* contract — e.g. probes that retry, or markers that don't survive formatters — genuinely wants a *different skill*, and forking is the honest outcome (principles file, on boolean toggles: "pick a default; users fork if they want the other shape"). The legitimate per-use variance (what to investigate, which boundary, how many probes) is already handled at *runtime* by the interactive loop, not at *config* time. That is the correct division: this skill pushes variance into the conversation, not into a toml.

---

## Overall assessment

**About right — correctly opted out.** This is one of the small class of BMad skills where zero customization surface is the disciplined answer, not an oversight. Two independent reasons each suffice: the resolver is absent on two of three target hosts, and every liftable value is a failure-prevention invariant whose swappability would undermine the skill's "leave no trace / never perturb the app" contract. The legitimate variance is absorbed at runtime by the interactive loop. The author weighed this explicitly (decision log: "Fixed — no customize.toml. The disciplines exist because something breaks without each one; swappability would invite breaking them") and the reasoning survives scrutiny.

No changes recommended.

## Top insights

1. **The near-universal `persistent_facts` default is correctly declined here** — its value is conditional on being customizable at all, and this skill's host-agnostic distribution plus its "investigate whatever the user brings" stance both argue against a standing-context surface. Worth noting precisely because it's the one default the scanner expects to see everywhere.
2. **The marker token is the strongest argument against exposure, not for it** — it's the most config-looking value in the file, yet user-overriding it would desync the skill from the server's `verify_cleanup` scanner and silently break the leave-no-trace guarantee. Configurability would be a footgun, not a feature.
3. **Variance is pushed to runtime, not to config** — the per-use freedom (what to probe, where, how many) lives in the interactive loop, leaving nothing for a toml to own. A zero-surface skill backed by a rich conversational loop is the right shape for an interactive, contract-bound workflow.
