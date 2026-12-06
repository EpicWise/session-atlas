// Which PRs from the transcripts were actually merged, asked of GitHub through
// the person's own `gh` login. One call per repository, cached in
// ~/.session-atlas/merged-prs.json. Startup never waits on GitHub once there is
// a cached answer: stale answers are used straight away and refreshed in the
// background for next time. Without `gh`, nothing is marked merged.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile, execFileSync } = require("child_process");

const CACHE = path.join(os.homedir(), ".session-atlas", "merged-prs.json");
const MAX_AGE = 60 * 60 * 1000;
const ARGS = repo => ["pr", "list", "--repo", repo, "--state", "merged", "--limit", "1000", "--json", "url"];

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
    return JSON.parse(execFileSync("gh", ARGS(repo), { encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "ignore"] })).map(p => p.url);
  } catch {
    return null; // gh missing, logged out, or no access to this repo
  }
};

const fetchAsync = repo =>
  new Promise(resolve =>
    execFile("gh", ARGS(repo), { encoding: "utf8", timeout: 20000 }, (err, out) => {
      try {
        resolve(err ? null : JSON.parse(out).map(p => p.url));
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
      for (const [r, urls] of results) if (urls) next[r] = urls;
      writeCache(next);
    })
    .finally(() => (refreshing = false));
}

function mergedPrs(sessions) {
  const repos = reposOf(sessions);
  const cache = readCache();
  const known = { ...cache.repos };

  // Only repos never seen before are fetched before returning.
  for (const r of repos) {
    if (known[r]) continue;
    const urls = fetchSync(r);
    if (urls) known[r] = urls;
  }
  if (repos.some(r => known[r] && !cache.repos[r])) writeCache(known);
  if (Date.now() - cache.at > MAX_AGE && repos.length) refreshInBackground(repos, known);

  const merged = new Set();
  let checked = 0;
  for (const r of repos) {
    if (!known[r]) continue;
    checked++;
    known[r].forEach(u => merged.add(u));
  }
  return { merged, reposChecked: checked, reposTotal: repos.length };
}

module.exports = { mergedPrs };
