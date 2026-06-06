# 3-Minute Demo Script — agent-probe

A timed storyboard for the launch recording. Record the
golden demo end-to-end; this script IS the timing budget. Spoken-word cues
stay comparative — the recording never claims "first" or "only".

**Setup before recording:** fresh clone, `npm ci && npm run build`, demo app
NOT yet running, agent (Claude Code) configured with the one MCP entry,
terminal + browser + editor visible. Rehearse once; the reproduction clicks
are the only unscripted seconds.

---

## 0:00 — The hook: a bug with no errors anywhere

- Screen: the golden demo form (`node examples/golden-demo/api/server.mjs`,
  browser at `localhost:4280`).
- Action: type "buy milk", category "work", Save. The list stays empty. Save
  again — still empty.
- Say: *"The form saves. The server says 200. No errors in the console, no
  errors in the backend. And the list never updates. This is the classic
  multi-service silent failure — and grepping won't find it."*

## 0:20 — One config entry

- Screen: the MCP config (`claude mcp add agent-probe -- npx -y @k71n/agent-probe@latest`).
- Say: *"Install is one MCP config entry. No SDK in your app, no dashboard,
  no account. Everything runs and stays on your machine."*

## 0:40 — "Find out why"

- Screen: the agent chat. Type the sentence: **"The form saves but the
  list never updates — find out why."**
- Action: the agent-probe skill activates, the agent starts a session,
  states its hypothesis, and edits `api/server.mjs`.
- Screen: show the diff — own-line marker pairs wrapping single fire-and-forget
  lines on the write path and the read path.
- Say: *"The agent places probes — comment-marked one-liners, inserted as
  whole lines. Your code gains zero dependencies. The markers are how every
  probe is found and removed later."*

## 1:20 — Two reproductions

- Action: agent starts run "buggy" — reproduce (save an entry, see it missing);
  confirm. Agent starts run "clean" — view the unfiltered list; confirm.
- Screen: the elicitation prompts surfacing in the host.
- Say: *"You reproduce, the tool listens. One failing run, one working run —
  the contrast is the evidence."*

## 1:50 — The timeline names it

- Screen: the agent's analysis — timeline/diff output showing the write probe's
  payload `categoryId: null` against the read probe's `category: "work",
  count: 0`.
- Say: *"There it is. The backend persisted `categoryId: null` — the frontend
  sends `category`, the backend reads `categoryId`. A silent field-name
  mismatch. The write succeeds, the filter never matches, nothing errors."*

## 2:20 — Leave no trace, verified

- Action: agent removes probes, runs `verify_cleanup` → `clean: true`, then
  `end_session` → destroyed.
- Screen: `git diff` — empty. The session's evidence file — gone.
- Say: *"And now the part that makes this safe to use: removal isn't taken on
  faith. The server scans the workspace itself and refuses to close while any
  marker remains. Cleanup is verified, evidence is destroyed, git diff is
  empty."*

## 2:50 — Close: the differentiation line

- Screen: the README header.
- Say: *"Production AI debuggers watch your deployed services. This is the
  local-dev, leave-no-trace counterpart: evidence-based debugging for the
  bugs you're staring at right now — with nothing installed, nothing
  retained, and nothing sent anywhere. agent-probe. One config entry
  away."*

## 3:00 — End card

- `npx @k71n/agent-probe` / repo URL / MIT.

---

**Post-production:** replace `<!-- DEMO_RECORDING_URL -->` in `README.md`
with the published recording URL (keep the line's visible text until then).
