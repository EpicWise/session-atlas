// Estimated API cost of a session, from its per-model token usage.
// Prices are USD per million tokens at Anthropic first-party API rates (2026-10).
// Cache writes cost 1.25× input (5 minute) or 2× input (1 hour); cache reads
// 0.1× input unless the model has its own read price. Override any model in
// ~/.session-atlas/pricing.json: { "claude-opus-5-5": { "input": 4, "output": 20, "cacheRead": 0.2 } }.

const fs = require("fs");
const os = require("os");
const path = require("path");

const BASE = {
  "claude-fable-5-1": { input: 10, output: 50, cacheRead: 0.25 },
  "claude-fable-5": { input: 10, output: 50 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-opus-5": { input: 5, output: 25 },
  "claude-opus-4-8": { input: 5, output: 25 },
  "claude-opus-4-7": { input: 5, output: 25 },
  "claude-opus-4-6": { input: 5, output: 25 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.2 },
  "claude-sonnet-5": { input: 2, output: 10 },
  "claude-sonnet-4-6": { input: 3, output: 15 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-haiku-4-5": { input: 1, output: 5 },
};

// Unlisted versions (newer or older) are priced like the newest listed model of
// their family, and reported as estimates.
const FAMILY = { fable: "claude-fable-5-1", opus: "claude-opus-5-5", sonnet: "claude-sonnet-5-5", haiku: "claude-haiku-5-5" };
// The tiers that "route cheaper" suggestions are about.
const TOP_TIER = /fable|mythos|opus/;

function loadPrices() {
  try {
    const user = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".session-atlas", "pricing.json"), "utf8"));
    return { ...BASE, ...user };
  } catch {
    return BASE;
  }
}

const PRICES = loadPrices();

function priceFor(model) {
  if (PRICES[model]) return { p: PRICES[model], estimated: false };
  const family = Object.keys(FAMILY).find(f => model.includes(f));
  return family ? { p: PRICES[FAMILY[family]], estimated: true } : null;
}

// byModel: { model: { input, cacheWrite5m, cacheWrite1h, cacheRead, output } }
function costOf(byModel) {
  let usd = 0;
  let topTier = 0;
  const unpriced = new Set();
  const estimated = new Set();
  for (const [model, t] of Object.entries(byModel || {})) {
    const hit = priceFor(model);
    if (!hit) {
      unpriced.add(model);
      continue;
    }
    if (hit.estimated) estimated.add(model);
    const p = hit.p;
    const read = p.cacheRead ?? p.input * 0.1;
    const c = (t.input * p.input + t.cacheWrite5m * p.input * 1.25 + t.cacheWrite1h * p.input * 2 + t.cacheRead * read + t.output * p.output) / 1e6;
    usd += c;
    if (TOP_TIER.test(model)) topTier += c;
  }
  return { usd, topTierShare: usd ? topTier / usd : 0, unpriced: [...unpriced], estimated: [...estimated] };
}

module.exports = { costOf, PRICES };
