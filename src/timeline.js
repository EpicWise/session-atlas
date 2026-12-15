"use strict";
// One session as a timeline: who worked (the lead and every subagent or
// teammate), when, on what, and what it cost. Built on demand for one session.

const fs = require("fs");
const path = require("path");
const { readJsonl, toolSummary, subagentsOf } = require("./transcript");
const { addUsage, responseTokens, usageByModel } = require("./usage");
const { costOf } = require("./pricing");

const SPAWN_TOOLS = new Set(["Agent", "Task"]);
const MAX_TEXT = 120;

const blocksOf = r => (Array.isArray(r.message?.content) ? r.message.content : []);
const realModel = m => Boolean(m) && !m.startsWith("<");
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

// The first thing an agent was asked, as one line (harness notices skipped).
function firstPrompt(records) {
  for (const r of records) {
    if (r.type !== "user" || r.isMeta) continue;
    const c = r.message?.content;
    const raw = typeof c === "string" ? c : Array.isArray(c) ? c.filter(b => b.type === "text").map(b => b.text).join("\n") : "";
    const text = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
    if (text && !text.startsWith("<")) return text.split("\n")[0].trim();
  }
  return "";
}

const isTeammate = meta => meta.taskKind === "in_process_teammate";

const textOf = c => (typeof c === "string" ? c : Array.isArray(c) ? c.filter(b => b?.type === "text").map(b => b.text).join("\n") : "");
const msOf = r => (r.timestamp ? Date.parse(r.timestamp) : NaN);

// When each subagent reported back to whoever spawned it: spawn tool-use id ->
// sorted times (ms). Only records in the spawner's own file count.
//  - foreground: the tool_result for the spawn (not the "Async agent launched" ack)
//  - background: each delivered <task-notification> user message naming the spawn
// queue-operation records are only the enqueue, never the delivery.
function handbacksOf(sources, bySpawn) {
  const spawner = new Map(); // spawn id -> agent id whose file made the call
  const found = []; // { id, agent, ms }
  for (const src of sources) {
    const answered = new Set();
    for (const r of src.records) {
      if (r.type === "assistant") {
        for (const b of blocksOf(r)) if (b.type === "tool_use" && bySpawn.has(b.id) && !spawner.has(b.id)) spawner.set(b.id, src.id);
      }
      if (r.type !== "user") continue;
      const ms = msOf(r);
      if (Number.isNaN(ms)) continue;
      for (const b of blocksOf(r)) {
        if (b.type !== "tool_result" || !bySpawn.has(b.tool_use_id) || answered.has(b.tool_use_id)) continue;
        if (textOf(b.content).trimStart().startsWith("Async agent launched")) continue;
        answered.add(b.tool_use_id);
        found.push({ id: b.tool_use_id, agent: src.id, ms });
      }
      const text = textOf(r.message?.content);
      if (!text.includes("<task-notification>")) continue;
      for (const [, id] of text.matchAll(/<tool-use-id>([^<]*)<\/tool-use-id>/g)) {
        if (bySpawn.has(id)) found.push({ id, agent: src.id, ms });
      }
    }
  }
  const out = new Map(); // spawn id -> { parent, times }
  for (const h of found) {
    if (spawner.get(h.id) !== h.agent) continue;
    if (!out.has(h.id)) out.set(h.id, { parent: h.agent, times: [] });
    out.get(h.id).times.push(h.ms);
  }
  for (const v of out.values()) v.times.sort((a, b) => a - b);
  return out;
}

// Split an agent's record times at each handback: records at or before
// handback k belong to span k; records after the last one form an open span.
function spansOf(times, handbacks) {
  const groups = [];
  let k = 0;
  let cur = null;
  const sorted = [...times].sort((a, b) => a - b);
  for (const ms of sorted) {
    let g = k;
    while (g < handbacks.length && ms > handbacks[g]) g++;
    if (!cur || g !== k) {
      cur = { start: ms, end: ms };
      groups.push(cur);
      k = g;
    } else cur.end = ms;
  }
  const last = sorted.length ? sorted[sorted.length - 1] : -Infinity;
  const closed = handbacks.length > 0 && last <= handbacks[handbacks.length - 1];
  return { groups, closed };
}

