# Run Timeline and Office Floor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a per-session event timeline on the server and an isometric "office floor" view in the Atlas client that replays finished sessions and follows live ones.

**Architecture:** `src/timeline.js` turns a session transcript and its subagents into agents (with work spans) and time-ordered events, served at `/api/session/:id/timeline`. A pure, Node-testable `src/floor-model.js` computes room layout, the state of the floor at any time, and gap-compressed playback. `src/floor.js` draws it with CSS 3D transforms in a new `#floor/<session>` view; live mode refetches on the existing `/live` stream, which now also watches the subagents folder.

**Tech Stack:** Node 22.14+, CommonJS, `node:test`, plain browser JS, Tailwind 3 (built into `dist/atlas.css`). No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-14-office-floor-design.md`

## Global Constraints

- Node 22.14+, CommonJS, no new runtime or dev dependencies.
- Tests run with `npm test` (`node --test "test/*.test.js"`); fixtures are synthetic, written by hand in `test/fixtures.js`. No real session data in the repo.
- Local-only: the new endpoint uses the same host check, token and origin rules as every other `/api/` route in `src/server.js`.
- A session's timeline total cost must equal `costOf(parseSession(file).byModel).usd` for the same session.
- Usage dedupe rule (from `scan.js`): count each API response once per `message.id` (fallback `requestId`, then `uuid`), keeping the record with the largest `output_tokens`.
- Timeline is built on demand for one session; nothing is added to the all-sessions scan.
- The static build (`session-atlas.html`, no server) must still work; the floor there shows the same "run `serve`" note the transcript view uses.
- Every desk, bubble, dot and number comes from the transcript. Idle state wording must not imply work.
- Honour `prefers-reduced-motion`: no bobbing or travelling dots.
- Subagent ids are the file name without `agent-` and `.jsonl` (as `subagentsOf` in `src/transcript.js` already does), so `#session/<sid>/<agentId>` links keep working.

## Review Focus

1. **A subagent whose `.meta.json` is missing or unparseable** — still gets a desk, type `"subagent"`, role from its first prompt line or `"Subagent"`; no crash. Test in Task 2.
2. **A spawn whose subagent file never appeared** (the spawn failed) — the lead still shows a `spawn` event, no desk is created, no crash. Test in Task 2.
3. **A transcript being written right now** with a half-written last line — the line is skipped, everything before it is used. Test in Task 2.
4. **A session with only teammates** — the floor is offered and shows a team room; no `spawn`/`handback` events, so no dots. Test in Task 4.
5. **The subagents folder appears after the live stream opened** — a later write in it still fires "changed". Test in Task 3.

---

### Task 0: Branch and spec

- [ ] **Step 1:** `git checkout -b feat/office-floor`
- [ ] **Step 2:** Commit the spec and this plan:

```bash
git add docs/superpowers/specs/2026-12-14-office-floor-design.md docs/superpowers/plans/2026-12-14-office-floor.md
git commit -m "docs: office floor design and plan"
```

---

### Task 1: Shared usage helper

**Files:**
- Create: `src/usage.js`
- Modify: `src/scan.js:166-195` (the dedupe in `absorbTools` and `usageByModel`)
- Test: `test/usage.test.js`

**Interfaces:**
- Produces: `addUsage(map: Map, record) -> void` — if `record.type === "assistant"` and it has `message.usage`, store `{ u, model }` under the response id, keeping the larger `output_tokens`. `usageByModel(map) -> { [model]: { input, cacheWrite5m, cacheWrite1h, cacheRead, output } }` — exactly today's logic in `scan.js` (skips models starting with `<`). `responseTokens(u) -> { input, cacheWrite5m, cacheWrite1h, cacheRead, output }` — one response's split, used by both.

- [ ] **Step 1: Write the failing tests**

```js
test("a response written as several records is counted once, with its largest output", () => {
  const m = new Map();
  addUsage(m, rec("msg_1", 50));
  addUsage(m, rec("msg_1", 200));
  addUsage(m, rec("msg_1", 120));
  assert.equal(usageByModel(m)["claude-opus-5-5"].output, 200);
});
test("cache writes split into 5 minute and 1 hour, falling back to the total", () => {
  assert.deepEqual(responseTokens({ input_tokens: 1, cache_creation_input_tokens: 300, cache_creation: { ephemeral_1h_input_tokens: 100 }, cache_read_input_tokens: 5, output_tokens: 7 }),
    { input: 1, cacheWrite5m: 200, cacheWrite1h: 100, cacheRead: 5, output: 7 });
});
```
(`rec(id, out)` builds `{ type: "assistant", message: { id, model: "claude-opus-5-5", usage: { input_tokens: 1, output_tokens: out } } }`.)

