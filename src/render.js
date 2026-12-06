// Renders the single-file dashboard: Tailwind CSS + data + client script inlined.

const fs = require("fs");
const path = require("path");
const { helpButton } = require("./help");

const ICON = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>',
  graph: '<circle cx="6" cy="6" r="3"/><circle cx="18" cy="8" r="3"/><circle cx="10" cy="18" r="3"/><path d="M8.5 7.5l7 .5M7.5 8.5l1.5 7M16 10.5l-4 5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  archive: '<path d="M21 8v13H3V8"/><path d="M1 3h22v5H1z"/><path d="M10 12h4"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
};
const icon = (name, cls = "w-[18px] h-[18px]") =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`;

const esc = v => String(v ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

function render(model, { css, archive, token = null, version = null }) {
  const client = fs.readFileSync(path.join(__dirname, "client.js"), "utf8");
  const { fullGraph, texts, ...data } = model;
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  const k = model.kpis;
  const span = `${new Date(k.firstSeen).toLocaleDateString("en", { month: "short", day: "numeric" })} → ${new Date(k.lastSeen).toLocaleDateString("en", { month: "short", day: "numeric" })}`;

  const banner = archive
    ? `<strong class="font-semibold">${archive.total} sessions archived.</strong> <span class="text-muted">Claude Code deletes transcripts after 30 days by default. Copies in ${esc(archive.dir)} stay.</span>`
    : `<strong class="font-semibold">Not archived yet.</strong> <span class="text-muted">Claude Code deletes transcripts after 30 days by default. Run with <code class="font-mono text-xs">--archive</code> to keep copies.</span>`;

  const noise = model.noise.length
    ? `${model.noise.map(n => esc(n.label)).join(", ")} appear in too many sessions to mean anything, so they don't count as links.`
    : "No ticket appears in so many sessions that it had to be ignored.";

  const navLink = (tab, href, label, name) =>
    `<a href="${href}" data-tab="${tab}" aria-label="${label}" class="w-11 h-11 rounded-[10px] flex items-center justify-center text-muted hover:bg-white">${icon(name)}</a>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Session Atlas</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%23C15F3C'/%3E%3C/svg%3E">
<style>${css}</style>
</head>
<body class="bg-pampas text-ink font-sans antialiased">
<div class="min-h-screen flex flex-wrap items-start">

  <nav aria-label="Main" class="basis-16 shrink-0 flex flex-col items-center gap-3 py-5 max-sm:basis-full max-sm:flex-row max-sm:px-4 max-sm:py-3">
    <div class="w-9 h-9 rounded-[10px] bg-crail text-white flex items-center justify-center font-bold text-[13px]">SA</div>
    ${navLink("overview", "#overview", "Overview", "grid")}
    ${navLink("sessions", "#sessions", "Sessions", "list")}
    ${navLink("graph", "#graph", "Idea graph", "graph")}
  </nav>

  <main class="flex-[999_1_560px] min-w-0 px-4 sm:pl-3 sm:pr-7 pt-5 pb-10 flex flex-col gap-[18px]">

    <header class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex flex-col gap-1.5">
        <div class="flex flex-wrap items-baseline gap-3">
          <h1 class="m-0 text-[26px] font-bold tracking-tight">Session Atlas</h1>
          <div id="versionBox" class="relative flex items-center gap-1.5"></div>
          <span class="eyebrow tracking-[0.08em]">LOCAL ONLY · NOTHING LEAVES THIS MACHINE</span>
        </div>
        <div class="flex flex-wrap gap-3.5 text-xs text-muted">
          <span class="flex items-center gap-1.5"><span class="w-[7px] h-[7px] rounded-full bg-crail"></span>Claude Code · ${k.sessions} sessions</span>
          <span class="flex items-center gap-1.5"><span class="w-[7px] h-[7px] rounded-full bg-cloudy"></span>Codex · not connected</span>
          <span class="flex items-center gap-1.5"><span class="w-[7px] h-[7px] rounded-full bg-cloudy"></span>Cursor · later</span>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-2.5">
        <div class="relative">
          <label class="flex items-center gap-2 bg-white border border-line rounded-[10px] px-3 min-h-[44px] text-[13px] text-muted focus-within:border-ink">
            ${icon("search", "w-4 h-4")}
            <span class="sr-only">Search everything: ideas, sessions, conversations, files, tickets, decisions</span>
            <input id="search" type="search" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="searchResults" placeholder="Search everything" class="bg-transparent outline-none w-64 text-ink placeholder:text-muted">
            <kbd class="font-mono text-[10px] text-muted border border-line rounded px-1.5 py-0.5">/</kbd>
          </label>
          <div id="searchResults" role="listbox" class="hidden absolute right-0 top-[52px] z-40 w-[min(600px,92vw)] max-h-[72vh] overflow-y-auto card shadow-[0_16px_40px_rgba(35,33,30,0.18)] p-2 flex-col"></div>
        </div>
        ${token ? `<button type="button" id="refreshBtn" title="Load the latest code and UI, and re-scan your sessions" class="flex items-center gap-2 bg-white border border-line rounded-[10px] px-3 min-h-[44px] text-[13px] font-semibold text-ink hover:border-ink">${icon("refresh", "w-4 h-4")}<span>Refresh</span></button>` : ""}
        <div role="group" aria-label="View" class="flex bg-white border border-line rounded-[10px] p-[3px]">
          <a href="#overview" data-tab="overview" class="rounded-lg px-3.5 py-2 text-[13px] font-semibold">Overview</a>
          <a href="#sessions" data-tab="sessions" class="rounded-lg px-3.5 py-2 text-[13px] font-semibold">Sessions</a>
          <a href="#graph" data-tab="graph" class="rounded-lg px-3.5 py-2 text-[13px] font-semibold">Idea graph</a>
        </div>
      </div>
    </header>

    <div class="card rounded-[12px] px-4 py-3 flex flex-wrap items-center justify-between gap-2.5 text-[13px]">
      <span class="flex items-center gap-2.5"><span class="text-crail">${icon("archive", "w-4 h-4")}</span><span>${banner}</span></span>
      <span class="font-mono text-[11px] text-muted">${span} · built ${new Date(model.generatedAt).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", hour12: false })} · ${model.graph.nodes} nodes · ${model.graph.edges} edges</span>
    </div>

    <!-- Overview -->
    <div id="viewOverview" class="flex flex-col gap-[18px]">
      <section id="kpis" aria-label="Key numbers" class="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-3"></section>

      <div class="flex flex-wrap gap-[18px] items-stretch">
        <section aria-label="Token yield" class="card flex-[999_1_560px] min-w-0 px-5 py-[18px] flex flex-col gap-3.5">
          <div class="flex flex-wrap justify-between items-start gap-2">
            <div class="flex flex-col gap-1">
              <h2 class="m-0 text-base font-semibold">Token yield</h2>
              <span class="eyebrow">useful work ÷ estimated cost · ideas all-time, sessions last 30 days</span>
            </div>
            <div class="flex flex-wrap items-center gap-2"><span id="trapCount" class="chip bg-crail-50 text-crail-700"></span><div id="quadZoom" class="flex flex-wrap items-center gap-2"></div>${helpButton("quadrant")}</div>
          </div>
          <div id="quadrant" class="w-full"></div>
          <div class="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
            <span class="flex items-center gap-1.5"><span class="w-3 h-3 rounded-full border-2 border-ink bg-ink/15"></span>High-yield</span>
            <span class="flex items-center gap-1.5"><span class="w-3 h-3 rounded-full border-2 border-cloudy bg-cloudy/20"></span>Exploratory / mixed</span>
            <span class="flex items-center gap-1.5"><span class="w-3 h-3 rounded-full border-2 border-crail bg-crail/15"></span>Low-yield</span>
            <span>Bubble size = spend. Hover for details, click to open. Drag a box to zoom, pinch or ⌘-scroll, double-click to reset.</span>
          </div>
        </section>

        <section aria-label="Resume queue" class="card flex-[1_1_360px] min-w-0 px-5 py-[18px] flex flex-col gap-3">
          <div class="flex items-start justify-between gap-2">
            <div class="flex flex-wrap items-baseline gap-2.5">
              <h2 class="m-0 text-base font-semibold">Resume these</h2>
              <span id="resumeCount" class="chip bg-crail-50 text-crail-700"></span>
            </div>
            ${helpButton("resume")}
          </div>
          <div id="resume" class="flex flex-col gap-3"></div>
        </section>
      </div>

      <div class="flex flex-wrap gap-[18px] items-stretch">
        <section aria-label="Idea pipeline" class="card flex-[999_1_560px] min-w-0 px-5 py-[18px] flex flex-col gap-3.5">
          <div class="flex flex-wrap justify-between items-baseline gap-2">
            <div class="flex flex-wrap items-baseline gap-2.5">
              <h2 class="m-0 text-base font-semibold">Idea pipeline</h2>
              <span class="eyebrow">clusters from shared tickets, branches, files, PRs &amp; words</span>
            </div>
            <div class="flex items-center gap-3"><a href="#graph" class="text-[13px] font-medium text-ink underline decoration-line-dash underline-offset-4 hover:decoration-ink">Open graph</a>${helpButton("pipeline")}</div>
          </div>
          <div id="pipeline" class="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-3"></div>
        </section>

        <section aria-label="Decision log" class="card flex-[1_1_360px] min-w-0 px-5 py-[18px] flex flex-col gap-3">
          <div class="flex justify-between items-start gap-2">
            <div class="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
              <h2 class="m-0 text-base font-semibold">Decision log</h2>
              <span class="eyebrow">from *decisions*.tsv next to your projects</span>
            </div>
            ${helpButton("decisions")}
          </div>
          <div id="decisions" class="flex flex-col gap-2.5"></div>
        </section>
      </div>
    </div>

    <!-- All sessions -->
    <div id="viewSessions" class="hidden flex-col gap-[18px]">
      <div class="flex flex-wrap items-end justify-between gap-3">
        <div class="flex flex-col gap-1.5">
          <h2 class="m-0 text-[26px] font-bold tracking-tight">Sessions</h2>
          <span id="sessionsSummary" class="eyebrow"></span>
        </div>
      </div>
      <div id="sessionsControls" class="flex flex-wrap items-center gap-2.5"></div>
      <section aria-label="All sessions" class="card px-2 py-1 flex flex-col">
        <div id="sessionsList" class="flex flex-col"></div>
        <div id="sessionsMore" class="flex justify-center py-3 empty:hidden"></div>
      </section>
    </div>

    <!-- Idea graph -->
    <div id="viewGraph" class="hidden flex-col gap-[18px]">
      <div class="flex flex-col gap-1.5">
        <span id="graphEyebrow" class="eyebrow tracking-[0.08em]"></span>
        <h2 id="graphTitle" class="m-0 text-[26px] font-bold tracking-tight"></h2>
      </div>

      <div class="flex flex-wrap gap-[18px] items-stretch">
        <aside aria-label="Idea clusters" class="card flex-[1_1_240px] lg:max-w-[270px] max-w-full p-4 flex flex-col gap-1.5">
          <h3 class="m-0 mb-1 text-sm font-semibold">Ideas</h3>
          <div id="clusterList" class="flex flex-col gap-1 max-h-[520px] overflow-y-auto"></div>
          <div class="mt-2 border-t border-line-soft pt-3 flex flex-col gap-1.5">
            <span class="eyebrow">NOISE FILTER</span>
            <span class="text-xs leading-relaxed text-ink-soft">${noise}</span>
          </div>
        </aside>

        <section aria-label="Local graph" class="card flex-[999_1_520px] min-w-0 px-[18px] py-4 flex flex-col gap-2.5">
          <div class="flex items-start justify-between gap-3">
          <div class="flex flex-wrap gap-3.5 text-xs text-muted">
            <span class="flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-full bg-crail"></span>Idea</span>
            <span class="flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-full bg-ink"></span>Session</span>
            <span class="flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-sm bg-cloudy"></span>Ticket</span>
            <span class="flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-sm bg-line-dash"></span>Branch</span>
            <span class="flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-sm bg-line-soft border border-line-dash"></span>File</span>
            <span class="flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-sm bg-crail-50 border border-line-dash"></span>PR</span>
            <span class="flex items-center gap-1.5"><span class="w-4 border-t-2 border-dashed border-ink"></span>Spawned from</span>
          </div>
          ${helpButton("graph")}
          </div>
          <div id="graph" class="bg-pampas-50 rounded-[12px] overflow-hidden"></div>
          <div class="flex flex-wrap items-center gap-2">
            <span class="eyebrow">RELATED IDEAS</span>
            <div id="related" class="flex flex-wrap gap-1.5"></div>
          </div>
        </section>

        <aside id="inspector" aria-label="Selected session" class="card flex-[1_1_300px] lg:max-w-[330px] min-w-0 px-[18px] py-4 flex flex-col gap-3"></aside>
      </div>

      <section aria-label="Idea timeline" class="card px-5 py-[18px] flex flex-col gap-3.5">
        <div class="flex flex-wrap justify-between items-baseline gap-2">
          <div class="flex flex-wrap items-baseline gap-2.5">
            <h2 class="m-0 text-base font-semibold">Timeline</h2>
            <span class="eyebrow">how this idea moved, session by session</span>
          </div>
          <span id="timelineRange" class="eyebrow"></span>
        </div>
        <div class="overflow-x-auto"><div id="timeline" class="flex min-w-max"></div></div>
      </section>
    </div>

    <!-- Session transcript -->
    <div id="viewSession" class="hidden flex-col gap-[18px]">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="flex flex-col gap-1.5 min-w-0">
          <nav id="sessionCrumbs" aria-label="Breadcrumb" class="eyebrow tracking-[0.08em] flex flex-wrap gap-1.5"></nav>
          <h2 id="sessionTitle" class="m-0 text-[26px] font-bold tracking-tight leading-tight"></h2>
          <div id="sessionMeta" class="font-mono text-[11px] text-muted"></div>
        </div>
        <div id="sessionActions" class="flex flex-wrap gap-2 items-center"></div>
      </div>
      <div class="flex flex-wrap gap-[18px] items-start">
        <section aria-label="Transcript" class="card flex-[999_1_560px] min-w-0 px-5 py-[18px] flex flex-col gap-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-baseline gap-2.5">
              <h3 id="transcriptHeading" class="m-0 text-base font-semibold">Conversation</h3>
              <span id="transcriptCount" class="eyebrow"></span>
            </div>
            <div class="flex flex-wrap items-center gap-3 text-xs text-muted">
              <label class="flex items-center gap-1.5 min-h-[32px] cursor-pointer"><input id="showTools" type="checkbox" checked class="accent-crail"> Tool calls</label>
              <span id="liveBadge" class="hidden chip bg-line-soft text-ink-soft"><span class="w-1.5 h-1.5 rounded-full bg-ink mr-1.5 animate-pulse"></span>Live</span>
            </div>
          </div>
          <div id="transcript" class="flex flex-col gap-3"></div>
          <div id="chatStream" class="hidden flex-col gap-3"></div>
          <!-- Pinned to the bottom of the screen while reading, so continuing is always one step away. -->
          <form id="composer" class="hidden sticky bottom-0 z-10 -mx-5 -mb-[18px] mt-1 px-5 pt-3 pb-4 bg-white/95 backdrop-blur border-t border-line rounded-b-[14px] shadow-[0_-10px_28px_rgba(35,33,30,0.08)] flex-col gap-2">
            <!-- What Claude Code is doing right now, while a message runs. -->
            <div id="chatProgress" role="status" aria-live="polite" class="hidden flex-col gap-2 rounded-[10px] bg-pampas-50 border border-line px-3 py-2.5">
              <div class="flex items-center gap-2.5 min-w-0">
                <svg id="progSpin" class="w-4 h-4 shrink-0 text-ink animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-opacity="0.2" stroke-width="3"/><path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>
                <span id="progLabel" class="text-[13px] font-semibold text-ink truncate"></span>
                <span id="progTime" class="ml-auto font-mono text-[11px] text-muted tabular-nums"></span>
              </div>
              <ol id="progSteps" class="m-0 p-0 list-none grid grid-cols-5 gap-1.5" aria-hidden="true"></ol>
            </div>
            <div id="branchNote" class="hidden items-center justify-between gap-3 rounded-[10px] bg-pampas-50 border border-dashed border-cloudy px-3 py-2 text-xs text-ink-soft"></div>
            <label for="chatInput" class="sr-only">Message to continue this session</label>
            <textarea id="chatInput" rows="2" placeholder="Continue this session… (⌘↵ to send)" class="w-full rounded-[10px] border border-line bg-white p-3 text-sm leading-relaxed text-ink placeholder:text-muted focus:outline-none focus:border-crail resize-y"></textarea>
            <div class="flex flex-wrap items-center gap-3">
              <label class="flex items-center gap-1.5 text-xs text-ink-soft min-h-[32px] cursor-pointer"><input id="chatFork" type="checkbox" class="accent-crail"> Send to a copy (fork)</label>
              <span id="chatHint" class="text-xs text-muted"></span>
              <div class="ml-auto flex gap-2">
                <button type="button" id="chatStop" class="hidden btn border border-line bg-white text-ink hover:bg-pampas-50">Stop</button>
                <button type="submit" id="chatSend" class="btn bg-crail text-white hover:bg-crail-700 disabled:opacity-50">Send</button>
              </div>
            </div>
          </form>
        </section>
        <aside aria-label="Subagents" class="card flex-[1_1_300px] lg:max-w-[340px] min-w-0 px-[18px] py-4 flex flex-col gap-2 lg:sticky lg:top-4">
          <h3 class="m-0 text-sm font-semibold">Subagents</h3>
          <div id="subagentList" class="flex flex-col gap-1 max-h-[70vh] overflow-y-auto"></div>
        </aside>
      </div>
    </div>

  </main>
</div>
<div id="restartOverlay" role="status" aria-live="polite" class="hidden fixed inset-0 z-50 bg-pampas/80 backdrop-blur-sm items-center justify-center p-4">
  <div class="card p-6 w-[min(420px,92vw)] flex flex-col items-center gap-3 text-center shadow-[0_16px_40px_rgba(35,33,30,0.18)]">
    <svg class="w-8 h-8 text-ink animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-opacity="0.2" stroke-width="3"/><path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>
    <strong id="restartTitle" class="text-base">Refreshing Session Atlas</strong>
    <span id="restartText" class="text-sm text-muted leading-relaxed">Loading the latest code and UI, and re-scanning your sessions. This takes a few seconds.</span>
  </div>
</div>
<script>window.ATLAS = ${json}; window.ATLAS_TOKEN = ${JSON.stringify(token)}; window.ATLAS_VERSION = ${JSON.stringify(version).replace(/</g, "\\u003c")};</script>
<script>${client}</script>
</body>
</html>`;
}

module.exports = { render };
