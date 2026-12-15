"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const childProcess = require("node:child_process");

test("the consumer check syncs and verifies a disposable app before running its release tests", t => {
  const calls = [];
  t.mock.method(childProcess, "execFileSync", (tool, args, { cwd }) => {
    assert.notEqual(cwd, process.cwd());
    assert.ok(fs.existsSync(path.join(cwd, "deploy/production/app.json")));
    calls.push({ args, cwd });
  });
  require("../../scripts/run-release-consumer-tests");
  const [sync, verify, tests] = calls;
  assert.deepEqual(sync.args, [...verify.args, "--sync"]);
  assert.ok(verify.args.includes("--check-parity"));
  assert.equal(verify.cwd, tests.cwd);
  assert.deepEqual(tests.args, ["-m", "unittest", "discover", "-s", "deploy/tests", "-v"]);
  assert.equal(fs.existsSync(tests.cwd), false);
});
