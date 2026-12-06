// Which version is running, whether GitHub has a newer release, and updating a
// git checkout to it. The release check asks GitHub's public API for the latest
// release of this repository only; no session data is sent anywhere. Turn it off
// with --no-update-check or ATLAS_NO_UPDATE_CHECK=1.

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const CHECK_EVERY = 60 * 60 * 1000;

const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", timeout: 60000, stdio: ["ignore", "pipe", "pipe"] }).trim();

// The version is the latest release tag (releases aren't committed back to
// main, so package.json isn't bumped). Commits since that tag show as "+N".
function current() {
  // Read fresh: after an update the files on disk are newer than what was loaded.
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  let version = pkg.version;
  let commit = null;
  let dirty = false;
  let ahead = 0;
  try {
    commit = git("rev-parse", "--short", "HEAD");
    dirty = git("status", "--porcelain", "--untracked-files=no") !== "";
    const tag = git("describe", "--tags", "--abbrev=0", "--match", "v[0-9]*");
    version = tag.replace(/^v/, "");
    ahead = Number(git("rev-list", "--count", `${tag}..HEAD`)) || 0;
  } catch {}
  const repo = /github\.com[/:]([\w.-]+\/[\w.-]+?)(\.git)?$/.exec(pkg.repository?.url || "")?.[1] || null;
  return { version, ahead, commit, dirty, repo };
}

// Compare x.y.z versions.
function newer(a, b) {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}

let cache = { at: 0, latest: null };
async function latest(repo, { force = false } = {}) {
  if (!repo || process.env.ATLAS_NO_UPDATE_CHECK === "1") return null;
  if (!force && Date.now() - cache.at < CHECK_EVERY) return cache.latest;
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { accept: "application/vnd.github+json", "user-agent": "session-atlas" },
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const r = await res.json();
      cache.latest = { version: String(r.tag_name || "").replace(/^v/, ""), url: r.html_url, notes: r.body || "", publishedAt: r.published_at };
    } else if (res.status === 404) {
      cache.latest = null; // no releases yet
    }
    cache.at = Date.now();
  } catch {
    // Offline: keep whatever we knew.
  }
  return cache.latest;
}

// An update is a fast-forward pull, so only offer it on a clean checkout of main.
function updatable() {
  try {
    if (!fs.existsSync(path.join(ROOT, ".git"))) return { ok: false, reason: "Not a git checkout. Download the new release from GitHub." };
    const branch = git("rev-parse", "--abbrev-ref", "HEAD");
    if (branch !== "main") return { ok: false, reason: `On branch ${branch}, not main.` };
    if (git("status", "--porcelain", "--untracked-files=no")) return { ok: false, reason: "You have local changes. Commit or stash them, then update." };
    return { ok: true, reason: null };
  } catch (err) {
    return { ok: false, reason: `git isn't available: ${err.message}` };
  }
}

// git pull --ff-only, then reinstall dependencies only if the lockfile changed.
function update() {
  const check = updatable();
  if (!check.ok) throw new Error(check.reason);
  const from = current();
  const lockBefore = fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8");
  git("pull", "--ff-only");
  const lockAfter = fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8");
  let installed = false;
  if (lockAfter !== lockBefore) {
    execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["ci", "--no-audit", "--no-fund"], { cwd: ROOT, stdio: "ignore", timeout: 300000 });
    installed = true;
  }
  return { from: from.version, to: current().version, installed };
}

module.exports = { current, latest, newer, updatable, update };
