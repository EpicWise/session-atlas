// Which PRs from the transcripts were actually merged, asked of GitHub through
// the person's own `gh` login. One call per repository, cached for an hour in
// ~/.session-atlas/merged-prs.json. Without `gh`, nothing is marked merged.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const CACHE = path.join(os.homedir(), ".session-atlas", "merged-prs.json");
const MAX_AGE = 60 * 60 * 1000;

function mergedPrs(sessions) {
  const repos = new Set();
  for (const s of sessions) for (const pr of s.prs) if (/^[\w.-]+\/[\w.-]+$/.test(pr.repo || "")) repos.add(pr.repo);

  let cache = { at: 0, repos: {} };
  try {
    cache = JSON.parse(fs.readFileSync(CACHE, "utf8"));
  } catch {}
  const fresh = Date.now() - cache.at < MAX_AGE;

  const merged = new Set();
  let checked = 0;
  for (const repo of repos) {
    let urls = fresh ? cache.repos[repo] : null;
    if (!urls) {
      try {
        const out = execFileSync("gh", ["pr", "list", "--repo", repo, "--state", "merged", "--limit", "1000", "--json", "url"], {
          encoding: "utf8",
          timeout: 20000,
          stdio: ["ignore", "pipe", "ignore"],
        });
        urls = JSON.parse(out).map(p => p.url);
        cache.repos[repo] = urls;
      } catch {
        continue; // gh missing, logged out, or no access to this repo
      }
    }
    checked++;
    urls.forEach(u => merged.add(u));
  }
  if (!fresh && checked) {
    try {
      fs.mkdirSync(path.dirname(CACHE), { recursive: true });
      fs.writeFileSync(CACHE, JSON.stringify({ at: Date.now(), repos: cache.repos }));
    } catch {}
  }
  return { merged, reposChecked: checked, reposTotal: repos.size };
}

module.exports = { mergedPrs };
