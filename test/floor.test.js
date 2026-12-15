const test = require("node:test");
const assert = require("node:assert/strict");
const { derive, endWord, refetcher, nextMode, shouldDraw, QUIET_MS } = require("../src/floor");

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

// A fake clock for the quiet timer, and fetches the test resolves by hand.
function harness() {
  const timers = new Map();
  let nextId = 1;
  const pending = [];
  const applied = [];
  const sched = refetcher({
    load: () => new Promise(resolve => pending.push(resolve)),
    apply: tl => applied.push(tl),
    setTimer: (fn, ms) => { const id = nextId++; timers.set(id, { fn, ms }); return id; },
    clearTimer: id => timers.delete(id),
  });
  const fire = () => { const [[id, { fn }]] = [...timers]; timers.delete(id); fn(); };
  const flush = () => new Promise(r => setImmediate(r));
  return { sched, timers, pending, applied, fire, flush };
}

test("floor: changes during an in-flight fetch coalesce into one more fetch", async () => {
  const h = harness();
  h.sched.changed();
  assert.equal(h.pending.length, 1);
  h.sched.changed();
  h.sched.changed();
  assert.equal(h.pending.length, 1, "no second fetch while one is in flight");
  h.pending[0]({ active: true, n: 1 });
  await h.flush();
  assert.equal(h.pending.length, 2, "exactly one extra fetch for the changes that came in meanwhile");
  h.pending[1]({ active: true, n: 2 });
  await h.flush();
  assert.equal(h.pending.length, 2);
  assert.deepEqual(h.applied.map(t => t.n), [1, 2]);
  assert.equal(h.sched.busy, false);
});

test("floor: the quiet timer refetches and an inactive result ends live mode", async () => {
  const h = harness();
  h.sched.arm(); // as show() does for an active session
  assert.equal(h.timers.size, 1);
  assert.equal([...h.timers.values()][0].ms, QUIET_MS);
  assert.ok(QUIET_MS > 120000, "longer than the server's 120 s active window");
  h.sched.changed(); // a change resets the timer rather than adding one
  assert.equal(h.timers.size, 1);
  h.pending[0]({ active: true });
  await h.flush();
  assert.equal(h.timers.size, 1, "still active: re-armed");
  h.fire(); // nothing written for the quiet time
  assert.equal(h.pending.length, 2);
  h.pending[1]({ active: false });
  await h.flush();
  const last = h.applied[h.applied.length - 1];
  assert.equal(last.active, false);
  assert.equal(nextMode("live", last), "replay");
  assert.equal(h.timers.size, 0, "no more quiet refetches once it has ended");
});

test("floor: a failed fetch retries after the quiet time; stop cancels everything", async () => {
  const h = harness();
  h.sched.changed();
  h.pending[0](null);
  await h.flush();
  assert.equal(h.timers.size, 1);
  h.sched.stop();
  assert.equal(h.timers.size, 0);
  h.sched.changed();
  assert.equal(h.pending.length, 1, "no fetch after stop");
});

test("floor: mode after a refetch", () => {
  assert.equal(nextMode("live", { active: true }), "live");
  assert.equal(nextMode("live", { active: false }), "replay");
  assert.equal(nextMode("replay", { active: true }), "replay");
});

test("floor: a paused, unchanged replay with no dot travelling is not redrawn", () => {
  const still = { live: false, playing: false, forced: false, t: 10, lastT: 10, dotsInFlight: false };
  assert.equal(shouldDraw(still), false);
  assert.equal(shouldDraw({ ...still, live: true }), true);
  assert.equal(shouldDraw({ ...still, playing: true }), true);
  assert.equal(shouldDraw({ ...still, forced: true }), true, "seek, speed, resize and refetch force a draw");
  assert.equal(shouldDraw({ ...still, t: 11 }), true);
  assert.equal(shouldDraw({ ...still, lastT: null }), true);
  assert.equal(shouldDraw({ ...still, dotsInFlight: true }), true);
});
