const test = require("node:test");
const assert = require("node:assert/strict");
const { searchText } = require("../src/server");

const index = new Map(
  [
    ["a", "We fixed the SSE keepalive in the stream. The keepalive runs every 15s."],
    ["b", "Keepalive was mentioned once, and SSE elsewhere."],
    ["c", "Nothing relevant here."],
  ].map(([id, text]) => [id, { text, lower: text.toLowerCase() }])
);
const last = { a: "2026-12-01", b: "2026-12-05", c: "2026-12-06" };
const hits = q => searchText(index, id => ({ last: last[id] }), q);

test("every word must appear; exact phrase ranks first", () => {
  const r = hits("sse keepalive");
  assert.deepEqual(r.map(h => h.id), ["a", "b"]);
  assert.equal(r[0].phrase, true);
});

test("snippets show the match in context", () => {
  assert.match(hits("keepalive")[0].snippet, /keepalive/i);
});

test("one-letter words are ignored and empty queries return nothing", () => {
  assert.deepEqual(hits("a"), []);
  assert.deepEqual(hits("   "), []);
});
