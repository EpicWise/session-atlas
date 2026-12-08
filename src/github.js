// Where each PR from the transcripts ended up (open, merged or closed without
// merging), asked of GitHub through the person's own `gh` login. One call per
// repository, cached in ~/.session-atlas/pr-states.json. Startup never waits on
// GitHub once there is a cached answer: stale answers are used straight away and
// refreshed in the background for next time. Without `gh`, no state is known.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile, execFileSync } = require("child_process");

const CACHE = path.join(os.homedir(), ".session-atlas", "pr-states.json");
const MAX_AGE = 60 * 60 * 1000;
const ARGS = repo => ["pr", "list", "--repo", repo, "--state", "all", "--limit", "2000", "--json", "url,state"];
const STATES = ["open", "merged", "closed"];

// gh answers [{ url, state: "OPEN" | "MERGED" | "CLOSED" }]; kept as url lists per state.
function byState(list) {
  const out = { open: [], merged: [], closed: [] };
  for (const p of list) {
    const k = String(p.state || "").toLowerCase();
    if (out[k] && p.url) out[k].push(p.url);
  }
  return out;
}

// A cache entry from before states were kept (a bare url list) is not trusted.
const valid = entry => entry && !Array.isArray(entry) && STATES.every(k => Array.isArray(entry[k]));

function readCache() {
  try {
    return JSON.parse(fs.readFileSync(CACHE, "utf8"));
  } catch {
    return { at: 0, repos: {} };
  }
}

function writeCache(repos) {
  try {
    fs.mkdirSync(path.dirname(CACHE), { recursive: true });
    fs.writeFileSync(CACHE, JSON.stringify({ at: Date.now(), repos }));
  } catch {}
}

function reposOf(sessions) {
  const repos = new Set();
  for (const s of sessions) for (const pr of s.prs) if (/^[\w.-]+\/[\w.-]+$/.test(pr.repo || "")) repos.add(pr.repo);
  return [...repos];
}

const fetchSync = repo => {
  try {
    const list = JSON.parse(execFileSync("gh", ARGS(repo), { encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "ignore"] }));
    return byState(list);
  } catch {
    return null; // gh missing, logged out, or no access to this repo
  }
};

const fetchAsync = repo =>
  new Promise(resolve =>
    execFile("gh", ARGS(repo), { encoding: "utf8", timeout: 20000 }, (err, out) => {
      try {
        resolve(err ? null : byState(JSON.parse(out)));
      } catch {
        resolve(null);
      }
    })
  );

let refreshing = false;
function refreshInBackground(repos, known) {
  if (refreshing) return;
  refreshing = true;
  Promise.all(repos.map(async r => [r, await fetchAsync(r)]))
    .then(results => {
      const next = { ...known };
      for (const [r, states] of results) if (states) next[r] = states;
      writeCache(next);
    })
    .finally(() => (refreshing = false));
}

function prStates(sessions) {
  const repos = reposOf(sessions);
  const cache = readCache();
  const known = {};
  for (const [r, entry] of Object.entries(cache.repos || {})) if (valid(entry)) known[r] = entry;

  // Only repos never seen before are fetched before returning.
  let fetched = false;
  for (const r of repos) {
    if (known[r]) continue;
    const states = fetchSync(r);
    if (states) (known[r] = states), (fetched = true);
  }
  if (fetched) writeCache(known);
  if (Date.now() - cache.at > MAX_AGE && repos.length) refreshInBackground(repos, known);

  const out = { open: new Set(), merged: new Set(), closed: new Set() };
  let checked = 0;
  for (const r of repos) {
    if (!known[r]) continue;
    checked++;
    for (const k of STATES) known[r][k].forEach(u => out[k].add(u));
  }
  return { ...out, reposChecked: checked, reposTotal: repos.length };
}

module.exports = { prStates, byState };
