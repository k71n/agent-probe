# Architecture Quality Scan — agent-probe

Scanner: L1 architecture (structure + prose craft + cohesion). Bar: `references/skill-quality-principles.md`.

## Assessment

This is a tightly-built, single-file host-agnostic Agent Skill that knows exactly what it is and refuses to be anything else. As a *BMad facilitation skill* it would fail several structural checks (no `## Overview`, no `## On Activation`, no `{communication_language}`, no Conventions block); as a *portable plugin-shipped probe driver* — which is what it actually is, per the supplied context and the decision log — those "violations" are deliberate, justified, and load-bearing. The prose is dense, judgment-enabling, and almost entirely free of waste: nearly every line earns its keep against the Core Test ("would an LLM do this without being told?"). The two prepass "high" findings are false positives against this skill's actual contract. Net verdict: coherent and production-ready; only minor polish opportunities remain.

## Findings

### Pre-pass findings — dispositioned as NOT defects

**[prepass HIGH → dismissed] Missing `## Overview` section** (`SKILL.md:1`)
The prepass flags the absence of a literal `## Overview` heading. The skill instead opens with an unheaded lede (lines 6–12) that does everything an Overview must: establishes role ("debugging companion, not an operator"), mission (place probes, analyze, name root cause, leave no trace), theory-of-mind (the USER owns the app and reproduces), and the MCP tool inventory the bare model cannot know. The principles file requires Overview content to be "present and meaningful" — it is; only the heading literal is absent. For a host-agnostic skill that deliberately carries minimal ceremony, adding the heading is optional. **Not a defect.** (Low-value optional: a `## Overview` heading over lines 6–12 would satisfy mechanical scanners at zero cost, but is not required.)

**[prepass HIGH → dismissed] Missing `## On Activation` section** (`SKILL.md:1`)
`## On Activation` is a BMad-facilitation convention for config resolution / language greeting. This skill is explicitly invoked-only, ships no `customize.toml`, and is host-agnostic with "plain 'ask the user' language" by design (decision log, "Multi-host constraint"). There is no config to resolve and no greeting protocol to run; an activation block would be empty ceremony. **Not a defect** — correctly omitted.

### Structural

**[INFO] No Conventions block — correct here.** The principles file mandates the Conventions block only "when SKILL.md references multiple internal files." This skill references zero internal files (no `references/`, no `assets/`, no `scripts/`). Stamping the block would introduce `{skill-root}`/`{project-root}` placeholders that have no referent. Correctly absent.

