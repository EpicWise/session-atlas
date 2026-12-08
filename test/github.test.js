const test = require("node:test");
const assert = require("node:assert/strict");
const { byState } = require("../src/github");

test("gh's PR list is split into open, merged and closed", () => {
  const out = byState([
    { url: "u1", state: "OPEN" },
    { url: "u2", state: "MERGED" },
    { url: "u3", state: "CLOSED" },
    { url: "u4", state: "DRAFT?" },
  ]);
  assert.deepEqual(out, { open: ["u1"], merged: ["u2"], closed: ["u3"] });
});
