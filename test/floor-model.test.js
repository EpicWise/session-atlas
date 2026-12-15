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
test("layout: the hub sits at the plane centre with every room outside it", () => {
  for (const t of [tl, tl2]) {
    const l = layoutFloor(t);
    assert.deepEqual([l.hub.x, l.hub.y], [l.plane.w / 2, l.plane.h / 2]);
    assert.ok(l.hub.r > 0);
    for (const r of l.rooms) {
      // nearest point of the room rectangle to the hub centre is beyond the hub radius
      const dx = Math.max(r.x - l.hub.x, 0, l.hub.x - (r.x + r.w));
      const dy = Math.max(r.y - l.hub.y, 0, l.hub.y - (r.y + r.h));
      assert.ok(Math.hypot(dx, dy) > l.hub.r, r.label + " touches the hub");
    }
  }
});
test("layout: the lead room has no desks but a spot inside it", () => {
  const lead = layoutFloor(tl).rooms.find(r => r.kind === "lead");
  assert.deepEqual(lead.desks, []);
  assert.ok(lead.spot.x > lead.x && lead.spot.x < lead.x + lead.w);
  assert.ok(lead.spot.y > lead.y && lead.spot.y < lead.y + lead.h);
});
test("layout: many rooms still do not overlap", () => {
  const agents = [{ id: "lead", type: "lead", team: null, spans: [] }];
  for (let i = 0; i < 12; i++) for (let j = 0; j <= i; j++) agents.push({ id: "a" + i + "_" + j, type: "T" + i, team: null, spans: [] });
  const l = layoutFloor({ agents, events: [], duration: 1 });
  assert.equal(l.rooms.length, 13);
  for (let i = 0; i < l.rooms.length; i++) for (let j = i + 1; j < l.rooms.length; j++) {
    const a = l.rooms[i], b = l.rooms[j];
    assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
  }
});
test("state: a bubble is the latest tool text, fresh for 25s, only while working", () => {
  // bg1 last tool before 61 is at t=4 (spans 3-58): fresh at 20, stale at 30
  assert.equal(stateAt(tl, 20).agents.bg1.bubble, "WebSearch: demand for agent dashboards");
  assert.equal(stateAt(tl, 29).agents.bg1.bubble, "WebSearch: demand for agent dashboards");
  assert.equal(stateAt(tl, 30).agents.bg1.status, "working");
  assert.equal(stateAt(tl, 30).agents.bg1.bubble, null);
  // latest wins: fg1 shows Read (t=20) over Glob (t=5)
  assert.equal(stateAt(tl, 21).agents.fg1.bubble, "Read: /work/team/package.json");
  // not working: between spans and done and not started
  assert.equal(stateAt(tl, 60).agents.bg1.status, "between");
  assert.equal(stateAt(tl, 60).agents.bg1.bubble, null);
  assert.equal(stateAt(tl, 39).agents.fg1.bubble, null);
  assert.equal(stateAt(tl, 1).agents.bg1.bubble, null);
  // the lead shows its own tool text
  assert.equal(stateAt(tl, 70).agents.lead.bubble, "Read: /work/team/README.md");
});
test("state: spawn messages go from spawner to child; a ghost spawn never shows", () => {
  assert.ok(stateAt(tl, 3).messages.some(m => m.from === "lead" && m.to === "fg1" && m.kind === "spawn"));
  assert.ok(stateAt(tl, 6).messages.some(m => m.from === "lead" && m.to === "bg1" && m.kind === "spawn"));
  assert.ok(stateAt(tl, 12).messages.some(m => m.from === "bg1" && m.to === "nest1" && m.kind === "spawn"));
  assert.ok(!stateAt(tl, 17).messages.some(m => m.to === "nest1"));
  for (let t = 4; t <= 12; t += 0.5) assert.ok(stateAt(tl, t).messages.every(m => m.to !== null && m.to !== undefined));
  assert.deepEqual(stateAt(tl, 5).messages.filter(m => m.from === "lead").map(m => m.to), ["fg1", "bg1"]);
});
test("state: working counts non-lead agents inside a span", () => {
  assert.equal(stateAt(tl, 0).working, 0);
  assert.equal(stateAt(tl, 15).working, 3); // fg1, bg1, nest1
  assert.equal(stateAt(tl, 31).working, 3); // fg1, bg1, nometa
  assert.equal(stateAt(tl, 80).working, 0);
  assert.equal(stateAt(tl, tl.duration).working, 0);
});
test("state: per-agent usd and tools at the end match the timeline", () => {
  const s = stateAt(tl, tl.duration);
  let tools = 0;
  for (const a of tl.agents) {
    assert.ok(Math.abs(s.agents[a.id].usd - a.usd) < 1e-9, a.id);
    const n = tl.events.filter(e => e.kind === "tool" && e.agent === a.id).length;
    assert.equal(s.agents[a.id].tools, n, a.id);
    tools += n;
  }
  assert.equal(s.tools, tools);
});
test("playback: two gaps round-trip and stay monotonic", () => {
  const p = playback({ duration: 9000, events: [0, 5, 1000, 1010, 5000, 9000].map(t => ({ t })) });
  assert.deepEqual(p.gaps, [{ from: 5, to: 1000 }, { from: 1010, to: 5000 }, { from: 5000, to: 9000 }]);
  assert.equal(p.duration, 5 + 24 + 10 + 24 + 24);
  let prev = -1;
  for (let t = 0; t <= 9000; t += 37) {
    const q = p.toPlay(t);
    assert.ok(q >= prev);
    prev = q;
    assert.ok(Math.abs(p.toRun(q) - t) < 1e-6, "round trip " + t);
  }
  assert.equal(p.toPlay(0), 0);
  assert.equal(p.toPlay(9000), p.duration);
  assert.equal(p.toPlay(1005), 5 + 24 + 5);
});
test("teammates only: no messages ever", () => {
  for (let t = 0; t <= tl2.duration; t += 1) assert.equal(stateAt(tl2, t).messages.length, 0);
});
