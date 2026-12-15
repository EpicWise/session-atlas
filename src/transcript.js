// Turns one transcript (and its subagents) into a readable conversation:
// prompts, replies, tool calls with their results, and links to subagents.

const fs = require("fs");
const path = require("path");

const MAX_OUTPUT = 4000;
const MAX_INPUT = 1500;

function readJsonl(file) {
  let raw = "";
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const line of raw.split("\n")) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch {}
  }
  return out;
}

const clip = (s, n) => (s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more characters)` : s);

function resultText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map(b => (b.type === "text" ? b.text : b.type === "image" ? "[image]" : ""))
    .filter(Boolean)
    .join("\n");
}

// The one-line gist of a tool call, so a list of calls reads like a log.
function toolSummary(name, input = {}) {
  const pick = input.file_path || input.notebook_path || input.path || input.pattern || input.url || input.query || input.command || input.description || input.prompt || input.skill;
  return pick ? String(pick).replace(/\s+/g, " ").slice(0, 160) : "";
}

const SYSTEM_TAG = /^\s*<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|task-notification|bash-input|bash-stdout|bash-stderr)>/;

// Records → display items. Tool results are attached to the call that asked for them.
function toItems(records) {
  const items = [];
  const calls = new Map();
  let lastEntry = null; // uuid of the last message entry seen, for "branch from here"
  for (const r of records) {
    if (r.type !== "user" && r.type !== "assistant") continue;
    const before = lastEntry;
    if (r.uuid && !r.isSidechain) lastEntry = r.uuid;
    const content = Array.isArray(r.message?.content)
      ? r.message.content
      : typeof r.message?.content === "string"
        ? [{ type: "text", text: r.message.content }]
        : [];
    for (const b of content) {
      if (r.type === "user" && b.type === "tool_result") {
        const call = calls.get(b.tool_use_id);
        if (call) {
          call.output = clip(resultText(b.content), MAX_OUTPUT);
          call.isError = Boolean(b.is_error);
        }
        continue;
      }
      if (b.type === "text" && b.text) {
        if (r.type === "user") {
          if (r.isMeta) continue;
          const text = b.text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
          if (!text || text.startsWith("[Request interrupted")) {
            if (text) items.push({ kind: "notice", text: "Interrupted by you", ts: r.timestamp });
            continue;
          }
          if (SYSTEM_TAG.test(text) || text.startsWith("Base directory for this skill")) {
            items.push({ kind: "notice", text: text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300), ts: r.timestamp });
          } else if (text.startsWith("This session is being continued from a previous conversation")) {
            items.push({ kind: "notice", text: "Context was compacted here; earlier turns were summarised.", ts: r.timestamp });
          } else {
            items.push({ kind: "user", text, ts: r.timestamp, uuid: r.uuid, forkAt: before });
          }
        } else {
          const last = items[items.length - 1];
          // One reply is stored as several records; keep it as one bubble.
          if (last && last.kind === "assistant" && last.msgId === r.message?.id) last.text += "\n\n" + b.text;
          else items.push({ kind: "assistant", text: b.text, ts: r.timestamp, uuid: r.uuid, msgId: r.message?.id, model: r.message?.model });
        }
      } else if (b.type === "tool_use" && r.type === "assistant") {
        const call = {
          kind: "tool",
          id: b.id,
          name: b.name,
          summary: toolSummary(b.name, b.input),
          input: clip(JSON.stringify(b.input ?? {}, null, 2), MAX_INPUT),
          output: null,
          isError: false,
          ts: r.timestamp,
        };
        calls.set(b.id, call);
        items.push(call);
      }
    }
  }
  return items.map(({ msgId, ...rest }) => rest);
}

function subagentsOf(file) {
  const dir = path.join(path.dirname(file), path.basename(file, ".jsonl"), "subagents");
  let names = [];
  try {
    names = fs.readdirSync(dir).filter(n => n.endsWith(".jsonl"));
  } catch {
    return [];
  }
  return names.map(name => {
    const id = name.replace(/^agent-/, "").replace(/\.jsonl$/, "");
    let meta = {};
    try {
      meta = JSON.parse(fs.readFileSync(path.join(dir, name.replace(/\.jsonl$/, ".meta.json")), "utf8")) || {};
    } catch {}
    if (typeof meta !== "object") meta = {};
    const field = k => meta[k] ?? null;
    return {
      id,
      file: path.join(dir, name),
      toolUseId: field("toolUseId"),
      type: meta.agentType || "subagent",
      description: field("description"),
      parentAgentId: field("parentAgentId"),
      teamName: field("teamName"),
      taskKind: field("taskKind"),
      spawnedAgentType: field("spawnedAgentType"),
      name: field("name"),
      model: field("model"),
      color: field("color"),
      finished: field("finished"),
      requestShape: field("requestShape"),
    };
  });
}

function transcript(file) {
  const items = toItems(readJsonl(file));
  const subs = subagentsOf(file);
  const bySpawn = new Map(subs.filter(s => s.toolUseId).map(s => [s.toolUseId, s]));
  for (const it of items) {
    if (it.kind === "tool" && bySpawn.has(it.id)) {
      const s = bySpawn.get(it.id);
      it.subagent = { id: s.id, type: s.type, description: s.description };
    }
  }
  const stat = fs.statSync(file);
  return {
    items,
    subagents: subs.map(({ file, ...s }) => s),
    size: stat.size,
    // Written to in the last 2 minutes: probably still open in a terminal.
    active: Date.now() - stat.mtimeMs < 120000,
  };
}

function subagentTranscript(file, agentId) {
  const sub = subagentsOf(file).find(s => s.id === agentId);
  if (!sub) return null;
  return { ...sub, file: undefined, items: toItems(readJsonl(sub.file)) };
}

module.exports = { transcript, subagentTranscript, subagentsOf, toItems, toolSummary, readJsonl };
