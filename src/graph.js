// Builds the knowledge graph (sessions ↔ tickets, branches, files, PRs, terms),
// projects it onto sessions, clusters the projection into ideas, and derives
// everything the dashboard shows.

const Graph = require("graphology");
const louvain = require("graphology-communities-louvain");
const { costOf } = require("./pricing");

const DAY = 86400000;

// How much one shared entity of each kind says "these sessions are the same idea".
// Multiplied by the entity's rarity (idf), so hubs count for little.
// Branches are weak: a checkout can sit on one branch for days of unrelated work.
const KIND_WEIGHT = { branch: 1.2, ticket: 2, file: 1.5, pr: 3, term: 0.35 };
const LINK_THRESHOLD = 3; // projection edges below this are noise
const SPAWN_WEIGHT = 6;
const RESOLUTION = 1.4; // >1 favours smaller, tighter idea clusters

const STOP = new Set(
  ("the a an and or of to in on for with from by is are was be this that it its at as we i you my our your can do does did " +
    "how what why when which who should would could will just about into out up down not no yes all any some more most " +
    "new add use using make get set fix run file files code have has had been there their them then than also only like " +
    "want need help please let lets one two also here now via per after before over under update support work working " +
    "session sessions claude page agent agents feature setup create check review issue issues pr prs test tests").split(" ")
);

function terms(text) {
  const out = new Set();
  for (const w of String(text || "").toLowerCase().match(/[a-z][a-z0-9]{2,}/g) || []) {
    if (!STOP.has(w)) out.add(w);
  }
  return out;
}

const age = (ts, now) => (now - new Date(ts).getTime()) / DAY;

