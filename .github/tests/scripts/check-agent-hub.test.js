"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { checkAgentHub } = require("../../scripts/check-agent-hub");

test("Agent Hub uses the trusted validator and locked source dependencies", () => {
  const commands = [];
  const run = (bin, args) => commands.push([bin, ...args]);
  checkAgentHub("lint", run);
  checkAgentHub("test", run);
  const validate = require.resolve("../../scripts/validate-workflows");
  assert.deepEqual(commands, [
    [process.execPath, validate, "--lint"], [process.execPath, validate, "--audit"],
    ["npm", "ci", "--prefix", ".github", "--ignore-scripts", "--no-audit", "--no-fund"],
    ["npm", "test", "--prefix", ".github"],
  ]);
  assert.throws(() => checkAgentHub("publish", run));
  let calls = 0;
  assert.throws(() => checkAgentHub("test", () => { calls++; throw new Error("install failed"); }));
  assert.equal(calls, 1);
});
