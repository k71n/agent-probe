# Contributing to agent-probe

Thank you for your interest in contributing! This document explains how to get
set up, what the project's hard rules are, and how to get a change merged.

## Code of Conduct

By participating in this project you are expected to uphold our
[Code of Conduct](CODE_OF_CONDUCT.md).

## Getting started

Requirements: **Node >= 22.13** (the server uses the built-in `node:sqlite`).

```sh
git clone <this repo>
cd agent-probe
npm ci
npm test          # full suite (vitest)
npm run typecheck # tsc --noEmit, strict
npm run lint      # eslint
npm run build     # tsc + prose-asset injection into dist/
```

Run the server locally against an MCP host with `npm run dev` (stdio), or try
the full loop with the golden demo:

```sh
node examples/golden-demo/api/server.mjs
# open http://localhost:4280 and see README.md → Quick start
```

## Project invariants (please read before coding)

These are deliberate design decisions, enforced by tests and CI greps — PRs
that violate them will be asked to change, however good the intention:

1. **stdout is sacred.** stdout belongs to MCP stdio framing. All diagnostics
   go to stderr (`console.error` / the logger). CI greps for violations.
2. **No network egress, ever.** The only networking is the localhost-bound
   ingestion listener. Net-client imports (axios, undici, node-fetch, …) are
   banned by lint.
3. **Runtime dependencies are frozen** at `@modelcontextprotocol/sdk` + `zod`.
   New runtime deps need a very strong case; "it saved 20 lines" is not one.
4. **The tool surface is frozen at 9 tools.** New capabilities should compose
   from the existing surface or extend response fields — not add tools.
5. **Probes never perturb the app.** Anything touching the ingestion path
   must keep 202-before-validate, no backpressure, and no application-visible
   errors. The behavior-equivalence test is the gate.
6. **Leave no trace.** Cleanup is verified server-side; `end_session` refuses
   while markers remain. Don't weaken the gate.
7. **One source of truth for prose.** Probe conventions and the debugging
   workflow live in the plugin's Agent Skill
   (`plugin/skills/agent-probe/SKILL.md`) — the server itself carries no
   guidance content. The skill must never trip the cleanup marker scanner
   (its examples spell the token indirectly) — tests and CI pin this.
8. **Names are single-sourced** in `src/constants.ts`. Never hardcode the
   package name or marker token in code; the plugin ships verbatim literals,
   and CI greps chain them back to the constants.

## Testing

- Vitest; tests live next to the code they cover (`foo.ts` → `foo.test.ts`),
  cross-cutting flows in `src/integration/`.
- New behavior needs tests. Bug fixes need a test that fails before the fix.
- The suite must stay green: `npm test && npm run typecheck && npm run lint && npm run build`.
- Tests that spawn processes must kill them in `afterEach` — pass or fail.

## Branching & pull requests

1. Fork, then branch from `main`:
   - features: `feature/short-description`
   - bug fixes: `fix/short-description`
   - docs: `docs/short-description`
2. Keep PRs focused — one logical change per PR.
3. Write clear commit messages (imperative mood: "add X", "fix Y").
4. Update `CHANGELOG.md` under an `Unreleased` heading for user-visible
   changes.
5. Open the PR against `main`. CI (typecheck, tests on Node 24 + latest,
   lint, enforcement greps, packaging gates) must pass.

## Reporting bugs / proposing features

- Use GitHub issues. For bugs, include: Node version, host (Claude Code,
  Cursor, …), what you did, what you expected, what happened, and any stderr
  output.
- For security issues, **do not open a public issue** — see
  [SECURITY.md](SECURITY.md).

## License

By contributing, you agree that your contributions will be licensed under the
[MIT License](LICENSE).