function timeline(file) {
  const subs = subagentsOf(file);
  const bySpawn = new Map(subs.filter(s => s.toolUseId).map(s => [s.toolUseId, s.id]));
  const sources = [
    { id: "lead", file, meta: null, records: readJsonl(file) },
    ...subs.map(s => ({ id: s.id, file: s.file, meta: s, records: readJsonl(s.file) })),
  ];

  let first = Infinity;
  let last = -Infinity;
  for (const src of sources) {
    for (const r of src.records) {
      const ms = r.timestamp ? Date.parse(r.timestamp) : NaN;
      if (Number.isNaN(ms)) continue;
      if (ms < first) first = ms;
      if (ms > last) last = ms;
    }
  }
  if (first === Infinity) first = last = 0;
  const sec = ms => Math.round((ms - first) / 100) / 10;
  const duration = sec(last);

  const handbacks = handbacksOf(sources, bySpawn);

  // One usage map for the whole session, the same way the scan counts it, so
  // the totals agree; each response is owned by the file it first appears in.
  const usage = new Map();
  const owner = new Map(); // response id -> { agent, t }
  const events = [];
  const agents = [];

  for (const src of sources) {
    const meta = src.meta;
    const back = meta && !isTeammate(meta) ? handbacks.get(meta.toolUseId) : null;
    const times = [];
    for (const r of src.records) {
      const ms = msOf(r);
      if (!Number.isNaN(ms)) times.push(ms);
    }
    const { groups, closed } = spansOf(times, back ? back.times : []);
    const spans = groups.map(g => ({ start: sec(g.start), end: sec(g.end) }));
    if (meta) for (const sp of spans) events.push({ t: sp.start, agent: src.id, kind: "start" });

    const seenTools = new Set();
    let tools = 0;
    let model = null;
    for (const r of src.records) {
      const ms = msOf(r);
      const t = Number.isNaN(ms) ? null : sec(ms);
      if (r.type !== "assistant") continue;
      if (realModel(r.message?.model)) model = r.message.model;
      const rid = r.message?.id || r.requestId || r.uuid;
      if (r.message?.usage && !owner.has(rid)) owner.set(rid, { agent: src.id, t });
      addUsage(usage, r);
      for (const b of blocksOf(r)) {
        if (b.type !== "tool_use" || seenTools.has(b.id)) continue;
        seenTools.add(b.id);
        tools++;
        if (t === null) continue;
        const input = b.input || {};
        if (SPAWN_TOOLS.has(b.name)) {
          events.push({ t, agent: src.id, kind: "spawn", target: bySpawn.get(b.id) ?? null, text: String(input.description || "") });
        } else {
          const summary = toolSummary(b.name, input);
          events.push({ t, agent: src.id, kind: "tool", text: cut(summary ? `${b.name}: ${summary}` : b.name, MAX_TEXT) });
        }
      }
    }

    if (!meta) {
      agents.push({ id: "lead", role: "Lead", type: "lead", model, parent: null, team: null, color: null, spans: [{ start: 0, end: duration }], usd: 0, tools, finished: null });
      continue;
    }
    const teammate = isTeammate(meta);
    agents.push({
      id: src.id,
      role: String((teammate && meta.name) || meta.description || firstPrompt(src.records) || "Subagent"),
      type: teammate ? meta.spawnedAgentType || meta.type : meta.type,
      model: model || meta.model,
      parent: meta.parentAgentId || (teammate ? null : "lead"),
      team: meta.teamName,
      color: meta.color,
      spans,
      usd: 0,
      tools,
      finished: typeof meta.finished === "boolean" ? meta.finished : closed,
    });
    for (const sp of spans) events.push({ t: sp.end, agent: src.id, kind: "end" });
    if (back) for (const ms of back.times) events.push({ t: sec(ms), agent: src.id, kind: "handback", target: back.parent });
  }

  // Price each response on its own, at the first record that carried it.
  const byId = new Map(agents.map(a => [a.id, a]));
  for (const [rid, { u, model }] of usage) {
    if (!realModel(model)) continue;
    const { agent, t } = owner.get(rid);
    const usd = costOf({ [model]: responseTokens(u) }).usd;
    byId.get(agent).usd += usd;
    if (t !== null) events.push({ t, agent, kind: "cost", usd });
  }

  // Sort by time; ties keep file order (lead, then subagents) and record order.
  const order = new Map(sources.map((s, i) => [s.id, i]));
  const indexed = events.map((e, i) => ({ e, i }));
  indexed.sort((a, b) => a.e.t - b.e.t || order.get(a.e.agent) - order.get(b.e.agent) || a.i - b.i);

  let active = false;
  for (const src of sources) {
    try {
      if (Date.now() - fs.statSync(src.file).mtimeMs < 120000) active = true;
    } catch {}
  }
  agents[0].finished = !active;

  return {
    session: path.basename(file, ".jsonl"),
    startedAt: new Date(first).toISOString(),
    endedAt: new Date(last).toISOString(),
    duration,
    active,
    topTierShare: costOf(usageByModel(usage)).topTierShare,
    agents,
    events: indexed.map(x => x.e),
  };
}

module.exports = { timeline };