- [ ] **Step 2:** `node --test test/usage.test.js` → FAIL (`Cannot find module '../src/usage'`).
- [ ] **Step 3:** Implement `src/usage.js` by moving the code out of `scan.js`; make `scan.js` call `addUsage(acc.usage, record)` and `usageByModel(acc.usage)`.
- [ ] **Step 4:** `npm test` → all pass (scan tests unchanged).
- [ ] **Step 5:** Commit `refactor: share the usage dedupe rule`.

---

### Task 2: Timeline — agents, tools and costs

**Files:**
- Create: `src/timeline.js`
- Modify: `src/transcript.js` (`subagentsOf` returns meta fields; export it)
- Modify: `test/fixtures.js` (add `makeTeamProjects()`)
- Test: `test/timeline.test.js`

**Interfaces:**
- Consumes: `addUsage`, `responseTokens`, `usageByModel` (Task 1); `costOf` from `src/pricing.js`; `readJsonl`, `toolSummary` (export it) from `src/transcript.js`.
- Produces: `subagentsOf(file) -> [{ id, file, toolUseId, type, description, parentAgentId, teamName, taskKind, spawnedAgentType, name, model, color, finished, requestShape }]` (missing fields `null`; `type` defaults to `"subagent"`).
- Produces: `timeline(file) -> { session, startedAt, endedAt, duration, active, topTierShare, agents, events }` with
  - `agents[i] = { id, role, type, model, parent, team, color, spans: [{ start, end }], usd, tools, finished }`; lead is `{ id: "lead", role: "Lead", type: "lead", parent: null, team: null, color: null, spans: [{ start: 0, end: duration }], ... }`.
  - `events[i] = { t, agent, kind, text?, usd?, target? }`, `t` in seconds (one decimal) from `startedAt`, sorted by `t` then file order. Kinds this task emits: `spawn` (on the spawning agent, `target` = child id, `text` = description), `tool` (`text` = `"<Name>: " + toolSummary(...)` truncated to 120 chars), `cost` (`usd` for that one response, at the timestamp of the first record carrying that response id).
  - `topTierShare` = `costOf(all agents' byModel).topTierShare`.
- Fixture `makeTeamProjects() -> root` writes under `<root>/-work-team/`. Timestamps are `T0 + seconds` from a fixed `T0 = "2026-12-01T10:00:00.000Z"`. Sessions:
  - `s-team.jsonl` (lead, model `claude-opus-5-5`): opens with a user prompt "Research and map" at 0s; at 0s spawns foreground `Agent` `t-fg` ("Map the repo", `subagent_type: "Explore"`); at 1s spawns background `Agent` `t-bg` ("Research demand"); `tool_result` for `t-fg` at 40s ("found 3 dirs"); `tool_result` for `t-bg` at 1s with text `"Async agent launched successfully."`; a `queue-operation` enqueue at 60s mentioning `t-bg`; a user message at 61s whose string content is `<task-notification>\n<task-id>bg1</task-id>\n<tool-use-id>t-bg</tool-use-id>\n<status>completed</status>\n</task-notification>`; at 100s a `SendMessage` tool call to `bg1`; a second notification for `t-bg` at 150s. One assistant response is written as three records with the same `message.id` and growing `output_tokens` (USAGE with 50, 200, 120).
  - `s-team/subagents/agent-fg1.jsonl` (+ meta `{agentType:"Explore", description:"Map the repo", toolUseId:"t-fg", requestShape:"foreground"}`, model `claude-haiku-5-5`): records 2s–38s, two tool calls.
  - `agent-bg1.jsonl` (+ meta `{agentType:"general-purpose", description:"Research demand", toolUseId:"t-bg", requestShape:"background", finished:true}`, model `claude-sonnet-5-5`): records 3s–58s, spawns `Agent` `t-nested` at 10s; then records 101s–148s.
  - `agent-nest1.jsonl` (+ meta `{agentType:"Explore", description:"Check docs", toolUseId:"t-nested", parentAgentId:"bg1", spawnDepth:2, requestShape:"background", finished:true}`): records 11s–20s. `agent-bg1.jsonl` has its notification for `t-nested` at 21s.
  - `agent-nometa.jsonl` with no meta file (Review Focus 1): records 30s–35s, first prompt "Tidy the readme".
  - The lead also spawns `t-ghost` at 5s with no subagent file (Review Focus 2).
  - `agent-fg1.jsonl` ends with a half-written line `{"type":"assistant","mess` (Review Focus 3).
  - `s-teammates.jsonl` + `s-teammates/subagents/agent-tm1.jsonl`, `agent-tm2.jsonl` with metas `{agentType:"slack-admin", name:"slack-admin", taskKind:"in_process_teammate", teamName:"crew", spawnedAgentType:"general-purpose", model:"opus[1m]", color:"yellow"}` (tm2: name `"docs-writer"`, color `"blue"`), each with a few records and one tool call.

