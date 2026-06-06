## What

A short description of the change and why it's needed. Link the issue if one
exists (`Fixes #123`).

## How

Anything a reviewer should know about the approach.

## Checklist

- [ ] `npm test` is green (new behavior has tests; bug fixes have a test that fails without the fix)
- [ ] `npm run typecheck`, `npm run lint`, `npm run build` are clean
- [ ] No new runtime dependencies (deps are frozen at sdk + zod)
- [ ] stdout stays clean (diagnostics on stderr only); no outbound network calls
- [ ] User-visible changes noted in `CHANGELOG.md` under `Unreleased`
- [ ] Docs updated if behavior or commands changed (README / plugin skill)
