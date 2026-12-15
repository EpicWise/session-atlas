/* Office floor: one session drawn as an isometric office, replayed or followed live.
   Reads GET /api/session/:id/timeline, draws it with window.FloorModel, and
   exposes window.AtlasFloor = { show(sessionId, deps), hide() }. */
(function () {
  "use strict";

  const PX = 22;               // pixels per floor-model plane unit
  const TRAVEL_MS = 1200;      // wall time a message dot takes from desk to desk
  const MESSAGE_AGE = 6;       // run seconds a spawn/handback counts as a message (matches the model)
  const SPEEDS = [4, 8, 16, 32];
  const COS55 = Math.cos((55 * Math.PI) / 180);
  const HEADROOM = 120;        // stage space above the top room for its card and avatars
  const FOOTROOM = 40;
  const SIDE = 50;
  // The server calls a session active while a file was written in the last 120 s.
  // Live mode refetches this long after the last change so it can notice the end.
  const QUIET_MS = 125000;

  const $root = () => document.getElementById("viewFloor");
  const reduceMotion = () => window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let F = null;     // the floor on screen, or null
  let showId = 0;   // guards async work against a newer show()/hide()

  // --- formatting --------------------------------------------------------------------
  const pad2 = n => String(n).padStart(2, "0");
  function clock(sec) {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h ? `${h}:${pad2(m)}:${pad2(s % 60)}` : `${m}:${pad2(s % 60)}`;
  }
  function span(sec) {
    const s = Math.max(0, Math.round(sec));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    if (h) return `${h}h ${pad2(m)}m`;
    if (m) return `${m}m ${pad2(s % 60)}s`;
    return `${s}s`;
  }
  const cut = (s, n) => (s && s.length > n ? s.slice(0, n - 1) + "…" : s || "");
  const modelName = m => String(m || "unknown model").replace(/^claude-/, "");
  function shade(hex, f) {
    // f > 0 mixes toward white, f < 0 toward black.
    const n = parseInt(String(hex).replace("#", ""), 16);
    if (Number.isNaN(n)) return hex;
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(c => Math.round(f > 0 ? c + (255 - c) * f : c * (1 + f)));
    return `rgb(${ch.join(",")})`;
  }
  const STATUS = { notStarted: "not started", working: "working", between: "waiting", done: "done" };

  // --- public ------------------------------------------------------------------------
  function hide() {
    showId++;
    if (!F) return;
    cancelAnimationFrame(F.raf);
    if (F.sched) F.sched.stop();
    if (F.es) F.es.close();
    if (F.ro) F.ro.disconnect();
    F = null;
  }

  async function show(sid, deps) {
    hide();
    const id = showId;
    const root = $root();
    const { esc, session } = deps;
    const title = (session && session.title) || "Session";
    root.innerHTML = `
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="flex flex-col gap-1.5 min-w-0">
          <nav aria-label="Breadcrumb" class="eyebrow tracking-[0.08em] flex flex-wrap gap-1.5">
            <a href="#overview" class="hover:text-crail">OVERVIEW</a><span>/</span>
            <a href="#session/${esc(sid)}" class="hover:text-crail">${esc(cut(title, 40).toUpperCase())}</a><span>/</span>
            <span>OFFICE FLOOR</span>
          </nav>
          <h2 class="m-0 text-[26px] font-bold tracking-tight leading-tight">${esc(title)}</h2>
          <div data-meta class="font-mono text-[11px] text-muted"></div>
        </div>
        <div class="flex flex-wrap gap-2 items-center">
          <a href="#session/${esc(sid)}" class="btn border border-line bg-white text-ink hover:bg-pampas-50">Transcript</a>
        </div>
      </div>
      <div data-body class="flex flex-col gap-[18px]"></div>`;
    const body = root.querySelector("[data-body]");

    if (!deps.token) {
      body.innerHTML = `<div class="card px-5 py-[18px]"><div class="rounded-[12px] bg-pampas-50 p-4 text-sm leading-relaxed">The floor is drawn from transcripts read from disk by the local server, so it isn't in this file.<br>Run <code class="font-mono text-xs bg-white rounded px-1">node bin/atlas.js serve</code> and open the address it prints.</div></div>`;
      return;
    }
    body.innerHTML = `<p class="text-sm text-muted">Loading the floor…</p>`;
    let tl;
    try {
      tl = await deps.api(`/api/session/${encodeURIComponent(sid)}/timeline`);
    } catch (err) {
      if (id !== showId) return;
      body.innerHTML = `<p class="text-sm text-crail-700">Couldn't load this session's timeline (${esc(err.message)}). Is the server still running?</p>`;
      return;
    }
    if (id !== showId) return;

    F = {
      sid, deps, root, body, tl,
      mode: tl.active ? "live" : "replay",
      p: 0, playing: false, speed: 8, last: 0,
      dots: new Map(), drawn: {}, es: null, ro: null, raf: 0, sched: null,
      lastT: null, redraw: true,
    };
    build();
    if (tl.active) follow(id);
    F.raf = requestAnimationFrame(frame);
  }

  // --- live updates ------------------------------------------------------------------
  // Refetches of a live session. Building a timeline is slow on large sessions,
  // so only one fetch runs at a time: changes that arrive meanwhile mark it dirty
  // and it fetches once more when the current one finishes. A quiet timer refetches
  // `quietMs` after the last change (or the last still-active result) so a session
  // that stops being written is seen to end. Timers are injected for the tests.
  function refetcher({ load, apply, quietMs = QUIET_MS, setTimer = setTimeout, clearTimer = clearTimeout }) {
    let busy = false, dirty = false, stopped = false, timer = null;
    const disarm = () => { if (timer !== null) clearTimer(timer); timer = null; };
    function arm() {
      if (stopped) return;
      disarm();
      timer = setTimer(() => { timer = null; request(); }, quietMs);
    }
    async function request() {
      if (stopped) return;
      if (busy) { dirty = true; return; }
      busy = true;
      try {
        do {
          dirty = false;
          let tl = null;
          try { tl = await load(); } catch { tl = null; }
          if (stopped) return;
          if (!tl) { arm(); continue; } // a failed fetch tries again after the quiet time
          apply(tl);
          if (tl.active) arm(); else disarm();
        } while (dirty && !stopped);
      } finally {
        busy = false;
      }
    }
    return {
      arm,
      request,
      changed() { arm(); return request(); },
      stop() { stopped = true; disarm(); },
      get busy() { return busy; },
      get armed() { return timer !== null; },
    };
  }

  // The view mode after a refetch: live stays live only while the session is active.
  const nextMode = (mode, tl) => (mode === "live" && !tl.active ? "replay" : mode);

  function follow(id) {
    const load = () => F.deps.api(`/api/session/${encodeURIComponent(F.sid)}/timeline`);
    F.sched = refetcher({ load, apply: tl => { if (id === showId && F) applyRefetch(tl); } });
    F.sched.arm(); // a session that went quiet just before it was opened still ends
    if (!window.EventSource) return;
    const es = new EventSource(`/api/session/${encodeURIComponent(F.sid)}/live?token=${encodeURIComponent(F.deps.token)}`);
    F.es = es;
    es.addEventListener("changed", () => { if (id === showId && F) F.sched.changed(); });
  }

  function applyRefetch(tl) {
    const same = tl.agents.map(a => a.id + "/" + a.type + "/" + a.team).join() === F.tl.agents.map(a => a.id + "/" + a.type + "/" + a.team).join();
    const wasLive = F.mode === "live";
    F.tl = tl;
    F.mode = nextMode(F.mode, tl);
    if (wasLive && F.mode !== "live") {
      F.playing = false;
      F.p = Infinity; // ended while watching: land on the end and its summary
    }
    if (same && wasLive === (F.mode === "live")) {
      F.pb = FloorModel.playback(tl);
      Object.assign(F, derive(tl, F.pos));
      F.drawn = {};
      drawPlayer();
    } else build();
  }

  // Everything read from the timeline besides the layout: rebuilt on every fetch,
  // so a live refetch with the same agents still sees new events, spans and spend.
  function derive(tl, pos) {
    return {
      agentById: new Map(tl.agents.map(a => [a.id, a])),
      maxUsd: Math.max(0.0001, ...tl.agents.map(a => a.usd || 0)),
      msgEvents: tl.events.filter(e => (e.kind === "spawn" || e.kind === "handback") && e.target && pos[e.agent] && pos[e.target]),
    };
  }

  // How the log words a span's "end": the last end of a finished agent is
  // "finished"; live, the end of a still-open span is only the latest record (null: not shown).
  function endWord(agentById, e, live) {
    const a = agentById.get(e.agent);
    const last = a && a.spans.length > 0 && a.spans[a.spans.length - 1].end === e.t;
    if (last && a.finished) return "finished";
    if (last && live) return null;
    return "stopped";
  }
  const msgKey = e => `${e.t}|${e.agent}|${e.kind}|${e.target}`;

  // Live: the clock is wall time since the start, so a subagent whose last span is
  // still open (not finished) is working until a record says otherwise.
  function liveTimeline(tl) {
    return Object.assign({}, tl, {
      duration: Infinity,
      agents: tl.agents.map(a => {
        if (a.id === "lead" || a.finished || !a.spans.length) return a;
        const spans = a.spans.slice();
        spans[spans.length - 1] = { start: spans[spans.length - 1].start, end: Infinity };
        return Object.assign({}, a, { spans });
      }),
    });
  }

  // --- building the DOM once per layout ----------------------------------------------
  function build() {
    const { tl, body, deps } = F;
    const { esc, money } = deps;
    F.pb = FloorModel.playback(tl);
    F.layout = FloorModel.layoutFloor(tl);
    F.drawn = {};
    F.redraw = true;
    F.dots.clear();
    if (F.p === Infinity) F.p = F.pb.duration;
    F.p = Math.min(F.p, F.pb.duration);

    const L = F.layout;
    const S = L.plane.w * PX;
    // Frame the rooms and hub, not the whole plane: project their corners the way
    // the CSS does (rotateZ(-45deg), then rotateX(55deg)) around the plane centre.
    const c = S / 2;
    const proj = (x, y) => ({ x: (x - c + (y - c)) / Math.SQRT2, y: ((y - c - (x - c)) / Math.SQRT2) * COS55 });
    const pts = [];
    L.rooms.forEach(r => [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]].forEach(([x, y]) => pts.push(proj(x * PX, y * PX))));
    const minX = Math.min(...pts.map(q => q.x)), maxX = Math.max(...pts.map(q => q.x));
    const minY = Math.min(...pts.map(q => q.y)), maxY = Math.max(...pts.map(q => q.y));
    const W = Math.ceil(maxX - minX + 2 * SIDE);
    const H = Math.ceil(maxY - minY + HEADROOM + FOOTROOM);
    F.size = { S, W, H };

    // where each agent sits, in plane pixels, and the room it belongs to
    F.pos = {};
    F.roomOf = {};
    L.rooms.forEach(r => {
      if (r.spot) { F.pos.lead = { x: r.spot.x * PX, y: r.spot.y * PX }; F.roomOf.lead = r; }
      r.desks.forEach(d => { F.pos[d.agent] = { x: d.x * PX, y: d.y * PX }; F.roomOf[d.agent] = r; });
    });
    Object.assign(F, derive(tl, F.pos));

    const hub = { x: L.hub.x * PX, y: L.hub.y * PX, r: L.hub.r * PX };
    const lines = L.rooms.map(r => {
      const cx = (r.x + r.w / 2) * PX, cy = (r.y + r.h / 2) * PX;
      return `<line x1="${hub.x}" y1="${hub.y}" x2="${cx}" y2="${cy}" stroke="#D9D5CB" stroke-width="3" stroke-dasharray="8 7" stroke-linecap="round"/>`;
    }).join("");

    const rooms = L.rooms.map(r => {
      const edge = shade(r.color, -0.1);
      return `<div class="absolute rounded-[4px] box-border" style="left:${r.x * PX}px;top:${r.y * PX}px;width:${r.w * PX}px;height:${r.h * PX}px;background:${shade(r.color, 0.8)};border-right:8px solid ${edge};border-bottom:8px solid ${edge};transform:translateZ(1px)"></div>`;
    }).join("");

    const desk = (x, y, w, h) =>
      `<div class="absolute rounded-[2px] box-border bg-white" style="left:${x - w / 2}px;top:${y - h / 2}px;width:${w}px;height:${h}px;border-right:5px solid #D9D5CB;border-bottom:5px solid #D9D5CB;transform:translateZ(2px)"></div>`;
    const desks = Object.keys(F.pos).map(aid => (aid === "lead" ? desk(F.pos[aid].x, F.pos[aid].y, 64, 34) : desk(F.pos[aid].x, F.pos[aid].y, 34, 24))).join("");

    const cards = L.rooms.map(r =>
      `<div class="floor-bb" style="left:${(r.x + r.w) * PX}px;top:${r.y * PX}px">
        <div data-card="${esc(r.id)}" class="absolute bottom-1 left-0 -translate-x-1/2 bg-white/95 border border-line rounded-lg px-2.5 py-1.5 flex flex-col gap-0.5 whitespace-nowrap shadow-[0_4px_12px_rgba(35,33,30,0.08)]">
          <span class="flex items-center gap-1.5 text-[11px] font-semibold text-ink"><span class="w-2 h-2 rounded-full" style="background:${r.color}"></span>${esc(r.kind === "team" ? "Team " + r.label : r.label)}</span>
          <span data-card-a class="font-mono text-[10px] text-muted"></span>
          <span data-card-b class="font-mono text-[10px] text-muted"></span>
        </div>
      </div>`).join("");

    const avatars = tl.agents.filter(a => F.pos[a.id]).map(a => {
      const r = F.roomOf[a.id];
      const color = a.id === "lead" ? "#C15F3C" : r.color;
      const href = a.id === "lead" ? `#session/${esc(F.sid)}` : `#session/${esc(F.sid)}/${esc(a.id)}`;
      const initial = esc((a.role || "?").trim().charAt(0).toUpperCase() || "?");
      return `<div class="floor-bb" style="left:${F.pos[a.id].x}px;top:${F.pos[a.id].y}px">
        <a href="${href}" data-agent="${esc(a.id)}" title="${esc(a.role)}" class="group absolute bottom-[16px] left-[-13px] w-[26px] h-[26px] no-underline focus:outline-none">
          <span data-av class="absolute inset-0 rounded-full group-focus-visible:ring-2 group-focus-visible:ring-crail">
            <span data-ring class="hidden absolute inset-0 rounded-full border-2 floor-ring" style="border-color:${color}"></span>
            <span data-face class="absolute inset-0 rounded-full border-2 border-white flex items-center justify-center text-[12px] font-semibold text-white" style="background:${color}">${initial}</span>
          </span>
          <span class="${a.id === "lead" ? "" : "hidden group-hover:block group-focus-visible:block "}absolute bottom-full mb-1 left-1/2 -translate-x-1/2 font-mono text-[10px] leading-[14px] px-1.5 rounded bg-white border border-line text-ink whitespace-nowrap">${esc(a.id === "lead" ? "Lead" : cut(a.role, 28))}</span>
          <span data-label class="hidden absolute top-full mt-0.5 left-1/2 -translate-x-1/2 font-mono text-[10px] leading-[14px] px-1.5 rounded bg-white/90 border border-line text-muted whitespace-nowrap"></span>
          <span data-bubble class="hidden floor-pop absolute left-[32px] top-0 w-max max-w-[120px] font-mono text-[10px] leading-[13px] px-1.5 py-0.5 rounded bg-ink text-white line-clamp-2 break-all"></span>
        </a>
      </div>`;
    }).join("");

    const planeLeft = SIDE - minX - S / 2;
    const planeTop = HEADROOM - minY - S / 2;
    body.innerHTML = `
      <div data-player class="card px-4 py-3 flex flex-wrap items-center gap-x-4 gap-y-2"></div>
      <div class="flex flex-wrap gap-[18px] items-start">
        <section aria-label="Office floor" class="card flex-[999_1_620px] min-w-0 p-3 flex flex-col gap-3">
          <div data-stage class="relative overflow-hidden rounded-[12px] bg-pampas-50">
            <div data-scaler class="absolute left-0 top-0 origin-top-left" style="width:${W}px;height:${H}px">
              <div class="floor-plane absolute" style="left:${planeLeft}px;top:${planeTop}px;width:${S}px;height:${S}px">
                <div class="absolute inset-0 rounded-[8px] bg-line-soft" style="border-right:14px solid #D9D5CB;border-bottom:14px solid #D9D5CB"></div>
                <svg class="absolute left-0 top-0 overflow-visible" width="${S}" height="${S}" aria-hidden="true">${lines}
                  <circle cx="${hub.x}" cy="${hub.y}" r="${hub.r}" fill="#FFFFFF" stroke="#C15F3C" stroke-width="2" stroke-dasharray="6 6"/></svg>
                ${rooms}${desks}
                <svg data-floor-dots class="absolute left-0 top-0 overflow-visible" width="${S}" height="${S}" style="transform:translateZ(6px)" aria-hidden="true"></svg>
                ${cards}${avatars}
              </div>
            </div>
          </div>
          <div data-summary class="hidden rounded-[12px] border border-crail bg-crail-100 px-4 py-3 flex-wrap items-center gap-3"></div>
        </section>
        <aside aria-label="Who spent what" class="card flex-[1_1_300px] lg:max-w-[340px] min-w-0 px-[18px] py-4 flex flex-col gap-4">
          <div class="grid grid-cols-3 gap-2">
            <div class="flex flex-col"><span class="eyebrow">SPEND</span><span data-stat="spend" class="font-mono text-lg text-ink tabular-nums"></span></div>
            <div class="flex flex-col"><span class="eyebrow">TOOL CALLS</span><span data-stat="tools" class="font-mono text-lg text-ink tabular-nums"></span></div>
            <div class="flex flex-col"><span class="eyebrow">WORKING</span><span data-stat="working" class="font-mono text-lg text-ink tabular-nums"></span></div>
          </div>
          <div class="flex flex-col gap-2 border-t border-line-soft pt-3">
            <h3 class="m-0 text-sm font-semibold">Who spent what</h3>
            <div data-roster class="flex flex-col gap-2.5"></div>
          </div>
          <div class="flex flex-col gap-2 border-t border-line-soft pt-3">
            <div class="flex justify-between items-baseline"><h3 class="m-0 text-sm font-semibold">Log</h3><span class="eyebrow">newest first</span></div>
            <div data-log class="flex flex-col gap-1.5"></div>
          </div>
        </aside>
      </div>`;

    F.el = {
      player: body.querySelector("[data-player]"),
      stage: body.querySelector("[data-stage]"),
      scaler: body.querySelector("[data-scaler]"),
      dots: body.querySelector("[data-floor-dots]"),
      summary: body.querySelector("[data-summary]"),
      roster: body.querySelector("[data-roster]"),
      log: body.querySelector("[data-log]"),
      stat: k => body.querySelector(`[data-stat="${k}"]`),
      agents: new Map([...body.querySelectorAll("[data-agent]")].map(a => [a.dataset.agent, a])),
      cards: new Map([...body.querySelectorAll("[data-card]")].map(c => [c.dataset.card, c])),
    };

    const subs = tl.agents.length - 1;
    F.root.querySelector("[data-meta]").textContent =
      `${new Date(tl.startedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })} · ${span(tl.duration)} · lead + ${subs} subagent${subs === 1 ? "" : "s"} · ${money(tl.agents.reduce((n, a) => n + (a.usd || 0), 0))}`;

    fit();
    if (F.ro) F.ro.disconnect();
    if (window.ResizeObserver) {
      F.ro = new ResizeObserver(fit);
      F.ro.observe(F.el.stage);
    }
    drawPlayer();
    F.el.player.addEventListener("click", onPlayer);
    F.el.player.addEventListener("keydown", onSeekKey);
    F.el.summary.addEventListener("click", e => {
      if (e.target.closest("[data-again]")) restart();
    });
  }

  // Phone width: scale the whole stage to the card, never past natural size.
  function fit() {
    if (!F || !F.el) return;
    const cw = F.el.stage.clientWidth || F.size.W;
    const s = Math.min(1, cw / F.size.W);
    F.el.scaler.style.transform = `scale(${s})`;
    F.el.scaler.style.left = `${Math.max(0, (cw - F.size.W * s) / 2)}px`;
    F.el.stage.style.height = `${Math.ceil(F.size.H * s)}px`;
    F.redraw = true;
  }

  // --- player ------------------------------------------------------------------------
  const PLAY = `<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4 2.5v11l9.5-5.5z"/></svg>`;
  const PAUSE = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M5 3v10M11 3v10"/></svg>`;

  function drawPlayer() {
    const { tl, pb, el } = F;
    F.redraw = true; // the player's nodes are new and empty
    if (F.mode === "live") {
      el.player.innerHTML = `
        <span class="chip bg-crail-50 text-crail-700"><span class="w-1.5 h-1.5 rounded-full bg-crail mr-1.5 motion-safe:animate-pulse"></span>Live</span>
        <div class="flex flex-col min-w-[110px]"><span data-clock class="font-mono text-base text-ink tabular-nums"></span><span class="eyebrow">since the session started</span></div>
        <span class="text-xs text-muted flex-1 min-w-[160px]">Following the transcript as it is written.</span>
        <button type="button" data-replay class="btn border border-line bg-white text-ink hover:bg-pampas-50">Replay from start</button>`;
      el.clock = el.player.querySelector("[data-clock]");
      return;
    }
    const D = pb.duration || 1;
    const pct = v => `${Math.min(100, Math.max(0, (v / D) * 100)).toFixed(3)}%`;
    const gaps = pb.gaps.map(g => {
      const a = pb.toPlay(g.from), b = pb.toPlay(g.to);
      return `<div class="absolute top-[13px] h-2.5 floor-hatch" style="left:${pct(a)};width:${pct(b - a)}" title="${esc2(span(g.to - g.from))} with nothing written, shortened"></div>`;
    }).join("");
    const ticks = [];
    tl.events.forEach(e => { if (e.kind === "spawn") ticks.push({ at: pb.toPlay(e.t), c: "#C15F3C" }); });
    tl.agents.forEach(a => { if (a.id !== "lead") a.spans.forEach(s => ticks.push({ at: pb.toPlay(s.end), c: "#B1ADA1" })); });
    el.player.innerHTML = `
      <button type="button" data-toggle class="w-10 h-10 rounded-full bg-crail text-white hover:bg-crail-700 flex items-center justify-center flex-none" aria-label="Play">${PLAY}</button>
      <div class="flex flex-col min-w-[110px]"><span data-clock class="font-mono text-base text-ink tabular-nums"></span><span class="eyebrow">of ${esc2(span(tl.duration))} run time</span></div>
      <div data-seek role="slider" tabindex="0" aria-label="Seek" aria-valuemin="0" aria-valuemax="${Math.round(tl.duration)}" class="relative flex-[1_1_260px] h-9 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-crail rounded">
        <div class="absolute inset-x-0 top-[15px] h-1.5 rounded-full bg-line"></div>
        ${gaps}
        <div data-fill class="absolute left-0 top-[15px] h-1.5 rounded-full bg-crail"></div>
        ${ticks.map(k => `<div class="absolute top-[9px] w-0.5 h-[18px] -ml-px pointer-events-none" style="left:${pct(k.at)};background:${k.c}"></div>`).join("")}
        <div data-thumb class="absolute top-[10px] w-4 h-4 -ml-2 rounded-full bg-white border-2 border-crail pointer-events-none"></div>
      </div>
      <div class="flex gap-1" role="group" aria-label="Speed">
        ${SPEEDS.map(s => `<button type="button" data-speed="${s}" aria-pressed="${s === F.speed}" class="font-mono text-[11px] rounded-md px-2 min-h-[28px] border ${s === F.speed ? "border-ink bg-ink text-white" : "border-line bg-white text-ink hover:bg-pampas-50"}">${s}×</button>`).join("")}
      </div>
      <button type="button" data-restart class="btn border border-line bg-white text-ink hover:bg-pampas-50">Restart</button>${tl.active ? `
      <button type="button" data-live class="btn border border-crail bg-crail-50 text-crail-700 hover:bg-crail-100">Back to live</button>` : ""}`;
    el.clock = el.player.querySelector("[data-clock]");
    el.fill = el.player.querySelector("[data-fill]");
    el.thumb = el.player.querySelector("[data-thumb]");
    el.seek = el.player.querySelector("[data-seek]");
    el.toggle = el.player.querySelector("[data-toggle]");
    F.drawn.playing = null;
  }
  const esc2 = v => F.deps.esc(v);

  function restart() {
    F.mode = "replay";
    F.p = 0;
    F.playing = true;
    F.dots.clear();
    drawPlayer();
  }

  // Back from a replay to following the session, with the data already fetched.
  function backToLive() {
    if (!F.tl.active) return;
    F.mode = "live";
    F.playing = false;
    F.dots.clear();
    F.drawn = {};
    drawPlayer();
  }

  function onPlayer(e) {
    F.redraw = true;
    if (e.target.closest("[data-live]")) return backToLive();
    if (e.target.closest("[data-replay]")) return restart();
    if (e.target.closest("[data-restart]")) return restart();
    const sp = e.target.closest("[data-speed]");
    if (sp) {
      F.speed = Number(sp.dataset.speed);
      return drawPlayer();
    }
    if (e.target.closest("[data-toggle]")) {
      if (!F.playing && F.p >= F.pb.duration) F.p = 0;
      F.playing = !F.playing;
      return;
    }
    const seek = e.target.closest("[data-seek]");
    if (seek) {
      const r = seek.getBoundingClientRect();
      const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      F.p = (f > 0.995 ? 1 : f) * F.pb.duration; // the last pixel is the end, not a point inside the last gap
      F.dots.clear();
    }
  }

  function onSeekKey(e) {
    if (!e.target.closest("[data-seek]")) return;
    const step = F.pb.duration / 50;
    if (e.key === "ArrowRight") F.p = Math.min(F.pb.duration, F.p + step);
    else if (e.key === "ArrowLeft") F.p = Math.max(0, F.p - step);
    else if (e.key === "Home") F.p = 0;
    else if (e.key === "End") F.p = F.pb.duration;
    else return;
    e.preventDefault();
    F.dots.clear();
    F.redraw = true;
  }

  // --- the frame loop ----------------------------------------------------------------
  function frame(now) {
    if (!F) return;
    const dt = F.last ? Math.min(0.25, (now - F.last) / 1000) : 0;
    F.last = now;
    let t;
    if (F.mode === "live") {
      t = Math.max(0, (Date.now() - Date.parse(F.tl.startedAt)) / 1000);
    } else {
      if (F.playing) {
        F.p += dt * F.speed;
        if (F.p >= F.pb.duration) { F.p = F.pb.duration; F.playing = false; }
      }
      t = F.pb.toRun(F.p);
    }
    if (shouldDraw({ live: F.mode === "live", playing: F.playing, forced: F.redraw, t, lastT: F.lastT, dotsInFlight: F.inFlight })) {
      F.redraw = false;
      F.lastT = t;
      draw(t, now);
    }
    F.raf = requestAnimationFrame(frame);
  }

  // A paused replay that hasn't moved, with no dot still travelling, looks the
  // same as the last frame: skip it. Seek, speed, resize and refetch force a draw.
  function shouldDraw({ live, playing, forced, t, lastT, dotsInFlight }) {
    return Boolean(live || playing || forced || dotsInFlight || t !== lastT);
  }

  function setOnce(key, value, apply) {
    if (F.drawn[key] === value) return;
    F.drawn[key] = value;
    apply(value);
  }

  function draw(t, now) {
    const { tl, el, deps } = F;
    const { esc, money } = deps;
    const live = F.mode === "live";
    const st = FloorModel.stateAt(live ? liveTimeline(tl) : tl, t);

    // player
    el.clock.textContent = clock(t);
    if (!live) {
      const D = F.pb.duration || 1;
      const pct = `${Math.min(100, (F.p / D) * 100).toFixed(3)}%`;
      el.fill.style.width = pct;
      el.thumb.style.left = pct;
      el.seek.setAttribute("aria-valuenow", String(Math.round(t)));
      el.seek.setAttribute("aria-valuetext", `${clock(t)} of ${clock(tl.duration)}`);
      setOnce("playing", F.playing, on => {
        el.toggle.innerHTML = on ? PAUSE : PLAY;
        el.toggle.setAttribute("aria-label", on ? "Pause" : "Play");
      });
    }

    // stats
    setOnce("spend", money(st.spend), v => (el.stat("spend").textContent = v));
    setOnce("tools", String(st.tools), v => (el.stat("tools").textContent = v));
    setOnce("working", String(st.working), v => (el.stat("working").textContent = v));

    // avatars
    el.agents.forEach((node, aid) => {
      const a = st.agents[aid];
      if (!a) return;
      const agent = F.agentById.get(aid);
      // Status words stay on the desk; names show on hover or focus (and in the roster).
      const label = a.status === "notStarted" || a.status === "between" ? STATUS[a.status] : "";
      const key = `${a.status}|${a.bubble || ""}|${label}`;
      setOnce("a:" + aid, key, () => {
        const face = node.querySelector("[data-face]");
        const av = node.querySelector("[data-av]");
        const bubble = node.querySelector("[data-bubble]");
        node.querySelector("[data-label]").textContent = label;
        node.querySelector("[data-label]").classList.toggle("hidden", !label);
        av.classList.toggle("invisible", a.status === "notStarted");
        av.style.opacity = a.status === "between" ? "0.45" : "1";
        node.querySelector("[data-ring]").classList.toggle("hidden", a.status !== "working");
        av.classList.toggle("floor-bob", a.status === "working");
        face.innerHTML = a.status === "done"
          ? `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.5l3.2 3L13 4.5"/></svg>`
          : esc((agent.role || "?").trim().charAt(0).toUpperCase() || "?");
        bubble.textContent = a.bubble || "";
        bubble.classList.toggle("hidden", !a.bubble);
        if (a.bubble) bubble.title = a.bubble;
        node.setAttribute("aria-label", `${aid === "lead" ? "Lead" : agent.role}: ${STATUS[a.status]}. Open its conversation.`);
      });
    });

    // room cards
    F.layout.rooms.forEach(r => {
      const ids = r.id === "lead" ? ["lead"] : r.desks.map(d => d.agent);
      let working = 0, done = 0, tools = 0, usd = 0;
      ids.forEach(aid => {
        const a = st.agents[aid];
        if (!a) return;
        if (a.status === "working") working++;
        if (a.status === "done") done++;
        tools += a.tools;
        usd += a.usd;
      });
      const lineA = r.id === "lead" ? STATUS[st.agents.lead ? st.agents.lead.status : "working"] : `${working} working · ${done} done of ${ids.length}`;
      const lineB = `${tools} tool call${tools === 1 ? "" : "s"} · ${money(usd)}`;
      setOnce("c:" + r.id, lineA + "|" + lineB, () => {
        const c = el.cards.get(r.id);
        c.querySelector("[data-card-a]").textContent = lineA;
        c.querySelector("[data-card-b]").textContent = lineB;
      });
    });

    // roster
    const roster = tl.agents.map(agent => {
      const a = st.agents[agent.id];
      const color = agent.id === "lead" ? "#C15F3C" : F.roomOf[agent.id] ? F.roomOf[agent.id].color : "#B1ADA1";
      const href = agent.id === "lead" ? `#session/${esc(F.sid)}` : `#session/${esc(F.sid)}/${esc(agent.id)}`;
      return `<a href="${href}" class="flex flex-col gap-1 rounded-lg -mx-1.5 px-1.5 py-1 hover:bg-pampas-50 no-underline">
        <span class="flex justify-between gap-2 text-xs"><span class="text-ink truncate">${esc(agent.id === "lead" ? "Lead" : agent.role)}</span><span class="font-mono text-ink">${money(a.usd)}</span></span>
        <span class="h-1.5 rounded-full bg-line-soft overflow-hidden"><span class="block h-full rounded-full" style="width:${((a.usd / F.maxUsd) * 100).toFixed(1)}%;background:${color}"></span></span>
        <span class="flex justify-between gap-2 font-mono text-[10px] text-muted"><span>${esc(modelName(agent.model))} · ${a.tools} tool call${a.tools === 1 ? "" : "s"}</span><span>${STATUS[a.status]}</span></span>
      </a>`;
    }).join("");
    setOnce("roster", roster, v => (el.roster.innerHTML = v));

    // log
    const who = aid => (aid === "lead" ? "Lead" : F.agentById.get(aid) ? cut(F.agentById.get(aid).role, 14) : aid);
    const say = e => {
      if (e.kind === "tool") return e.text || "tool call";
      if (e.kind === "spawn") return `hired ${e.text || who(e.target)}`;
      if (e.kind === "handback") return `reported back to ${who(e.target)}`;
      if (e.kind === "start") return "started";
      if (e.kind === "end") return endWord(F.agentById, e, live) || "stopped";
      return e.kind;
    };
    const entries = st.log.filter(e => e.kind !== "end" || endWord(F.agentById, e, live) !== null);
    const log = entries.length
      ? entries.map(e => `<div class="flex gap-2 items-baseline text-[11px]">
          <span class="font-mono text-muted w-12 flex-none tabular-nums">${clock(e.t)}</span>
          <span class="font-semibold text-ink w-20 flex-none truncate">${esc(who(e.agent))}</span>
          <span class="font-mono text-ink-soft min-w-0 truncate" title="${esc(say(e))}">${esc(say(e))}</span>
        </div>`).join("")
      : `<p class="m-0 text-xs text-muted">Nothing yet.</p>`;
    setOnce("log", log, v => (el.log.innerHTML = v));

    drawDots(t, now);

    // the end of a replay: facts only
    const ended = !live && F.pb.duration > 0 && F.p >= F.pb.duration;
    const facts = ended ? summary(st) : "";
    setOnce("summary", facts, v => {
      el.summary.innerHTML = v;
      el.summary.classList.toggle("hidden", !v);
      el.summary.classList.toggle("flex", Boolean(v));
    });
  }

  function summary(st) {
    const { tl, deps } = F;
    const subs = tl.agents.length - 1;
    const share = tl.topTierShare == null || !(st.spend > 0) ? "" : ` ${Math.round(tl.topTierShare * 100)}% of the spend went to Opus or Fable-tier models.`;
    return `<p class="m-0 flex-1 min-w-[240px] text-sm leading-relaxed text-ink">Ran for ${span(tl.duration)} with the lead and ${subs} subagent${subs === 1 ? "" : "s"}. Spent ${deps.money(st.spend)}.${share}</p>
      <button type="button" data-again class="btn bg-crail text-white hover:bg-crail-700 px-4">Replay again</button>`;
  }

  // A dot runs desk → hub → desk for each spawn or handback in the last few run
  // seconds. It travels in wall time so it is visible at every speed.
  function drawDots(t, now) {
    const hub = { x: F.layout.hub.x * PX, y: F.layout.hub.y * PX };
    const still = reduceMotion();
    // F.dots: message key -> { e, t0 = wall time the dot set off }. An entry stays
    // while the message is current so a finished dot doesn't set off again. Keyed
    // by the event itself, so a live refetch that adds events keeps dots in flight.
    F.msgEvents.forEach(e => {
      const age = t - e.t, k = msgKey(e);
      if (age >= 0 && age <= MESSAGE_AGE && !F.dots.has(k)) F.dots.set(k, { e, t0: now });
      if (age < 0) F.dots.delete(k);
    });
    let svg = "";
    let moving = false;
    F.dots.forEach(({ e, t0 }, k) => {
      const age = t - e.t;
      const f = still ? 0.5 : Math.min(1, (now - t0) / TRAVEL_MS);
      const arrived = still ? age > MESSAGE_AGE : f >= 1;
      if (arrived || age < 0) {
        if (age > MESSAGE_AGE || age < 0) F.dots.delete(k);
        return;
      }
      const a = F.pos[e.agent], b = F.pos[e.target];
      const p = f < 0.5 ? lerp(a, hub, f * 2) : lerp(hub, b, (f - 0.5) * 2);
      if (!still) moving = true;
      const color = e.kind === "spawn" ? "#C15F3C" : "#23211E";
      svg += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="7" fill="${color}" stroke="#FFFFFF" stroke-width="2"/>`;
    });
    F.inFlight = moving; // a dot still travelling needs the next frame
    setOnce("dots", svg, v => (F.el.dots.innerHTML = v));
  }
  const lerp = (a, b, f) => ({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });

  if (typeof module === "object" && module.exports) module.exports = { derive, endWord, refetcher, nextMode, shouldDraw, QUIET_MS };
  else window.AtlasFloor = { show, hide };
})();
