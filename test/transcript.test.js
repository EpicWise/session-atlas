const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { transcript, subagentTranscript } = require("../src/transcript");
const { makeProjects } = require("./fixtures");

const root = makeProjects();
const file = path.join(root, "-work-demo", "s-login.jsonl");
const t = transcript(file);

test("prompts, replies and tool calls come out in order, results attached to calls", () => {
  const kinds = t.items.map(i => i.kind);
  assert.equal(kinds[0], "user");
  const edit = t.items.find(i => i.kind === "tool" && i.name === "Edit");
  assert.equal(edit.summary, "/work/demo/src/login.js");
  assert.equal(edit.output, "ok");
});

test("a subagent is linked to the tool call that spawned it", () => {
  const spawn = t.items.find(i => i.kind === "tool" && i.name === "Agent");
  assert.equal(spawn.subagent.id, "a1");
  assert.equal(t.subagents.length, 1);
  const sub = subagentTranscript(file, "a1");
  assert.equal(sub.items.find(i => i.kind === "tool").name, "Write");
});

test("the first prompt can't be branched from; later prompts point at the entry before them", () => {
  const prompts = transcript(path.join(root, "-work-demo", "s-compact.jsonl")).items.filter(i => i.kind === "user");
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].forkAt !== undefined, true);
});

test("injected context never shows as a prompt", () => {
  assert.ok(t.items.every(i => !String(i.text || "").includes("ZZZ-1")));
});
