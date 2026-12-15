#!/usr/bin/env node
// Session Atlas: scan local agent transcripts, build the idea graph, write one HTML file.
//
//   session-atlas [--projects ~/.claude/projects] [--out ./session-atlas.html] [--archive] [--open]
//   session-atlas serve [--port 4317] [--archive] [--open] [--no-update-check]   (adds transcripts, chat, refresh)

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { scan } = require("../src/scan");
const { build } = require("../src/graph");
const { render } = require("../src/render");
const { prStates } = require("../src/github");

const args = process.argv.slice(2);
const flag = name => args.includes(`--${name}`);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const projects = path.resolve(opt("projects", path.join(os.homedir(), ".claude", "projects")));
const out = path.resolve(opt("out", path.join(process.cwd(), "session-atlas.html")));
const archiveDir = path.resolve(opt("archive-dir", path.join(os.homedir(), ".session-atlas", "archive", "claude")));

// Copy transcripts somewhere Claude Code's cleanup can't reach. Only new or
// grown files are copied; nothing is ever deleted from the archive.
function archive(from, to) {
  let copied = 0;
  let total = 0;
  const walk = (src, dst) => {
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
      const s = path.join(src, e.name);
      const d = path.join(dst, e.name);
      if (e.isDirectory()) walk(s, d);
      else if (e.name.endsWith(".jsonl") || e.name.endsWith(".meta.json")) {
        const st = fs.statSync(s);
        let dt = null;
        try {
          dt = fs.statSync(d);
        } catch {}
        if (e.name.endsWith(".jsonl") && path.basename(src) !== "subagents") total++;
        if (dt && dt.size >= st.size && dt.mtimeMs >= st.mtimeMs) continue;
        fs.mkdirSync(dst, { recursive: true });
        fs.copyFileSync(s, d);
        copied++;
      }
    }
  };
  walk(from, to);
  // Count what the archive holds, including sessions Claude Code already deleted.
  total = 0;
  for (const p of fs.readdirSync(to, { withFileTypes: true })) {
    if (!p.isDirectory()) continue;
    total += fs.readdirSync(path.join(to, p.name)).filter(n => n.endsWith(".jsonl")).length;
  }
  return { copied, total, dir: to.replace(os.homedir(), "~") };
}

// Styles are generated from the classes the UI uses, so rebuild them whenever
// a UI file is newer than the stylesheet (for example after an update).
function css() {
  const root = path.join(__dirname, "..");
  const file = path.join(root, "dist", "atlas.css");
  const sources = ["src/render.js", "src/client.js", "src/help.js", "src/floor.js", "src/input.css", "tailwind.config.js"].map(f => path.join(root, f));
  const built = fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0;
  if (!built || sources.some(f => fs.existsSync(f) && fs.statSync(f).mtimeMs > built)) {
    console.log("Building styles…");
    execFileSync(process.execPath, [require.resolve("tailwindcss/lib/cli.js"), "-i", "src/input.css", "-o", "dist/atlas.css", "--minify"], {
      cwd: path.join(__dirname, ".."),
      stdio: "inherit",
    });
  }
  return fs.readFileSync(file, "utf8");
}

function buildModel() {
  const t0 = Date.now();
  let source = projects;
  let archived = null;
  if (flag("archive")) {
    archived = archive(projects, archiveDir);
    source = archiveDir;
    console.log(`Archived ${archived.copied} new/updated files → ${archived.dir} (${archived.total} sessions kept)`);
  }
  const data = scan(source);
  console.log(`Scanned ${data.sessions.length} sessions, ${data.decisions.length} decisions (${Date.now() - t0} ms)`);
  let prs = {};
  if (!flag("no-gh")) {
    const m = prStates(data.sessions);
    prs = { merged: m.merged, open: m.open, closed: m.closed };
    console.log(`PRs via gh: ${m.merged.size} merged, ${m.open.size} open, ${m.closed.size} closed across ${m.reposChecked}/${m.reposTotal} repos`);
  }
  const model = build(data, prs);
  // Conversation text stays on the server for search; it is never put in the page.
  model.texts = new Map(data.sessions.map(s => [s.id, s.searchText || ""]));
  console.log(`Graph: ${model.graph.nodes} nodes, ${model.graph.edges} edges → ${model.clusters.length} idea clusters`);
  return { model, archived };
}

const { current: currentVersion } = require("../src/version");
if (flag("no-update-check")) process.env.ATLAS_NO_UPDATE_CHECK = "1";
const running = currentVersion();
console.log(`Session Atlas v${running.version}${running.ahead ? `+${running.ahead}` : ""}${running.commit ? ` (${running.commit}${running.dirty ? ", local changes" : ""})` : ""}`);
const styles = css();

if (args[0] === "serve") {
  // Local server: same dashboard, plus transcripts read on demand and live updates.
  const { serve } = require("../src/server");
  let archived = null;
  const first = buildModel();
  archived = first.archived;
  const server = serve({
    model: first.model,
    port: Number(opt("port", 4317)),
    projectsDir: projects,
    html: (model, token) => render(model, { css: css(), archive: archived, token, version: currentVersion() }),
    texts: first.model.texts,
    // Refresh from the page: replace this process with a fresh one (same PID and
    // terminal), so new code, UI and sessions are all loaded. Needs Node's
    // process.execve; without it the server re-scans in place instead.
    onRestart: srv => {
      if (typeof process.execve !== "function") return false;
      console.log("Restarting to load the latest code and sessions…");
      srv.closeAllConnections?.();
      srv.close();
      process.execve(process.execPath, [process.execPath, ...process.argv.slice(1)], { ...process.env, ATLAS_RESTARTED: "1" });
      return true;
    },
    onRebuild: async index => {
      const next = buildModel().model;
      index.clear();
      for (const [id, text] of next.texts) index.set(id, { text, lower: text.toLowerCase() });
      return next;
    },
  });
  if (flag("open") && !process.env.ATLAS_RESTARTED) server.on("listening", () => execFileSync("open", [`http://127.0.0.1:${server.address().port}`]));
} else {
  const { model, archived } = buildModel();
  fs.writeFileSync(out, render(model, { css: styles, archive: archived, version: running }));
  fs.writeFileSync(out.replace(/\.html$/, "") + ".graph.json", JSON.stringify(model.fullGraph));
  console.log(`Wrote ${out}`);
  if (flag("open")) execFileSync("open", [out]);
}
