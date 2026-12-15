# Run timeline and office floor

Project 1 of 5 in turning Session Atlas into an agent workspace. Design, 2026-12-14.

## Why

Atlas shows what AI coding sessions produced and what they cost, but a session
that started subagents reads as one long transcript. You can't see who did what,
in parallel or in sequence, what each agent cost, or what is happening right now.

The bigger goal (agreed in conversation) is a Granular-style workspace built on
Atlas: point it at a folder, it builds a project brain, plans, and a lead agent
hires worker agents that you watch and approve, with the ledger showing what the
work was worth. Claude only, no other agent vendors. The order:

1. **Run timeline and office floor** (this document)
2. Project brain (`atlas brain` writes BRAIN.md)
3. Lead and workers: Atlas starts a lead that hires workers, with worktrees, a budget cap and approvals
4. Roadmap board: the lead's plan as cards that move as workers finish
5. Ledger feedback: team vs solo, and a routing table the lead uses to pick models

Project 1 comes first because every later project draws from the same event
list: the orchestrator writes to it, the board and the ledger read from it, and
the floor shows it. It is also useful on its own, today, on sessions you already
ran.

A prototype exists: a canvas of mockups
(https://claude.ai/artifact/3xkd8SSi1TwCafwcFoQWcY, boards 4 and 5). Board 5
replays a real session. Use it for the look only; this document is the complete
statement of behaviour. The throwaway script that exported board 5's data is
superseded by `timeline.js` and not part of the repo (it also got the background
handback and the usage-dedupe rule wrong).

## Goals

- One **event timeline** per session: the lead and each subagent, every tool
  call, cost per API response, when each subagent started, reported back and
  finished.
- An **office floor** view of any session that has subagents: isometric rooms,
  an agent at a desk per subagent, bubbles with each agent's latest tool call,
  dots along the lines when the lead hires a worker or gets a report back,
  running spend and tool-call counts, a roster of who spent what, and a log.
- **Replay** for finished sessions: play, pause, seek, speed 4×/8×/16×/32×.
- **Live** for sessions still being written: the floor follows the run as it
  happens, including subagents writing their own files.
- The floor works on every session Atlas already scans; nothing has to be
  re-run or re-recorded.

## Non-goals

- Starting, steering or stopping agents from the floor. That is project 3. The
  floor only watches.
- Approval cards on the floor. Approvals belong to runs Atlas starts (project 3);
  sessions run in a terminal have no approval record in their transcript.
- The roadmap board, the project brain, team-vs-solo comparison. Later projects.
- Agents other than Claude Code.
- 3D rendering libraries (Three.js and similar), and any bundler or CDN script.

## Anti-goals

- **Inventing activity.** Every desk, bubble, dot and number on the floor must
  come from the transcript. No "thinking" animations that imply work the
  transcript doesn't show, beyond a neutral idle state between tool calls.
- **Costs that disagree with the rest of Atlas.** A session's floor total must
  equal its cost on the session page and in the token-yield view.
- **Leaking anything.** Atlas stays local-only: the new endpoint sits behind the
  same token, host and origin checks as every other `serve` route.
- **Slowing down the overview.** The timeline is built on demand for one
  session, never during the scan of all sessions.

## Constraints

- Node 22.14+, CommonJS, no new runtime dependencies. Tests with `node --test`
  and the synthetic fixtures in `test/fixtures.js` (never real session data).
- The client is one plain-JS file (`src/client.js`) with hash routes, styled with
  Tailwind built at `npm run build` into `dist/atlas.css`. The static build
  (`session-atlas.html`) has no server, so it cannot fetch timelines.
- Transcript layout: `<project>/<session>.jsonl`, subagents in
  `<project>/<session>/subagents/agent-<id>.jsonl` with `agent-<id>.meta.json`
  (`agentType`, `description`, `toolUseId` of the spawning call).
- Claude Code writes one API response as several records that repeat its usage.
  `scan.js` counts each response once, keeping the largest output count. The
  timeline must use the same rule (the prototype export did not, and slightly
  undercounts).

## Approaches

**A. Server-side timeline module, CSS isometric floor in the client. (Picked.)**
A new `src/timeline.js` builds the event list from the transcript files; `serve`
exposes it; the live stream also watches the subagents folder; the client adds a
floor view drawn with CSS 3D transforms, as in the prototype. Live mode refetches
the whole timeline on each change. Picked because project 3 needs the same event
list on the server, and it adds no dependencies.

**B. Build the timeline in the browser** from the session data the page already
loads. No server change, but the parsing would exist twice and project 3 would
redo it on the server. Rejected.

**C. Three.js floor.** A true 3D office, but needs a bundler or CDN script in a
tool that is self-contained and local-only. Deferred until the CSS floor feels
too flat.

The builder picked A; the person handed over this choice.

## Design

### Timeline module: `src/timeline.js`

`timeline(file)` reads a session transcript and its subagents and returns:

```
{
  session, startedAt, endedAt, duration,        // seconds from the first event
  active,                                        // written to in the last 2 minutes
  agents: [
    { id: "lead", role: "Lead", type: "lead", model, usd, tools },
    { id, role /* meta.description, or the teammate's name */, type, model,
      parent /* "lead" or a subagent id; null for teammates */, team /* teamName or null */,
      color /* meta.color or null */, spans: [{ start, end }], usd, tools, finished }
  ],
  events: [ { t, agent, kind, text?, usd? } ]    // sorted by t
}
```

Event kinds: `spawn` (an agent started a subagent; on the spawning agent,
naming the subagent), `start` (the subagent begins a stretch of work), `tool`
(one tool call, with `text` a one-line summary), `cost` (one API response, `usd`
priced with `pricing.js`), `handback` (the subagent's result reached the agent
that started it), `end` (the subagent stops a stretch of work).

How real subagents behave, and how the timeline reads them (from a check of
413 subagent meta files on the author's machine):

- **Background subagents are the common case** (`requestShape: "background"`,
  about 86%). The `tool_result` of their spawning call arrives at once ("Async
  agent launched successfully") and is **not** the handback. The handback is the
  `<task-notification>` naming the spawning call's `tool-use-id`, at the moment
  it is delivered to the parent as a user message (not the earlier
  `queue-operation` enqueue record). For foreground subagents the handback is
  the spawning call's `tool_result`, as before.
- **A subagent can work more than once.** A notification fires each time it
  stops, and it can be resumed later (SendMessage). So each agent has a list of
  work spans, `spans: [{ start, end }]`, each closed by a handback, instead of a
  single start and end. Between spans the desk shows the agent as waiting, not
  done. `finished` comes from the meta file's `finished` field when present,
  else from the last span having a handback.
- **Teammates** (`taskKind: "in_process_teammate"`, no `toolUseId`) are agents
  in a named team, not spawned by a tool call. They are included: they get desks,
  grouped into one room per team (`teamName`), typed by `spawnedAgentType`, with
  the meta's `model` and `color` when given (the colour wins over the palette).
  They have no `spawn` or `handback` events, so their room's line has no
  travelling dots; their activity still shows in bubbles, cards and the log.
- **Nested subagents** (`spawnDepth` 2, with `parentAgentId`) are spawned by a
  subagent, not the lead. Each agent gets a `parent` field (`"lead"` or the
  parent subagent's id), and spawn and handback records are searched for in
  every transcript file, not only the lead's. On the floor a nested agent sits in
  its type's room like any other; its spawn and handback dots run between its
  parent's room and its own (through the hub).
`tool` events carry the tool name and a short summary. Reuse `toolSummary` from
`transcript.js` and `subagentsOf` for finding subagents; reuse scan's
usage-dedupe rule (move it to a shared helper rather than copying it).

The time window is the whole session. Long idle gaps are handled by the player
(below), not by dropping events. A session with no subagents still gets a
timeline (only the lead), but the floor is offered only when there is at least
one subagent.

`text` values are summaries of what the agent did and may contain paths and
commands. They are served only to the local page, as transcripts already are.

### Server

- `GET /api/session/:id/timeline` returns `timeline(s.file)`; 404 for unknown
  sessions. Same auth as the other `/api/` routes.
- `GET /api/session/:id/live` additionally watches the session's `subagents/`
  folder (if it exists, and starts watching it when it appears), so a subagent
  writing its own file fires "changed". The existing 400 ms debounce covers both.

### Client: the floor view

- Route `#floor/<session>`. Entry points: a "Watch on the floor" link on the
  session page when the session has subagents, and the "Subagents · 7d" tile and
  sessions list sort already in place lead there naturally.
- The stage is the prototype's isometric plane drawn with CSS transforms:
  - **Rooms:** the lead's office, then one room per subagent type
    (`general-purpose`, `Explore`, `Plan`, `claude-code-guide`, …) and one per
    team of teammates, sized to the number of desks in it, placed around a
    central hub. Room colours cycle through the Atlas palette.
  - **Desks:** one per subagent, in its type's room, labelled with a short form
    of its description. A subagent not yet started at the current time shows an
    empty desk; a finished one shows done.
  - **Bubbles:** the agent's latest `tool` event if it is recent (in run time),
    else an idle state.
  - **Lines and dots:** a dot travels lead → room on `spawn`, room → lead on
    `handback`.
  - **Room cards:** agents working/done, tool calls, spend so far.
- Side panel: running spend, tool calls, agents working; the roster of who spent
  what (bar per agent, model, state); a log of the latest events, newest first.
  Clicking an agent opens its transcript in the existing session view
  (`#session/<id>/<agent>`).
- **Replay mode** (session not active): play, pause, seek bar with ticks at each
  spawn and end, speeds 4×/8×/16×/32×. Idle gaps longer than 60 seconds of run
  time are compressed to 3 seconds of playback and marked on the seek bar, so a
  session where a subagent started an hour later doesn't play an hour of nothing.
  At the end, a summary line states facts only (duration, agents, spend, the
  share of spend on Opus/Fable-tier models), reusing the existing "route
  cheaper" rule where it applies.
- **Live mode** (session active): the clock follows real time, the page
  refetches the timeline on each "changed" event, and the player controls are
  replaced by a "Live" marker and a "Replay from start" button.
- Phone width: the stage scales down and the side panel stacks below it.
- Respect `prefers-reduced-motion`: no bobbing or travelling dots, state changes
  still shown.

### Tests

- `test/timeline.test.js` with new fixtures in `test/fixtures.js` that cover how
  real subagents behave: a foreground subagent; a background subagent whose
  handback is a delivered `task-notification` (with the earlier enqueue record
  present and ignored), resumed once for a second span; a nested subagent
  spawned by another subagent; a team of two teammates; repeated-usage records.
  Check event order, spans and handback times, `parent` and `team`, per-agent and
  total cost equal to what `scan.js` reports for the same session, and a session
  without subagents. Base the record shapes on real transcripts, but write the
  fixtures by hand; no real session data in the repo.
- Server: the timeline route returns 404 for an unknown session and requires the
  token.

## Left to the builder

- Exact room geometry, sizes and placement rules, and how many desks fit before
  a room grows.
- The short label derived from each subagent's description.
- What counts as "recent" for a bubble, and the idle-state wording.
- Whether the floor code lives in `client.js` or a new client file included by
  `render.js`, as long as the static build still works without it.
- Refactoring needed to share the usage-dedupe rule between `scan.js` and
  `timeline.js` (note: changing `scan.js` invalidates the parse cache, which is
  expected).