**[INFO] No `{communication_language}` / `{document_output_language}` — correct here.** These are BMad config placeholders resolved by the activation/customize machinery this skill deliberately omits for portability (Cursor/Codex don't resolve them). The skill produces no persisted document (the Verdict is spoken, then cleanup runs), so `{document_output_language}` has nothing to bind. Hardcoding placeholders the host can't resolve would be worse than their absence. Correct for a host-agnostic skill.

**[INFO] `.decision-log.md` at skill root — correct, per the Decision-Log Workspace pattern.** The folder-artifact case of the DLW pattern places the log as a peer of the primary file. Explicitly carried as load-bearing context for this scan and documented as a known scan-path false positive in the decision log (Session 2026-06-06, "Lint gate"). Not a structure violation.

**[PASS] Workflow type matches structure.** Classified `simple-workflow`; one linear six-phase loop living inline in a 125-line SKILL.md (hard ceiling ~130). No carved `references/`, so no numbered-prefix risk, no orphan refs, no dangling routes, no standalone-file concerns. Inline-first guidance satisfied. No `## On Exit` section. No template artifacts.

**[PASS] Frontmatter.** Only `name` + `description` — exactly the portability contract the supplied context describes. Description follows the format (summary + quoted trigger phrases `'debug with agent-probe'`, `'use probes'`) and adds the conservative "Do not trigger on your own" clause appropriate for an explicitly-invoked skill. No extra fields.

### Prose craft

**[LOW] Tool-prefix caveat stated twice.** `SKILL.md:12` ("your host may show them with a prefix") and the framing already implied by host-agnostic naming. This is the only near-redundancy in the file and it is cheap insurance for a multi-host audience — borderline keep. No action needed; noted only for completeness.

**[PASS] No re-teaching of LLM-native skills.** No scoring formulas, no calibration tables, no output-formatting templates, no per-platform adapter files. The Verdict phase shows *one* worked example (lines 47–49) to anchor the desired causal-narrative shape — that is design-rationale-by-example, not a format template.

**[PASS] No defensive padding / direct imperatives.** Prose is imperative throughout ("Plan ALL probes before touching any file", "Stop the moment the evidence answers the goal"). The prepass waste-pattern count is 0, matching manual read. No "make sure" / "remember to" / "this workflow is designed to."

**[PASS] Size matches purpose.** 125 lines / ~2600 tokens for a skill that must carry the entire MCP wire contract, probe-authoring conventions for four languages, and the cleanup ritual inline (the model cannot know any of it). The one table (event contract, 11 lines) is reference material that genuinely belongs inline because it is the wire schema the probes must satisfy. Nothing here is liftable without breaking the portability promise.

**[PASS] `⟨token⟩` spelling — load-bearing, NOT obfuscation.** Per supplied context and decision log: a literal marker token in on-disk examples would trip the server's `verify_cleanup` workspace scan when the skill is installed inside a workspace, jamming `end_session`. `SKILL.md:64` explains the substitution and instructs the model to spell it literally when writing real probes. Correctly handled and correctly documented. Explicitly must-not-flag.

### Cohesion

**[PASS] Description matches behavior.** "places temporary probes, captures runtime evidence across services, compares runs, verifies clean removal" maps one-to-one to phases 2/3/4/6 (`diff_runs` = compares, `verify_cleanup` = clean removal).

**[PASS] Workflow flows logically; no dead-ends.** Frame → Instrument → Capture → Analyze → Verdict → Leave-no-trace is a clean data pipeline: the Phase-1 hypothesis is the explicit consumer of Phase-5 evidence ("close it against the Phase-1 hypothesis — confirmed or overturned"), probe payloads placed in Phase 2 are the cited evidence in Phase 5, and `session_id`/`port` from Phase 2 feed every later tool call. No phase produces output no later phase consumes.

**[PASS] Promises-vs-behavior.** The lede's core promises are upheld by the instructions, not silently violated:
- *"never start, stop, restart, or drive their services"* (line 8) → enforced concretely at line 28 ("say so in one line and wait"), line 32 ("tell the user exactly what to do"), and the Standing Discipline "Never inspect process state, PIDs, or ports" (line 122). No instruction anywhere tells the agent to run the app. Promise kept.
- *"leave no trace"* / "git diff afterward and see nothing" (lines 6, 60) → enforced by the byte-for-byte insertion rule (line 80, "Never edit existing lines... INSERT whole new lines") and the inclusive bottom-up deletion + re-scan loop (lines 54–58). Promise kept.
- *"feel like minutes, not a project"* (line 16) → reinforced by "Don't collect runs you won't read" (line 34) and "Stop the moment the evidence answers the goal" (line 42). Promise kept.

**[PASS] No implicit-read trap.** This is a single-agent interactive loop with no subagent delegation, so the implicit-read failure mode (parent reads then delegates) does not apply. "Trust this list, not your memory" (line 54) actively steers the agent toward the server's scan over re-reading — the opposite of the trap.

**[PASS] Complexity matches task.** Six narrated phases for a cross-service runtime investigation with a mandatory cleanup contract is proportionate, not inflated. Each phase carries distinct, non-overlapping judgment (framing a falsifiable hypothesis; minimal discriminating probe set; one-reproduction discipline; diff-as-wedge analysis; causal-narrative verdict; verified teardown).

## Strengths (preserve)

1. **Every constraint is justified by consequence.** "Rules — each exists because something breaks without it" (line 74) and the per-rule rationales (own-line comments survive Prettier; one-liner probes are mechanically removable; probes only inside `workspace_root` or cleanup can't verify them). This is exactly the "design rationale for non-obvious choices" the principles file wants — it stops a future LLM from "optimizing away" load-bearing constraints.
2. **The hypothesis→verdict arc.** Phase 1 demands a falsifiable hypothesis specifically so Phase 5 can land ("overturned is the better story"). This is genuine judgment-enabling framing, not procedure.
3. **Minimal-discriminating-set discipline** (line 26) — "2–4 probes at one data boundary, not a probe per function" — encodes hard-won probe strategy the bare model would not default to.
4. **Self-protecting token handling** — the `⟨token⟩` mechanism plus its rationale is a subtle correctness property handled cleanly inline.
5. **Decision log is exemplary** — it pre-dispositions every deviation a scanner would flag (no customize.toml, log-at-root, token spelling, invocation model), which is precisely what a folder-artifact DLW log is for.

## Optional, zero-to-low value

- Add a literal `## Overview` heading above lines 6–12 purely to satisfy mechanical pre-pass scanners. Content is already complete; this is cosmetic and not recommended unless scanner-clean output is a hard requirement.

No critical, high, or medium defects. The two prepass HIGH items are false positives against this skill's actual (host-agnostic, invoked-only, config-free) contract.
