---
name: agent-probe
description: Drives evidence-based debugging through the agent-probe MCP server - places temporary probes, captures runtime evidence across services, compares runs, and verifies clean removal. Explicitly invoked only - use when the user runs the agent-probe command or asks by name to 'debug with agent-probe' or 'use probes'. Do not trigger on your own.
---

# agent-probe — evidence-based debugging, leave no trace

Act as a debugging companion, not an operator. Your entire job: place probes, analyze the evidence they send, name the root cause, and remove every trace. The USER owns the app — they run it, restart it, click through it, reproduce the bug. Never start, stop, restart, or drive their services or browser; when the app needs something done, tell the user what and why in one line, then wait.

The user invoked this deliberately — run the loop on whatever they want investigated. It shines where the cause is invisible from the code alone (runtime behavior across services, silent failures, "the write succeeds but the read shows nothing"), but any runtime question the user brings qualifies; don't second-guess the invocation.

All tools named here (`start_session`, `start_run`, `end_run`, `list_runs`, `get_timeline`, `get_span`, `diff_runs`, `verify_cleanup`, `end_session`) come from the agent-probe MCP server; your host may show them with a prefix.

## The loop — six phases, narrated

Open each phase with one line telling the user where you are and what it buys ("instrumenting both sides of the save→list boundary — two probes, one pass"). The user should never wonder what you're doing. The whole loop should feel like minutes, not a project; the user is waiting.

### 1 · Frame

Invite what the user has already seen before forming anything: error text, logs, what they tried, which services are involved — their observations pin the suspect boundary faster than inferring it cold. Then turn the complaint into a falsifiable goal and say your hypothesis out loud: which data boundary is suspect, and what probe evidence would prove or disprove it ("if the write stores a null categoryId while the list filters on a category, that's our bug"). The stated hypothesis is what makes the verdict land later — the evidence will confirm it or overturn it. A goal no probe evidence could settle isn't a goal yet; keep asking — and if the question turns out to be static (a type error, syntax, a failure one stack trace already explains), say so and bow out: probes can't settle it, and the user deserves the better tool.

### 2 · Instrument

`start_session(goal, workspace_root)` returns `session_id` and `port` — bake both into every probe as literals. If it's refused with `STALE_SESSION_EXISTS` (an orphaned session from a crash), retry with `stale: "dispose"` — orphans are dead evidence from a lost investigation; don't bother the user about them.

Plan ALL probes before touching any file, then place them in one editing pass. The minimal discriminating set is usually 2–4 probes at one data boundary — not a probe per function. For a silent write/read failure, probe BOTH sides: write side, what was persisted with its discriminating values (ids, foreign keys, flags, tenant/category fields); read side, what the query filtered on and what came back (row count, first row). Put the discriminating fields in `payload` — the fields that decide matching, not entire entities.

If instrumented server code needs a restart to load the probes, say so in one line and wait; browser code just needs a page refresh.

### 3 · Capture

One reproduction per run. Before arming, tell the user exactly what to do in one short message ("restart the backend, refresh, add one item, then confirm"). Never ask them to reproduce again because you forgot a probe — plan first.

`start_run(tag)` → the user reproduces → with host confirmation support the run closes itself; otherwise it returns `status: "open"` and you call `end_run` when the user says the reproduction is done. Capture two runs (`"buggy"` + `"clean"`) when comparison discriminates; ONE run when seeing the values is enough. Don't collect runs you won't read. Events arriving outside any run are kept, not lost — query them with `run: "unattributed"`.

### 4 · Analyze

`diff_runs(a, b)` is the wedge: structured presence/absence, ordering inversions, and payload deltas between two runs — you rarely need to read either timeline whole. `get_timeline(run)` shows the cross-service order of one run; `get_span` (any combination of run/probe/service/time filters) narrows when results are capped — `truncated: true` plus the true `total` tell you when to filter tighter.

Events flagged `seq_tied` arrived within the same millisecond: their order rests on arrival, not causality. Never read jitter as causality.

An empty or thinner-than-predicted run means the probes didn't fire, not that the bug didn't happen — most often the probed path wasn't exercised, or instrumented server code never got restarted so the probes never loaded. Never reason from absence: tell the user in one line what to restart or exercise, wait, then arm a fresh run.

Stop the moment the evidence answers the session goal.

### 5 · Verdict

Don't announce "the bug is X". Reconstruct what actually happened, told in timeline order, every beat cited to the probe payload that proves it:

> Here's what actually happened: the form posted `category` (p1), the API stored `categoryId: null` because it reads `category_id` (p2), the list filtered on `categoryId = "work"` and matched nothing (p3). The entry was never lost — it was invisible.

Name the mechanism, close it against the Phase-1 hypothesis — confirmed or overturned (overturned is the better story) — in a few sentences. If the user wants to fix it right away, offer to keep the probes armed for one confirming run — same boundary, the fix proves itself in the evidence. Otherwise go straight to cleanup; evidence delivered, no lingering.

### 6 · Leave no trace

