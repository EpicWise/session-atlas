const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { makeTeamProjects } = require("./fixtures");
const { timeline } = require("../src/timeline");
const { layoutFloor, playback, stateAt } = require("../src/floor-model");

const root = makeTeamProjects();
const tl = timeline(path.join(root, "-work-team", "s-team.jsonl"));
const tl2 = timeline(path.join(root, "-work-team", "s-teammates.jsonl"));

test("layout: lead room, one room per type, teammates by team, one desk each", () => {
  const l = layoutFloor(tl);
  assert.deepEqual(l.rooms.map(r => r.kind + ":" + r.label).sort(), ["lead:Lead", "type:Explore", "type:general-purpose", "type:subagent"]);
  assert.equal(l.rooms.flatMap(r => r.desks).length, 4);
  assert.equal(l.rooms.find(r => r.kind === "lead").color, "#C15F3C");
  const team = layoutFloor(tl2).rooms.find(r => r.kind === "team");
  assert.deepEqual([team.label, team.color, team.desks.length], ["crew", "#d9a441", 2]);
});
test("layout: rooms stay on the plane and never overlap, desks sit inside their room", () => {
  for (const t of [tl, tl2]) {
    const l = layoutFloor(t);
    for (const r of l.rooms) {
      assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= l.plane.w && r.y + r.h <= l.plane.h);
      for (const d of r.desks) assert.ok(d.x >= r.x && d.x <= r.x + r.w && d.y >= r.y && d.y <= r.y + r.h);
    }
    for (let i = 0; i < l.rooms.length; i++) for (let j = i + 1; j < l.rooms.length; j++) {
      const a = l.rooms[i], b = l.rooms[j];
      assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, a.label + " overlaps " + b.label);
    }
  }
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
  assert.equal(stateAt(tl, 30).agents.lead.status, "working");
  assert.equal(stateAt(tl, tl.duration).agents.lead.status, "done");
});
test("state: messages show for 6 seconds after a spawn or handback", () => {
  assert.ok(stateAt(tl, 63).messages.some(m => m.from === "bg1" && m.to === "lead" && m.kind === "handback"));
  assert.ok(!stateAt(tl, 70).messages.some(m => m.from === "bg1"));
});
test("state: spend at the end equals the total", () => {
  const total = tl.agents.reduce((n, a) => n + a.usd, 0);
  assert.ok(Math.abs(stateAt(tl, tl.duration).spend - total) < 1e-9);
});
test("state: log is newest first, without costs, capped at 14", () => {
  const s = stateAt(tl, tl.duration);
  assert.ok(s.log.length <= 14);
  assert.ok(s.log.every(e => e.kind !== "cost"));
  for (let i = 1; i < s.log.length; i++) assert.ok(s.log[i - 1].t >= s.log[i].t);
});
test("state: bubbles only for working agents and only when fresh", () => {
  for (let t = 0; t <= tl.duration; t += 1) {
    const s = stateAt(tl, t);
    for (const id in s.agents) if (s.agents[id].bubble !== null) assert.equal(s.agents[id].status, "working");
  }
});
test("teammates only: no messages ever", () => {
  for (let t = 0; t <= tl2.duration; t += 1) assert.equal(stateAt(tl2, t).messages.length, 0);
});
