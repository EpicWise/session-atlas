/* Session Atlas client. Runs in the generated page; reads window.ATLAS. */
(function () {
  const A = window.ATLAS;
  const C = { crail: "#C15F3C", crail50: "#F6E7E0", cloudy: "#B1ADA1", pampas: "#F4F3EE", ink: "#23211E", muted: "#6E6A60", line: "#E4E1D8", white: "#FFFFFF" };
  const sessions = new Map(A.sessions.map(s => [s.id, s]));
  const clusters = new Map(A.clusters.map(c => [c.id, c]));
  const $ = sel => document.querySelector(sel);

  // --- formatting ------------------------------------------------------------
  const esc = v => String(v ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  const num = n => (n >= 1e9 ? (n / 1e9).toFixed(1) + "B" : n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "K" : String(n));
  const when = ts => {
    if (!ts) return "";
    const d = new Date(ts);
    const days = (Date.now() - d) / 864e5;
    const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
    if (days < 1 && d.getDate() === new Date().getDate()) return `today ${time}`;
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " " + time;
  };
  const day = ts => (ts ? new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "");
  const cut = (s, n) => (s && s.length > n ? s.slice(0, n - 1) + "…" : s || "");
  // Previews are one line of text: drop markdown markers.
  const plain = s => String(s || "").replace(/[*_`#>]+/g, "").replace(/\s+/g, " ").trim();
  const resumeCmd = s => (s.cwd ? `cd "${s.cwd}" && claude --resume ${s.id}` : `claude --resume ${s.id}`);

  // --- shared bits -------------------------------------------------------------
  const STAGES = [
    ["exploring", "Exploring"],
    ["building", "Building"],
    ["review", "In review"],
    ["shipped", "Shipped"],
    ["closed", "Closed unmerged"],
    ["cooling", "Cooling"],
  ];

  function copyButton(text, label = "Copy resume") {
    return `<button type="button" class="btn border border-line bg-white text-ink hover:bg-pampas-50" data-copy="${esc(text)}">${label}</button>`;
  }

  // The one primary action for a session: open it with the message box ready.
  // Without the server there is nothing to type into, so it copies the command.
  function continueButton(s) {
    const cls = "btn bg-crail text-white hover:bg-crail-700 px-4";
    return window.ATLAS_TOKEN
      ? `<button type="button" class="${cls}" data-continue="${s.id}">Continue</button>`
      : `<button type="button" class="${cls}" data-copy="${esc(resumeCmd(s))}" title="Copies the resume command">Continue in terminal</button>`;
  }

  // "?" explanations: one open at a time; outside click or Escape closes.
  function closeHelp(except) {
    document.querySelectorAll("[data-help]").forEach(h => {
      if (h === except) return;
      h.querySelector("[data-help-toggle]").setAttribute("aria-expanded", "false");
      h.querySelector("[role=dialog]").classList.add("hidden");
      h.querySelector("[role=dialog]").classList.remove("flex");
    });
  }
  document.addEventListener("click", e => {
    const toggle = e.target.closest("[data-help-toggle]");
    const box = e.target.closest("[data-help]");
    if (toggle) {
      const panel = box.querySelector("[role=dialog]");
      const opening = panel.classList.contains("hidden");
      closeHelp(box);
      toggle.setAttribute("aria-expanded", String(opening));
      panel.classList.toggle("hidden", !opening);
      panel.classList.toggle("flex", opening);
    } else if (!box) closeHelp();
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape") closeHelp();
  });

  document.addEventListener("click", e => {
    const b = e.target.closest("[data-copy]");
    if (!b) return;
    navigator.clipboard?.writeText(b.dataset.copy).then(() => {
      const old = b.textContent;
      b.textContent = "Copied";
      setTimeout(() => (b.textContent = old), 1200);
    });
  });

  // --- overview ------------------------------------------------------------------
  function kpis() {
    const k = A.kpis;
    // Every number opens the list behind it.
    const tile = (label, value, sub, href, dark) =>
      dark
        ? `<a href="${href}" class="rounded-[12px] bg-ink px-4 py-3.5 flex flex-col gap-1.5 hover:ring-2 hover:ring-ink/30 transition-shadow"><span class="font-mono text-[11px] text-cloudy">${label}</span><span class="text-3xl font-semibold tracking-tight text-white">${value}</span><span class="text-xs text-[#E9A88E]">${sub}</span></a>`
        : `<a href="${href}" class="card rounded-[12px] px-4 py-3.5 flex flex-col gap-1.5 hover:border-ink transition-colors"><span class="eyebrow">${label}</span><span class="text-3xl font-semibold tracking-tight text-ink">${value}</span><span class="text-xs text-muted">${sub}</span></a>`;
    $("#kpis").innerHTML = [
      tile("Sessions · 7d", k.sessions7, `of ${k.sessions} all-time`, "#sessions?range=7d"),
      tile("Est. spend · 7d", `$${Math.round(k.spend7).toLocaleString()}`, `$${Math.round(k.spend).toLocaleString()} all-time · ${num(k.tokens7)} tokens`, "#sessions?range=7d&sort=cost"),
      tile("Subagents · 7d", k.subagents7, `${k.subagents} all-time`, "#sessions?range=7d&sort=subagents"),
      tile("Projects · 7d", k.repos7, k.topRepo7 ? `most: ${esc(cut(k.topRepo7, 22))}` : "—", "#sessions?range=7d&sort=project"),
      tile("PRs · 7d", k.prs7, `${k.merged7} merged${k.closed7 ? ` · ${k.closed7} closed` : ""} · ${k.commits7} commits`, "#sessions?range=7d&only=prs"),
      tile("Open decisions", k.openDecisions, `${k.clusters} idea clusters`, "#overview?to=decisions", true),
    ].join("");
  }

  // --- token yield chart -----------------------------------------------------------
  // Zoom state in log10 units (null = everything), which items to show, and an
  // optional dollar value per unit of work that turns relative yield into a real
  // break-even.
  let qView = null;
  const store = {
    get: (k, d) => {
      try {
        return localStorage.getItem(k) ?? d;
      } catch {
        return d;
      }
    },
    set: (k, v) => {
      try {
        v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v);
      } catch {}
    },
  };
  let yMode = store.get("atlas-yield-mode", "ideas");
  let unitValue = parseFloat(store.get("atlas-unit-value", "")) || null;

  // 1, 2, 5 × 10^n inside [lo, hi] (log10 space); powers of ten only when crowded.
  function logTicks(lo, hi) {
    const out = [];
    for (let e = Math.floor(lo) - 1; e <= Math.ceil(hi); e++)
      for (const m of [1, 2, 5]) {
        const v = m * 10 ** e;
        if (Math.log10(v) >= lo && Math.log10(v) <= hi) out.push(v);
      }
    return out.length > 8 ? out.filter(v => /^1/.test(String(v))) : out;
  }
  const money = v => (v >= 1000 ? `$${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}K` : v >= 10 ? `$${v.toFixed(0)}` : v >= 1 ? `$${v.toFixed(1)}` : `$${v.toFixed(2)}`);
  const times = v => (v >= 10 ? `${v.toFixed(0)}×` : v >= 1 ? `${+v.toFixed(1)}×` : `${+v.toFixed(2)}×`);

  const CLASS = {
    high: { name: "High-yield", color: C.ink, chip: "bg-ink text-white" },
    explore: { name: "Exploratory / mixed", color: C.cloudy, chip: "bg-line-soft text-ink-soft" },
    low: { name: "Low-yield", color: C.crail, chip: "bg-crail text-white" },
  };

  function quadrant() {
    const data = A.yield[yMode];
    const FLOOR = 0.02; // where "no output" sits on the log axis
    // Drawn at the card's real width (1 unit = 1 px), so it fills the space and
    // text stays the same size on any screen.
    const W = Math.max(420, Math.round($("#quadrant").clientWidth) || 760);
    const H = Math.round(Math.min(580, Math.max(380, W * 0.5)));
    const P = { l: 52, r: 16, t: 18, b: 34 };
    const yOf = i => Math.max(FLOOR, unitValue ? (i.work * unitValue) / i.cost : i.rel);
    // With a dollar value per unit, the line is a real break-even: colours and
    // hints follow it instead of the median.
    const items = data.items.map(i => {
      if (!unitValue || i.cls === "explore") return i;
      const y = (i.work * unitValue) / i.cost;
      const cls = y >= 1 ? "high" : "low";
      return { ...i, cls, routeCheaper: cls === "low" && y < 0.5 && i.topTierShare >= 0.7 && i.cost >= 5 };
    });
    if (!items.length) {
      $("#quadrant").innerHTML = `<p class="text-sm text-muted">No priced sessions yet.</p>`;
      return;
    }
    const lx = v => Math.log10(Math.max(v, 0.01));
    const ly = v => Math.log10(v);
    const xs = items.map(i => lx(i.cost)), ys = items.map(i => ly(yOf(i)));
    const full = { x0: Math.min(...xs) - 0.15, x1: Math.max(...xs) + 0.2, y0: ly(FLOOR) - 0.25, y1: Math.max(...ys, 0.6) + 0.25 };
    const v = qView || full;
    const sx = val => P.l + ((lx(val) - v.x0) / (v.x1 - v.x0)) * (W - P.l - P.r);
    const sy = val => H - P.b - ((ly(val) - v.y0) / (v.y1 - v.y0)) * (H - P.t - P.b);
    const inX = x => x >= P.l && x <= W - P.r, inY = y => y >= P.t && y <= H - P.b;
    const clampX = x => Math.min(Math.max(x, P.l), W - P.r), clampY = y => Math.min(Math.max(y, P.t), H - P.b);
    const maxCost = Math.max(...items.map(i => i.cost));
    const mx = sx(data.costMid), my = sy(1);
    const zoomed = Boolean(qView);

    const pts = items
      .map(i => ({ ...i, y: yOf(i), cx: sx(i.cost), cy: sy(yOf(i)), r: 5 + 20 * Math.sqrt(i.cost / maxCost) }))
      .filter(p => inX(p.cx) && inY(p.cy))
      .sort((a, b) => b.r - a.r); // small bubbles on top
    const lows = items.filter(i => i.cls === "low").length;
    $("#trapCount").textContent = lows ? `${lows} to fix` : "nothing to fix";

    // Names written next to the bubbles: every idea, or the 8 costliest sessions.
    const named = new Set((yMode === "ideas" ? pts : [...pts].sort((a, b) => b.cost - a.cost).slice(0, 8)).map(p => p.id));
    const boxes = [];
    const labels = pts
      .filter(p => named.has(p.id))
      .sort((a, b) => b.cost - a.cost)
      .map(p => {
        const text = cut(p.label, 30);
        const w = text.length * 6.4;
        for (const side of [1, -1]) {
          const x = side > 0 ? p.cx + p.r + 6 : p.cx - p.r - 6 - w;
          const box = { x0: x - 2, x1: x + w + 2, y0: p.cy - 9, y1: p.cy + 6 };
          if (box.x0 < P.l || box.x1 > W - P.r) continue;
          if (boxes.some(b => b.x0 < box.x1 && box.x0 < b.x1 && b.y0 < box.y1 && box.y0 < b.y1)) continue;
          boxes.push(box);
          return `<text x="${x}" y="${p.cy + 4}" font-size="11.5" font-weight="600" fill="${C.ink}" paint-order="stroke" stroke="${C.white}" stroke-width="3" class="pointer-events-none">${esc(text)}</text>`;
        }
        return "";
      })
      .join("");

    const label = (x, y, t, anchor, color = C.muted, weight = 400) => `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="ui-monospace, monospace" font-size="11" font-weight="${weight}" letter-spacing="0.06em" fill="${color}">${t}</text>`;
    const xTicks = logTicks(v.x0, v.x1);
    const yTicks = logTicks(Math.max(v.y0, ly(FLOOR) + 0.15), v.y1);
    const qx = clampX(mx), qy = clampY(my);
    const dots = pts
      .map((p, i) => {
        const c = CLASS[p.cls].color;
        return `<g data-i="${i}" tabindex="0" role="button" aria-label="${esc(p.label)}: ${CLASS[p.cls].name}, ${money(p.cost)}, yield ${times(p.y)}">
          <circle cx="${p.cx.toFixed(1)}" cy="${p.cy.toFixed(1)}" r="${p.r.toFixed(1)}" fill="${c}" fill-opacity="0.16" stroke="${c}" stroke-width="1.75"></circle>
          <circle cx="${p.cx.toFixed(1)}" cy="${p.cy.toFixed(1)}" r="2.5" fill="${c}"></circle></g>`;
      })
      .join("");
    const beLabel = unitValue ? `BREAK-EVEN · 1 UNIT = ${money(unitValue)}` : "BREAK-EVEN · YIELD 1 = YOUR MEDIAN";
    const beW = beLabel.length * 7.9 + 14;

    $("#quadZoom").innerHTML = `
      <div role="group" aria-label="Show" class="flex border border-line rounded-lg overflow-hidden bg-white">
        ${["ideas", "sessions"].map(m => `<button type="button" data-ymode="${m}" aria-pressed="${yMode === m}" class="px-2.5 h-8 text-xs font-semibold ${yMode === m ? "bg-ink text-white" : "text-ink hover:bg-pampas-50"}">${m === "ideas" ? "Ideas" : "Sessions · 30d"}</button>`).join("")}
      </div>
      <label class="flex items-center gap-1.5 h-8 border border-line rounded-lg bg-white px-2 text-xs text-muted" title="Optional: what one unit of useful work is worth to you. Without it, yield is relative to your median.">
        1 unit = $<input data-unit type="number" min="0" step="1" placeholder="—" value="${unitValue ?? ""}" class="w-14 bg-transparent outline-none text-ink font-semibold" aria-label="Dollar value of one unit of useful work">
      </label>
      ${zoomed ? `<span class="chip bg-ink text-white">Zoomed · ${pts.length} of ${items.length}</span>` : ""}
      <div role="group" aria-label="Zoom" class="flex border border-line rounded-lg overflow-hidden bg-white">
        <button type="button" data-zoom="in" aria-label="Zoom in" class="w-8 h-8 text-sm font-semibold text-ink hover:bg-pampas-50">+</button>
        <button type="button" data-zoom="out" aria-label="Zoom out" ${zoomed ? "" : "disabled"} class="w-8 h-8 text-sm font-semibold text-ink border-l border-line hover:bg-pampas-50 disabled:text-cloudy disabled:hover:bg-white">−</button>
        <button type="button" data-zoom="reset" ${zoomed ? "" : "disabled"} class="px-2.5 h-8 text-xs font-semibold text-ink border-l border-line hover:bg-pampas-50 disabled:text-cloudy disabled:hover:bg-white">Reset</button>
      </div>`;

    const box = $("#quadrant");
    box.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" class="block max-w-full h-auto select-none" role="img" aria-label="Token yield: useful work per dollar against estimated cost">
        <defs><clipPath id="qClip"><rect x="${P.l}" y="${P.t}" width="${W - P.l - P.r}" height="${H - P.t - P.b}"></rect></clipPath></defs>
        <rect x="${P.l}" y="${P.t}" width="${W - P.l - P.r}" height="${H - P.t - P.b}" fill="${C.white}" stroke="${C.line}"></rect>
        <g clip-path="url(#qClip)">
          <rect x="${qx}" y="${qy}" width="${Math.max(0, W - P.r - qx)}" height="${Math.max(0, H - P.b - qy)}" fill="#FBF2EE"></rect>
          ${xTicks.map(t => `<line x1="${sx(t)}" y1="${P.t}" x2="${sx(t)}" y2="${H - P.b}" stroke="${C.line}" stroke-opacity="0.55"></line>`).join("")}
          ${yTicks.map(t => `<line x1="${P.l}" y1="${sy(t)}" x2="${W - P.r}" y2="${sy(t)}" stroke="${C.line}" stroke-opacity="0.55"></line>`).join("")}
          ${inY(sy(FLOOR)) ? `<rect x="${P.l}" y="${sy(FLOOR) - 10}" width="${W - P.l - P.r}" height="20" fill="${C.pampas}" fill-opacity="0.7"></rect>` : ""}
          ${inX(mx) ? `<line x1="${mx}" y1="${P.t}" x2="${mx}" y2="${H - P.b}" stroke="#C9C4B8" stroke-dasharray="4 4"></line>` : ""}
          ${inY(my) ? `<line x1="${P.l}" y1="${my}" x2="${W - P.r}" y2="${my}" stroke="${C.ink}" stroke-width="1.25" stroke-dasharray="6 4"></line>` : ""}
        </g>
        ${zoomed ? "" : `${label(P.l + 10, P.t + 16, "SCALE THIS", "start", C.muted, 600)}
        ${label(W - P.r - 10, P.t + 16, "IMPORTANT — OPTIMIZE", "end", C.muted, 600)}
        ${inY(my + 18) ? label(W - P.r - 10, my + 18, "FIX, ROUTE CHEAPER, OR STOP", "end", "#9E4A2D", 700) : ""}
        ${inY(my + 18) ? label(P.l + 10, my + 34, "LOW PRIORITY", "start", C.muted, 600) : ""}`}
        ${inY(my) ? `<rect x="${P.l + 8}" y="${my - 21}" width="${beW}" height="17" rx="3" fill="${C.ink}"></rect>${label(P.l + 16, my - 8.5, beLabel, "start", C.white, 600)}` : ""}
        ${inY(sy(FLOOR)) ? label(W - P.r - 8, sy(FLOOR) + 4, "NO OUTPUT", "end", C.muted) : ""}
        ${xTicks.map(t => label(sx(t), H - 14, money(t), "middle")).join("")}
        ${yTicks.map(t => label(P.l - 6, sy(t) + 4, times(t), "end")).join("")}
        ${label((P.l + W - P.r) / 2, H - 1, "ESTIMATED COST →", "middle", C.ink, 600)}
        <g data-guides class="hidden">
          <line data-gx x1="0" y1="0" x2="0" y2="${H - P.b}" stroke="${C.crail}" stroke-dasharray="3 3"></line>
          <line data-gy x1="${P.l}" y1="0" x2="0" y2="0" stroke="${C.crail}" stroke-dasharray="3 3"></line>
        </g>
        <g data-dots clip-path="url(#qClip)">${dots}</g>
        <g clip-path="url(#qClip)">${labels}</g>
        <circle data-ring r="0" fill="none" stroke="${C.crail}" stroke-width="2.5" class="hidden pointer-events-none"></circle>
        <rect data-brush class="hidden pointer-events-none" fill="${C.crail}" fill-opacity="0.08" stroke="${C.crail}" stroke-dasharray="4 3"></rect>
      </svg>
      <div data-tip role="tooltip" class="hidden absolute z-20 w-[290px] card shadow-[0_12px_32px_rgba(35,33,30,0.16)] p-3.5 flex-col gap-2 pointer-events-none"></div>`;
    box.classList.add("relative");

    // Pixel <-> log-domain conversion for zooming.
    const fromPx = (x, y) => ({
      lxv: v.x0 + ((x - P.l) / (W - P.l - P.r)) * (v.x1 - v.x0),
      lyv: v.y0 + ((H - P.b - y) / (H - P.t - P.b)) * (v.y1 - v.y0),
    });
    const setView = next => {
      // Never zoom further out than everything, or into less than a sliver.
      const w = Math.min(full.x1 - full.x0, Math.max(0.15, next.x1 - next.x0));
      const h = Math.min(full.y1 - full.y0, Math.max(0.15, next.y1 - next.y0));
      const x0 = Math.max(full.x0, Math.min(next.x0, full.x1 - w));
      const y0 = Math.max(full.y0, Math.min(next.y0, full.y1 - h));
      const isFull = w >= full.x1 - full.x0 - 1e-6 && h >= full.y1 - full.y0 - 1e-6;
      qView = isFull ? null : { x0, x1: x0 + w, y0, y1: y0 + h };
      quadrant();
    };
    const zoomAt = (cx, cy, factor) => {
      const c = fromPx(cx, cy);
      setView({
        x0: c.lxv - (c.lxv - v.x0) * factor,
        x1: c.lxv + (v.x1 - c.lxv) * factor,
        y0: c.lyv - (c.lyv - v.y0) * factor,
        y1: c.lyv + (v.y1 - c.lyv) * factor,
      });
    };
    $("#quadZoom").onclick = e => {
      const m = e.target.closest("[data-ymode]");
      if (m) {
        yMode = m.dataset.ymode;
        store.set("atlas-yield-mode", yMode);
        qView = null;
        return quadrant();
      }
      const b = e.target.closest("[data-zoom]");
      if (!b || b.disabled) return;
      if (b.dataset.zoom === "reset") (qView = null), quadrant();
      else zoomAt((P.l + W - P.r) / 2, (P.t + H - P.b) / 2, b.dataset.zoom === "in" ? 0.6 : 1 / 0.6);
    };
    $("#quadZoom").onchange = e => {
      if (!e.target.matches("[data-unit]")) return;
      unitValue = parseFloat(e.target.value) > 0 ? parseFloat(e.target.value) : null;
      store.set("atlas-unit-value", unitValue);
      qView = null;
      quadrant();
    };

    const svg = box.querySelector("svg");
    const tip = box.querySelector("[data-tip]");
    const ring = box.querySelector("[data-ring]");
    const guides = box.querySelector("[data-guides]");
    const nodes = [...box.querySelectorAll("[data-i]")];
    let active = -1;

    const toSvg = (clientX, clientY) => {
      const pt = svg.createSVGPoint();
      pt.x = clientX;
      pt.y = clientY;
      return pt.matrixTransform(svg.getScreenCTM().inverse());
    };
    const toBox = (x, y) => {
      const pt = svg.createSVGPoint();
      pt.x = x;
      pt.y = y;
      const scr = pt.matrixTransform(svg.getScreenCTM());
      const b = box.getBoundingClientRect();
      return { x: scr.x - b.left, y: scr.y - b.top };
    };
    const open = p => go(p.kind === "idea" ? `#graph/${p.id}` : `#session/${p.id}`);

    function show(i) {
      if (i === active) return;
      active = i;
      if (i < 0) {
        tip.classList.add("hidden");
        tip.classList.remove("flex");
        ring.classList.add("hidden");
        guides.classList.add("hidden");
        svg.classList.remove("q-hover");
        nodes.forEach(c => c.classList.remove("q-on"));
        return;
      }
      const p = pts[i];
      const k = CLASS[p.cls];
      svg.classList.add("q-hover");
      nodes.forEach((c, j) => c.classList.toggle("q-on", j === i));
      ring.setAttribute("cx", p.cx);
      ring.setAttribute("cy", p.cy);
      ring.setAttribute("r", p.r + 5);
      ring.classList.remove("hidden");
      const gx = guides.querySelector("[data-gx]"), gy = guides.querySelector("[data-gy]");
      gx.setAttribute("x1", p.cx);
      gx.setAttribute("x2", p.cx);
      gx.setAttribute("y1", p.cy);
      gy.setAttribute("x2", p.cx);
      gy.setAttribute("y1", p.cy);
      gy.setAttribute("y2", p.cy);
      guides.classList.remove("hidden");
      const stat = (name, val) => `<div class="flex flex-col"><span class="font-mono text-[10px] text-muted">${name}</span><span class="text-sm font-semibold">${val}</span></div>`;
      tip.innerHTML = `
        <div class="flex items-center justify-between gap-2"><span class="chip ${k.chip}">${k.name}</span><span class="font-mono text-[10px] text-muted">${p.kind === "idea" ? `${p.sessions} sessions · ` : ""}${day(p.last)}</span></div>
        <div class="text-[13px] font-semibold leading-snug text-ink">${esc(cut(p.label, 90))}</div>
        <div class="grid grid-cols-3 gap-2 border-t border-line-soft pt-2">
          ${stat("est. cost", money(p.cost))}${stat("work units", p.work)}${stat(unitValue ? "yield" : "vs median", p.work ? times(p.y) : "none")}
          ${stat("files", p.files)}${stat("commits", p.commits)}${stat("PRs merged", `${p.prsMerged}/${p.prs}`)}
        </div>
        ${p.routeCheaper ? `<div class="rounded-lg bg-crail-50 text-crail-700 text-[11px] leading-snug px-2.5 py-1.5"><b>Route cheaper?</b> ${Math.round(p.topTierShare * 100)}% of this spend ran on Opus/Fable-tier models for little output. A Sonnet or Haiku model may do this kind of work for less.</div>` : ""}
        <div class="text-[11px] text-muted">${p.kind === "idea" ? "Click to open this idea in the graph" : "Click to read the conversation"}</div>`;
      tip.classList.remove("hidden");
      tip.classList.add("flex");
      // Keep the card inside the chart: flip left/up near the edges.
      const at = toBox(p.cx, p.cy);
      const bw = box.clientWidth, bh = box.clientHeight;
      const left = at.x + p.r + 290 > bw ? at.x - p.r - 12 - 290 : at.x + p.r + 12;
      const top = Math.min(Math.max(at.y - 40, 0), Math.max(0, bh - tip.offsetHeight));
      tip.style.left = `${Math.max(0, left)}px`;
      tip.style.top = `${top}px`;
    }

    // Drag to draw a box and zoom into it; a click without a drag opens a bubble.
    const brush = box.querySelector("[data-brush]");
    let drag = null;
    svg.addEventListener("mousedown", e => {
      if (e.button !== 0) return;
      const m = toSvg(e.clientX, e.clientY);
      drag = { x: m.x, y: m.y, moved: false };
    });
    window.addEventListener("mouseup", function up(e) {
      window.removeEventListener("mouseup", up);
      if (!drag) return;
      const d = drag;
      drag = null;
      brush.classList.add("hidden");
      if (!d.moved) return;
      const m = toSvg(e.clientX, e.clientY);
      const a = fromPx(clampX(Math.min(d.x, m.x)), clampY(Math.max(d.y, m.y)));
      const b = fromPx(clampX(Math.max(d.x, m.x)), clampY(Math.min(d.y, m.y)));
      setView({ x0: a.lxv, x1: b.lxv, y0: a.lyv, y1: b.lyv });
    });
    // Pinch on a trackpad (or ⌘/Ctrl + scroll) zooms around the pointer;
    // plain scrolling still scrolls the page.
    svg.addEventListener(
      "wheel",
      e => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        const m = toSvg(e.clientX, e.clientY);
        zoomAt(m.x, m.y, Math.exp(e.deltaY * 0.01));
      },
      { passive: false }
    );
    svg.addEventListener("dblclick", () => {
      if (qView) (qView = null), quadrant();
    });

    // The bubble under the pointer: inside its circle, else the nearest within reach.
    svg.addEventListener("mousemove", e => {
      const m = toSvg(e.clientX, e.clientY);
      if (drag) {
        if (Math.abs(m.x - drag.x) + Math.abs(m.y - drag.y) > 6) drag.moved = true;
        if (drag.moved) {
          show(-1);
          brush.setAttribute("x", Math.min(drag.x, m.x));
          brush.setAttribute("y", Math.min(drag.y, m.y));
          brush.setAttribute("width", Math.abs(m.x - drag.x));
          brush.setAttribute("height", Math.abs(m.y - drag.y));
          brush.classList.remove("hidden");
          return;
        }
      }
      let best = -1, bestD = Infinity;
      pts.forEach((p, i) => {
        const d = Math.hypot(p.cx - m.x, p.cy - m.y) - p.r;
        if (d < 14 && d < bestD) (bestD = d), (best = i);
      });
      show(best);
      svg.style.cursor = best >= 0 ? "pointer" : "crosshair";
    });
    svg.addEventListener("mouseleave", () => show(-1));
    svg.addEventListener("click", e => {
      if (e.detail > 1) return; // part of a double-click
      if (active >= 0) open(pts[active]);
    });
    svg.style.cursor = "crosshair";
    nodes.forEach((c, i) => {
      c.addEventListener("focus", () => show(i));
      c.addEventListener("blur", () => show(-1));
      c.addEventListener("keydown", e => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open(pts[i]);
        }
      });
    });
  }

  function resume() {
    const rows = A.resume.slice(0, 4).map(r => {
      const s = sessions.get(r.id);
      const [top, ...rest] = r.reasons;
      const branch = s.branches[s.branches.length - 1];
      return `
        <article class="border-t border-line-soft pt-3 flex flex-col gap-1.5">
          <div class="flex items-center justify-between gap-2">
            <div class="flex flex-wrap gap-1.5">
              <span class="chip bg-crail-50 text-crail-700">${esc(top)}</span>
              ${rest.map(x => `<span class="chip bg-line-soft text-ink-soft">${esc(x)}</span>`).join("")}
            </div>
            <span class="font-mono text-[11px] text-muted whitespace-nowrap">${when(s.last)}</span>
          </div>
          <div class="text-sm font-semibold leading-snug">${esc(s.title)}</div>
          <div class="font-mono text-[11px] text-muted break-words">${esc([s.repo, branch, `${num(s.tokens)} tokens`, s.subagents ? `${s.subagents} subagents` : ""].filter(Boolean).join(" · "))}</div>
          <div class="text-xs text-ink-soft leading-relaxed">${esc(cut(plain(s.lastSpeaker === "user" ? "You: " + s.lastPrompt : s.lastAssistant || s.lastPrompt), 110))}</div>
          <div class="flex items-center gap-2 pt-1">
            ${continueButton(s)}
            ${copyButton(resumeCmd(s), "Copy")}
            ${s.cluster ? `<a href="#graph/${s.cluster}/${s.id}" class="ml-auto text-xs font-medium text-ink underline decoration-line-dash underline-offset-4 hover:decoration-ink">In graph</a>` : ""}
          </div>
        </article>`;
    });
    $("#resumeCount").textContent = `${A.resume.length} worth picking up`;
    $("#resume").innerHTML = rows.join("") || `<p class="text-sm text-muted">Nothing unfinished in the last 14 days.</p>`;
  }

  function pipeline() {
    $("#pipeline").innerHTML = STAGES.map(([key, name]) => {
      const list = A.clusters.filter(c => c.stage === key);
      const cards = list
        .slice(0, 4)
        .map((c, i) => {
          const dark = key === "review" || (key === "building" && i === 0);
          return `<a href="#graph/${c.id}" class="${dark ? "bg-ink text-white" : "bg-white text-ink border border-line"} rounded-[10px] px-3 py-2.5 flex flex-col gap-1 hover:border-crail transition-colors">
            <span class="text-[13px] font-semibold leading-snug">${esc(cut(c.name, 60))}</span>
            <span class="text-xs leading-snug opacity-75">${c.sessions.length} sessions · ${esc(cut(c.repos.slice(0, 2).join(", "), 40))}</span>
            <span class="font-mono text-[10px] opacity-70">${esc(c.tickets.slice(0, 3).join(" · ") || "no tickets")} · ${day(c.last)}</span>
          </a>`;
        })
        .join("");
      return `<div class="flex flex-col gap-2.5 rounded-[12px] bg-pampas-50 p-3">
        <div class="flex items-center justify-between"><span class="eyebrow uppercase">${name}</span><span class="font-mono text-[11px] text-muted">${list.length}</span></div>
        ${cards || `<span class="text-xs text-muted">—</span>`}
        ${list.length > 4 ? `<a href="#graph" class="text-xs text-ink underline underline-offset-4">+${list.length - 4} more</a>` : ""}
      </div>`;
    }).join("");
  }

  function decisions() {
    const open = A.decisions.filter(d => d.open);
    const list = (open.length ? open : A.decisions).slice(-4).reverse();
    $("#decisions").innerHTML =
      list
        .map(
          d => `<article class="border border-line-soft rounded-[10px] px-3 py-2.5 flex flex-col gap-1.5">
          <div class="flex items-center justify-between gap-2">
            <span class="chip ${d.open ? "bg-crail-50 text-crail-700" : "bg-line-soft text-ink-soft"}">${d.open ? "Open" : esc(cut(d.result || "Recorded", 24))}</span>
            <span class="font-mono text-[11px] text-muted">${when(d.ts)}</span>
          </div>
          <div class="text-[13px] font-medium leading-snug">${esc(cut(d.decision, 150))}</div>
          ${d.why ? `<div class="text-xs text-muted leading-snug">${esc(cut(d.why, 90))}</div>` : ""}
          <span class="font-mono text-[10px] text-muted">${esc(d.file.split("/").pop())} · row ${d.row}</span>
        </article>`
        )
        .join("") || `<p class="text-sm text-muted">No decision logs found next to your projects. Any <code class="font-mono">*decisions*.tsv</code> with ts / decision / result columns is picked up.</p>`;
  }

  // --- graph view --------------------------------------------------------------------
  let current = { cluster: null, session: null, entity: null, filter: "" };
  let lastView = null;

  function clusterList() {
    const f = current.filter.toLowerCase();
    const match = c =>
      !f ||
      c.name.toLowerCase().includes(f) ||
      c.tickets.some(t => t.toLowerCase().includes(f)) ||
      c.repos.some(r => r.toLowerCase().includes(f)) ||
      c.sessions.some(id => sessions.get(id).title.toLowerCase().includes(f) || sessions.get(id).files.some(x => x.toLowerCase().includes(f)));
    const list = A.clusters.filter(match);
    $("#clusterList").innerHTML =
      list
        .map(c => {
          const on = c.id === current.cluster;
          return `<a href="#graph/${c.id}" class="flex items-center justify-between gap-2 min-h-[44px] rounded-[10px] px-2.5 py-2 ${on ? "bg-ink text-white" : "text-ink hover:bg-pampas-50"}">
            <span class="flex flex-col gap-0.5 min-w-0">
              <span class="text-[13px] font-semibold truncate">${esc(c.name)}</span>
              <span class="font-mono text-[10px] opacity-75 truncate">${esc(c.tickets.slice(0, 3).join(" · ") || c.repos[0])}</span>
            </span>
            <span class="font-mono text-[11px] opacity-80">${c.sessions.length}</span>
          </a>`;
        })
        .join("") || `<p class="text-sm text-muted px-2">No idea matches “${esc(current.filter)}”.</p>`;
  }

  function graph(c) {
    const W = Math.max(560, Math.round($("#graph").clientWidth) || 820);
    const H = Math.round(Math.min(640, Math.max(460, W * 0.6)));
    const cx = W / 2, cy = H / 2;
    // Sessions on an inner ring (room for their labels outside it), shared
    // tickets/files/branches on an outer ring.
    const rx1 = Math.min(W * 0.27, W / 2 - 190), ry1 = H * 0.31;
    const rx2 = W / 2 - 95, ry2 = H / 2 - 24;
    const ids = c.sessions.slice(-18);
    const n = ids.length;
    const pos = new Map();
    ids.forEach((id, i) => {
      const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
      pos.set(id, { x: cx + rx1 * Math.cos(a), y: cy + ry1 * Math.sin(a), a });
    });

    // Entities sit on an outer ring near the sessions they connect.
    const ents = c.shared
      .map(e => ({ ...e, sessions: e.sessions.filter(id => pos.has(id)) }))
      .filter(e => e.sessions.length >= 2)
      .slice(0, 10)
      .map(e => {
        const sx = e.sessions.reduce((t, id) => t + Math.cos(pos.get(id).a), 0);
        const sy = e.sessions.reduce((t, id) => t + Math.sin(pos.get(id).a), 0);
        return { ...e, a: Math.atan2(sy, sx) };
      })
      .sort((p, q) => p.a - q.a);
    for (let i = 1; i < ents.length; i++) if (ents[i].a - ents[i - 1].a < 0.42) ents[i].a = ents[i - 1].a + 0.42;
    ents.forEach(e => {
      e.x = cx + rx2 * Math.cos(e.a);
      e.y = cy + ry2 * Math.sin(e.a);
    });

    const lines = [];
    ids.forEach(id => {
      const p = pos.get(id);
      lines.push(`<line x1="${cx}" y1="${cy}" x2="${p.x}" y2="${p.y}" stroke="${C.line}" stroke-width="1.5"></line>`);
      const s = sessions.get(id);
      if (s.spawnedFrom && pos.has(s.spawnedFrom)) {
        const q = pos.get(s.spawnedFrom);
        lines.push(`<line x1="${q.x}" y1="${q.y}" x2="${p.x}" y2="${p.y}" stroke="${C.ink}" stroke-opacity="0.7" stroke-width="1.5" stroke-dasharray="5 4"></line>`);
      }
    });
    const entKey = e => `${e.kind}:${e.label}`;
    const focusEnt = ents.find(e => entKey(e) === current.entity);
    const inFocus = id => !focusEnt || focusEnt.sessions.includes(id);
    ents.forEach(e =>
      e.sessions.forEach(id => {
        const p = pos.get(id);
        const hot = focusEnt ? e === focusEnt : id === current.session;
        lines.push(`<line x1="${e.x}" y1="${e.y}" x2="${p.x}" y2="${p.y}" stroke="${hot ? C.crail : C.cloudy}" stroke-opacity="${hot ? 0.9 : focusEnt ? 0.2 : 0.55}" stroke-width="${hot ? 1.75 : 1}"></line>`);
      })
    );

    const kindFill = { ticket: C.cloudy, branch: "#D9D5CB", file: "#EFEDE6", pr: C.crail50, term: C.white };
    const entNodes = ents
      .map(e => {
        const label = cut(e.kind === "file" ? e.label.split("/").pop() : e.label, 22);
        const w = Math.max(58, label.length * 7.2 + 18);
        const on = e === focusEnt;
        return `<g transform="translate(${e.x},${e.y})" class="cursor-pointer group" data-entity="${esc(entKey(e))}" tabindex="0" role="button" aria-pressed="${on}" aria-label="${esc(e.kind)} ${esc(e.label)}, ${e.sessions.length} sessions"><title>${esc(e.kind)}: ${esc(e.label)} · ${e.sessions.length} sessions</title>
          <rect x="${-w / 2}" y="-12" width="${w}" height="24" rx="6" fill="${kindFill[e.kind]}" stroke="${on ? C.crail : "#D9D5CB"}" stroke-width="${on ? 2 : 1}" class="group-hover:stroke-crail"></rect>
          <text text-anchor="middle" y="4" font-family="ui-monospace, monospace" font-size="11.5" fill="${C.ink}">${esc(label)}</text></g>`;
      })
      .join("");

    const sessNodes = ids
      .map(id => {
        const s = sessions.get(id);
        const p = pos.get(id);
        const sel = id === current.session;
        const label = cut(s.title, 24);
        const right = Math.cos(p.a) >= -0.05;
        const w = label.length * 7.6 + 16;
        return `<g transform="translate(${p.x},${p.y})" class="cursor-pointer group" opacity="${inFocus(id) ? 1 : 0.3}" data-node="${id}" tabindex="0" role="button" aria-pressed="${sel}" aria-label="${esc(s.title)}">
          <rect x="${right ? -16 : -w}" y="-16" width="${w + 16}" height="34" fill="transparent"></rect>
          <circle r="16" fill="transparent"></circle>
          <circle r="${sel ? 10 : 7}" fill="${sel ? C.crail : C.ink}" stroke="${sel ? C.ink : C.white}" stroke-width="${sel ? 3 : 2}"></circle>
          <text x="${right ? 13 : -13}" y="-1" text-anchor="${right ? "start" : "end"}" font-size="13" font-weight="600" fill="${C.ink}" class="group-hover:fill-crail" paint-order="stroke" stroke="${C.pampas}" stroke-width="3">${esc(label)}</text>
          <text x="${right ? 13 : -13}" y="12" text-anchor="${right ? "start" : "end"}" font-family="ui-monospace, monospace" font-size="10" fill="${C.muted}" paint-order="stroke" stroke="${C.pampas}" stroke-width="3">${day(s.first)}${s.spawnedFrom ? " · spawned" : ""}</text>
        </g>`;
      })
      .join("");

    const title = cut(c.name, 26);
    const cw = Math.max(120, title.length * 7.4 + 34);
    $("#graph").innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" class="block max-w-full h-auto" role="img" aria-label="Sessions and shared tickets, branches and files in this idea">
        ${lines.join("")}
        ${entNodes}
        <g transform="translate(${cx},${cy})"><rect x="${-cw / 2}" y="-19" width="${cw}" height="38" rx="19" fill="${C.crail}"></rect>
          <text text-anchor="middle" y="5" font-size="13" font-weight="600" fill="${C.white}">${esc(title)}</text></g>
        ${sessNodes}
      </svg>
      ${c.sessions.length > n ? `<p class="text-xs text-muted px-1">Showing the latest ${n} of ${c.sessions.length} sessions.</p>` : ""}`;
  }

  function entityInspector(key, c) {
    const e = c.shared.find(x => `${x.kind}:${x.label}` === key);
    if (!e) return;
    const rows = e.sessions
      .map(id => sessions.get(id))
      .sort((a, b) => String(a.first).localeCompare(String(b.first)))
      .map(s => `<li><a href="#graph/${c.id}/${s.id}" class="flex flex-col gap-0.5 rounded-lg px-2 py-1.5 hover:bg-pampas-50"><span class="text-[13px] font-semibold text-ink">${esc(s.title)}</span><span class="font-mono text-[11px] text-muted">${when(s.first)} · ${esc(s.repo)}</span></a></li>`)
      .join("");
    const others = A.clusters.filter(x => x.id !== c.id && x.shared.some(y => `${y.kind}:${y.label}` === key));
    $("#inspector").innerHTML = `
      <span class="eyebrow">SELECTED ${esc(e.kind.toUpperCase())}</span>
      <h2 class="m-0 text-[17px] font-semibold leading-snug font-mono break-all">${esc(e.label)}</h2>
      <div class="font-mono text-[11px] text-muted">Links ${e.sessions.length} sessions in this idea</div>
      <ul class="m-0 p-0 list-none flex flex-col gap-0.5 -mx-2">${rows}</ul>
      ${others.length ? `<div class="border-t border-line-soft pt-3 flex flex-col gap-2"><span class="text-[13px] font-semibold">Also in</span><div class="flex flex-wrap gap-1.5">${others.map(x => `<a href="#graph/${x.id}" class="chip bg-white border border-line text-ink hover:border-crail">${esc(cut(x.name, 36))}</a>`).join("")}</div></div>` : ""}
      <div class="mt-auto pt-2"><button type="button" data-clear-entity class="btn border border-line bg-white text-ink hover:bg-pampas-50">Clear selection</button></div>`;
  }

  function inspector(s, c) {
    const branch = s.branches.map(b => `<span class="tag bg-line-soft">${esc(b)}</span>`).join("");
    const tickets = s.tickets.map(t => `<span class="tag bg-white border border-line text-ink-soft">${esc(t)}</span>`).join("");
    const why = s.why.length
      ? s.why.map(w => `<li>${w.kind === "spawn" ? "Spawned from another session in this idea" : `Shares ${esc(w.kind)} <span class="font-mono text-xs">${esc(cut(w.label, 40))}</span> with ${w.with} other session${w.with > 1 ? "s" : ""}`}</li>`).join("")
      : `<li>Not clustered with other sessions.</li>`;
    const files = s.files.slice(0, 5).map(f => `<li class="font-mono text-[11px] truncate" title="${esc(f)}">${esc(f.split(":").pop())}</li>`).join("");
    $("#inspector").innerHTML = `
      <span class="eyebrow">SELECTED SESSION</span>
      <h2 class="m-0 text-[17px] font-semibold leading-snug">${esc(s.title)}</h2>
      <div class="font-mono text-[11px] text-muted leading-relaxed">${when(s.first)} → ${when(s.last)} · ${esc(s.repo)}<br>${num(s.tokens)} tokens · ${s.subagents} subagents · ${s.prompts} prompts<br>${s.edits} files edited · ${s.commits} commits · ${s.prs.length} PRs</div>
      ${branch || tickets ? `<div class="flex flex-wrap gap-1.5">${branch}${tickets}</div>` : ""}
      <div class="border-t border-line-soft pt-3 flex flex-col gap-2">
        <span class="text-[13px] font-semibold">Why it's in this idea</span>
        <ul class="m-0 pl-4 list-disc text-[13px] leading-relaxed text-ink-soft">${why}</ul>
      </div>
      ${files ? `<div class="border-t border-line-soft pt-3 flex flex-col gap-2"><span class="text-[13px] font-semibold">Files edited</span><ul class="m-0 p-0 list-none flex flex-col gap-1 text-ink-soft">${files}</ul></div>` : ""}
      <div class="border-t border-line-soft pt-3 flex flex-col gap-1.5">
        <span class="text-[13px] font-semibold">Where it started</span>
        <p class="m-0 text-xs text-ink-soft leading-relaxed">${esc(cut(s.firstPrompt, 220))}</p>
      </div>
      <div class="mt-auto flex flex-wrap gap-2 pt-2">${continueButton(s)}<a href="#session/${s.id}" class="btn border border-line bg-white text-ink hover:bg-pampas-50">Read</a>${copyButton(resumeCmd(s), "Copy")}</div>`;
  }

  function timeline(c) {
    $("#timelineRange").textContent = `${day(c.first)} → ${day(c.last)}`;
    $("#timeline").innerHTML = c.sessions
      .map(id => {
        const s = sessions.get(id);
        const sel = id === current.session;
        const color = sel ? "bg-crail" : s.prs.length ? "bg-ink" : "bg-cloudy";
        return `<a href="#graph/${c.id}/${id}" class="flex flex-col gap-2 pr-3 w-[170px] shrink-0 group">
          <span class="flex items-center"><span class="w-3 h-3 rounded-full ${color} shrink-0"></span><span class="flex-1 border-t-2 border-line"></span></span>
          <span class="font-mono text-[11px] text-muted">${when(s.first)}</span>
          <span class="text-[13px] font-semibold leading-snug text-ink group-hover:text-crail">${esc(cut(s.title, 60))}</span>
          <span class="text-xs text-muted leading-snug">${[s.prs.length ? `${s.prs.length} PR${s.prs.length > 1 ? "s" : ""}` : "", s.commits ? `${s.commits} commits` : "", s.edits ? `${s.edits} files` : "", s.spawnedFrom ? "spawned" : ""].filter(Boolean).join(" · ") || `${s.prompts} prompts`}</span>
        </a>`;
      })
      .join("");
  }

  function related(c) {
    $("#related").innerHTML = c.related.length
      ? c.related.map(id => `<a href="#graph/${id}" class="chip bg-white border border-line text-ink hover:border-crail">${esc(cut(clusters.get(id).name, 40))}</a>`).join("")
      : `<span class="text-xs text-muted">None yet</span>`;
  }

  function showGraph(cid, sid) {
    const c = clusters.get(cid) || A.clusters[0];
    if (!c) return;
    current.cluster = c.id;
    current.session = sid && c.sessions.includes(sid) ? sid : c.hub;
    $("#graphTitle").textContent = c.name;
    $("#graphEyebrow").textContent = `IDEA GRAPH · ${STAGES.find(x => x[0] === c.stage)[1].toUpperCase()} · ${c.sessions.length} SESSIONS`;
    clusterList();
    graph(c);
    if (current.entity) entityInspector(current.entity, c);
    else inspector(sessions.get(current.session), c);
    timeline(c);
    related(c);
  }

  // --- transcript view ---------------------------------------------------------------
  // Light markdown: code fences, inline code, bold, links, headings, lists.
  function md(src) {
    const parts = String(src || "").split(/```([\w+#.-]*)\n?([\s\S]*?)```/g);
    let out = "";
    for (let i = 0; i < parts.length; i += 3) {
      const text = esc(parts[i])
        .replace(/`([^`\n]+)`/g, '<code class="font-mono text-[12px] bg-pampas rounded px-1 py-px">$1</code>')
        .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
        .replace(/^#{1,6}\s+(.+)$\n?/gm, '<strong class="block text-[15px] mt-1">$1</strong>')
        .replace(/^\s*[-*]\s+(.+)$\n?/gm, '<span class="block pl-4 -indent-3">• $1</span>')
        .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener" class="text-ink underline underline-offset-2">$1</a>');
      out += `<div class="whitespace-pre-wrap break-words">${text.trim()}</div>`;
      if (i + 2 < parts.length) out += `<pre class="font-mono text-[12px] leading-relaxed bg-ink text-pampas rounded-lg p-3 overflow-x-auto my-1"><code>${esc(parts[i + 2])}</code></pre>`;
    }
    return out;
  }

  const api = path =>
    fetch(path, { headers: { "x-atlas-token": window.ATLAS_TOKEN } }).then(r => {
      // The server issues a new token each time it starts: pick it up.
      if (r.status === 401 && !sessionStorage.getItem("atlas-reloaded")) {
        sessionStorage.setItem("atlas-reloaded", "1");
        location.reload();
      }
      if (r.ok) sessionStorage.removeItem("atlas-reloaded");
      if (!r.ok) throw new Error(`${r.status}`);
      return r.json();
    });

  let live = null;
  let showTools = true;
  const expanded = new Set();
  $("#transcript").addEventListener(
    "toggle",
    e => {
      const key = e.target.dataset?.openKey;
      if (key) e.target.open ? expanded.add(key) : expanded.delete(key);
    },
    true
  );
  let open = { session: null, agent: null, data: null };

  function item(it, sid) {
    const t = `<span class="font-mono text-[10px] text-muted">${when(it.ts)}</span>`;
    if (it.kind === "user") {
      // "Edit & retry" appears on hover (always on touch screens, and when tabbed to),
      // with a tooltip that says what it does before you click.
      const retry =
        it.forkAt && window.ATLAS_TOKEN && !open.agent
          ? `<span class="relative group/retry">
              <button type="button" data-branch="${esc(it.uuid)}" aria-describedby="retry-tip-${esc(it.uuid)}" class="btn min-h-[30px] px-2.5 border border-line bg-white text-ink-soft hover:text-ink hover:border-ink opacity-0 group-hover/msg:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity">
                <svg class="w-3.5 h-3.5 mr-1.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>Edit &amp; retry</button>
              <span id="retry-tip-${esc(it.uuid)}" role="tooltip" class="pointer-events-none invisible opacity-0 group-hover/retry:visible group-hover/retry:opacity-100 group-focus-within/retry:visible group-focus-within/retry:opacity-100 transition-opacity absolute right-0 bottom-full mb-2 z-20 w-72 rounded-lg bg-ink text-white text-xs leading-relaxed px-3 py-2 shadow-lg">
                Rewrite this message and continue from here. A copy of the session is made up to just before it, so the original conversation stays exactly as it is.
              </span>
            </span>`
          : "";
      return `<div class="flex justify-end group/msg"><div class="max-w-[85%] bg-pampas border border-line rounded-[14px] rounded-br-md px-4 py-3 flex flex-col gap-1.5">
        <div class="flex items-center justify-between gap-3"><span class="text-[11px] font-semibold text-ink">You</span><span class="flex items-center gap-2">${retry}${t}</span></div>
        <div class="text-sm leading-relaxed text-ink">${md(it.text)}</div></div></div>`;
    }
    if (it.kind === "assistant")
      return `<div class="flex"><div class="max-w-[92%] bg-white border border-line rounded-[14px] rounded-bl-md px-4 py-3 flex flex-col gap-1.5">
        <div class="flex items-center justify-between gap-3"><span class="text-[11px] font-semibold text-ink">Claude${it.model ? ` <span class="font-mono font-normal text-muted">${esc(it.model)}</span>` : ""}</span>${t}</div>
        <div class="text-sm leading-relaxed text-ink">${md(it.text)}</div></div></div>`;
    if (it.kind === "notice") return `<div class="text-center font-mono text-[11px] text-muted px-6">${esc(it.text)}</div>`;
    if (it.kind === "tool") {
      if (it.subagent)
        return `<a href="#session/${sid}/${it.subagent.id}" class="flex items-center gap-3 border border-dashed border-cloudy rounded-[12px] px-4 py-3 bg-pampas-50 hover:border-ink">
          <span class="w-8 h-8 rounded-full bg-ink text-white flex items-center justify-center text-xs font-bold shrink-0">AG</span>
          <span class="flex flex-col gap-0.5 min-w-0"><span class="text-[13px] font-semibold text-ink">Subagent · ${esc(it.subagent.type)}</span><span class="text-xs text-ink-soft truncate">${esc(it.subagent.description || it.summary)}</span></span>
          <span class="ml-auto text-xs font-medium text-ink underline underline-offset-4 whitespace-nowrap">Open conversation</span></a>`;
      return `<details data-open-key="${esc(it.id)}" ${expanded.has(it.id) ? "open" : ""} class="border-t border-line-soft first:border-t-0">
        <summary class="cursor-pointer list-none flex items-center gap-2 px-3 py-1.5 min-h-[34px] hover:bg-white">
          <span class="${toolStyle(it.name).chip} shrink-0">${esc(toolLabel(it.name))}</span>
          <span class="font-mono text-[11px] text-muted truncate">${esc(it.summary)}</span>
          ${it.isError ? `<span class="chip bg-crail-50 text-crail-700 ml-auto">error</span>` : it.output === null ? `<span class="chip bg-line-soft text-ink-soft ml-auto">no result</span>` : ""}
        </summary>
        <div class="px-3 pb-3 flex flex-col gap-2">
          <pre class="font-mono text-[11px] leading-relaxed bg-white border border-line-soft rounded-lg p-2.5 overflow-x-auto whitespace-pre-wrap break-words">${esc(it.input)}</pre>
          ${it.output !== null ? `<pre class="font-mono text-[11px] leading-relaxed bg-ink text-pampas rounded-lg p-2.5 overflow-x-auto whitespace-pre-wrap break-words max-h-[360px] overflow-y-auto">${esc(it.output || "(empty)")}</pre>` : ""}
        </div></details>`;
    }
    return "";
  }

  // Tool names as people say them: "mcp__claude_ai_Slack__search" → "Slack · search".
  function toolLabel(name) {
    if (!name.startsWith("mcp__")) return name;
    const [, server, ...rest] = name.split("__");
    const short = server.replace(/^claude_ai_/, "").replace(/^plugin_[^_]+_/, "").replace(/_/g, " ");
    return `${short} · ${rest.join("__").replace(/_/g, " ")}`;
  }
  function toolStyle(name) {
    const base = "inline-flex items-center rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold whitespace-nowrap";
    if (name.startsWith("mcp__")) return { kind: "mcp", chip: `${base} bg-white border border-line text-ink` };
    if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name)) return { kind: "edit", chip: `${base} bg-crail-50 text-crail-700` };
    if (/^(Bash|BashOutput|KillShell|Monitor)$/.test(name)) return { kind: "shell", chip: `${base} bg-ink text-white` };
    if (/^(Read|Grep|Glob|LS|NotebookRead)$/.test(name)) return { kind: "read", chip: `${base} bg-line-soft text-ink-soft` };
    return { kind: "other", chip: `${base} bg-pampas text-ink-soft border border-line-soft` };
  }

  // A run of consecutive tool calls collapses into one row of badges.
  function toolGroup(calls) {
    if (!showTools) return "";
    const counts = new Map();
    calls.forEach(c => counts.set(c.name, (counts.get(c.name) || 0) + 1));
    const errors = calls.filter(c => c.isError).length;
    const kinds = new Set(calls.map(c => toolStyle(c.name).kind));
    const verbs = [kinds.has("read") && "read", kinds.has("edit") && "edited", kinds.has("shell") && "ran commands", kinds.has("mcp") && "used connectors"].filter(Boolean);
    const badges = [...counts]
      .sort((a, b) => b[1] - a[1])
      .map(([name, n]) => `<span class="${toolStyle(name).chip}">${esc(toolLabel(name))}${n > 1 ? ` <span class="opacity-70 font-normal">×${n}</span>` : ""}</span>`)
      .join("");
    const key = `g:${calls[0].id}`;
    return `<details data-open-key="${esc(key)}" ${expanded.has(key) ? "open" : ""} class="group/tools rounded-[10px] border border-line-soft bg-pampas-50">
      <summary class="cursor-pointer list-none flex flex-wrap items-center gap-1.5 px-3 py-2 min-h-[40px]">
        <svg class="w-3.5 h-3.5 text-muted transition-transform group-open/tools:rotate-90 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
        <span class="text-xs font-semibold text-ink-soft mr-1">${calls.length} tool call${calls.length > 1 ? "s" : ""}${verbs.length ? ` <span class="font-normal text-muted">· ${verbs.join(", ")}</span>` : ""}</span>
        ${badges}
        ${errors ? `<span class="chip bg-crail-50 text-crail-700 ml-auto">${errors} error${errors > 1 ? "s" : ""}</span>` : ""}
      </summary>
      <div class="border-t border-line-soft bg-pampas-50 rounded-b-[10px] overflow-hidden">${calls.map(c => item(c, open.session)).join("")}</div>
    </details>`;
  }

  // Words searched for, highlighted in the conversation opened from search.
  let transcriptQuery = "";
  function highlightTranscript() {
    const toks = tokensOf(transcriptQuery);
    if (!toks.length) return 0;
    const re = new RegExp(`(${toks.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
    const walker = document.createTreeWalker($("#transcript"), NodeFilter.SHOW_TEXT, {
      acceptNode: n => (n.parentElement.closest("details:not([open]), mark, button") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    const nodes = [];
    const has = new RegExp(re.source, "i"); // no /g: test() must not carry state between nodes
    while (walker.nextNode() && nodes.length < 400) if (has.test(walker.currentNode.nodeValue)) nodes.push(walker.currentNode);
    let count = 0;
    for (const n of nodes) {
      re.lastIndex = 0;
      const span = document.createElement("span");
      span.innerHTML = esc(n.nodeValue).replace(re, m => (count++, `<mark class="bg-crail-50 text-ink rounded-sm px-0.5 ring-1 ring-crail/40">${m}</mark>`));
      n.replaceWith(span);
    }
    $("#transcript mark")?.scrollIntoView({ block: "center" });
    return count;
  }

  function drawTranscript(keepBottom) {
    const box = $("#transcript");
    const atBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 80;
    const { items } = open.data;
    const prompts = items.filter(i => i.kind === "user").length;
    const tools = items.filter(i => i.kind === "tool").length;
    $("#transcriptCount").textContent = `${prompts} prompts · ${items.filter(i => i.kind === "assistant").length} replies · ${tools} tool calls`;
    const html = [];
    let run = [];
    const flush = () => {
      if (run.length) html.push(toolGroup(run));
      run = [];
    };
    for (const it of items) {
      if (it.kind === "tool" && !it.subagent) run.push(it);
      else {
        flush();
        html.push(item(it, open.session));
      }
    }
    flush();
    box.innerHTML = html.join("") || `<p class="text-sm text-muted">This conversation has no messages.</p>`;
    if (transcriptQuery && !keepBottom) {
      const n = highlightTranscript();
      $("#transcriptCount").textContent += n ? ` · ${n} matches for “${transcriptQuery}”` : ` · no matches for “${transcriptQuery}” in replies or prompts`;
    }
    if (keepBottom && atBottom) window.scrollTo({ top: document.body.scrollHeight });
  }

  function drawSubagents(list, sid, agentId) {
    $("#subagentList").innerHTML =
      `<a href="#session/${sid}" class="flex flex-col gap-0.5 rounded-[10px] px-2.5 py-2 min-h-[44px] ${!agentId ? "bg-ink text-white" : "text-ink hover:bg-pampas-50"}">
        <span class="text-[13px] font-semibold">Main conversation</span></a>` +
      (list.length
        ? list
            .map(
              s => `<a href="#session/${sid}/${s.id}" class="flex flex-col gap-0.5 rounded-[10px] px-2.5 py-2 min-h-[44px] ${s.id === agentId ? "bg-ink text-white" : "text-ink hover:bg-pampas-50"}">
          <span class="text-[13px] font-semibold truncate">${esc(s.description || s.id)}</span>
          <span class="font-mono text-[10px] opacity-75">${esc(s.type)}</span></a>`
            )
            .join("")
        : `<p class="text-xs text-muted px-2.5">No subagents in this session.</p>`);
  }

  async function showSession(sid, agentId) {
    const s = sessions.get(sid);
    if (!s) return go("#overview");
    $("#sessionTitle").textContent = agentId ? "Subagent conversation" : s.title;
    $("#sessionCrumbs").innerHTML = [
      `<a href="#overview" class="hover:text-crail">OVERVIEW</a>`,
      s.cluster ? `<a href="#graph/${s.cluster}/${s.id}" class="hover:text-crail">${esc(cut(clusters.get(s.cluster).name, 40).toUpperCase())}</a>` : "",
      agentId ? `<a href="#session/${s.id}" class="hover:text-crail">${esc(cut(s.title, 40).toUpperCase())}</a>` : "",
    ].filter(Boolean).join("<span>/</span>");
    $("#sessionMeta").textContent = `${when(s.first)} → ${when(s.last)} · ${s.repo} · ${num(s.tokens)} tokens · ${s.subagents} subagents · ${s.commits} commits · ${s.prs.length} PRs`;
    $("#sessionActions").innerHTML = (window.ATLAS_TOKEN ? `<button type="button" data-terminal="${s.id}" class="btn border border-line bg-white text-ink hover:bg-pampas-50">Open in Terminal</button>` : "") + copyButton(resumeCmd(s)) + (s.cluster ? `<a href="#graph/${s.cluster}/${s.id}" class="btn border border-line bg-white text-ink hover:bg-pampas-50">In graph</a>` : "") + (window.ATLAS_TOKEN && s.subagents > 0 ? `<a href="#floor/${s.id}" class="btn border border-line bg-white text-ink hover:bg-pampas-50">Watch on the floor</a>` : "");
    $("#transcriptHeading").textContent = agentId ? "Subagent conversation" : "Conversation";

    if (!window.ATLAS_TOKEN) {
      $("#composer").classList.add("hidden");
      $("#transcript").innerHTML = `<div class="rounded-[12px] bg-pampas-50 p-4 text-sm leading-relaxed">Transcripts are read from disk by the local server, so they aren't in this file.<br>Run <code class="font-mono text-xs bg-white rounded px-1">node bin/atlas.js serve</code> and open the address it prints.</div>`;
      $("#subagentList").innerHTML = "";
      return;
    }
    $("#transcript").innerHTML = `<p class="text-sm text-muted">Loading conversation…</p>`;
    try {
      const main = await api(`/api/session/${sid}`);
      drawSubagents(main.subagents, sid, agentId);
      open = { session: sid, agent: agentId || null, data: agentId ? await api(`/api/session/${sid}/subagent/${agentId}`) : main };
      if (agentId) $("#sessionTitle").textContent = open.data.description || "Subagent conversation";
      drawTranscript(false);
      transcriptQuery = ""; // highlight once, for the conversation opened from search
      $("#chatStream").innerHTML = "";
      $("#chatStream").classList.add("hidden");
      setComposer(open.data);
      if (chat.focusNext) {
        chat.focusNext = false;
        $("#chatInput").focus({ preventScroll: true });
      }
      follow(sid, agentId);
    } catch (err) {
      $("#transcript").innerHTML = `<p class="text-sm text-crail-700">Couldn't load this conversation (${esc(err.message)}). Is the server still running?</p>`;
    }
  }

  // Follow a session that is still being written (e.g. resumed in a terminal).
  function follow(sid, agentId) {
    if (live) live.close();
    live = null;
    $("#liveBadge").classList.add("hidden");
    if (agentId || !window.EventSource) return;
    live = new EventSource(`/api/session/${sid}/live?token=${window.ATLAS_TOKEN}`);
    live.addEventListener("changed", async () => {
      if (open.session !== sid || open.agent || chat.running) return;
      open.data = await api(`/api/session/${sid}`);
      drawTranscript(true);
      $("#liveBadge").classList.remove("hidden");
    });
  }

  $("#showTools").addEventListener("change", e => {
    showTools = e.target.checked;
    if (open.data) drawTranscript(false);
  });

  // --- sessions list -----------------------------------------------------------------
  // Every session, filterable and sortable. Filters live in the URL so the
  // number tiles can link straight to a view, and Back works.
  const yieldClass = new Map((A.yield?.sessions?.items || []).map(i => [i.id, i.cls]));
  const SORTS = { recent: "Most recent", cost: "Most expensive", yield: "Best yield", subagents: "Most subagents", project: "By project", merge: "Lowest merge rate" };
  // Of the PRs GitHub has settled (merged or closed), the share that merged.
  // null when none are settled yet: open, or state unknown without gh.
  const mergeRate = s => {
    const settled = (s.prsMerged || 0) + (s.prsClosed || 0);
    return settled ? s.prsMerged / settled : null;
  };
  let listShown = 80;

  function dayLabel(ts) {
    const d = new Date(ts), today = new Date();
    const diff = Math.round((new Date(today.toDateString()) - new Date(d.toDateString())) / 864e5);
    if (diff === 0) return "Today";
    if (diff === 1) return "Yesterday";
    if (diff < 7) return d.toLocaleDateString(undefined, { weekday: "long" });
    return d.toLocaleDateString(undefined, { month: "long", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
  }

  function sessionRow(s) {
    const cls = yieldClass.get(s.id);
    const yieldChip = cls ? `<span class="chip ${CLASS[cls].chip} whitespace-nowrap">${CLASS[cls].name}</span>` : "";
    const idea = s.cluster && clusters.get(s.cluster);
    const branch = s.branches[s.branches.length - 1];
    const meta = [s.repo, branch, idea ? `idea: ${cut(idea.name, 40)}` : ""].filter(Boolean).join(" · ");
    const prs = s.prs.length ? `${s.prsMerged || 0}/${s.prs.length} PRs merged${s.prsClosed ? ` · ${s.prsClosed} closed` : ""}` : s.commits ? `${s.commits} commits` : s.edits ? `${s.edits} files` : `${s.prompts} prompts`;
    return `<div data-row="${s.id}" class="group grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 items-center rounded-[10px] px-3 py-3 border-b border-line-soft hover:bg-pampas-50 cursor-pointer">
      <div class="flex flex-col gap-1 min-w-0">
        <a href="#session/${s.id}" class="text-sm font-semibold text-ink leading-snug truncate hover:underline underline-offset-4">${esc(s.title)}</a>
        <span class="font-mono text-[11px] text-muted truncate">${esc(meta)}</span>
        <span class="text-xs text-ink-soft truncate">${esc(cut(plain(s.lastSpeaker === "user" ? "You: " + s.lastPrompt : s.lastAssistant || s.lastPrompt), 160))}</span>
      </div>
      <div class="flex flex-wrap items-center justify-end gap-x-4 gap-y-1.5">
        ${yieldChip}
        <span class="font-mono text-xs text-ink-soft whitespace-nowrap">${prs}</span>
        <span class="font-mono text-xs text-ink whitespace-nowrap w-14 text-right">$${(s.cost || 0) >= 10 ? Math.round(s.cost) : (s.cost || 0).toFixed(2)}</span>
        <span class="font-mono text-[11px] text-muted whitespace-nowrap w-24 text-right">${when(s.last)}</span>
        ${window.ATLAS_TOKEN ? `<button type="button" data-continue="${s.id}" class="btn border border-line bg-white text-ink hover:border-ink">Continue</button>` : copyButton(resumeCmd(s), "Copy resume")}
      </div>
    </div>`;
  }

  function sessionsView(params) {
    const range = params.get("range") || "all";
    const sort = SORTS[params.get("sort")] ? params.get("sort") : "recent";
    const only = params.get("only") || "";
    const project = params.get("project") || "";
    const q = (params.get("q") || "").trim();
    const days = { "7d": 7, "30d": 30 }[range];
    const toks = tokensOf(q);
    const now = Date.now();

    let list = A.sessions.filter(s => {
      if (days && now - new Date(s.last) > days * 864e5) return false;
      if (project && s.repo !== project) return false;
      if (only === "prs" && !s.prs.length) return false;
      if (only === "edits" && !s.edits) return false;
      if (only === "unmerged" && !((s.prsClosed || 0) > (s.prsMerged || 0))) return false;
      if (toks.length && !hasAll([s.title, s.repo, ...s.branches, ...s.tickets, ...s.files, s.firstPrompt, s.lastPrompt].join(" ").toLowerCase(), toks)) return false;
      return true;
    });
    const by = {
      recent: (a, b) => String(b.last).localeCompare(String(a.last)),
      cost: (a, b) => (b.cost || 0) - (a.cost || 0),
      yield: (a, b) => (b.work || 0) / Math.max(b.cost || 0, 0.01) - (a.work || 0) / Math.max(a.cost || 0, 0.01),
      subagents: (a, b) => b.subagents - a.subagents,
      project: (a, b) => a.repo.localeCompare(b.repo) || String(b.last).localeCompare(String(a.last)),
      // Lowest share merged first, more closed PRs first among equals; sessions
      // with nothing settled go last.
      merge: (a, b) => {
        const ra = mergeRate(a), rb = mergeRate(b);
        if (ra === null || rb === null) return (ra === null) - (rb === null) || String(b.last).localeCompare(String(a.last));
        return ra - rb || (b.prsClosed || 0) - (a.prsClosed || 0);
      },
    }[sort];
    list.sort(by);

    // Controls
    const repos = [...new Set(A.sessions.map(s => s.repo))].sort((a, b) => a.localeCompare(b));
    const seg = (key, value, label, cur) =>
      `<button type="button" data-set="${key}=${value}" aria-pressed="${cur === value}" class="px-3 min-h-[36px] text-xs font-semibold ${cur === value ? "bg-ink text-white" : "text-ink hover:bg-pampas-50"}">${label}</button>`;
    const total = list.reduce((n, s) => n + (s.cost || 0), 0);
    $("#sessionsControls").innerHTML = `
      <label class="flex items-center gap-2 bg-white border border-line rounded-[10px] px-3 min-h-[40px] text-[13px] text-muted focus-within:border-ink flex-[1_1_240px] max-w-md">
        <span class="sr-only">Filter sessions</span>
        <input id="sessionsFilter" type="search" value="${esc(q)}" placeholder="Filter by title, repo, branch, ticket, file" class="bg-transparent outline-none w-full text-ink placeholder:text-muted">
      </label>
      <div role="group" aria-label="Time range" class="flex border border-line rounded-[10px] overflow-hidden bg-white">${seg("range", "7d", "7 days", range)}${seg("range", "30d", "30 days", range)}${seg("range", "all", "All", range)}</div>
      <label class="flex items-center gap-2 text-xs text-muted"><span>Project</span>
        <select data-param="project" class="bg-white border border-line rounded-[10px] min-h-[40px] px-2 text-[13px] text-ink"><option value="">All projects</option>${repos.map(r => `<option ${r === project ? "selected" : ""} value="${esc(r)}">${esc(r)}</option>`).join("")}</select></label>
      <label class="flex items-center gap-2 text-xs text-muted"><span>Show</span>
        <select data-param="only" class="bg-white border border-line rounded-[10px] min-h-[40px] px-2 text-[13px] text-ink"><option value="">All sessions</option><option ${only === "prs" ? "selected" : ""} value="prs">With PRs</option><option ${only === "edits" ? "selected" : ""} value="edits">That edited files</option><option ${only === "unmerged" ? "selected" : ""} value="unmerged">Closed more PRs than merged</option></select></label>
      <label class="flex items-center gap-2 text-xs text-muted"><span>Sort</span>
        <select data-param="sort" class="bg-white border border-line rounded-[10px] min-h-[40px] px-2 text-[13px] text-ink">${Object.entries(SORTS).map(([k, v]) => `<option ${k === sort ? "selected" : ""} value="${k}">${v}</option>`).join("")}</select></label>`;
    $("#sessionsSummary").textContent = `${list.length} of ${A.sessions.length} sessions · $${Math.round(total).toLocaleString()} estimated`;

    // Rows, with headings by day (recent) or project.
    const head = text => `<h3 class="m-0 pt-4 pb-1 px-3 eyebrow uppercase">${esc(text)}</h3>`;
    const rows = [];
    let lastHead = null;
    for (const s of list.slice(0, listShown)) {
      const h = sort === "recent" ? dayLabel(s.last) : sort === "project" ? s.repo : null;
      if (h && h !== lastHead) rows.push(head(h)), (lastHead = h);
      rows.push(sessionRow(s));
    }
    $("#sessionsList").innerHTML =
      rows.join("") ||
      `<div class="px-3 py-10 text-center text-sm text-muted">${only === "unmerged" ? (A.sessions.some(s => s.prsMerged || s.prsClosed) ? "No session here closed more PRs than it merged." : "PR states come from GitHub through <code>gh</code>, and none are known yet.") : "No sessions match these filters."} <button type="button" data-set="reset" class="underline underline-offset-4 text-ink">Clear filters</button></div>`;
    $("#sessionsMore").innerHTML = list.length > listShown ? `<button type="button" data-more class="btn border border-line bg-white text-ink hover:border-ink">Show ${Math.min(80, list.length - listShown)} more of ${list.length - listShown}</button>` : "";
  }

  // Filters update the URL in place (no new history entry per keystroke).
  function setSessionParam(key, value) {
    const [, qs = ""] = location.hash.split("?");
    const p = new URLSearchParams(qs);
    if (key === "reset") ["range", "sort", "only", "project", "q"].forEach(k => p.delete(k));
    else if (!value || (key === "range" && value === "all") || (key === "sort" && value === "recent")) p.delete(key);
    else p.set(key, value);
    listShown = 80;
    const hash = `#sessions${p.toString() ? `?${p}` : ""}`;
    history.replaceState(null, "", hash);
    sessionsView(p);
  }

  $("#viewSessions").addEventListener("click", e => {
    const set = e.target.closest("[data-set]");
    if (set) {
      const [k, v] = set.dataset.set.split("=");
      return setSessionParam(k, v);
    }
    if (e.target.closest("[data-more]")) {
      listShown += 80;
      return sessionsView(new URLSearchParams(location.hash.split("?")[1] || ""));
    }
    // A click anywhere on a row opens it; buttons and links keep their own action.
    const row = e.target.closest("[data-row]");
    if (row && !e.target.closest("a, button")) go(`#session/${row.dataset.row}`);
  });
  $("#viewSessions").addEventListener("change", e => {
    const sel = e.target.closest("[data-param]");
    if (sel) setSessionParam(sel.dataset.param, sel.value);
  });
  let filterTimer = null;
  $("#viewSessions").addEventListener("input", e => {
    if (e.target.id !== "sessionsFilter") return;
    clearTimeout(filterTimer);
    const v = e.target.value;
    filterTimer = setTimeout(() => {
      setSessionParam("q", v.trim());
      const box = $("#sessionsFilter");
      box.focus();
      box.setSelectionRange(v.length, v.length);
    }, 150);
  });

  // --- continue a session: terminal + in-page chat ------------------------------------
  const apiPost = (path, body) =>
    fetch(path, { method: "POST", headers: { "x-atlas-token": window.ATLAS_TOKEN, "content-type": "application/json" }, body: JSON.stringify(body || {}) });

  let chat = { running: false, branch: null, focusNext: false };

  function setComposer(data) {
    const on = Boolean(window.ATLAS_TOKEN) && !open.agent;
    $("#composer").classList.toggle("hidden", !on);
    $("#composer").classList.toggle("flex", on);
    if (!on) return;
    chat.branch = null;
    $("#branchNote").classList.add("hidden");
    $("#branchNote").classList.remove("flex");
    const fork = $("#chatFork");
    fork.checked = data.active;
    fork.disabled = data.active;
    $("#chatHint").textContent = data.active
      ? "This session was written to in the last 2 minutes, so it may be open in a terminal. Messages go to a copy."
      : "Adds to this session. Permission prompts appear here.";
  }

  function startBranch(uuid) {
    const it = open.data.items.find(x => x.uuid === uuid);
    if (!it) return;
    chat.branch = it.forkAt;
    const note = $("#branchNote");
    note.innerHTML = `<span><strong class="font-semibold text-ink">Edit &amp; retry</strong> from your message of ${esc(when(it.ts))}. Change it below and send: a copy of the session continues from that point, and the original stays as it is.</span><button type="button" data-branch-cancel class="font-semibold text-ink underline underline-offset-4">Cancel</button>`;
    note.classList.remove("hidden");
    note.classList.add("flex");
    $("#chatFork").checked = true;
    $("#chatFork").disabled = true;
    $("#chatInput").value = it.text;
    $("#chatInput").focus();
    $("#composer").scrollIntoView({ behavior: "smooth", block: "center" });
  }

  $("#transcript").addEventListener("click", e => {
    const b = e.target.closest("[data-branch]");
    if (b) startBranch(b.dataset.branch);
  });
  $("#branchNote").addEventListener("click", e => {
    if (e.target.closest("[data-branch-cancel]")) setComposer({ active: open.data?.active });
  });

  function permissionCard(ev) {
    return `<div data-perm="${esc(ev.id)}" class="rounded-[12px] border-2 border-crail bg-white p-3.5 flex flex-col gap-2">
      <div class="flex items-center gap-2"><span class="chip bg-crail text-white">Permission needed</span><span class="${toolStyle(ev.toolName).chip}">${esc(toolLabel(ev.toolName))}</span></div>
      ${ev.blockedPath ? `<div class="text-xs text-ink-soft">Outside allowed folders: <code class="font-mono">${esc(ev.blockedPath)}</code></div>` : ""}
      <pre class="font-mono text-[11px] leading-relaxed bg-pampas-50 border border-line-soft rounded-lg p-2.5 overflow-x-auto whitespace-pre-wrap break-words max-h-[260px] overflow-y-auto">${esc(ev.input)}</pre>
      <div class="flex flex-wrap gap-2">
        <button type="button" data-answer="allow" class="btn bg-ink text-white hover:bg-black">Allow once</button>
        <button type="button" data-answer="always" class="btn border border-line bg-white text-ink hover:bg-pampas-50">Allow for this session</button>
        <button type="button" data-answer="deny" class="btn border border-crail text-crail-700 bg-white hover:bg-crail-50">Deny</button>
      </div></div>`;
  }

  $("#chatStream").addEventListener("click", async e => {
    const b = e.target.closest("[data-answer]");
    if (!b) return;
    const card = b.closest("[data-perm]");
    card.querySelectorAll("button").forEach(x => (x.disabled = true));
    await apiPost(`/api/permission/${card.dataset.perm}`, { answer: b.dataset.answer });
  });

  // A reply in progress looks like Claude's own apps: the turn appears at once
  // with a quiet animated status ("Thinking… 4s"), thinking collapses to
  // "Thought for Ns", tool calls show inline with a spinner then a check, the
  // text streams in, and Send becomes Stop.
  const SPARK = `<svg class="w-3.5 h-3.5 text-crail atlas-pulse shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l1.8 6.2L20 10l-6.2 1.8L12 18l-1.8-6.2L4 10l6.2-1.8z"/></svg>`;
  const SPIN = `<svg class="w-3.5 h-3.5 animate-spin text-muted shrink-0" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-opacity="0.25" stroke-width="3"/><path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>`;
  const CHECK = `<svg class="w-3.5 h-3.5 text-muted shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>`;
  const CROSS = `<svg class="w-3.5 h-3.5 text-crail-700 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>`;
  const secs = ms => (ms < 10000 ? (ms / 1000).toFixed(1) : Math.round(ms / 1000)) + "s";

  function setSendMode(running) {
    const b = $("#chatSend");
    b.dataset.mode = running ? "stop" : "send";
    b.type = running ? "button" : "submit";
    b.setAttribute("aria-label", running ? "Stop (Esc)" : "Send");
    b.className = running ? "btn bg-ink text-white hover:bg-black px-4" : "btn bg-crail text-white hover:bg-crail-700 disabled:opacity-50 px-4";
    b.innerHTML = running ? `<svg class="w-3 h-3 mr-2" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>Stop` : "Send";
  }
  const stopRun = () => chat.running && apiPost(`/api/session/${open.session}/stop`);

  async function sendChat() {
    const message = $("#chatInput").value.trim();
    if (!message || chat.running) return;
    const sid = open.session;
    chat.running = true;
    setSendMode(true);
    const stream = $("#chatStream");
    stream.classList.remove("hidden");
    stream.classList.add("flex");
    stream.innerHTML = item({ kind: "user", text: message, ts: new Date().toISOString() }, sid);
    $("#chatInput").value = "";

    // One Claude turn: header, a body that fills in order, and a live status line.
    const turn = document.createElement("div");
    turn.className = "flex";
    turn.innerHTML = `<div class="w-full max-w-[92%] bg-white border border-line rounded-[14px] rounded-bl-md px-4 py-3 flex flex-col gap-2">
      <span class="text-[11px] font-semibold text-ink">Claude <span data-model class="font-mono font-normal text-muted"></span></span>
      <div data-body class="flex flex-col gap-2"></div>
      <div data-status role="status" aria-live="polite" class="flex items-center gap-2 text-[13px]">${SPARK}<span data-label class="atlas-shimmer font-medium">Starting…</span><span data-time class="font-mono text-[11px] text-muted tabular-nums"></span><span class="font-mono text-[11px] text-cloudy">· esc to stop</span></div>
    </div>`;
    stream.appendChild(turn);
    const body = turn.querySelector("[data-body]");
    const statusEl = turn.querySelector("[data-status]");
    const t0 = performance.now();
    let label = "Starting…";
    let extra = ""; // e.g. "~1.2k tokens"
    let phaseStart = t0;
    const setStatus = (text, more = "") => {
      label = text;
      extra = more;
      phaseStart = performance.now();
      turn.querySelector("[data-label]").textContent = text;
    };
    const tick = setInterval(() => {
      const el = turn.querySelector("[data-time]");
      if (el) el.textContent = [secs(performance.now() - t0), extra].filter(Boolean).join(" · ");
    }, 200);

    let thinkingSince = null;
    const endThinking = () => {
      if (thinkingSince == null) return;
      body.insertAdjacentHTML("beforeend", `<div class="text-xs text-muted" title="Claude's reasoning isn't kept in transcripts">Thought for ${secs(performance.now() - thinkingSince)}</div>`);
      thinkingSince = null;
    };
    let textEl = null;
    let text = "";
    const tools = new Map(); // id -> { row, label, started }

    let forkedTo = null;
    let summary = null;
    try {
      const res = await apiPost(`/api/session/${sid}/chat`, { message, fork: $("#chatFork").checked, at: chat.branch });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.status);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const ev = JSON.parse(line);
          switch (ev.type) {
            case "start":
              if (ev.fork) body.insertAdjacentHTML("beforeend", `<div class="text-xs text-muted">${ev.at ? "Continuing in a copy, from your earlier message." : "Continuing in a copy of this session."}</div>`);
              break;
            case "init":
              turn.querySelector("[data-model]").textContent = ev.model || "";
              setStatus("Thinking…");
              thinkingSince = performance.now();
              break;
            case "status":
              if (ev.status === "compacting") setStatus("Compacting the conversation…");
              else if (ev.status === "compacted") setStatus("Thinking…");
              break;
            case "thinking":
              if (thinkingSince == null) thinkingSince = performance.now();
              setStatus("Thinking…", ev.tokens ? `~${num(ev.tokens)} tokens` : extra);
              break;
            case "retry":
              setStatus(`Retrying (attempt ${ev.attempt})…`, `in ${Math.round(ev.delayMs / 1000)}s`);
              break;
            case "subagent":
              endThinking();
              body.insertAdjacentHTML("beforeend", `<div class="flex items-center gap-2 text-xs text-ink-soft">${SPIN}<span>Subagent: ${esc(cut(ev.description || "working", 80))}</span></div>`);
              break;
            case "tool": {
              endThinking();
              textEl = null;
              const name = `${toolLabel(ev.name)}${ev.summary ? ` ${cut(ev.summary, 70)}` : ""}`;
              const row = document.createElement("div");
              row.className = "flex items-center gap-2 text-xs text-ink-soft min-w-0";
              row.innerHTML = `${SPIN}<span class="truncate">Running <span class="font-mono">${esc(name)}</span></span><span data-t class="font-mono text-muted"></span>`;
              body.appendChild(row);
              tools.set(ev.id, { row, name, started: performance.now() });
              setStatus("Working…");
              break;
            }
            case "tool_progress":
              for (const t of tools.values()) if (!t.done) t.row.querySelector("[data-t]").textContent = `${Math.round(ev.seconds)}s`;
              break;
            case "tool_result": {
              const t = tools.get(ev.id);
              if (t) {
                t.done = true;
                t.row.innerHTML = `${ev.isError ? CROSS : CHECK}<span class="truncate ${ev.isError ? "text-crail-700" : "text-muted"}">${ev.isError ? "Failed" : "Ran"} <span class="font-mono">${esc(t.name)}</span></span><span class="font-mono text-muted">${secs(performance.now() - t.started)}</span>`;
              }
              setStatus("Thinking…");
              thinkingSince = performance.now();
              break;
            }
            case "permission":
              endThinking();
              textEl = null;
              body.insertAdjacentHTML("beforeend", permissionCard(ev));
              setStatus("Waiting for your approval…");
              break;
            case "permission_done": {
              const card = stream.querySelector(`[data-perm="${CSS.escape(ev.id)}"]`);
              if (card) card.outerHTML = `<div class="text-xs ${ev.answer === "deny" ? "text-crail-700" : "text-muted"}">${ev.answer === "deny" ? "You denied this." : ev.answer === "always" ? "Allowed for this session." : "Allowed once."}</div>`;
              setStatus(ev.answer === "deny" ? "Adjusting…" : "Working…");
              break;
            }
            case "text_start":
            case "delta":
              endThinking();
              if (!textEl || ev.type === "text_start") {
                if (!textEl || text) {
                  textEl = document.createElement("div");
                  textEl.className = "text-sm leading-relaxed text-ink";
                  body.appendChild(textEl);
                  text = "";
                }
              }
              if (ev.type === "delta") {
                text += ev.text;
                textEl.innerHTML = md(text);
              }
              setStatus("Writing…");
              break;
            case "session":
              sessions.set(ev.session.id, ev.session);
              forkedTo = ev.session.id;
              break;
            case "result":
              summary = ev.ok
                ? `${secs(performance.now() - t0)}${ev.costUsd != null ? ` · $${ev.costUsd.toFixed(2)}` : ""}`
                : `Stopped: ${esc(cut(ev.error || "error", 120))}`;
              if (!ev.ok) body.insertAdjacentHTML("beforeend", `<div class="text-xs text-crail-700">${summary}</div>`);
              break;
            case "error":
              summary = ev.error === "Stopped." ? "Stopped." : `Stopped: ${esc(cut(ev.error, 120))}`;
              body.insertAdjacentHTML("beforeend", `<div class="text-xs text-crail-700">${summary}</div>`);
              break;
          }
          if (window.innerHeight + window.scrollY >= document.body.scrollHeight - 160) window.scrollTo({ top: document.body.scrollHeight });
        }
      }
    } catch (err) {
      summary = `Couldn't send: ${esc(err.message)}`;
      body.insertAdjacentHTML("beforeend", `<div class="text-xs text-crail-700">${summary}</div>`);
    }
    clearInterval(tick);
    endThinking();
    // The live status line becomes a quiet footer.
    statusEl.outerHTML = `<div class="font-mono text-[11px] text-muted">${summary || secs(performance.now() - t0)}</div>`;
    chat.running = false;
    setSendMode(false);
    if (forkedTo && open.session === sid) {
      body.insertAdjacentHTML("beforeend", `<div class="text-xs text-ink-soft">Saved as a new session. <a href="#session/${forkedTo}" class="font-semibold text-ink underline underline-offset-4">Open the copy</a></div>`);
    } else if (open.session === sid && !open.agent) {
      // The transcript now holds this turn; show it from there.
      open.data = await api(`/api/session/${sid}`);
      drawTranscript(true);
      stream.innerHTML = "";
      stream.classList.add("hidden");
      stream.classList.remove("flex");
      if (summary) $("#transcript").insertAdjacentHTML("beforeend", `<div class="font-mono text-[11px] text-muted pl-1">Last reply: ${summary}</div>`);
      setComposer(open.data);
    }
  }

  $("#composer").addEventListener("submit", e => {
    e.preventDefault();
    sendChat();
  });
  $("#chatSend").addEventListener("click", e => {
    if ($("#chatSend").dataset.mode === "stop") {
      e.preventDefault();
      stopRun();
    }
  });
  $("#chatInput").addEventListener("keydown", e => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      sendChat();
    }
  });
  // Esc stops a running reply, as in Claude Code.
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && chat.running && !document.querySelector("#searchResults:not(.hidden)")) stopRun();
  });

  document.addEventListener("click", e => {
    const b = e.target.closest("[data-continue]");
    if (!b) return;
    chat.focusNext = true;
    go(`#session/${b.dataset.continue}`);
  });

  document.addEventListener("click", async e => {
    const b = e.target.closest("[data-terminal]");
    if (!b) return;
    b.disabled = true;
    const r = await apiPost(`/api/session/${b.dataset.terminal}/terminal`).then(x => x.json()).catch(() => ({}));
    b.disabled = false;
    b.textContent = r.opened ? (r.forked ? "Opened a copy in Terminal" : "Opened in Terminal") : "Couldn't open: copy the command";
    if (!r.opened && r.command) navigator.clipboard?.writeText(r.command);
    setTimeout(() => (b.textContent = "Open in Terminal"), 2500);
  });

  // --- version, updates and refresh ----------------------------------------------------
  const V = window.ATLAS_VERSION || {};
  const releaseUrl = (repo, v) => (repo ? `https://github.com/${repo}/releases${v ? `/tag/v${v}` : ""}` : null);

  function drawVersion(info) {
    const cur = info?.current || V;
    if (!cur.version) return;
    const link = releaseUrl(cur.repo, cur.version);
    const chip = `<a ${link ? `href="${link}" target="_blank" rel="noopener"` : ""} title="${esc(`Running v${cur.version}${cur.commit ? ` (${cur.commit}${cur.dirty ? ", local changes" : ""})` : ""}. Opens the release notes.`)}" class="font-mono text-[11px] text-muted border border-line rounded-full px-2 py-0.5 hover:border-ink hover:text-ink">v${esc(cur.version)}${cur.ahead ? `+${cur.ahead}` : ""}${cur.dirty ? "*" : ""}</a>`;
    let update = "";
    if (info?.updateAvailable) {
      const l = info.latest;
      const can = info.updatable?.ok;
      update = `
        <button type="button" data-update-toggle aria-expanded="false" class="chip bg-crail text-white hover:bg-crail-700">Update · v${esc(l.version)}</button>
        <div data-update-panel role="dialog" aria-label="What's new in v${esc(l.version)}" class="hidden absolute left-0 top-9 z-40 w-[min(460px,90vw)] card shadow-[0_16px_40px_rgba(35,33,30,0.18)] p-4 flex-col gap-3">
          <div class="flex items-baseline justify-between gap-2">
            <strong class="text-sm">What's new in v${esc(l.version)}</strong>
            <span class="font-mono text-[11px] text-muted">${l.publishedAt ? day(l.publishedAt) : ""}</span>
          </div>
          <div class="text-[13px] leading-relaxed text-ink-soft max-h-[320px] overflow-y-auto">${md(l.notes || "No release notes.")}</div>
          ${can ? `<button type="button" data-update-run class="btn bg-crail text-white hover:bg-crail-700 self-start px-4">Update & restart</button>`
                : `<p class="m-0 text-xs text-muted">${esc(info.updatable?.reason || "Update this copy manually.")}</p>`}
          ${l.url ? `<a href="${esc(l.url)}" target="_blank" rel="noopener" class="text-xs text-ink underline underline-offset-4 self-start">View on GitHub</a>` : ""}
        </div>`;
    }
    $("#versionBox").innerHTML = chip + update;
  }

  // Wait for the restarted server (it has a new token) before reloading the page.
  function waitForRestart(title, text) {
    $("#restartTitle").textContent = title;
    $("#restartText").textContent = text;
    const overlay = $("#restartOverlay");
    overlay.classList.remove("hidden");
    overlay.classList.add("flex");
    const oldToken = window.ATLAS_TOKEN;
    const started = Date.now();
    const poll = async () => {
      try {
        const html = await fetch(`/?ping=${Date.now()}`, { cache: "no-store" }).then(r => (r.ok ? r.text() : ""));
        const token = /window\.ATLAS_TOKEN = "([0-9a-f]+)"/.exec(html)?.[1];
        if (token && token !== oldToken) return location.reload();
      } catch {
        // Not listening yet: the new process is still scanning.
      }
      if (Date.now() - started > 120000) {
        $("#restartText").textContent = "This is taking longer than expected. Check the terminal running Session Atlas, then reload this page.";
        return;
      }
      setTimeout(poll, 1000);
    };
    setTimeout(poll, 800);
  }

  async function refresh(kind) {
    if (chat.running) return alertInline("A message is still running. Stop it or wait, then refresh.");
    const btn = $("#refreshBtn");
    if (btn) btn.disabled = true;
    try {
      const res = await apiPost(kind === "update" ? "/api/update" : "/api/reload");
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || res.status);
      if (body.mode === "restarting") {
        waitForRestart(
          kind === "update" ? `Updating to v${body.to}` : "Refreshing Session Atlas",
          kind === "update"
            ? `Downloaded v${body.to}${body.installed ? " and its dependencies" : ""}. Restarting and re-scanning your sessions…`
            : "Loading the latest code and UI, and re-scanning your sessions. This takes a few seconds."
        );
      } else location.reload();
    } catch (err) {
      alertInline(`Couldn't ${kind === "update" ? "update" : "refresh"}: ${err.message}`);
      if (btn) btn.disabled = false;
    }
  }

  // A short message under the header, instead of a blocking browser dialog.
  function alertInline(text) {
    let el = $("#inlineAlert");
    if (!el) {
      el = document.createElement("div");
      el.id = "inlineAlert";
      el.setAttribute("role", "alert");
      el.className = "card rounded-[12px] px-4 py-3 text-[13px] text-crail-700 border-crail";
      $("main header").insertAdjacentElement("afterend", el);
    }
    el.textContent = text;
    clearTimeout(el._t);
    el._t = setTimeout(() => el.remove(), 8000);
  }

  $("#refreshBtn")?.addEventListener("click", () => refresh("reload"));
  document.addEventListener("click", e => {
    const box = $("#versionBox");
    const toggle = e.target.closest("[data-update-toggle]");
    const panel = box?.querySelector("[data-update-panel]");
    if (toggle && panel) {
      const open = panel.classList.contains("hidden");
      panel.classList.toggle("hidden", !open);
      panel.classList.toggle("flex", open);
      toggle.setAttribute("aria-expanded", String(open));
    } else if (e.target.closest("[data-update-run]")) {
      refresh("update");
    } else if (panel && !e.target.closest("#versionBox")) {
      panel.classList.add("hidden");
      panel.classList.remove("flex");
      box.querySelector("[data-update-toggle]")?.setAttribute("aria-expanded", "false");
    }
  });

  drawVersion(null);
  if (window.ATLAS_TOKEN) api("/api/version").then(drawVersion).catch(() => {});

  // --- routing -----------------------------------------------------------------------
  function go(hash) {
    if (location.hash === hash) route();
    else location.hash = hash;
  }

  function route() {
    const [path, qs = ""] = location.hash.replace(/^#/, "").split("?");
    const params = new URLSearchParams(qs);
    const [view, a, b] = path.split("/");
    const graphView = view === "graph";
    const sessionView = view === "session";
    const listView = view === "sessions";
    const floorView = view === "floor";
    const show = (el, on) => {
      $(el).classList.toggle("hidden", !on);
      $(el).classList.toggle("flex", on);
    };
    show("#viewOverview", !graphView && !sessionView && !listView && !floorView);
    show("#viewGraph", graphView);
    show("#viewSession", sessionView);
    show("#viewSessions", listView);
    show("#viewFloor", floorView);
    if (!floorView) window.AtlasFloor.hide();
    if (!sessionView && live) {
      live.close();
      live = null;
    }
    document.querySelectorAll("[data-tab]").forEach(el => {
      const on = el.dataset.tab === (graphView ? "graph" : listView ? "sessions" : sessionView || floorView ? "" : "overview");
      el.classList.toggle("bg-ink", on);
      el.classList.toggle("text-white", on);
      el.classList.toggle("text-muted", !on);
      el.setAttribute("aria-current", on ? "page" : "false");
    });
    if (graphView) {
      if (a !== current.cluster) current.entity = null;
      showGraph(a, b);
    }
    if (sessionView) showSession(a, b);
    if (listView) sessionsView(params);
    if (floorView) window.AtlasFloor.show(a, { api, esc, money, session: sessions.get(a), token: window.ATLAS_TOKEN });
    const viewKey = graphView ? `graph/${current.cluster}` : sessionView ? `session/${a}/${b || ""}` : listView ? "sessions" : floorView ? `floor/${a}` : "overview";
    // Picking a session inside the same idea keeps your place on the page.
    if (viewKey !== lastView) window.scrollTo({ top: 0 });
    lastView = viewKey;
    if (!graphView && !sessionView && !listView && !floorView && params.get("to") === "decisions") {
      $('section[aria-label="Decision log"]')?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function activate(target) {
    const node = target.closest("[data-node]");
    if (node) {
      current.entity = null;
      go(`#graph/${current.cluster}/${node.dataset.node}`);
      return true;
    }
    const ent = target.closest("[data-entity]");
    if (ent) {
      const c = clusters.get(current.cluster);
      current.entity = current.entity === ent.dataset.entity ? null : ent.dataset.entity;
      graph(c);
      if (current.entity) entityInspector(current.entity, c);
      else inspector(sessions.get(current.session), c);
      return true;
    }
    return false;
  }
  $("#graph").addEventListener("click", e => activate(e.target));
  $("#graph").addEventListener("keydown", e => {
    if ((e.key === "Enter" || e.key === " ") && activate(e.target)) e.preventDefault();
  });
  $("#inspector").addEventListener("click", e => {
    if (!e.target.closest("[data-clear-entity]")) return;
    current.entity = null;
    const c = clusters.get(current.cluster);
    graph(c);
    inspector(sessions.get(current.session), c);
  });
  // --- search everything -------------------------------------------------------------
  // Ideas, sessions, files, tickets and decisions are searched in the page; what
  // was said in conversations is searched by the server (it never ships here).
  const searchBox = $("#search");
  const results = $("#searchResults");
  let searchSeq = 0;
  let searchActive = -1;
  let searchTimer = null;

  const tokensOf = q => q.toLowerCase().split(/\s+/).filter(t => t.length > 1);
  const hasAll = (hay, toks) => toks.every(t => hay.includes(t));
  function mark(text, toks) {
    let out = esc(text);
    for (const t of toks) out = out.replace(new RegExp(`(${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi"), '<mark class="bg-crail-50 text-ink rounded-sm px-0.5">$1</mark>');
    return out;
  }

  function localSearch(q) {
    const toks = tokensOf(q);
    const ideas = A.clusters
      .filter(c => hasAll([c.name, ...c.tickets, ...c.repos, ...c.shared.map(e => e.label)].join(" ").toLowerCase(), toks))
      .slice(0, 5)
      .map(c => ({ href: `#graph/${c.id}`, title: c.name, sub: `${c.sessions.length} sessions · ${c.tickets.slice(0, 3).join(" · ") || c.repos[0]}` }));
    const sessionsHit = A.sessions
      .map(s => {
        const meta = [s.title, s.repo, ...s.branches, ...s.tickets, ...s.files, s.firstPrompt].join(" ").toLowerCase();
        return hasAll(meta, toks) ? s : null;
      })
      .filter(Boolean)
      .sort((a, b) => String(b.last).localeCompare(String(a.last)))
      .slice(0, 6)
      .map(s => {
        const file = s.files.find(f => toks.some(t => f.toLowerCase().includes(t)));
        return { href: `#session/${s.id}`, title: s.title, sub: `${s.repo} · ${day(s.last)}${file ? ` · ${file.split(":").pop()}` : ""}` };
      });
    const decisionsHit = A.decisions
      .filter(d => hasAll(`${d.decision} ${d.why}`.toLowerCase(), toks))
      .slice(-4)
      .reverse()
      .map(d => ({ href: "#overview", title: d.decision, sub: `${d.open ? "Open" : d.result || "Recorded"} · ${d.file.split("/").pop()} · row ${d.row}` }));
    return { toks, ideas, sessionsHit, decisionsHit };
  }

  function drawResults(q, local, convo, convoState) {
    const group = (name, rows, note = "") =>
      rows.length || note
        ? `<div class="px-2 pt-2 pb-1 flex items-center justify-between"><span class="eyebrow">${name}</span><span class="font-mono text-[10px] text-muted">${note || rows.length}</span></div>` +
          rows.map(r => `<a href="${r.href}" data-q="${esc(q)}" role="option" class="search-row flex flex-col gap-0.5 rounded-lg px-2.5 py-2 min-h-[44px] hover:bg-pampas-50 aria-selected:bg-pampas"><span class="text-[13px] font-semibold text-ink leading-snug">${mark(cut(r.title, 110), local.toks)}</span><span class="text-xs text-muted leading-snug">${r.snippet ? mark(r.snippet, local.toks) : esc(r.sub)}</span></a>`).join("")
        : "";
    const convoNote = convoState === "loading" ? "searching…" : convoState === "static" ? "needs serve" : "";
    const html =
      group("Ideas", local.ideas) +
      group("Sessions", local.sessionsHit) +
      group("In conversations", convo, convoNote) +
      group("Decisions", local.decisionsHit);
    results.innerHTML = html || `<p class="m-0 px-3 py-4 text-sm text-muted">Nothing matches “${esc(q)}”.</p>`;
    if (convoState === "static") results.insertAdjacentHTML("beforeend", `<p class="m-0 px-3 pb-2 text-[11px] text-muted">Searching what was said in conversations needs the local server: <code class="font-mono">node bin/atlas.js serve</code>.</p>`);
    searchActive = -1;
  }

  async function runSearch() {
    const q = searchBox.value.trim();
    const seq = ++searchSeq;
    if (q.length < 2) return closeSearch(false);
    openSearch();
    const local = localSearch(q);
    if (!window.ATLAS_TOKEN) return drawResults(q, local, [], "static");
    drawResults(q, local, [], "loading");
    try {
      const { hits } = await api(`/api/search?q=${encodeURIComponent(q)}`);
      if (seq !== searchSeq) return; // a newer query is on its way
      const convo = hits
        .filter(h => sessions.has(h.id))
        .slice(0, 8)
        .map(h => ({ href: `#session/${h.id}`, title: sessions.get(h.id).title, snippet: h.snippet, sub: "" }));
      drawResults(q, local, convo, "");
    } catch {
      if (seq === searchSeq) drawResults(q, local, [], "");
    }
  }

  function openSearch() {
    results.classList.remove("hidden");
    results.classList.add("flex");
    searchBox.setAttribute("aria-expanded", "true");
  }
  function closeSearch(blur) {
    results.classList.add("hidden");
    results.classList.remove("flex");
    searchBox.setAttribute("aria-expanded", "false");
    if (blur) searchBox.blur();
  }
  function moveActive(step) {
    const rows = [...results.querySelectorAll(".search-row")];
    if (!rows.length) return;
    searchActive = (searchActive + step + rows.length) % rows.length;
    rows.forEach((r, i) => r.setAttribute("aria-selected", String(i === searchActive)));
    rows[searchActive].scrollIntoView({ block: "nearest" });
  }

  searchBox.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, 160);
  });
  searchBox.addEventListener("focus", () => searchBox.value.trim().length >= 2 && runSearch());
  searchBox.addEventListener("keydown", e => {
    if (e.key === "ArrowDown") (e.preventDefault(), moveActive(1));
    else if (e.key === "ArrowUp") (e.preventDefault(), moveActive(-1));
    else if (e.key === "Escape") closeSearch(true);
    else if (e.key === "Enter") {
      e.preventDefault();
      const rows = [...results.querySelectorAll(".search-row")];
      (rows[Math.max(0, searchActive)] || null)?.click();
    }
  });
  results.addEventListener("click", e => {
    const row = e.target.closest(".search-row");
    if (!row) return;
    // Opening a conversation from search highlights the words in it.
    transcriptQuery = row.getAttribute("href").startsWith("#session/") ? row.dataset.q : "";
    closeSearch(true);
  });
  document.addEventListener("click", e => {
    if (!e.target.closest("#searchResults") && e.target !== searchBox) closeSearch(false);
  });
  // "/" or ⌘K jumps to search from anywhere, like most apps.
  document.addEventListener("keydown", e => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "");
    if ((e.key === "/" && !typing) || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k")) {
      e.preventDefault();
      searchBox.focus();
      searchBox.select();
    }
  });

  // Charts are drawn at their container's width: redraw when it changes.
  function onResize(el, draw) {
    let last = el.clientWidth;
    let timer = null;
    new ResizeObserver(() => {
      const w = el.clientWidth;
      if (!w || Math.abs(w - last) < 8) return;
      last = w;
      clearTimeout(timer);
      timer = setTimeout(draw, 120);
    }).observe(el);
  }
  onResize($("#quadrant"), () => quadrant());
  onResize($("#graph"), () => current.cluster && graph(clusters.get(current.cluster)));

  kpis();
  quadrant();
  resume();
  pipeline();
  decisions();
  window.addEventListener("hashchange", route);
  route();
})();
