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

// --- a session with a team of agents, for the timeline ----------------------
// Every timestamp is T0 + seconds, so tests can assert exact event times.
const T0 = "2026-12-01T10:00:00.000Z";
const at = sec => new Date(Date.parse(T0) + sec * 1000).toISOString();

// How Claude Code tells the lead that a background agent finished.
const notification = (taskId, toolUseId, sec) => ({
  type: "user",
  uuid: uuid(),
  timestamp: at(sec),
  message: { role: "user", content: `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<status>completed</status>\n</task-notification>` },
});
const writeMeta = (file, meta) => fs.writeFileSync(file.replace(/\.jsonl$/, ".meta.json"), JSON.stringify(meta));

function makeTeamProjects() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-team-"));
  const dir = path.join(root, "-work-team");
  const cwd = "/work/team";
  const lead = { cwd, model: "claude-opus-5-5", usage: USAGE };
  const sub = path.join(dir, "s-team", "subagents");

  write(path.join(dir, "s-team.jsonl"), [
    user("Research and map", { ts: at(0), cwd }),
    assistant([tool("t-fg", "Agent", { description: "Map the repo", prompt: "Map the repo layout", subagent_type: "Explore" })], { ...lead, ts: at(0), msgId: "lead-1" }),
    assistant([tool("t-bg", "Agent", { description: "Research demand", prompt: "Research demand", run_in_background: true })], { ...lead, ts: at(1), msgId: "lead-2" }),
    toolResult("t-bg", "Async agent launched successfully.", { ts: at(1) }),
    assistant([tool("t-ghost", "Agent", { description: "Lost helper", prompt: "never written" })], { ...lead, ts: at(5), msgId: "lead-3" }),
    toolResult("t-ghost", "Agent failed to start", { ts: at(5), isError: true }),
    toolResult("t-fg", "found 3 dirs", { ts: at(40) }),
    { type: "queue-operation", operation: "enqueue", timestamp: at(60), sessionId: "s-team", content: '<agent-message from="bg1">Research done (t-bg)</agent-message>' },
    notification("bg1", "t-bg", 61),
    // One response written as three records, each repeating a growing usage.
    assistant([text("Both agents reported back.")], { ...lead, ts: at(62), msgId: "lead-4", usage: { ...USAGE, output_tokens: 50 } }),
    assistant([tool("t-read", "Read", { file_path: "/work/team/README.md" })], { ...lead, ts: at(63), msgId: "lead-4", usage: { ...USAGE, output_tokens: 200 } }),
    assistant([text("Reading the readme.")], { ...lead, ts: at(64), msgId: "lead-4", usage: { ...USAGE, output_tokens: 120 } }),
    toolResult("t-read", "# Team", { ts: at(65) }),
    assistant([tool("t-send", "SendMessage", { to: "bg1", message: "Also check pricing" })], { ...lead, ts: at(100), msgId: "lead-5" }),
    toolResult("t-send", "Message sent", { ts: at(100) }),
    notification("bg1", "t-bg", 150),
    assistant([text("All done.")], { ...lead, ts: at(152), msgId: "lead-6" }),
  ]);

  const fg = path.join(sub, "agent-fg1.jsonl");
  const haiku = { cwd, model: "claude-haiku-5-5", usage: USAGE };
  write(fg, [
    user("Map the repo layout", { ts: at(2), cwd }),
    assistant([tool("f-1", "Glob", { pattern: "**/*" })], { ...haiku, ts: at(5), msgId: "fg-1" }),
    toolResult("f-1", "src\ntest\ndocs", { ts: at(6) }),
    assistant([tool("f-2", "Read", { file_path: "/work/team/package.json" })], { ...haiku, ts: at(20), msgId: "fg-2" }),
    toolResult("f-2", "{}", { ts: at(21) }),
    assistant([text("found 3 dirs")], { ...haiku, ts: at(38), msgId: "fg-3" }),
  ]);
  fs.appendFileSync(fg, '{"type":"assistant","mess'); // still being written
  writeMeta(fg, { agentType: "Explore", description: "Map the repo", toolUseId: "t-fg", requestShape: "foreground" });

  const bg = path.join(sub, "agent-bg1.jsonl");
  const sonnet = { cwd, model: "claude-sonnet-5-5", usage: USAGE };
  write(bg, [
    user("Research demand", { ts: at(3), cwd }),
    assistant([tool("b-1", "WebSearch", { query: "demand for agent dashboards" })], { ...sonnet, ts: at(4), msgId: "bg-1" }),
    toolResult("b-1", "results", { ts: at(8) }),
    assistant([tool("t-nested", "Agent", { description: "Check docs", prompt: "Check the docs", subagent_type: "Explore", run_in_background: true })], { ...sonnet, ts: at(10), msgId: "bg-2" }),
    toolResult("t-nested", "Async agent launched successfully.", { ts: at(10) }),
    notification("nest1", "t-nested", 21),
    assistant([text("Demand looks strong.")], { ...sonnet, ts: at(58), msgId: "bg-3" }),
    user("Also check pricing", { ts: at(101), cwd }),
    assistant([tool("b-2", "WebFetch", { url: "https://example.com/pricing" })], { ...sonnet, ts: at(120), msgId: "bg-4" }),
    toolResult("b-2", "pricing page", { ts: at(121) }),
    assistant([text("Pricing checked.")], { ...sonnet, ts: at(148), msgId: "bg-5" }),
  ]);
  writeMeta(bg, { agentType: "general-purpose", description: "Research demand", toolUseId: "t-bg", requestShape: "background", finished: true });

  const nest = path.join(sub, "agent-nest1.jsonl");
  write(nest, [
    user("Check the docs", { ts: at(11), cwd }),
    assistant([tool("n-1", "Grep", { pattern: "install" })], { ...haiku, ts: at(12), msgId: "nest-1" }),
    toolResult("n-1", "README.md", { ts: at(13) }),
    assistant([text("Docs are fine.")], { ...haiku, ts: at(20), msgId: "nest-2" }),
  ]);
  writeMeta(nest, { agentType: "Explore", description: "Check docs", toolUseId: "t-nested", parentAgentId: "bg1", spawnDepth: 2, requestShape: "background", finished: true });

  // No meta file: older Claude Code versions didn't write one.
  write(path.join(sub, "agent-nometa.jsonl"), [
    user("Tidy the readme\nKeep it short.", { ts: at(30), cwd }),
    assistant([tool("x-1", "Edit", { file_path: "/work/team/README.md" })], { ...haiku, ts: at(32), msgId: "nometa-1" }),
    toolResult("x-1", "ok", { ts: at(33) }),
    assistant([text("Tidied.")], { ...haiku, ts: at(35), msgId: "nometa-2" }),
  ]);

  // Teammates: started by the harness for a team, not by an Agent call.
  write(path.join(dir, "s-teammates.jsonl"), [
    user("Run the crew", { ts: at(0), cwd }),
    assistant([text("The crew is on it.")], { ...lead, ts: at(1), msgId: "crew-lead-1" }),
    assistant([text("Crew finished.")], { ...lead, ts: at(30), msgId: "crew-lead-2" }),
  ]);
  const crew = path.join(dir, "s-teammates", "subagents");
  const mates = [
    ["tm1", "slack-admin", "yellow", { command: "slack-admin sync" }],
    ["tm2", "docs-writer", "blue", { file_path: "/work/team/docs/guide.md" }],
  ];
  mates.forEach(([id, name, color, input], i) => {
    const file = path.join(crew, `agent-${id}.jsonl`);
    write(file, [
      user(`You are ${name}.`, { ts: at(2 + i), cwd }),
      assistant([tool(`${id}-1`, input.command ? "Bash" : "Write", input)], { ...lead, ts: at(5 + i), msgId: `${id}-1` }),
      toolResult(`${id}-1`, "ok", { ts: at(6 + i) }),
      assistant([text("Done.")], { ...lead, ts: at(20 + i), msgId: `${id}-2` }),
    ]);
    writeMeta(file, { agentType: name, name, taskKind: "in_process_teammate", teamName: "crew", spawnedAgentType: "general-purpose", model: "opus[1m]", color });
  });

  return root;
}

module.exports = { makeProjects, makeTeamProjects, USAGE, T0, at };
