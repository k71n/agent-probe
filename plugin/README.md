# agent-probe plugin

The agent-probe debugging workflow as a portable package: one **Agent Skill** (the full evidence-based debugging flow, invoked explicitly as a command — it never auto-triggers) plus the **MCP server** that provides the 9 tools. The skill is plain SKILL.md — host-agnostic by design — and the server runs from npm via `npx`, so the same two pieces install into any agentic coding host.

```
plugin/
├── .claude-plugin/plugin.json    Claude Code plugin manifest
├── .mcp.json                     MCP server config (npx -y @k71n/agent-probe@latest)
└── skills/
    └── agent-probe/
        └── SKILL.md              the debugging workflow
```

Requires **Node >= 22.13** (the server uses the built-in `node:sqlite` and tells you on stderr if yours is older).

---

## Claude Code

One install gets both pieces — the repo is a plugin marketplace:

```sh
claude plugin marketplace add k71n/agent-probe
claude plugin install agent-probe@agent-probe
```

Skill and MCP server are wired automatically. Invoke with `/agent-probe`.

## Cursor

**1. Install the skill** (the [skills CLI](https://github.com/vercel-labs/skills) finds `agent-probe` in this repo and installs it into Cursor's skills directory):

```sh
npx skills add k71n/agent-probe -a cursor
```

**2. Install the MCP server** — click:

[![Add agent-probe to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](cursor://anysphere.cursor-deeplink/mcp/install?name=agent-probe&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBrNzFuL2FnZW50LXByb2JlQGxhdGVzdCJdfQ==)

<details>
<summary>or add it manually to <code>.cursor/mcp.json</code></summary>

```json
{
  "mcpServers": {
    "agent-probe": {
      "command": "npx",
      "args": ["-y", "@k71n/agent-probe@latest"]
    }
  }
}
```

</details>

## Codex

**1. Install the skill:**

```sh
npx skills add k71n/agent-probe -a codex
```

**2. Install the MCP server:**

```sh
codex mcp add agent-probe -- npx -y @k71n/agent-probe@latest
```

(Writes the `[mcp_servers.agent-probe]` entry into `~/.codex/config.toml` for you.)

## Any other host

The [skills CLI](https://github.com/vercel-labs/skills) supports 70+ agents and auto-detects the ones you have:

```sh
npx skills add k71n/agent-probe
```

Then point your host's MCP config at the server: `npx -y @k71n/agent-probe@latest` over stdio.

Useful flags: `-g` installs to your user directory instead of the project, `-y` skips prompts, `--list` shows what's in the repo before installing.

---

Hosts without skill support can still use the bare MCP server, but the agent won't know the probe conventions — the skill is where the workflow lives.
