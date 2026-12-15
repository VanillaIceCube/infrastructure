"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const childProcess = require("node:child_process");

test("infrastructure lint checks existing scripts and ignores deleted files", t => {
  const calls = [];
  const existing = require.resolve("../../scripts/validate-workflows");
  t.mock.method(childProcess, "execFileSync", (tool, args) => {
    if (tool === "git") return args.includes("*.js") ? existing + "\0deleted.js\0" : "";
    calls.push([tool, ...args]);
  });
  require("../../scripts/lint-infrastructure");
  assert.equal(calls[0][0], "actionlint");
  assert.ok(calls.some(args => args.includes("compileall")));
  assert.deepEqual(calls.filter(args => args.includes("--check")), [[process.execPath, "--check", existing]]);
});
