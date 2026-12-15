const test = require("node:test");
const assert = require("node:assert/strict");
const { addUsage, usageByModel, responseTokens } = require("../src/usage");

const rec = (id, out) => ({ type: "assistant", message: { id, model: "claude-opus-5-5", usage: { input_tokens: 1, output_tokens: out } } });

test("a response written as several records is counted once, with its largest output", () => {
  const m = new Map();
  addUsage(m, rec("msg_1", 50));
  addUsage(m, rec("msg_1", 200));
  addUsage(m, rec("msg_1", 120));
  assert.equal(usageByModel(m)["claude-opus-5-5"].output, 200);
});

test("cache writes split into 5 minute and 1 hour, falling back to the total", () => {
  assert.deepEqual(
    responseTokens({ input_tokens: 1, cache_creation_input_tokens: 300, cache_creation: { ephemeral_1h_input_tokens: 100 }, cache_read_input_tokens: 5, output_tokens: 7 }),
    { input: 1, cacheWrite5m: 200, cacheWrite1h: 100, cacheRead: 5, output: 7 });
});
