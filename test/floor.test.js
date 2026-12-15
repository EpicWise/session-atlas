const test = require("node:test");
const assert = require("node:assert/strict");
const { derive, endWord } = require("../src/floor");

// Two fetches of the same live session: same agents, but the second has a new
// handback, a closed span and more spend. Everything derived must follow it.
const pos = { lead: { x: 0, y: 0 }, a1: { x: 10, y: 10 } };
const before = {
  agents: [
    { id: "lead", spans: [{ start: 0, end: 50 }], usd: 1, finished: false },
    { id: "a1", spans: [{ start: 5, end: 40 }], usd: 0.5, finished: false },
  ],
  events: [
    { t: 4, agent: "lead", kind: "spawn", target: "a1" },
    { t: 5, agent: "a1", kind: "start" },
    { t: 40, agent: "a1", kind: "end" },
  ],
};
const after = {
  agents: [
    { id: "lead", spans: [{ start: 0, end: 90 }], usd: 1.2, finished: false },
    { id: "a1", spans: [{ start: 5, end: 80 }], usd: 3, finished: true },
  ],
  events: [
    { t: 4, agent: "lead", kind: "spawn", target: "a1" },
    { t: 5, agent: "a1", kind: "start" },
    { t: 80, agent: "a1", kind: "end" },
    { t: 81, agent: "a1", kind: "handback", target: "lead" },
  ],
};

test("floor: derived data follows a refetch with the same agents", () => {
  const d1 = derive(before, pos);
  const d2 = derive(after, pos);
  assert.equal(d1.msgEvents.length, 1);
  assert.deepEqual(d2.msgEvents.map(e => e.kind), ["spawn", "handback"]);
  assert.equal(d1.maxUsd, 1);
  assert.equal(d2.maxUsd, 3);
  assert.equal(d2.agentById.get("a1").finished, true);
});

test("floor: span ends are worded from the current timeline", () => {
  const live1 = derive(before, pos).agentById;
  const live2 = derive(after, pos).agentById;
  // still open while live: not shown; in a replay of the same data: stopped
  assert.equal(endWord(live1, before.events[2], true), null);
  assert.equal(endWord(live1, before.events[2], false), "stopped");
  assert.equal(endWord(live2, after.events[2], true), "finished");
  // an earlier span's end of a resumed agent
  const resumed = new Map([["a1", { id: "a1", spans: [{ start: 5, end: 20 }, { start: 30, end: 60 }], finished: true }]]);
  assert.equal(endWord(resumed, { t: 20, agent: "a1", kind: "end" }, false), "stopped");
});

test("floor: messages to agents without a desk are dropped", () => {
  const d = derive({ agents: before.agents, events: [{ t: 1, agent: "lead", kind: "spawn", target: "ghost" }] }, pos);
  assert.equal(d.msgEvents.length, 0);
});
