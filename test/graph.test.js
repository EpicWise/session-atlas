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
