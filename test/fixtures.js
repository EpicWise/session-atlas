// Builds a small, synthetic ~/.claude/projects tree in a temp folder, shaped
// like real Claude Code transcripts. No real session data is used.

const fs = require("fs");
const os = require("os");
const path = require("path");

const DAY = 86400000;
const ago = days => new Date(Date.now() - days * DAY).toISOString();

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

const user = (text, { ts, cwd, branch, meta } = {}) => ({
  type: "user",
  uuid: uuid(),
  timestamp: ts,
  cwd,
  gitBranch: branch,
  isMeta: meta || undefined,
  message: { role: "user", content: [{ type: "text", text }] },
});

const toolResult = (id, text, { ts, isError } = {}) => ({
  type: "user",
  uuid: uuid(),
  timestamp: ts,
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text, is_error: isError || undefined }] },
});

// One API response; Claude Code writes it as several records that repeat the usage.
const assistant = (blocks, { ts, cwd, branch, msgId, model = "claude-opus-5-5", usage } = {}) => ({
  type: "assistant",
  uuid: uuid(),
  timestamp: ts,
  cwd,
  gitBranch: branch,
  message: { id: msgId || `msg_${uuid()}`, role: "assistant", model, content: blocks, usage },
});

const text = t => ({ type: "text", text: t });
const tool = (id, name, input) => ({ type: "tool_use", id, name, input });
const USAGE = { input_tokens: 10, cache_creation_input_tokens: 1000, cache_read_input_tokens: 5000, output_tokens: 200, cache_creation: { ephemeral_5m_input_tokens: 1000, ephemeral_1h_input_tokens: 0 } };

function write(file, records) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map(r => JSON.stringify(r)).join("\n") + "\n");
}

function makeProjects() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-test-"));
  const demo = path.join(root, "-work-demo");
  const other = path.join(root, "-work-other");
  const cwd = "/work/demo";

  // s-login: branch carries the ticket, edits a file, commits, opens a PR,
  // mentions REQ-9 only in passing, and runs one subagent.
  write(path.join(demo, "s-login.jsonl"), [
    user("<system-reminder>injected context mentioning ZZZ-1</system-reminder>Add the login page for ABC-101", { ts: ago(2), cwd, branch: "feat/ABC-101-login" }),
    assistant([text("Starting on the login page. Related: REQ-9 is unrelated background.")], { ts: ago(2), cwd, branch: "feat/ABC-101-login", msgId: "m1", usage: USAGE }),
    assistant([tool("t1", "Edit", { file_path: "/work/demo/src/login.js" })], { ts: ago(2), cwd, branch: "feat/ABC-101-login", msgId: "m1", usage: USAGE }),
    toolResult("t1", "ok", { ts: ago(2) }),
    assistant([tool("t2", "Bash", { command: "git commit -m 'login'" }), tool("t3", "Agent", { description: "Write API", prompt: "write the api" })], { ts: ago(2), cwd, branch: "feat/ABC-101-login", msgId: "m2", usage: USAGE }),
    toolResult("t2", "committed", { ts: ago(2) }),
    toolResult("t3", "done", { ts: ago(2) }),
    { type: "pr-link", prUrl: "https://github.com/acme/demo/pull/7", prNumber: 7, prRepository: "acme/demo", timestamp: ago(2) },
    { type: "ai-title", aiTitle: "Login page for ABC-101" },
    assistant([text("Login page is done. Want me to add tests?")], { ts: ago(2), cwd, branch: "feat/ABC-101-login", msgId: "m3", usage: USAGE }),
  ]);
  write(path.join(demo, "s-login", "subagents", "agent-a1.jsonl"), [
    user("write the api", { ts: ago(2), cwd }),
    assistant([tool("u1", "Write", { file_path: "/work/demo/.claude/worktrees/wt1/src/api.js" })], { ts: ago(2), cwd, msgId: "sub1", model: "claude-sonnet-5-5", usage: USAGE }),
  ]);
  fs.writeFileSync(path.join(demo, "s-login", "subagents", "agent-a1.meta.json"), JSON.stringify({ agentType: "general-purpose", description: "Write API", toolUseId: "t3" }));

  // s-tests: same ticket in the prompt; edits the same file through a worktree.
  write(path.join(demo, "s-tests.jsonl"), [
    user("Add tests for ABC-101 login", { ts: ago(1), cwd }),
    assistant([tool("v1", "Edit", { file_path: "/work/demo/.claude/worktrees/wt2/src/login.js" })], { ts: ago(1), cwd, usage: USAGE }),
    toolResult("v1", "ok", { ts: ago(1) }),
    assistant([text("Tests added.")], { ts: ago(1), cwd, usage: USAGE }),
  ]);

  // s-compact: starts with a compaction summary, which isn't the person typing.
  write(path.join(demo, "s-compact.jsonl"), [
    user("This session is being continued from a previous conversation that ran out of context. Summary: ...", { ts: ago(3), cwd }),
    user("Rename the dashboard header", { ts: ago(3), cwd }),
    assistant([text("Renamed.")], { ts: ago(3), cwd, usage: USAGE }),
  ]);

  // s-unrelated: different repo; REQ-9 appears only in Claude's reply.
  write(path.join(other, "s-unrelated.jsonl"), [
    user("Draft the quarterly newsletter", { ts: ago(4), cwd: "/work/other" }),
    assistant([text("Here's a draft. (Unrelated: REQ-9.)")], { ts: ago(4), cwd: "/work/other", usage: USAGE }),
  ]);

  // s-empty: no prompt at all, so it isn't a session.
  write(path.join(demo, "s-empty.jsonl"), [assistant([text("hello")], { ts: ago(5), cwd, usage: USAGE })]);

  // Fillers with distinct words, so rarity (idf) behaves like a real corpus.
  const words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"];
  words.forEach((w, i) =>
    write(path.join(other, `s-filler-${w}.jsonl`), [
      user(`Investigate the ${w} report`, { ts: ago(6 + i), cwd: "/work/other" }),
      assistant([text(`Looked at ${w}.`)], { ts: ago(6 + i), cwd: "/work/other", usage: USAGE }),
    ])
  );

  return root;
}

module.exports = { makeProjects, USAGE };
