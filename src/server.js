// Local server: serves the dashboard, reads transcripts on demand, and lets the
// person continue a session (in Terminal, or in the page through the Agent SDK).
//
// It binds to 127.0.0.1 only. Every API call needs the per-run token embedded in
// the page, the Host header must be local (blocks DNS rebinding), and POSTs from
// another origin are refused. Chat runs keep manual permission prompts: nothing
// here can skip them.

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const { transcript, subagentTranscript } = require("./transcript");
const { timeline } = require("./timeline");
const { parseSession } = require("./scan");
const { runChat } = require("./chat");
const version = require("./version");

const PERMISSION_TIMEOUT = 10 * 60 * 1000;

const shellQuote = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
const appleQuote = s => `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

function readBody(req, limit = 200_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", c => {
      size += c.length;
      if (size > limit) {
        reject(new Error("body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch {
        reject(new Error("bad json"));
      }
    });
    req.on("error", reject);
  });
}

// The page only knows sessions from the last build; a fork made from the page
// is a new transcript, so shape it like the others.
function clientSession(s) {
  return {
    id: s.id,
    title: s.title,
    repo: s.repo,
    cwd: s.cwd,
    first: s.first,
    last: s.last,
    prompts: s.prompts,
    tokens: s.tokens,
    subagents: s.subagents,
    commits: s.commits,
    prs: s.prs,
    edits: Object.keys(s.edits).length,
    files: Object.keys(s.edits).slice(0, 12),
    branches: s.branches,
    tickets: Object.keys(s.tickets).slice(0, 8),
    firstPrompt: s.firstPrompt,
    lastPrompt: s.lastPrompt,
    lastAssistant: s.lastAssistant,
    lastSpeaker: s.lastSpeaker,
    file: s.file,
    spawnedFrom: null,
    cluster: null,
    why: [],
  };
}

function findTranscript(projectsDir, id) {
  for (const dir of fs.readdirSync(projectsDir)) {
    const file = path.join(projectsDir, dir, `${id}.jsonl`);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

// Full-text search over what was said in each session. A few MB of text, so a
// straight scan per query is fast enough; no index needed.
function searchText(index, sessionsById, q, limit = 25) {
  const needle = q.toLowerCase().trim();
  const tokens = needle.split(/\s+/).filter(t => t.length > 1);
  if (!tokens.length) return [];
  const hits = [];
  for (const [id, doc] of index) {
    if (!tokens.every(t => doc.lower.includes(t))) continue;
    const phrase = doc.lower.indexOf(needle);
    const at = phrase >= 0 ? phrase : doc.lower.indexOf(tokens[0]);
    let count = 0;
    for (let i = doc.lower.indexOf(tokens[0]); i >= 0 && count < 999; i = doc.lower.indexOf(tokens[0], i + 1)) count++;
    const from = Math.max(0, at - 90);
    const to = Math.min(doc.text.length, at + needle.length + 110);
    const snippet = (from ? "…" : "") + doc.text.slice(from, to).replace(/\s+/g, " ").trim() + (to < doc.text.length ? "…" : "");
    const last = sessionsById(id)?.last || "";
    hits.push({ id, snippet, count, phrase: phrase >= 0, last });
  }
  hits.sort((a, b) => b.phrase - a.phrase || b.count - a.count || String(b.last).localeCompare(String(a.last)));
  return hits.slice(0, limit);
}

function serve({ model, html, port = 4317, projectsDir, onRebuild, onRestart, texts = new Map() }) {
  const index = new Map([...texts].map(([id, text]) => [id, { text, lower: text.toLowerCase() }]));
  const token = crypto.randomBytes(24).toString("hex");
  let state = { model, html: html(model, token) };
  const sessionOf = id => state.model.sessions.find(s => s.id === id);
  const runs = new Map(); // sessionId -> AbortController
  const pending = new Map(); // permission request id -> { resolve, timer }

  const send = (res, status, body, type = "application/json") => {
    res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
    res.end(type === "application/json" ? JSON.stringify(body) : body);
  };

  const server = http.createServer(async (req, res) => {
    const host = String(req.headers.host || "");
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) return send(res, 403, { error: "bad host" });
    const url = new URL(req.url, `http://${host}`);

    if (url.pathname === "/" && req.method === "GET") return send(res, 200, state.html, "text/html; charset=utf-8");

    if (!url.pathname.startsWith("/api/")) return send(res, 404, { error: "not found" });
    const given = req.headers["x-atlas-token"] || url.searchParams.get("token");
    if (given !== token) return send(res, 401, { error: "bad token" });
    if (req.method === "POST" && req.headers.origin && req.headers.origin !== `http://${host}`) {
      return send(res, 403, { error: "bad origin" });
    }

    let m;
    if ((m = /^\/api\/session\/([\w-]+)$/.exec(url.pathname))) {
      const s = sessionOf(m[1]);
      if (!s) return send(res, 404, { error: "unknown session" });
      return send(res, 200, { ...transcript(s.file), running: runs.has(s.id) });
    }
    if ((m = /^\/api\/session\/([\w-]+)\/timeline$/.exec(url.pathname))) {
      const s = sessionOf(m[1]);
      if (!s) return send(res, 404, { error: "unknown session" });
      return send(res, 200, timeline(s.file));
    }
    if (url.pathname === "/api/version") {
      const cur = version.current();
      const latest = await version.latest(cur.repo, { force: url.searchParams.get("check") === "1" });
      const updateAvailable = Boolean(latest && latest.version && version.newer(latest.version, cur.version));
      return send(res, 200, {
        current: cur,
        latest,
        updateAvailable,
        updatable: updateAvailable ? version.updatable() : null,
        canRestart: typeof process.execve === "function",
      });
    }
    if (url.pathname === "/api/search") {
      const q = String(url.searchParams.get("q") || "").slice(0, 200);
      return send(res, 200, { hits: searchText(index, sessionOf, q) });
    }
    if ((m = /^\/api\/session\/([\w-]+)\/subagent\/([\w-]+)$/.exec(url.pathname))) {
      const s = sessionOf(m[1]);
      const sub = s && subagentTranscript(s.file, m[2]);
      return sub ? send(res, 200, sub) : send(res, 404, { error: "unknown subagent" });
    }
    if ((m = /^\/api\/session\/([\w-]+)\/live$/.exec(url.pathname))) {
      // Server-sent events: "changed" whenever the transcript grows, so the page
      // follows a session you are still running in a terminal.
      const s = sessionOf(m[1]);
      if (!s) return send(res, 404, { error: "unknown session" });
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write(": live\n\n");
      // Subagents write to <dir>/<id>/subagents/, which may not exist yet: watch
      // it once it appears (noticed via the main file, the session folder or the
      // project folder). Every watcher feeds the same debounce.
      let timer = null;
      let closed = false;
      const changed = () => {
        clearTimeout(timer);
        timer = setTimeout(() => res.write(`event: changed\ndata: ${Date.now()}\n\n`), 400);
      };
      const watchers = new Map(); // path -> fs.FSWatcher
      const watch = (p, fn) => {
        if (closed || watchers.has(p)) return true;
        try {
          const w = fs.watch(p, fn);
          w.on("error", () => {});
          watchers.set(p, w);
          return true;
        } catch {
          return false; // not there (yet)
        }
      };
      const sessionDir = path.join(path.dirname(s.file), s.id);
      const subDir = path.join(sessionDir, "subagents");
      const follow = (announce = true) => {
        if (watchers.has(subDir)) return;
        if (watch(subDir, changed)) {
          if (announce) changed(); // a new folder may already hold a file
          return;
        }
        watch(sessionDir, () => follow());
      };
      watch(s.file, () => {
        follow();
        changed();
      });
      watch(path.dirname(s.file), (_e, name) => {
        if (!name || name === s.id) follow();
      });
      follow(false);
      const ping = setInterval(() => res.write(": ping\n\n"), 25000);
      req.on("close", () => {
        closed = true;
        for (const w of watchers.values()) w.close();
        clearInterval(ping);
        clearTimeout(timer);
      });
      return;
    }

    if (req.method !== "POST") return send(res, 404, { error: "not found" });
    let body;
    try {
      body = await readBody(req);
    } catch (err) {
      return send(res, 400, { error: err.message });
    }

    if ((m = /^\/api\/session\/([\w-]+)\/terminal$/.exec(url.pathname))) {
      // Resume in a real Terminal window. A session that is still being written
      // elsewhere is forked so two processes never append to one transcript.
      const s = sessionOf(m[1]);
      if (!s) return send(res, 404, { error: "unknown session" });
      const active = transcript(s.file).active;
      const cmd = `${s.cwd ? `cd ${shellQuote(s.cwd)} && ` : ""}claude --resume ${s.id}${active ? " --fork-session" : ""}`;
      if (process.platform !== "darwin" || body.dry) return send(res, 200, { opened: false, command: cmd, forked: active });
      execFile(
        "osascript",
        ["-e", `tell application "Terminal" to do script ${appleQuote(cmd)}`, "-e", 'tell application "Terminal" to activate'],
        err => (err ? send(res, 500, { error: err.message, command: cmd }) : send(res, 200, { opened: true, command: cmd, forked: active }))
      );
      return;
    }

    if ((m = /^\/api\/session\/([\w-]+)\/chat$/.exec(url.pathname))) {
      const s = sessionOf(m[1]);
      if (!s) return send(res, 404, { error: "unknown session" });
      const message = String(body.message || "").trim();
      if (!message) return send(res, 400, { error: "empty message" });
      if (runs.has(s.id)) return send(res, 409, { error: "this session is already running from the page" });

      // Branching from an earlier prompt, or a session still open in a terminal,
      // always goes to a copy.
      const at = typeof body.at === "string" && /^[\w-]{8,}$/.test(body.at) ? body.at : null;
      const fork = Boolean(body.fork) || Boolean(at) || transcript(s.file).active;

      res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      const emit = ev => res.writableEnded || res.write(JSON.stringify(ev) + "\n");
      const abortController = new AbortController();
      runs.set(s.id, abortController);
      const mine = new Set();
      res.on("close", () => {
        // The page went away: stop the run and refuse anything still waiting.
        abortController.abort();
        for (const id of mine) pending.get(id)?.resolve("deny");
      });

      const ask = ({ toolName, input, blockedPath }) =>
        new Promise(resolve => {
          const id = crypto.randomUUID();
          mine.add(id);
          const timer = setTimeout(() => done("deny"), PERMISSION_TIMEOUT);
          const done = answer => {
            clearTimeout(timer);
            pending.delete(id);
            mine.delete(id);
            emit({ type: "permission_done", id, answer });
            resolve(answer);
          };
          pending.set(id, { resolve: done });
          emit({ type: "permission", id, toolName, input: JSON.stringify(input ?? {}, null, 2).slice(0, 4000), blockedPath: blockedPath || null });
        });

      emit({ type: "start", fork, at });
      try {
        let newId = null;
        await runChat({
          sessionId: s.id,
          cwd: s.cwd || undefined,
          message,
          fork,
          at,
          abortController,
          ask,
          emit: ev => {
            if (ev.type === "init") newId = ev.sessionId;
            emit(ev);
          },
        });
        // A fork is a new transcript the page hasn't seen: add it.
        if (newId && newId !== s.id && projectsDir) {
          const file = findTranscript(projectsDir, newId);
          const parsed = file && parseSession(file);
          if (parsed) {
            const cs = clientSession(parsed);
            state.model.sessions.unshift(cs);
            index.set(cs.id, { text: parsed.searchText, lower: parsed.searchText.toLowerCase() });
            emit({ type: "session", session: cs });
          }
        }
      } catch (err) {
        emit({ type: "error", error: abortController.signal.aborted ? "Stopped." : String(err.message || err) });
      } finally {
        runs.delete(s.id);
        emit({ type: "end" });
        res.end();
      }
      return;
    }

    if ((m = /^\/api\/session\/([\w-]+)\/stop$/.exec(url.pathname))) {
      runs.get(m[1])?.abort();
      return send(res, 200, { ok: true });
    }

    if ((m = /^\/api\/permission\/([\w-]+)$/.exec(url.pathname))) {
      const p = pending.get(m[1]);
      if (!p) return send(res, 404, { error: "no such request (already answered or expired)" });
      const answer = ["allow", "always", "deny"].includes(body.answer) ? body.answer : "deny";
      p.resolve(answer);
      return send(res, 200, { ok: true });
    }

    // Refresh: restart in place so new code, UI and sessions are all picked up.
    // Where the runtime can't restart itself, re-scan sessions and re-read the page.
    const refresh = async () => {
      if (onRestart && onRestart(server)) return "restarting";
      const next = await onRebuild(index);
      state = { model: next.model || next, html: next.html ? next.html(next.model, token) : html(next, token) };
      return "rescanned";
    };
    if (url.pathname === "/api/reload") {
      if (runs.size) return send(res, 409, { error: "A message is still running from the page. Stop it or wait, then refresh." });
      const willRestart = typeof process.execve === "function" && Boolean(onRestart);
      if (!willRestart) {
        await refresh();
        return send(res, 200, { ok: true, mode: "rescanned" });
      }
      send(res, 200, { ok: true, mode: "restarting" });
      // Let the response reach the page before the process is replaced.
      setTimeout(() => refresh().catch(err => console.error("Refresh failed:", err)), 150);
      return;
    }
    if (url.pathname === "/api/update") {
      if (runs.size) return send(res, 409, { error: "A message is still running from the page. Stop it or wait, then update." });
      let result;
      try {
        result = version.update();
      } catch (err) {
        return send(res, 400, { error: String(err.message || err) });
      }
      if (!(typeof process.execve === "function" && onRestart)) {
        await refresh();
        return send(res, 200, { ok: true, ...result, mode: "rescanned" });
      }
      send(res, 200, { ok: true, ...result, mode: "restarting" });
      setTimeout(() => refresh().catch(err => console.error("Refresh after update failed:", err)), 150);
      return;
    }

    if (url.pathname === "/api/rebuild" && onRebuild) {
      const next = await onRebuild(index);
      state = { model: next, html: html(next, token) };
      return send(res, 200, { ok: true, sessions: next.sessions.length });
    }
    return send(res, 404, { error: "not found" });
  });

  server.listen(port, "127.0.0.1", () => {
    console.log(`Session Atlas running at http://127.0.0.1:${port}  (Ctrl+C to stop)`);
  });
  return server;
}

module.exports = { serve, searchText };
