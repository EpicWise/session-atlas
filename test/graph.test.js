const test = require("node:test");
const assert = require("node:assert/strict");
const { scan } = require("../src/scan");
const { build } = require("../src/graph");
const { makeProjects } = require("./fixtures");

const model = build(scan(makeProjects(), { cache: false }));
const clusterOf = id => model.sessions.find(s => s.id === id).cluster;

test("sessions that share a ticket and a file form one idea", () => {
  assert.ok(clusterOf("s-login"));
  assert.equal(clusterOf("s-login"), clusterOf("s-tests"));
});

test("a ticket Claude only mentions in passing doesn't link unrelated work", () => {
  // REQ-9 appears only in Claude's replies in s-login and s-unrelated.
  const edges = model.fullGraph.edges.map(e => `${e.source}>${e.target}`);
  assert.ok(!edges.includes("s:s-unrelated>t:REQ-9"), "a reply-only ticket must not become a link");
  assert.ok(!edges.includes("s:s-login>t:REQ-9"));
  assert.ok(edges.includes("s:s-login>t:ABC-101"), "tickets you typed still link");
  assert.notEqual(clusterOf("s-unrelated"), clusterOf("s-login"));
});

test("tickets in branch names count as typed", () => {
  const s = model.sessions.find(x => x.id === "s-login");
  assert.ok(s.tickets.includes("ABC-101"));
});

test("the session's own explanation of why it belongs names what it shares", () => {
  const why = model.sessions.find(s => s.id === "s-tests").why.map(w => `${w.kind}:${w.label}`);
  assert.ok(why.includes("ticket:ABC-101"), why.join(", "));
});

test("headline numbers are computed", () => {
  assert.equal(model.kpis.sessions, 12);
  assert.ok(model.kpis.spend > 0);
});

// PR state from GitHub: merged ships an idea, closed-unmerged does not.
const PR7 = "https://github.com/acme/demo/pull/7";
const later = Date.now() + 20 * 86400000; // every session is now 20+ days quiet
const stageWith = states => {
  const m = build(scan(makeProjects(), { cache: false }), { now: later, ...states });
  return m.clusters.find(c => c.sessions.includes("s-login")).stage;
};

test("an idea whose PR merged is shipped", () => {
  assert.equal(stageWith({ merged: new Set([PR7]) }), "shipped");
});

test("an idea whose only PR was closed without merging is not shipped", () => {
  assert.equal(stageWith({ closed: new Set([PR7]) }), "closed");
});

test("an idea with a PR still open after going quiet stays in review", () => {
  assert.equal(stageWith({ open: new Set([PR7]) }), "review");
});

test("without GitHub, an opened PR still counts as shipped", () => {
  assert.equal(stageWith({}), "shipped");
});

test("the resume queue tells a closed PR from an open one", () => {
  const reasons = states => {
    const data = scan(makeProjects(), { cache: false });
    data.sessions.find(s => s.id === "s-login").prompts = 3; // the queue skips one-prompt sessions
    const m = build(data, states);
    return m.resume.find(r => r.id === "s-login")?.reasons || [];
  };
  assert.ok(reasons({ open: new Set([PR7]) }).includes("PR open"));
  assert.ok(reasons({ closed: new Set([PR7]) }).includes("PR closed, not merged"));
  assert.ok(!reasons({ closed: new Set([PR7]) }).includes("PR open"));
  assert.ok(!reasons({ merged: new Set([PR7]) }).some(r => r.startsWith("PR")));
});

test("each session carries its PRs by state, and the week's closed count", () => {
  const m = build(scan(makeProjects(), { cache: false }), { closed: new Set([PR7]) });
  const s = m.sessions.find(x => x.id === "s-login");
  assert.equal(s.prsClosed, 1);
  assert.equal(s.prsMerged, 0);
  assert.equal(s.prsOpen, 0);
  assert.equal(m.kpis.closed7, 1);
});

test("a PR closed without merging earns no yield credit", () => {
  const work = states => build(scan(makeProjects(), { cache: false }), states).sessions.find(s => s.id === "s-login").work;
  assert.equal(work({ open: new Set([PR7]) }) - work({ closed: new Set([PR7]) }), 5);
  assert.equal(work({ merged: new Set([PR7]) }) - work({ open: new Set([PR7]) }), 5);
});

test("a reply saying 'merged' doesn't override GitHub, and negations don't count", () => {
  const stageSaying = (text, states) => {
    const data = scan(makeProjects(), { cache: false });
    for (const s of data.sessions) s.lastAssistant = text;
    return build(data, { now: later, ...states }).clusters.find(c => c.sessions.includes("s-login")).stage;
  };
  assert.equal(stageSaying("All merged.", { closed: new Set([PR7]) }), "closed");

  // An idea with no PRs: only the text can say it shipped.
  const noPrStage = text => {
    const data = scan(makeProjects(), { cache: false });
    for (const s of data.sessions) (s.lastAssistant = text), (s.prs = []);
    return build(data, { now: later }).clusters.find(c => c.sessions.includes("s-login")).stage;
  };
  assert.equal(noPrStage("Merged into main."), "shipped");
  for (const t of ["It's not merged yet.", "This hasn't been merged.", "Is it merged?", "Left it unmerged."]) {
    assert.equal(noPrStage(t), "cooling", t);
  }
});
