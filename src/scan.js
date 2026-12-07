// Reads Claude Code transcripts (~/.claude/projects) into plain session records.
// Subagent transcripts are rolled up into their parent session.

const fs = require("fs");
const path = require("path");

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const SPAWN_TOOLS = new Set(["Agent", "Task"]);
const TICKET_RE = /\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/g;
const NOT_TICKETS = /^(UTF|ISO|SHA|RFC|HTTP|GPT|CVE|AES|ES|TLS|SSL|MD|H|X|P|Q|T|EIP|IPV|COVID)-/;
const TRUNK = new Set(["main", "master", "develop", "dev", "HEAD", "trunk"]);
const SPAWN_PREFIX = /^Background \(from the session that started this one\)/;

function readJsonl(file) {
  let raw;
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
    } catch {
      // Partial lines happen while a session is still being written.
    }
  }
  return out;
}

function blocks(record) {
  const c = record.message?.content;
  if (Array.isArray(c)) return c;
  if (typeof c === "string") return [{ type: "text", text: c }];
  return [];
}

// What the person actually typed: injected context and harness notices removed.
function promptText(record) {
  if (record.type !== "user" || record.isMeta) return "";
  const text = blocks(record)
    .filter(b => b.type === "text")
    .map(b => b.text)
    .join("\n")
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .trim();
  if (!text || text.startsWith("<") || text.startsWith("Base directory for this skill")) return "";
  if (text.startsWith("[Request interrupted")) return "";
  // Compaction summaries are written by the harness, not the person.
  if (text.startsWith("This session is being continued from a previous conversation")) return "";
  return text;
}

function assistantText(record) {
  if (record.type !== "assistant") return "";
  return blocks(record)
    .filter(b => b.type === "text")
    .map(b => b.text)
    .join("\n")
    .trim();
}

