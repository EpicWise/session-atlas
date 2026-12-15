// Pure model behind the office floor: room layout, playback time, and the
// state of the floor at a moment. No DOM; loads in Node and as window.FloorModel.
(function (root) {
  "use strict";

  var LEAD_COLOR = "#C15F3C";
  var NAMED = { red: "#c25450", orange: "#d97757", yellow: "#d9a441", green: "#788c5d", blue: "#6a9bcc", purple: "#8e7cc3", pink: "#d27fa6", cyan: "#5fa8a8" };
  var CYCLE = ["#6a9bcc", "#788c5d", "#B1ADA1", "#d97757"];

  var DESK = 5;       // desk spacing: room for an avatar and its tool bubble beside it
  var PAD = 2;        // room padding
  var GAP = 2;        // space between rooms
  var MARGIN = 2;     // plane margin
  var MAX_COLS = 4;
  var HUB_R = 4;      // central hub radius

  function roomSize(n) {
    var cols = Math.max(1, Math.min(MAX_COLS, Math.ceil(Math.sqrt(n))));
    var rows = Math.max(1, Math.ceil(n / cols));
    return { cols: cols, w: Math.max(8, cols * DESK + 2 * PAD), h: Math.max(8, rows * DESK + 2 * PAD) };
  }

  function layoutFloor(tl) {
    var order = [], byKey = {};
    tl.agents.forEach(function (a) {
      if (a.id === "lead") return;
      var team = a.team != null && a.team !== "";
      var key = (team ? "team:" : "type:") + (team ? a.team : a.type);
      if (!byKey[key]) {
        byKey[key] = { id: key, label: team ? a.team : a.type, kind: team ? "team" : "type", members: [] };
        order.push(byKey[key]);
      }
      byKey[key].members.push(a);
    });

    var cycle = 0;
    var specs = [{ id: "lead", label: "Lead", kind: "lead", color: LEAD_COLOR, members: [] }];
    order.forEach(function (g) {
      var named = g.kind === "team" && g.members.length && NAMED[g.members[0].color];
      g.color = named || CYCLE[cycle++ % CYCLE.length];
      specs.push(g);
    });

    specs.forEach(function (s) {
      var sz = roomSize(s.members.length);
      s.w = s.kind === "lead" ? Math.max(sz.w, 12) : sz.w;
      s.h = s.kind === "lead" ? Math.max(sz.h, 8) : sz.h;
      s.cols = sz.cols;
    });

    // rooms sit on a ring around a central hub, lead at the top. The ring radius
    // keeps neighbouring rooms (each inside its bounding circle) apart and the
    // whole ring clear of the hub, so it grows outward as rooms are added.
    var n = specs.length;
    var maxDiag = specs.reduce(function (m, s) { return Math.max(m, Math.hypot(s.w, s.h)); }, 0);
    var ring = HUB_R + maxDiag / 2 + GAP;
    if (n > 1) ring = Math.max(ring, (maxDiag + GAP) / (2 * Math.sin(Math.PI / n)));
    var ext = 0;
    specs.forEach(function (s, i) {
      var ang = -Math.PI / 2 + (2 * Math.PI * i) / n;
      s.cx = n === 1 ? 0 : ring * Math.cos(ang);
      s.cy = n === 1 ? -ring : ring * Math.sin(ang);
      ext = Math.max(ext, Math.abs(s.cx) + s.w / 2, Math.abs(s.cy) + s.h / 2);
    });
    var side = 2 * (ext + MARGIN), mid = side / 2;
    specs.forEach(function (s) { s.x = mid + s.cx - s.w / 2; s.y = mid + s.cy - s.h / 2; });

    var rooms = specs.map(function (s) {
      return {
        id: s.id, label: s.label, kind: s.kind, color: s.color,
        x: s.x, y: s.y, w: s.w, h: s.h,
        desks: s.members.map(function (a, i) {
          return { agent: a.id, x: s.x + PAD + (i % s.cols) * DESK + DESK / 2, y: s.y + PAD + Math.floor(i / s.cols) * DESK + DESK / 2 };
        })
      };
    });
    var lead = rooms[0];
    lead.spot = { x: lead.x + lead.w / 2, y: lead.y + lead.h / 2 };
    return { plane: { w: side, h: side }, hub: { x: mid, y: mid, r: HUB_R }, rooms: rooms };
  }

  function playback(tl, opts) {
    opts = opts || {};
    var maxGap = opts.maxGap == null ? 60 : opts.maxGap;
    var gapAs = opts.gapAs == null ? 24 : opts.gapAs;
    var seen = {}, times = [];
    [0, tl.duration].concat((tl.events || []).map(function (e) { return e.t; })).forEach(function (t) {
      if (typeof t === "number" && isFinite(t) && !seen[t]) { seen[t] = 1; times.push(t); }
    });
    times.sort(function (a, b) { return a - b; });

    var segs = [], gaps = [], p = 0;
    for (var i = 1; i < times.length; i++) {
      var from = times[i - 1], to = times[i], len = to - from;
      var plen = len > maxGap ? gapAs : len;
      if (len > maxGap) gaps.push({ from: from, to: to });
      segs.push({ from: from, to: to, p0: p, p1: p + plen });
      p += plen;
    }

    function find(v, lo, hi) {
      if (!segs.length) return null;
      if (v <= segs[0][lo]) return segs[0];
      for (var k = 0; k < segs.length; k++) if (v <= segs[k][hi]) return segs[k];
      return segs[segs.length - 1];
    }
    function lerp(s, v, a0, a1, b0, b1) {
      var span = s[a1] - s[a0];
      var f = span === 0 ? 0 : (v - s[a0]) / span;
      return s[b0] + Math.min(1, Math.max(0, f)) * (s[b1] - s[b0]);
    }
    return {
      duration: p,
      gaps: gaps,
      toPlay: function (t) { var s = find(t, "from", "to"); return s ? lerp(s, t, "from", "to", "p0", "p1") : 0; },
      toRun: function (q) { var s = find(q, "p0", "p1"); return s ? lerp(s, q, "p0", "p1", "from", "to") : 0; }
    };
  }

  var BUBBLE_AGE = 25, MESSAGE_AGE = 6, LOG_SIZE = 14;

  function statusOf(a, t, duration) {
    if (a.id === "lead") return t >= duration ? "done" : "working";
    var spans = a.spans || [];
    if (!spans.length || t < spans[0].start) return "notStarted";
    for (var i = 0; i < spans.length; i++) {
      if (t >= spans[i].start && t < spans[i].end) return "working";
    }
    return t >= spans[spans.length - 1].end && a.finished ? "done" : "between";
  }

  function stateAt(tl, t) {
    var agents = {}, spend = 0, tools = 0, working = 0, messages = [], log = [];
    tl.agents.forEach(function (a) {
      agents[a.id] = { status: statusOf(a, t, tl.duration), bubble: null, usd: 0, tools: 0 };
      if (a.id !== "lead" && agents[a.id].status === "working") working++;
    });
    var latestTool = {};
    for (var i = 0; i < tl.events.length; i++) {
      var e = tl.events[i];
      if (e.t > t) break;
      var ag = agents[e.agent];
      if (e.kind === "cost") {
        var usd = e.usd || 0;
        spend += usd;
        if (ag) ag.usd += usd;
        continue;
      }
      if (e.kind === "tool") {
        tools++;
        if (ag) ag.tools++;
        latestTool[e.agent] = e;
      }
      if ((e.kind === "spawn" || e.kind === "handback") && e.target && t - e.t <= MESSAGE_AGE) {
        messages.push({ from: e.agent, to: e.target, kind: e.kind });
      }
      log.push(e);
    }
    for (var id in latestTool) {
      var ev = latestTool[id];
      if (agents[id].status === "working" && t - ev.t <= BUBBLE_AGE) agents[id].bubble = ev.text;
    }
    return {
      agents: agents, spend: spend, tools: tools, working: working,
      messages: messages, log: log.slice(-LOG_SIZE).reverse()
    };
  }

  var api = { layoutFloor: layoutFloor, playback: playback, stateAt: stateAt };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FloorModel = api;
})(this);
