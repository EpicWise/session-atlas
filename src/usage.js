"use strict";
// The one rule for turning transcript usage into token counts, shared by the
// scanner and the timeline so every cost number in Atlas agrees.

// One API response is written as several records that repeat its usage:
// count each response once, keeping its final (largest) output count.
function addUsage(map, record) {
  const u = record.message?.usage;
  if (u && record.type === "assistant") {
    const id = record.message.id || record.requestId || record.uuid;
    const prev = map.get(id);
    if (!prev || (u.output_tokens || 0) >= (prev.u.output_tokens || 0)) map.set(id, { u, model: record.message.model });
  }
}

// One response's tokens, split the way prices are: input, cache writes
// (5 minute / 1 hour), cache reads, output.
function responseTokens(u) {
  const cc = u.cache_creation || {};
  const w1h = cc.ephemeral_1h_input_tokens || 0;
  const w5m = cc.ephemeral_5m_input_tokens ?? Math.max(0, (u.cache_creation_input_tokens || 0) - w1h);
  return {
    input: u.input_tokens || 0,
    cacheWrite5m: w5m,
    cacheWrite1h: w1h,
    cacheRead: u.cache_read_input_tokens || 0,
    output: u.output_tokens || 0,
  };
}

// Token totals per model across a map built by addUsage.
function usageByModel(map) {
  const by = {};
  for (const { u, model } of map.values()) {
    if (!model || model.startsWith("<")) continue;
    const m = (by[model] ||= { input: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0 });
    const t = responseTokens(u);
    m.input += t.input;
    m.cacheWrite5m += t.cacheWrite5m;
    m.cacheWrite1h += t.cacheWrite1h;
    m.cacheRead += t.cacheRead;
    m.output += t.output;
  }
  return by;
}

module.exports = { addUsage, usageByModel, responseTokens };