function oneLine(s, max) {
  s = String(s || "").replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

// --- repo + file normalisation ---------------------------------------------
// Worktrees and subagent checkouts put the same file at many paths. Resolve
// every path to "<main repo>:<path inside repo>" so they meet in the graph.

const repoCache = new Map();
const HOME = require("os").homedir();

function findRepoRoot(dir) {
  const start = dir;
  const seen = [];
  // A repo at $HOME (dotfiles) would swallow every non-repo folder: stop below it.
  while (dir && dir !== path.dirname(dir) && dir !== HOME) {
    if (repoCache.has(dir)) {
      const hit = repoCache.get(dir);
      seen.forEach(d => repoCache.set(d, hit));
      return hit;
    }
    seen.push(dir);
    const git = path.join(dir, ".git");
    let stat = null;
    try {
      stat = fs.statSync(git);
    } catch {}
    if (stat) {
      let main = dir;
      if (stat.isFile()) {
        // A worktree: ".git" points at <main>/.git/worktrees/<name>.
        const m = /gitdir:\s*(.+)/.exec(fs.readFileSync(git, "utf8"));
        if (m) {
          const idx = m[1].indexOf(`${path.sep}.git${path.sep}`);
          if (idx > 0) main = m[1].slice(0, idx);
        }
      }
      const hit = { checkout: dir, main };
      seen.forEach(d => repoCache.set(d, hit));
      return hit;
    }
    dir = path.dirname(dir);
  }
  // Not a repo (or the checkout was deleted): fall back to the known
  // ".claude/worktrees/<name>" layout, else the directory itself.
  const wt = /^(.*?)\/\.claude\/worktrees\/[^/]+/.exec(start);
  const hit = wt ? { checkout: wt[0], main: wt[1] } : { checkout: start, main: start };
  // Only the starting folder: its parents may belong to other projects.
  repoCache.set(start, hit);
  return hit;
}

function fileKey(file, cwd) {
  if (!file) return null;
  const abs = path.isAbsolute(file) ? file : path.join(cwd || "/", file);
  if (abs.includes("/scratchpad/") || abs.startsWith("/tmp/") || abs.startsWith("/private/")) return null;
  if (abs.startsWith(path.join(HOME, ".claude") + path.sep)) return null; // memory and plan files, not project work
  const repo = findRepoRoot(path.dirname(abs));
  // A deleted worktree resolves to its main repo, so drop the worktree part.
  const rel = path.relative(repo.checkout, abs).replace(/^(\.claude\/worktrees|\.worktrees|worktrees)\/[^/]+\//, "");
  if (rel.startsWith("..")) return null;
  return `${path.basename(repo.main)}:${rel}`;
}

// --- session parsing ---------------------------------------------------------

// Tools that only look things up; a session made mostly of these is research.
const READ_TOOLS = /^(Read|Grep|Glob|LS|NotebookRead|WebFetch|WebSearch|ToolSearch|TaskOutput)$|^mcp__.*(get|list|search|read|fetch|query|view)/i;

function newAcc() {
  return {
    usage: new Map(), // API message id -> { u, model }
    toolCalls: 0,
    readCalls: 0,
    spawns: 0,
    edits: new Map(),
    commits: 0,
    prsCreated: 0,
    prsMerged: 0,
  };
}

function absorbTools(record, acc, cwd) {
  for (const b of blocks(record)) {
    if (b.type !== "tool_use") continue;
    const input = b.input || {};
    acc.toolCalls++;
    if (READ_TOOLS.test(b.name)) acc.readCalls++;
    if (EDIT_TOOLS.has(b.name)) {
      const key = fileKey(input.file_path || input.notebook_path, cwd);
      if (key) acc.edits.set(key, (acc.edits.get(key) || 0) + 1);
    } else if (SPAWN_TOOLS.has(b.name)) {
      acc.spawns++;
    } else if (b.name === "Bash" && typeof input.command === "string") {
      const cmd = input.command;
      if (/\bgit\s+commit\b/.test(cmd)) acc.commits++;
      if (/\bgh\s+pr\s+create\b/.test(cmd)) acc.prsCreated++;
      if (/\bgh\s+pr\s+merge\b/.test(cmd)) acc.prsMerged++;
    }
  }
  // One API response is written as several records that repeat its usage:
  // count each response once, keeping its final (largest) output count.
  const u = record.message?.usage;
  if (u && record.type === "assistant") {
    const id = record.message.id || record.requestId || record.uuid;
    const prev = acc.usage.get(id);
    if (!prev || (u.output_tokens || 0) >= (prev.u.output_tokens || 0)) acc.usage.set(id, { u, model: record.message.model });
  }
}

// Token totals per model, split the way prices are: input, cache writes
// (5 minute / 1 hour), cache reads, output.
function usageByModel(acc) {
  const by = {};
  for (const { u, model } of acc.usage.values()) {
    if (!model || model.startsWith("<")) continue;
    const m = (by[model] ||= { input: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0 });
    const cc = u.cache_creation || {};
    const w1h = cc.ephemeral_1h_input_tokens || 0;
    const w5m = cc.ephemeral_5m_input_tokens ?? Math.max(0, (u.cache_creation_input_tokens || 0) - w1h);
    m.input += u.input_tokens || 0;
    m.cacheWrite5m += w5m;
    m.cacheWrite1h += w1h;
    m.cacheRead += u.cache_read_input_tokens || 0;
    m.output += u.output_tokens || 0;
  }
  return by;
}

function totals(acc) {
  const byModel = usageByModel(acc);
  let tokens = 0, outputTokens = 0;
  for (const m of Object.values(byModel)) {
    tokens += m.input + m.cacheWrite5m + m.cacheWrite1h + m.output;
    outputTokens += m.output;
  }
  return { tokens, outputTokens, byModel };
}

function ticketsIn(text, into) {
  for (const t of text.match(TICKET_RE) || []) {
    if (NOT_TICKETS.test(t)) continue;
    into.set(t, (into.get(t) || 0) + 1);
  }
}

function parseSession(file) {
  const records = readJsonl(file);
  if (!records.length) return null;

  const s = {
    id: path.basename(file, ".jsonl"),
    file,
    cwd: null,
    first: null,
    last: null,
    aiTitle: null,
    customTitle: null,
    firstPrompt: "",
    lastPrompt: "",
    lastAssistant: "",
    lastSpeaker: null,
    prompts: 0,
    branches: [],
    tickets: new Map(), // typed by the person, or in a branch name: these link sessions
    mentions: new Map(), // only in Claude's replies: too loose to link on
    prs: new Map(),
    models: new Set(),
    spawnedFromBackground: false,
  };
  const acc = newAcc();
  // What was said, for full-text search (kept server-side, never in the page).
  const spoken = [];
  let spokenLen = 0;
  const keep = t => {
    if (spokenLen > 3e6) return;
    spoken.push(t);
    spokenLen += t.length;
  };

  for (const r of records) {
    if (r.cwd && !s.cwd) s.cwd = r.cwd;
    if (r.timestamp) {
      if (!s.first || r.timestamp < s.first) s.first = r.timestamp;
      if (!s.last || r.timestamp > s.last) s.last = r.timestamp;
    }
    if (r.gitBranch && !TRUNK.has(r.gitBranch) && s.branches[s.branches.length - 1] !== r.gitBranch) {
      if (!s.branches.includes(r.gitBranch)) s.branches.push(r.gitBranch);
    }
    if (r.type === "ai-title" && r.aiTitle) s.aiTitle = r.aiTitle;
    if (r.type === "custom-title" && r.customTitle) s.customTitle = r.customTitle;
    if (r.type === "pr-link" && r.prUrl) {
      s.prs.set(r.prUrl, { url: r.prUrl, number: r.prNumber, repo: r.prRepository });
    }
    if (r.type === "assistant" && r.message?.model && !r.message.model.startsWith("<")) {
      s.models.add(r.message.model);
    }

    absorbTools(r, acc, r.cwd || s.cwd);

    const prompt = promptText(r);
    if (prompt) {
      s.prompts++;
      if (!s.firstPrompt) {
        s.firstPrompt = prompt;
        s.spawnedFromBackground = SPAWN_PREFIX.test(prompt);
      }
      s.lastPrompt = prompt;
      s.lastSpeaker = "user";
      keep(prompt);
      ticketsIn(prompt, s.tickets);
    }
    const said = assistantText(r);
    if (said) {
      s.lastAssistant = said;
      s.lastSpeaker = "assistant";
      keep(said);
      ticketsIn(said, s.mentions);
    }
  }

  if (!s.prompts) return null;

  // Subagents: <session>/subagents/agent-*.jsonl
  const subDir = path.join(path.dirname(file), s.id, "subagents");
  let subagents = 0;
  try {
    for (const name of fs.readdirSync(subDir)) {
      if (!name.endsWith(".jsonl")) continue;
      subagents++;
      for (const r of readJsonl(path.join(subDir, name))) {
        absorbTools(r, acc, r.cwd || s.cwd);
        if (r.gitBranch && !TRUNK.has(r.gitBranch) && !s.branches.includes(r.gitBranch)) {
          s.branches.push(r.gitBranch);
        }
      }
    }
  } catch {}

  // A ticket in the branch name is as deliberate as one typed in a prompt.
  for (const b of s.branches) ticketsIn(b.toUpperCase(), s.tickets);
  for (const t of s.tickets.keys()) s.mentions.delete(t);

  const repo = s.cwd ? findRepoRoot(s.cwd) : { main: "unknown", checkout: "unknown" };
  const firstLine = SPAWN_PREFIX.test(s.firstPrompt)
    ? s.firstPrompt.replace(SPAWN_PREFIX, "").replace(/^[:\s]+/, "")
    : s.firstPrompt;

  return {
    id: s.id,
    file: s.file,
    cwd: s.cwd,
    repo: path.basename(repo.main),
    repoPath: repo.main,
    first: s.first,
    last: s.last,
    title: oneLine(s.customTitle || s.aiTitle || firstLine, 90),
    firstPrompt: oneLine(firstLine, 240),
    lastPrompt: oneLine(s.lastPrompt, 200),
    lastAssistant: oneLine(s.lastAssistant, 240),
    endsWithQuestion: /\?\s*$/.test(s.lastAssistant.split("\n").pop() || ""),
    lastSpeaker: s.lastSpeaker,
    prompts: s.prompts,
    branches: s.branches,
    tickets: Object.fromEntries(s.tickets),
    mentions: Object.fromEntries(s.mentions),
    prs: [...s.prs.values()],
    models: [...s.models],
    spawnedFromBackground: s.spawnedFromBackground,
    searchText: spoken.join("\n"),
    subagents,
    spawns: acc.spawns,
    ...totals(acc),
    toolCalls: acc.toolCalls,
    readCalls: acc.readCalls,
    edits: Object.fromEntries(acc.edits),
    commits: acc.commits,
    prsCreated: acc.prsCreated,
    prsMerged: acc.prsMerged,
  };
}

function listSessionFiles(root) {
  const files = [];
  let projects = [];
  try {
    projects = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory());
  } catch {
    return files;
  }
  for (const p of projects) {
    const dir = path.join(root, p.name);
    for (const name of fs.readdirSync(dir)) {
      if (name.endsWith(".jsonl")) files.push(path.join(dir, name));
    }
  }
  return files;
}

// Decision logs ("*decisions*.tsv" with ts/decision/result columns) next to the
// projects these sessions ran in.
function readDecisionLogs(dirs) {
  const out = [];
  const seen = new Set();
  for (const dir of dirs) {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!/decisions.*\.tsv$/i.test(name)) continue;
      const file = path.join(dir, name);
      if (seen.has(file)) continue;
      seen.add(file);
      const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
      const head = (lines.shift() || "").split("\t");
      const col = n => head.indexOf(n);
      if (col("decision") < 0) continue;
      lines.forEach((line, i) => {
        const cells = line.split("\t");
        const decision = cells[col("decision")] || "";
        const result = col("result") >= 0 ? cells[col("result")] || "" : "";
        const tickets = new Map();
        ticketsIn(decision, tickets);
        out.push({
          file,
          row: i + 2,
          ts: col("ts") >= 0 ? cells[col("ts")] : null,
          decision: oneLine(decision, 220),
          why: oneLine(col("why") >= 0 ? cells[col("why")] : "", 220),
          result,
          open: /^open$/i.test(result.trim()),
          tickets: [...tickets.keys()],
        });
      });
    }
  }
  return out;
}

