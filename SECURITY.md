# Security Policy

## Reporting a vulnerability

We take the security of agent-probe seriously.

**Please do not report security vulnerabilities through public GitHub
issues.**

Instead, use **GitHub's private vulnerability reporting**: on the repository
page, go to **Security → Report a vulnerability** and include:

- A description of the vulnerability
- Steps to reproduce or a proof-of-concept
- Affected version(s)
- Potential impact

You will receive an acknowledgement within 48 hours and a more detailed
response within 72 hours indicating next steps. Please allow a reasonable
disclosure window before publishing details.

## Supported versions

| Version | Supported          |
| ------- | ------------------ |
| 0.1.x   | :white_check_mark: |

## Security model

agent-probe is a **local development tool**. Its security posture is built
on staying local:

- **No network egress, ever.** The server makes no outbound connections.
  This is enforced by lint rules and CI greps, not just convention.
- **Localhost-only ingestion.** The probe event listener binds to
  `127.0.0.1` at the socket level — remote connections are refused by the
  kernel, not by middleware.
- **Ephemeral evidence.** Captured probe events live in a per-session local
  SQLite file and are destroyed when the session ends. Nothing is retained,
  uploaded, or indexed.
- **No accounts, no tokens, no telemetry.**
- **Releases are published via OIDC trusted publishing** with provenance —
  there is no long-lived npm token to leak.

## Known trust boundaries (read before deploying in sensitive environments)

These are documented limitations of the v1 design, not bugs:

1. **The ingestion endpoint is unauthenticated on localhost.** Any local
   process can POST events to the session while it is active. Events only
   exist for the session's lifetime and are validated/capped, but on a shared
   multi-user machine, treat captured evidence as visible to local users with
   the same access level.
2. **`workspace_root` is agent-supplied and trusted.** The cleanup scan
   verifies everything *within* the workspace; it does not verify that the
   path *is* your project. Review the echoed path when a session starts.
3. **Probes are code your agent writes into your working tree.** They are
   plain, greppable, marker-wrapped one-liners — review them like any other
   agent edit, and don't commit them (the verified-cleanup gate helps, but
   git discipline is yours).
4. **Probe payloads can capture anything in scope** — including secrets, if
   the agent puts them there. Steer your agent away from probing credential
   values; payloads are stored (briefly) on disk in the session file.

## Best practices

1. Run sessions only against workspaces you trust.
2. End sessions when done — destruction is the feature.
3. Keep Node and the package up to date (`@k71n/agent-probe@latest`).
4. On shared machines, prefer per-user accounts; the state directory is under
   your user profile.
