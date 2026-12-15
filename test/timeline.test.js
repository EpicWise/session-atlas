const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { makeTeamProjects } = require("./fixtures");
const { timeline } = require("../src/timeline");
const { costOf } = require("../src/pricing");
const { parseSession } = require("../src/scan");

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

// Beyond the brief: the shape the office floor will draw from.
test("session times, the lead and one span per agent", () => {
  assert.equal(tl.session, "s-team");
  assert.equal(tl.startedAt, "2026-12-01T10:00:00.000Z");
  assert.equal(tl.endedAt, "2026-12-01T10:02:32.000Z");
  assert.equal(tl.duration, 152);
  const lead = agent("lead");
  assert.deepEqual([lead.role, lead.type, lead.parent, lead.team, lead.color, lead.model], ["Lead", "lead", null, null, null, "claude-opus-5-5"]);
  assert.deepEqual(lead.spans, [{ start: 0, end: 152 }]);
  assert.deepEqual(agent("bg1").spans, [{ start: 3, end: 148 }]);
  assert.equal(agent("bg1").model, "claude-sonnet-5-5");
  assert.equal(agent("bg1").finished, true);
  assert.equal(agent("fg1").role, "Map the repo");
});
test("the lead's spawn and tool events", () => {
  const fg = tl.events.find(e => e.kind === "spawn" && e.target === "fg1");
  assert.deepEqual([fg.agent, fg.t, fg.text], ["lead", 0, "Map the repo"]);
  const ghost = tl.events.find(e => e.kind === "spawn" && e.t === 5);
  assert.equal(ghost.target, null);
  const read = tl.events.find(e => e.kind === "tool" && e.agent === "lead" && e.t === 63);
  assert.equal(read.text, "Read: /work/team/README.md");
  const send = tl.events.find(e => e.kind === "tool" && e.t === 100);
  assert.equal(send.text, "SendMessage");
  for (let i = 1; i < tl.events.length; i++) assert.ok(tl.events[i - 1].t <= tl.events[i].t);
});
test("a response written as three records costs once, at its first record", () => {
  const c = tl.events.filter(e => e.kind === "cost" && e.agent === "lead" && e.t >= 62 && e.t <= 64);
  assert.equal(c.length, 1);
  assert.equal(c[0].t, 62);
  assert.ok(tl.topTierShare > 0 && tl.topTierShare < 1);
});
test("a teammate's model and role come from its records and meta", () => {
  const t2 = timeline(path.join(root, "-work-team", "s-teammates.jsonl"));
  assert.equal(t2.agents.find(a => a.id === "tm2").model, "claude-opus-5-5");
  assert.equal(t2.agents.find(a => a.id === "tm2").role, "docs-writer");
});
