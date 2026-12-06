const test = require("node:test");
const assert = require("node:assert/strict");
const { costOf } = require("../src/pricing");

test("prices input, cache writes, cache reads and output per model", () => {
  // Opus 5.5: $4 in, $20 out, $0.20 cache read; 5m writes 1.25× input, 1h writes 2×.
  const { usd, topTierShare } = costOf({
    "claude-opus-5-5": { input: 1e6, cacheWrite5m: 1e6, cacheWrite1h: 1e6, cacheRead: 1e6, output: 1e6 },
  });
  assert.equal(Number(usd.toFixed(4)), 4 + 5 + 8 + 0.2 + 20);
  assert.equal(topTierShare, 1);
});

test("unlisted versions are priced like their family and reported as estimates", () => {
  const r = costOf({ "claude-fable-5-2": { input: 1e6, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0 } });
  assert.equal(r.usd, 10);
  assert.deepEqual(r.estimated, ["claude-fable-5-2"]);
});

test("unknown models are reported, not guessed", () => {
  const r = costOf({ "gpt-x": { input: 1e6, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0 } });
  assert.equal(r.usd, 0);
  assert.deepEqual(r.unpriced, ["gpt-x"]);
});