// --- parse cache ------------------------------------------------------------------
// Parsing every transcript takes seconds; most haven't changed since last time.
// Each parsed session is cached against its file's size and modified time (and
// its subagents'). The cache key includes a hash of this file, so any change to
// the parser throws the cache away.
const CACHE_FILE = path.join(HOME, ".session-atlas", "cache", "sessions.json");
const PARSER = require("crypto").createHash("sha1").update(fs.readFileSync(__filename)).digest("hex").slice(0, 12);

function signature(file) {
  const st = fs.statSync(file);
  let sig = `${st.size}:${Math.round(st.mtimeMs)}`;
  const sub = path.join(path.dirname(file), path.basename(file, ".jsonl"), "subagents");
  try {
    for (const name of fs.readdirSync(sub).sort()) {
      if (!name.endsWith(".jsonl")) continue;
      const s2 = fs.statSync(path.join(sub, name));
      sig += `|${name}:${s2.size}:${Math.round(s2.mtimeMs)}`;
    }
  } catch {}
  return sig;
}

function loadCache(file) {
  try {
    const c = JSON.parse(fs.readFileSync(file, "utf8"));
    if (c.parser === PARSER) return c.entries || {};
  } catch {}
  return {};
}

function saveCache(file, entries) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ parser: PARSER, entries }));
    fs.renameSync(tmp, file); // never leave a half-written cache behind
  } catch {}
}