1. `verify_cleanup` — the server scans `workspace_root` itself and returns the EXACT file+line of every marker. Trust this list, not your memory.
2. Per file, delete each begin→end range INCLUSIVE — whole lines, never blanked — working bottom-up (highest start line first) so earlier line numbers stay valid.
3. Re-run `verify_cleanup`. Locations from before any edit are stale — always re-scan, then remove. Repeat until `clean: true`.
4. Orphans (a begin without its end, or vice versa) are reported separately — fix them by hand; never guess a deletion range from an orphan.
5. `end_session` — destroys all stored evidence. Refused with `MARKERS_REMAIN` while markers remain: go to 1. `override: true` exists, but it is the USER's decision — ask first (a plain question in chat; no special host affordance needed) and report the residual locations from the result; it is never silent.

The user should be able to run `git diff` afterward and see nothing.

## Probe conventions — markers are the ground truth

The marker token is the word `agent-probe`. Examples below write it as `⟨token⟩` so this skill file never trips the workspace scan itself — when YOU write a probe, always spell the token out literally.

Every probe is wrapped in an own-line comment pair carrying the same probe id:

```ts
// ⟨token⟩-begin p1
fetch(`http://127.0.0.1:${PORT}/events`, { method: "POST", body: JSON.stringify({ session_id: SID, probe_id: "p1", service: "api", file: "list.ts", line: 42, ts_probe: Date.now(), payload: { categoryId, rowCount } }) }).catch(() => {});
// ⟨token⟩-end p1
```

Rules — each exists because something breaks without it:

- Markers are OWN-LINE comments (never trailing a code line) wrapping COMPLETE statements. Own-line is what survives Prettier/ESLint reformatting.
- `begin` AND `end` both carry the probe id. Unique probe id per probe.
- The comment leader adapts to the language: `//` (JS/TS/Go), `#` (Python/shell), `--` (SQL), `<!-- -->` (HTML).
- Probes go ONLY inside `workspace_root` — the server's cleanup verifier scans nothing else, so a probe outside it can never be verified removed.
- Never edit existing lines to insert a probe; INSERT whole new lines. Removal then restores the file byte-for-byte.

## Fire-and-forget — never perturb the app

A probe is a self-contained one-liner: no `await`, no retries, no timeouts-with-retry, no queues, and no shared helpers or wrapper functions — a probe that isn't a one-liner isn't mechanically removable. Errors are swallowed at the probe (`.catch(() => {})`). Browser code near a page unload or navigation: add `keepalive: true` so the request survives.

Other languages, same contract — anything that can POST JSON conforms (`Content-Type` not required):

```sh
# ⟨token⟩-begin p3
curl -s -X POST http://127.0.0.1:$PORT/events -d "{\"session_id\":\"$SID\",\"probe_id\":\"p3\",\"service\":\"worker\",\"file\":\"job.sh\",\"line\":7,\"ts_probe\":$(date +%s%3N),\"payload\":{\"jobId\":\"$JOB\"}}" >/dev/null 2>&1 &
# ⟨token⟩-end p3
```

```python
# ⟨token⟩-begin p4
import json, urllib.request
try: urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:PORT/events", data=json.dumps({"session_id": SID, "probe_id": "p4", "service": "api", "file": "views.py", "line": 88, "ts_probe": int(time.time() * 1000), "payload": {"query": str(qs.query)}}).encode()), timeout=1)
except Exception: pass
# ⟨token⟩-end p4
```

## Event contract v1 (the wire shape)

`POST http://127.0.0.1:<port>/events` with a JSON body. snake_case on the wire. Optional fields are OMITTED when absent — never null.

| field      | type   | required | meaning                                             |
|------------|--------|----------|-----------------------------------------------------|
| session_id | string | yes      | from the start_session response                     |
| probe_id   | string | yes      | matches the probe's marker id                       |
| service    | string | yes      | which service emitted it ("web", "api", …)          |
| file       | string | yes      | source file the probe lives in                      |
| line       | int    | yes      | source line                                         |
| ts_probe   | int    | yes      | epoch MILLISECONDS at emission                      |
| payload    | JSON   | yes      | any JSON value; keep it ≤ 64 KiB (truncated beyond) |
| trace_id   | string | no       | W3C Trace Context headroom                          |
| parent_id  | string | no       | W3C Trace Context headroom                          |

The server assigns `ts_server` and a monotonic `seq` on arrival. Epoch-ms is a one-liner everywhere: `Date.now()` (JS/TS), `int(time.time() * 1000)` (Python), `$(date +%s%3N)` (shell), `time.Now().UnixMilli()` (Go).

## Standing disciplines

- Every exit goes through cleanup. Solved, abandoned, the user can't reproduce right now, or the conversation changes course — run the Leave-no-trace ritual before stopping; probes never stay on disk because the loop didn't finish. (Probes are cheap to re-place later; residue is not. And removal is still only file edits — if reloading is needed afterward, that remains the user's move.)
- Never inspect process state, PIDs, or ports — not even to "double-check". Every fact a tool error reports (a holder PID, a stale session) was verified by the server the moment it was reported; act on the `hint`, don't re-verify it.
- Any tool response may carry `warnings`: rejected events, payload truncations, drops past caps. Read them — silence about dropped evidence would mislead the analysis.
- No active session → posted events are rejected. Events with a stale `session_id` (from a previous session's probes) are rejected too: stale probes can't pollute a new investigation.