function humanBranch(b) {
  return b
    .replace(/^(feat|fix|chore|docs|test|refactor|claude|hotfix|release)\//, "")
    .replace(/\b[A-Za-z]+-\d+\b-?/g, "")
    .replace(/[-_/]+/g, " ")
    .trim();
}

function build({ sessions, decisions }, { now = Date.now(), merged = new Set(), open = new Set(), closed = new Set() } = {}) {
  // What GitHub says about a PR: "merged", "open", "closed" (without merging), or
  // null when it wasn't asked (no gh, no access). A merge run inside the session
  // counts as merged even before GitHub is asked.
  const prState = url => (merged.has(url) ? "merged" : open.has(url) ? "open" : closed.has(url) ? "closed" : null);
  // "merged", but not "not merged", "isn't merged", "unmerged" or "merged yet?".
  const saysMerged = text =>
    /\bmerged\b/i.test(text) && !/(?:\b(?:not|never)|n't)\s+(?:been\s+|yet\s+)?merged\b|\bunmerged\b|\bmerged(?:\s+yet)?\?/i.test(text);
  const mergedIn = s => s.prsMerged > 0 || s.prs.some(p => prState(p.url) === "merged");
  const N = sessions.length;
  const byId = new Map(sessions.map(s => [s.id, s]));
  const g = new Graph({ multi: false, type: "undirected" });

  const addEntity = (key, kind, label) => {
    if (!g.hasNode(key)) g.addNode(key, { kind, label, df: 0 });
  };

  // 1. Bipartite graph: session — entity.
  for (const s of sessions) {
    g.addNode(`s:${s.id}`, { kind: "session", label: s.title });
    const link = (key, kind, label, weight = 1) => {
      addEntity(key, kind, label);
      if (!g.hasEdge(`s:${s.id}`, key)) {
        g.addEdge(`s:${s.id}`, key, { weight });
        g.updateNodeAttribute(key, "df", d => d + 1);
      }
    };
    // Only tickets the person typed (or put in a branch name) link sessions;
    // ones Claude merely mentions would glue unrelated work together.
    for (const [t, n] of Object.entries(s.tickets)) link(`t:${t}`, "ticket", t, n);
    for (const b of s.branches) link(`b:${s.repo}#${b}`, "branch", b);
    for (const [f, n] of Object.entries(s.edits)) link(`f:${f}`, "file", f.split(":").pop(), n);
    for (const pr of s.prs) link(`p:${pr.url}`, "pr", `#${pr.number}`);
    for (const w of terms(`${s.title} ${s.firstPrompt}`)) link(`w:${w}`, "term", w);
  }

  // 2. Rarity. Entities in one session link nothing; entities in too many are hubs.
  const maxDf = { ticket: Math.max(6, 0.1 * N), branch: Math.max(4, 0.05 * N), file: Math.max(4, 0.08 * N), pr: Infinity, term: Math.max(3, 0.06 * N) };
  const noise = [];
  g.forEachNode((key, a) => {
    if (a.kind === "session") return;
    const useful = a.df >= 2 && a.df <= maxDf[a.kind];
    g.setNodeAttribute(key, "idf", useful ? Math.log(N / a.df) : 0);
    if (a.kind === "ticket" && a.df > maxDf.ticket) noise.push({ label: a.label, df: a.df });
  });

  // 3. Project onto sessions.
  const proj = new Graph({ type: "undirected" });
  sessions.forEach(s => proj.addNode(s.id));
  const why = new Map(); // "a|b" -> [{kind,label}]
  const bump = (a, b, w, reason) => {
    if (a === b) return;
    const [x, y] = a < b ? [a, b] : [b, a];
    const k = `${x}|${y}`;
    if (proj.hasEdge(x, y)) proj.updateEdgeAttribute(x, y, "weight", v => v + w);
    else proj.addEdge(x, y, { weight: w });
    if (!why.has(k)) why.set(k, []);
    why.get(k).push(reason);
  };
  g.forEachNode((key, a) => {
    if (a.kind === "session" || !a.idf) return;
    const members = g.neighbors(key).map(n => n.slice(2));
    const w = KIND_WEIGHT[a.kind] * a.idf;
    for (let i = 0; i < members.length; i++)
      for (let j = i + 1; j < members.length; j++) bump(members[i], members[j], w, { kind: a.kind, label: a.label });
  });

  // Spawned sessions ("Background (from the session that started this one)"):
  // parent = the heaviest session in the same repo that was live when it started.
  for (const s of sessions) {
    if (!s.spawnedFromBackground) continue;
    const start = new Date(s.first).getTime();
    const parent = sessions
      .filter(p => p.id !== s.id && p.repo === s.repo && new Date(p.first).getTime() < start && new Date(p.last).getTime() >= start - 15 * 60000)
      .sort((a, b) => b.tokens - a.tokens)[0];
    if (parent) {
      s.spawnedFrom = parent.id;
      bump(s.id, parent.id, SPAWN_WEIGHT, { kind: "spawn", label: "spawned from" });
    }
  }

  proj.forEachEdge((e, a, x, y) => {
    if (a.weight < LINK_THRESHOLD) proj.dropEdge(e);
  });

  // 4. Cluster.
  const community = louvain(proj, { getEdgeWeight: "weight", resolution: RESOLUTION, rng: seeded(7) });
  const groups = new Map();
  for (const s of sessions) {
    const c = community[s.id];
    if (!groups.has(c)) groups.set(c, []);
    groups.get(c).push(s);
  }

  const openDecisions = decisions.filter(d => d.open);
  const decisionsFor = list => {
    const tickets = new Set(list.flatMap(s => [...Object.keys(s.tickets), ...Object.keys(s.mentions || {})]));
    const dirs = new Set(list.map(s => s.cwd));
    return decisions.filter(
      d => d.tickets.some(t => tickets.has(t)) || dirs.has(require("path").dirname(d.file))
    );
  };

  let clusters = [...groups.values()]
    .filter(list => list.length >= 2)
    .map(list => {
      list.sort((a, b) => String(a.first).localeCompare(String(b.first)));
      const ids = new Set(list.map(s => s.id));
      const centrality = s =>
        proj.reduceEdges(s.id, (acc, e, a, x, y) => acc + (ids.has(x === s.id ? y : x) ? a.weight : 0), 0);
      const hub = [...list].sort((a, b) => centrality(b) - centrality(a) || b.tokens - a.tokens)[0];

      // Entities shared inside the cluster (the "why").
      const shared = new Map();
      for (const s of list) {
        g.forEachNeighbor(`s:${s.id}`, (key, a) => {
          if (!a.idf) return;
          if (!shared.has(key)) shared.set(key, { key, kind: a.kind, label: a.label, sessions: [] });
          shared.get(key).sessions.push(s.id);
        });
      }
      const sharedList = [...shared.values()]
        .filter(e => e.sessions.length >= 2)
        .sort((a, b) => KIND_WEIGHT[b.kind] * b.sessions.length - KIND_WEIGHT[a.kind] * a.sessions.length);

      const last = list.reduce((m, s) => (s.last > m ? s.last : m), "");
      const commits = list.reduce((n, s) => n + s.commits, 0);
      const prs = list.reduce((n, s) => n + s.prs.length, 0);
      const states = list.flatMap(s => s.prs.map(p => prState(p.url)));
      // GitHub is the authority for PRs it knows. The last messages saying
      // "merged" only count for ideas with no PR state from GitHub (no gh, no
      // access, or a merge done without a PR).
      const merged = list.some(mergedIn) || (!states.some(x => x !== null) && list.some(s => saysMerged(`${s.lastPrompt} ${s.lastAssistant}`)));
      // Every PR is known to be closed without merging: the idea was dropped, not shipped.
      const allClosed = states.length > 0 && states.every(x => x === "closed");
      // An opened PR only counts as shipped when GitHub wasn't asked; once it was,
      // only a merge does.
      const unknownPr = states.some(x => x === null);
      const edits = list.reduce((n, s) => n + Object.keys(s.edits).length, 0);
      const linkedDecisions = decisionsFor(list);
      const open = linkedDecisions.filter(d => d.open).length;
      // Active ideas are judged by the last week of work; settled ones by whether
      // anything left the branch.
      const lastWeek = list.filter(s => age(s.last, now) <= 7);
      let stage;
      if (age(last, now) > 10) {
        if (merged) stage = "shipped";
        else if (allClosed) stage = "closed";
        else if (states.some(x => x === "open")) stage = "review";
        else stage = unknownPr ? "shipped" : "cooling";
      }
      else if (lastWeek.some(s => s.prs.length)) stage = "review";
      else if (lastWeek.some(s => s.commits || Object.keys(s.edits).length)) stage = "building";
      else stage = "exploring";

      const tickets = sharedList.filter(e => e.kind === "ticket").map(e => e.label);
      const branch = sharedList.find(e => e.kind === "branch");
      return {
        id: `c${list[0].id.slice(0, 6)}`,
        name: hub.title,
        branchName: branch ? humanBranch(branch.label) : null,
        repos: [...new Set(list.map(s => s.repo))],
        tickets: tickets.slice(0, 4),
        sessions: list.map(s => s.id),
        hub: hub.id,
        first: list[0].first,
        last,
        tokens: list.reduce((n, s) => n + s.tokens, 0),
        commits,
        prs,
        edits,
        stage,
        openDecisions: open,
        decisions: linkedDecisions.map(d => decisions.indexOf(d)),
        shared: sharedList.slice(0, 14).map(({ kind, label, sessions }) => ({ kind, label, sessions })),
      };
    })
    .sort((a, b) => String(b.last).localeCompare(String(a.last)));

  const clusterOf = new Map();
  clusters.forEach(c => c.sessions.forEach(id => clusterOf.set(id, c.id)));

  // Related clusters: summed projection weight between them.
  for (const c of clusters) {
    const score = new Map();
    for (const id of c.sessions) {
      proj.forEachNeighbor(id, (other, attrs) => {
        const oc = clusterOf.get(other);
        if (oc && oc !== c.id) score.set(oc, (score.get(oc) || 0) + proj.getEdgeAttribute(id, other, "weight"));
      });
    }
    c.related = [...score].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id]) => id);
  }

  // 5. Per-session "why it's in this idea".
  const reasonsFor = s => {
    const cid = clusterOf.get(s.id);
    if (!cid) return [];
    const c = clusters.find(x => x.id === cid);
    const tally = new Map();
    for (const other of c.sessions) {
      if (other === s.id) continue;
      const k = s.id < other ? `${s.id}|${other}` : `${other}|${s.id}`;
      for (const r of why.get(k) || []) {
        const key = `${r.kind}:${r.label}`;
        if (!tally.has(key)) tally.set(key, { ...r, with: 0 });
        tally.get(key).with++;
      }
    }
    return [...tally.values()].sort((a, b) => (KIND_WEIGHT[b.kind] || 9) * b.with - (KIND_WEIGHT[a.kind] || 9) * a.with).slice(0, 4);
  };

  // 6. Resume queue.
  const resume = sessions
    .filter(s => age(s.last, now) <= 14)
    .map(s => {
      const open = openDecisions.filter(d => d.tickets.some(t => s.tickets[t] || s.mentions?.[t])).length;
      const signals = [];
      if (open) signals.push({ w: 3, label: `${open} open decision${open > 1 ? "s" : ""}` });
      if (s.lastSpeaker === "user") signals.push({ w: 2.5, label: "Stopped mid-task" });
      if (s.lastSpeaker === "assistant" && s.endsWithQuestion) signals.push({ w: 2.5, label: "Waiting on you" });
      const edited = Object.keys(s.edits).length;
      if (edited && !s.commits) signals.push({ w: 2, label: "Uncommitted edits" });
      if (s.tokens > 3e6 && !s.commits && !s.prs.length) signals.push({ w: 1.5, label: "Heavy, nothing shipped" });
      if (!mergedIn(s)) {
        const st = s.prs.map(p => prState(p.url));
        if (st.some(x => x === "open" || x === null)) signals.push({ w: 1, label: "PR open" });
        else if (st.some(x => x === "closed")) signals.push({ w: 1, label: "PR closed, not merged" });
      }
      const strength = signals.reduce((n, x) => n + x.w, 0);
      return { s, signals, score: strength * Math.exp(-age(s.last, now) / 4) };
    })
    .filter(x => x.signals.length && x.s.prompts >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map(({ s, signals }) => ({
      id: s.id,
      reasons: signals.sort((a, b) => b.w - a.w).map(x => x.label),
    }));

  // 7. Token yield: useful work per dollar, for ideas and for recent sessions.
  const median = xs => {
    const v = [...xs].sort((a, b) => a - b);
    return v.length ? v[Math.floor(v.length / 2)] : 0;
  };
  const per = new Map();
  for (const s of sessions) {
    const c = costOf(s.byModel);
    const prsMerged = s.prs.filter(p => merged.has(p.url)).length;
    const prsClosed = s.prs.filter(p => prState(p.url) === "closed").length;
    const prsOpen = s.prs.filter(p => prState(p.url) === "open").length;
    const files = Object.keys(s.edits).length;
    // Useful work units: file edited 1, commit 3, PR opened 5, PR merged +5.
    // A PR GitHub says was closed without merging earns nothing.
    const work = files + 3 * s.commits + 5 * (s.prs.length - prsClosed) + 5 * prsMerged;
    // Research and planning: nothing produced, and mostly reading or talking.
    const exploratory = !files && !s.commits && !s.prs.length && (s.readCalls >= 0.5 * s.toolCalls || s.toolCalls < 3);
    per.set(s.id, { cost: c.usd, topTierShare: c.topTierShare, unpriced: c.unpriced, estimated: c.estimated, work, files, prsMerged, prsClosed, prsOpen, exploratory });
  }

  const item = (id, kind, label, list) => {
    const parts = list.map(s => ({ s, p: per.get(s.id) }));
    const cost = parts.reduce((n, x) => n + x.p.cost, 0);
    const work = parts.reduce((n, x) => n + x.p.work, 0);
    const exploreCost = parts.filter(x => x.p.exploratory).reduce((n, x) => n + x.p.cost, 0);
    const topTier = parts.reduce((n, x) => n + x.p.cost * x.p.topTierShare, 0);
    return {
      id,
      kind,
      label,
      sessions: list.length,
      cost,
      work,
      files: parts.reduce((n, x) => n + x.p.files, 0),
      commits: list.reduce((n, s) => n + s.commits, 0),
      prs: list.reduce((n, s) => n + s.prs.length, 0),
      prsMerged: parts.reduce((n, x) => n + x.p.prsMerged, 0),
      exploratory: cost ? exploreCost / cost >= 0.6 : parts.every(x => x.p.exploratory),
      topTierShare: cost ? topTier / cost : 0,
      last: list.reduce((m, s) => (s.last > m ? s.last : m), ""),
    };
  };
  const classify = items => {
    const priced = items.filter(i => i.cost > 0.01);
    // Yield 1 = your own median for productive work, so above the line means
    // better than your typical return per dollar.
    const base = median(priced.filter(i => i.work > 0 && !i.exploratory).map(i => i.work / i.cost)) || 1;
    const costMid = median(priced.map(i => i.cost));
    return {
      base,
      costMid,
      items: priced.map(i => {
        const rel = i.work / i.cost / base;
        // No output is exploratory (research, writing, questions) unless it cost
        // more than twice the typical item: that is the expensive dead end.
        const noOutput = !i.files && !i.commits && !i.prs;
        const cls = i.exploratory || (noOutput && i.cost < 2 * costMid) ? "explore" : rel >= 1 ? "high" : "low";
        return { ...i, rel, cls, routeCheaper: cls === "low" && rel < 0.5 && i.topTierShare >= 0.7 && i.cost >= 5 };
      }),
    };
  };
  const yieldData = {
    ideas: classify(clusters.map(c => item(c.id, "idea", c.name, c.sessions.map(id => byId.get(id))))),
    sessions: classify(sessions.filter(s => age(s.last, now) <= 30).map(s => item(s.id, "session", s.title, [s]))),
    unpriced: [...new Set([...per.values()].flatMap(p => p.unpriced))],
    estimated: [...new Set([...per.values()].flatMap(p => p.estimated))],
    mergedKnown: merged.size > 0,
  };

  // 8. Headline numbers.
  const week = sessions.filter(s => age(s.last, now) <= 7);
  const sum = (xs, f) => xs.reduce((n, x) => n + f(x), 0);
  const kpis = {
    sessions: N,
    sessions7: week.length,
    tokens: sum(sessions, s => s.tokens),
    tokens7: sum(week, s => s.tokens),
    spend: sum(sessions, s => per.get(s.id).cost),
    spend7: sum(week, s => per.get(s.id).cost),
    merged7: sum(week, s => per.get(s.id).prsMerged),
    closed7: sum(week, s => per.get(s.id).prsClosed),
    subagents: sum(sessions, s => s.subagents),
    subagents7: sum(week, s => s.subagents),
    repos7: new Set(week.map(s => s.repo)).size,
    topRepo7: mode(week.map(s => s.repo)),
    prs7: sum(week, s => s.prs.length),
    commits7: sum(week, s => s.commits),
    tickets: g.filterNodes((k, a) => a.kind === "ticket").length,
    clusters: clusters.length,
    openDecisions: openDecisions.length,
    firstSeen: sessions.reduce((m, s) => (!m || s.first < m ? s.first : m), null),
    lastSeen: sessions.reduce((m, s) => (!m || s.last > m ? s.last : m), null),
  };

  const sessionsOut = sessions.map(s => ({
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
    tickets: Object.keys(s.tickets).filter(t => (g.getNodeAttribute(`t:${t}`, "idf") || 0) > 0 || g.getNodeAttribute(`t:${t}`, "df") === 1).slice(0, 8),
    firstPrompt: s.firstPrompt,
    lastPrompt: s.lastPrompt,
    lastAssistant: s.lastAssistant,
    lastSpeaker: s.lastSpeaker,
    file: s.file,
    cost: per.get(s.id).cost,
    work: per.get(s.id).work,
    prsMerged: per.get(s.id).prsMerged,
    prsClosed: per.get(s.id).prsClosed,
    prsOpen: per.get(s.id).prsOpen,
    exploratory: per.get(s.id).exploratory,
    spawnedFrom: s.spawnedFrom || null,
    cluster: clusterOf.get(s.id) || null,
    why: reasonsFor(s),
  }));

  return {
    generatedAt: new Date(now).toISOString(),
    kpis,
    sessions: sessionsOut,
    clusters,
    resume,
    yield: yieldData,
    decisions,
    noise: noise.sort((a, b) => b.df - a.df).slice(0, 6),
    graph: { nodes: g.order, edges: g.size, projectionEdges: proj.size },
    fullGraph: g.export(),
  };
}

function mode(xs) {
  const c = new Map();
  xs.forEach(x => c.set(x, (c.get(x) || 0) + 1));
  return [...c].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}

// Deterministic clustering between runs.
function seeded(seed) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
}

module.exports = { build, KIND_WEIGHT, LINK_THRESHOLD, SPAWN_WEIGHT, RESOLUTION };
