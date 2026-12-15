const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { scan } = require("../src/scan");
const { makeProjects, USAGE } = require("./fixtures");

const root = makeProjects();
const { sessions } = scan(root, { cache: false });
const byId = id => sessions.find(s => s.id === id);

test("only files with a typed prompt count as sessions", () => {
  assert.equal(byId("s-empty"), undefined);
  assert.equal(sessions.length, 12);
});

test("injected context is stripped from prompts, and tickets in it don't count", () => {
  const s = byId("s-login");
  assert.equal(s.firstPrompt, "Add the login page for ABC-101");
  assert.ok(!("ZZZ-1" in s.tickets));
});

test("compaction summaries are not counted as something the person typed", () => {
  const s = byId("s-compact");
  assert.equal(s.prompts, 1);
  assert.equal(s.firstPrompt, "Rename the dashboard header");
});

test("titles come from Claude Code's title record when there is one", () => {
  assert.equal(byId("s-login").title, "Login page for ABC-101");
  assert.equal(byId("s-tests").title, "Add tests for ABC-101 login");
});

test("each API response's usage is counted once, subagents included", () => {
  const s = byId("s-login");
  // m1 is written twice with the same usage; m2, m3 and one subagent response.
  const perResponse = USAGE.input_tokens + USAGE.cache_creation_input_tokens + USAGE.output_tokens;
  assert.equal(s.tokens, 4 * perResponse);
  assert.equal(s.byModel["claude-opus-5-5"].cacheRead, 3 * USAGE.cache_read_input_tokens);
  assert.equal(s.byModel["claude-sonnet-5-5"].output, USAGE.output_tokens);
});

test("subagents roll up into their parent: edits, count", () => {
  const s = byId("s-login");
  assert.equal(s.subagents, 1);
  assert.ok("demo:src/api.js" in s.edits, "subagent edit in a worktree maps to the main repo path");
});

test("worktree paths map back to one file key", () => {
  assert.ok("demo:src/login.js" in byId("s-login").edits);
  assert.ok("demo:src/login.js" in byId("s-tests").edits);
});

test("branches, commits, PR links and the last speaker are recorded", () => {
  const s = byId("s-login");
  assert.deepEqual(s.branches, ["feat/ABC-101-login"]);
  assert.equal(s.commits, 1);
  assert.equal(s.prs[0].url, "https://github.com/acme/demo/pull/7");
  assert.equal(s.lastSpeaker, "assistant");
  assert.equal(s.endsWithQuestion, true);
});

test("tickets you typed (or in branch names) are kept apart from ones Claude only mentions", () => {
  const s = byId("s-login");
  assert.deepEqual(Object.keys(s.tickets), ["ABC-101"]);
  assert.deepEqual(Object.keys(s.mentions), ["REQ-9"]);
  assert.deepEqual(Object.keys(byId("s-unrelated").tickets), []);
});

test("conversation text is kept for search", () => {
  assert.match(byId("s-login").searchText, /Login page is done/);
});

test("sessions are newest first", () => {
  const lasts = sessions.map(s => s.last);
  assert.deepEqual(lasts, [...lasts].sort().reverse());
});

test("repo names come from the working folder", () => {
  assert.equal(byId("s-login").repo, "demo");
  assert.equal(byId("s-unrelated").repo, path.basename("/work/other"));
});

test("the parse cache reuses unchanged sessions and re-reads changed ones", () => {
  const fs = require("fs");
  const os = require("os");
  const dir = makeProjects();
  const cacheFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "atlas-cache-")), "sessions.json");
  const first = scan(dir, { cacheFile });
  assert.equal(first.reused, 0);
  const second = scan(dir, { cacheFile });
  assert.equal(second.reused, second.sessions.length + 1, "every file reused, including the one that isn't a session");
  assert.deepEqual(second.sessions.map(s => s.id), first.sessions.map(s => s.id));

  // Appending to a transcript (the session continued) invalidates only that file.
  const file = path.join(dir, "-work-demo", "s-tests.jsonl");
  fs.appendFileSync(file, JSON.stringify({ type: "user", uuid: "x", timestamp: new Date().toISOString(), message: { role: "user", content: [{ type: "text", text: "One more thing" }] } }) + "\n");
  const third = scan(dir, { cacheFile });
  assert.equal(third.reused, second.reused - 1);
  assert.equal(third.sessions.find(s => s.id === "s-tests").lastPrompt, "One more thing");
});

test("a session file in two project folders counts once, keeping the newer copy", () => {
  const fs = require("fs");
  const dir = makeProjects();
  // Resuming a session from another folder leaves a copy of its transcript in each.
  const original = path.join(dir, "-work-demo", "s-tests.jsonl");
  const copy = path.join(dir, "-work-moved", "s-tests.jsonl");
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.copyFileSync(original, copy);
  fs.appendFileSync(copy, JSON.stringify({ type: "user", uuid: "y", timestamp: new Date().toISOString(), message: { role: "user", content: [{ type: "text", text: "Carry on here" }] } }) + "\n");
  const { sessions: all } = scan(dir, { cache: false });
  const copies = all.filter(s => s.id === "s-tests");
  assert.equal(copies.length, 1);
  assert.equal(copies[0].lastPrompt, "Carry on here");
  assert.equal(all.length, 12);
});

test("the parse cache key covers the usage rule as well as the parser", () => {
  const { PARSER_FILES } = require("../src/scan");
  const names = PARSER_FILES.map(f => require("path").basename(f));
  assert.ok(names.includes("scan.js"));
  assert.ok(names.includes("usage.js"));
});