- [ ] **Step 1: Write the failing tests**

```js
const root = makeTeamProjects();
const tl = timeline(path.join(root, "-work-team", "s-team.jsonl"));
const agent = id => tl.agents.find(a => a.id === id);

test("lead and every subagent file become agents, with parents", () => {
  assert.deepEqual(tl.agents.map(a => a.id).sort(), ["bg1", "fg1", "lead", "nest1", "nometa"]);
  assert.equal(agent("nest1").parent, "bg1");
  assert.equal(agent("fg1").parent, "lead");
  assert.equal(agent("fg1").type, "Explore");
});
test("a subagent with no meta file still gets an agent", () => {
  assert.equal(agent("nometa").type, "subagent");
  assert.equal(agent("nometa").role, "Tidy the readme");
});
test("a spawn with no subagent file is an event but not an agent", () => {
  assert.ok(tl.events.some(e => e.kind === "spawn" && e.agent === "lead" && e.t === 5));
  assert.equal(tl.agents.length, 5);
});
test("spawns are on the spawning agent, including nested ones", () => {
  const s = tl.events.find(e => e.kind === "spawn" && e.target === "nest1");
  assert.equal(s.agent, "bg1");
  assert.equal(s.t, 10);
});
test("a half-written last line is skipped", () => {
  assert.equal(agent("fg1").tools, 2);
});
test("costs: one event per response, total equals the scan", () => {
  const leadCosts = tl.events.filter(e => e.kind === "cost" && e.agent === "lead");
  assert.equal(new Set(leadCosts.map(e => e.t)).size, leadCosts.length);
  const total = tl.agents.reduce((n, a) => n + a.usd, 0);
  const scanned = costOf(parseSession(path.join(root, "-work-team", "s-team.jsonl")).byModel).usd;
  assert.ok(Math.abs(total - scanned) < 1e-9);
});
test("teammates are agents in their team, typed by spawnedAgentType", () => {
  const t2 = timeline(path.join(root, "-work-team", "s-teammates.jsonl"));
  const tm1 = t2.agents.find(a => a.id === "tm1");
  assert.deepEqual([tm1.role, tm1.type, tm1.team, tm1.color, tm1.parent], ["slack-admin", "general-purpose", "crew", "yellow", null]);
  assert.ok(!t2.events.some(e => e.kind === "spawn" || e.kind === "handback"));
});
```