function scan(root, { cache = true, cacheFile = CACHE_FILE } = {}) {
  const sessions = [];
  const before = cache ? loadCache(cacheFile) : {};
  const after = {};
  let reused = 0;
  for (const file of listSessionFiles(root)) {
    try {
      const sig = signature(file);
      const hit = before[file];
      const s = hit && hit.sig === sig ? (reused++, hit.session) : parseSession(file);
      after[file] = { sig, session: s };
      if (s) sessions.push(s);
    } catch (err) {
      console.warn(`skip ${file}: ${err.message}`);
    }
  }
  if (cache) saveCache(cacheFile, after);
  // Resuming a session from another folder leaves a copy of its transcript in
  // each project folder, under the same id. Keep the copy that ran last.
  const latest = new Map();
  for (const s of sessions) {
    const prev = latest.get(s.id);
    if (!prev || String(s.last).localeCompare(String(prev.last)) > 0) latest.set(s.id, s);
  }
  sessions.length = 0;
  sessions.push(...latest.values());
  sessions.sort((a, b) => String(b.last).localeCompare(String(a.last)));
  const dirs = new Set();
  sessions.forEach(s => {
    if (s.cwd) dirs.add(s.cwd);
    if (s.repoPath) dirs.add(s.repoPath);
  });
  return { sessions, decisions: readDecisionLogs(dirs), reused };
}

module.exports = { scan, parseSession };