- [ ] **Step 2:** `node --test test/timeline.test.js` → FAIL (`Cannot find module '../src/timeline'`).
- [ ] **Step 3:** Extend `subagentsOf` (catch a bad or missing meta as `{}`) and export it with `toolSummary`. Implement `timeline(file)` in `src/timeline.js`: read the lead and each subagent file once; find spawns by scanning every file for `Agent`/`Task` tool_use blocks and mapping `toolUseId → child` from `subagentsOf`; price each deduped response with `costOf({ [model]: responseTokens(u) })`. Spans in this task: one span per agent from its first to its last record (Task 3 splits them). `role`: `meta.name` for teammates, else `meta.description`, else the first user prompt's first line, else `"Subagent"`. `active`: any of the session's files modified in the last 120000 ms. Make sure `scan.js` parses `s-team.jsonl` (`parseSession` needs at least one prompt; the fixture's lead starts with a user prompt).
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit `feat: session timeline with agents, tools and costs`.

---

### Task 3: Timeline — handbacks and spans; server route and live watch

**Files:**
- Modify: `src/timeline.js`
- Modify: `src/server.js` (route at the `GET` block near line 135; `/live` handler at 161-187)
- Test: `test/timeline.test.js`, `test/server.test.js`

**Interfaces:**
- Produces: events of kind `handback` (`agent` = child, `target` = parent), `start` and `end` (one pair per span, on the child). `agents[i].spans` holds one `{start, end}` per stretch of work; `finished` = `meta.finished` when it is a boolean, else "the last span ended with a handback".
- Produces: `GET /api/session/:id/timeline` → `timeline(s.file)`; 404 `{ error: "unknown session" }` for an unknown id.

Handback rules (pin exactly):
1. Foreground: a `tool_result` for the spawning `tool_use_id` in the parent's file whose text does **not** start with `"Async agent launched"`.
2. Background: a `type: "user"` record in the parent's file whose content (a string, or text blocks joined) contains `<task-notification>` and `<tool-use-id>ID</tool-use-id>` for the spawning id. Each such record is one handback. `queue-operation` records are ignored.
3. Spans: sort the child's record timestamps; split them at each handback time (records at or before handback k belong to span k). Each span is `{ start: first, end: last }` of its group; records after the last handback form an open last span.

- [ ] **Step 1: Write the failing tests** (add to `test/timeline.test.js`)

```js
test("foreground handback is the tool result", () => {
  const h = tl.events.filter(e => e.kind === "handback" && e.agent === "fg1");
  assert.deepEqual(h.map(e => [e.t, e.target]), [[40, "lead"]]);
});
test("background handback is the delivered notification, not the launch or the enqueue", () => {
  const h = tl.events.filter(e => e.kind === "handback" && e.agent === "bg1");
  assert.deepEqual(h.map(e => e.t), [61, 150]);
});
test("a resumed subagent has two spans", () => {
  assert.deepEqual(agent("bg1").spans, [{ start: 3, end: 58 }, { start: 101, end: 148 }]);
  assert.equal(agent("bg1").finished, true);
});
test("a nested handback goes to its parent", () => {
  const h = tl.events.find(e => e.kind === "handback" && e.agent === "nest1");
  assert.deepEqual([h.t, h.target], [21, "bg1"]);
});
```

`test/server.test.js`:

```js
test("timeline route: needs the token, 404s unknown sessions, serves known ones", async () => {
  // serve({ model: { sessions: [{ id: "s-team", file }] }, html: (_m, tok) => tok, port: 0, projectsDir: root })
  // read the token from GET /, then:
  assert.equal((await get("/api/session/s-team/timeline")).status, 401);
  assert.equal((await get("/api/session/nope/timeline", token)).status, 404);
  const r = await get("/api/session/s-team/timeline", token);
  assert.equal(r.status, 200);
  assert.equal(r.body.agents.length, 5);
});
test("live: a subagents folder created after connecting still fires changed", async () => {
  // fresh temp session with no subagents folder; open /live, append to the main file,
  // then create subagents/agent-x.jsonl and append to it; expect a second "changed" within 3 s.
});
```
(Requests must send `Host: 127.0.0.1:<port>`; close the server in `after()`.)

- [ ] **Step 2:** `npm test` → the new tests FAIL.
- [ ] **Step 3:** Add handback detection and span splitting to `timeline.js`. Add the route next to `/api/session/:id`. In `/live`, keep the main-file watcher, and on each of its events (and once at connect) start a watcher on `<dirname>/<id>/subagents` if it exists and isn't watched yet; both watchers feed the existing 400 ms debounce; close all on `req` close.
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit `feat: subagent handbacks, work spans and the timeline route`.

---

### Task 4: Floor model (pure logic)

**Files:**
- Create: `src/floor-model.js` (works in Node via `module.exports` and in the page as `window.FloorModel`)
- Test: `test/floor-model.test.js`

**Interfaces:**
- Consumes: the `timeline` object (Tasks 2–3).
- Produces:
  - `layoutFloor(tl) -> { plane: { w, h }, rooms: [{ id, label, kind: "lead"|"type"|"team", color, x, y, w, h, desks: [{ agent, x, y }] }] }` — one lead room; one room per `type` for agents with `team === null`; one room per `team`. Every non-lead agent has exactly one desk. Room colour: lead `#C15F3C` (crail); teams use the first member's `color` if any, mapped from Claude Code's colour names with `{ red: "#c25450", orange: "#d97757", yellow: "#d9a441", green: "#788c5d", blue: "#6a9bcc", purple: "#8e7cc3", pink: "#d27fa6", cyan: "#5fa8a8" }` (unknown names fall through to the cycle); others cycle `["#6a9bcc", "#788c5d", "#B1ADA1", "#d97757"]`.
  - `playback(tl, { maxGap = 60, gapAs = 24 }) -> { duration, toPlay(t), toRun(p), gaps: [{ from, to }] }` — over the sorted distinct event times, any gap longer than `maxGap` run seconds counts as `gapAs`; inside a gap, mapping is linear.
  - `stateAt(tl, t) -> { agents: { [id]: { status, bubble, usd, tools } }, spend, tools, working, messages: [{ from, to, kind }], log }` where `status` is `"notStarted"` (before its first span), `"working"` (inside a span), `"between"` (after a span, before the next), `"done"` (after its last span when `finished`, else `"between"`); the lead is always `"working"` until `duration`, then `"done"`. `bubble` = the agent's latest `tool` event text if it is at most 25 run seconds old and the agent is working, else `null`. `messages` = `spawn`/`handback` events within the last 6 run seconds (`from` = spawner for spawn, child for handback). `log` = the last 14 non-cost events, newest first. `spend` and `tools` count events with `t <= t`; `working` = agents (not the lead) with status `"working"`.

- [ ] **Step 1: Write the failing tests**

```js
test("layout: lead room, one room per type, teammates by team, one desk each", () => { /* s-team and s-teammates timelines */
  const l = layoutFloor(tl);
  assert.deepEqual(l.rooms.map(r => r.kind + ":" + r.label).sort(), ["lead:Lead", "type:Explore", "type:general-purpose", "type:subagent"]);
  assert.equal(l.rooms.flatMap(r => r.desks).length, 4);
  const team = layoutFloor(tl2).rooms.find(r => r.kind === "team");
  assert.deepEqual([team.label, team.color, team.desks.length], ["crew", "#d9a441", 2]);
});
test("playback compresses long gaps", () => {
  const p = playback({ duration: 3710, events: [0, 10, 3700, 3710].map(t => ({ t })) });
  assert.equal(p.duration, 44);
  assert.equal(p.toPlay(3700), 34);
  assert.equal(p.toRun(34), 3700);
  assert.deepEqual(p.gaps, [{ from: 10, to: 3700 }]);
});
test("state: not started, working, between spans, done", () => {
  assert.equal(stateAt(tl, 2).agents.bg1.status, "notStarted");
  assert.equal(stateAt(tl, 30).agents.bg1.status, "working");
  assert.equal(stateAt(tl, 80).agents.bg1.status, "between");
  assert.equal(stateAt(tl, 120).agents.bg1.status, "working");
  assert.equal(stateAt(tl, tl.duration).agents.bg1.status, "done");
});
test("state: messages show for 6 seconds after a spawn or handback", () => {
  assert.ok(stateAt(tl, 63).messages.some(m => m.from === "bg1" && m.to === "lead" && m.kind === "handback"));
  assert.ok(!stateAt(tl, 70).messages.some(m => m.from === "bg1"));
});
test("state: spend at the end equals the total", () => {
  const total = tl.agents.reduce((n, a) => n + a.usd, 0);
  assert.ok(Math.abs(stateAt(tl, tl.duration).spend - total) < 1e-9);
});
test("teammates only: no messages ever", () => {
  for (let t = 0; t <= tl2.duration; t += 1) assert.equal(stateAt(tl2, t).messages.length, 0);
});
```

- [ ] **Step 2:** `node --test test/floor-model.test.js` → FAIL.
- [ ] **Step 3:** Implement `src/floor-model.js` as `(function (root) { …; if (typeof module === "object" && module.exports) module.exports = api; else root.FloorModel = api; })(this);` with no DOM access.
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit `feat: floor layout, playback and state model`.

---

### Task 5: Floor view in the client

**Files:**
- Create: `src/floor.js` (DOM rendering; `window.AtlasFloor`)
- Modify: `src/render.js` (add `#viewFloor` container next to `#viewSession` at line 223; inline `floor-model.js` then `floor.js` before `client.js` at line 277)
- Modify: `src/client.js` (`route()` at 1578: a `floor` view; `showSession` at 930: "Watch on the floor" button when `s.subagents > 0`)
- Modify: `tailwind.config.js` (`content` adds `./src/floor.js`)
- Modify: `README.md` (one paragraph under the `serve` list: what the floor shows, replay vs live)

**Interfaces:**
- Consumes: `FloorModel.layoutFloor/playback/stateAt` (Task 4); `GET /api/session/:id/timeline` and `/live` (Task 3).
- Produces: `AtlasFloor.show(sessionId, { api, esc, money, session, token }) -> void` and `AtlasFloor.hide() -> void` (stops the animation frame loop and closes its EventSource).

Behaviour to build (from the spec):
- Stage: isometric plane via `transform: rotateX(55deg) rotateZ(-45deg)` with `transform-style: preserve-3d`; rooms and desks as positioned divs with darker right/bottom borders for depth; agents, room cards and bubbles as billboards (`transform: rotateZ(45deg) rotateX(-55deg)`). Reference look: board 5 of the prototype canvas.
- Agent states: `notStarted` → empty desk, label "not started"; `working` → coloured avatar with a pulsing ring, bubble when `bubble` is set; `between` → avatar dimmed, label "waiting"; `done` → check mark. Clicking an agent goes to `#session/<sid>/<agentId>` (lead → `#session/<sid>`).
- Dots: for each `messages` entry, a dot travelling along the line between the two rooms (through the hub).
- Side panel: spend, tool calls, working count; roster (bar per agent by `usd`, model without `claude-`, status); log.
- Replay (timeline `active === false`): play/pause, seek bar (click to seek) with ticks at spawns and span ends and hatched marks over `gaps`, speeds 4×/8×/16×/32× (default 8×), clock showing run time. At the end, one line of facts: duration, agent count, spend, and `Math.round(topTierShare*100)%` of spend on Opus/Fable-tier models.
- Live (`active === true`): clock follows wall time since `startedAt`; on each `changed` event refetch the timeline and redraw; a "Live" marker and a "Replay from start" button replace the player.
- Static build (`!window.ATLAS_TOKEN`): the same note the transcript view shows.
- `prefers-reduced-motion: reduce`: no ring pulse, no bobbing, dots drawn at the midpoint without travelling.
- Phone width: stage scales to fit (CSS `transform: scale()` on a wrapper from the container width); panel stacks below.

- [ ] **Step 1:** `npm run build` → succeeds; `npm test` → all pass.
- [ ] **Step 2: Verify replay in the browser.** `node bin/atlas.js serve --open`, then open `#floor/ba19deee-8d36-44a0-9b13-b516594c79d6` (or any session with ≥ 3 subagents on this machine). Expected: a lead room and one room per subagent type; one desk per subagent; pressing play moves the clock, bubbles show real tool calls, dots fly on hires and reports; the final spend equals the cost shown for that session elsewhere in Atlas; the gap before a late subagent plays in about 3 s at 8×.
- [ ] **Step 3: Verify live.** Start a Claude Code session that runs two background subagents; open its floor while it runs. Expected: desks appear when each subagent starts, bubbles update within ~1 s of each tool call, the "Live" marker shows.
- [ ] **Step 4: Verify edges.** A session with teammates only shows a team room and no dots; the static `session-atlas.html` shows the `serve` note on `#floor/<id>`; with reduced motion on (System Settings → Accessibility → Display) nothing travels.
- [ ] **Step 5:** Commit `feat: office floor view with replay and live mode`.

---

### Task 6: Finish

- [ ] **Step 1:** `npm test` → all pass; `npm run build` → succeeds.
- [ ] **Step 2:** Update `CHANGELOG.md` only if the repo's release flow expects manual entries (it uses semantic-release; skip otherwise).
- [ ] **Step 3:** Use superpowers:finishing-a-development-branch.
