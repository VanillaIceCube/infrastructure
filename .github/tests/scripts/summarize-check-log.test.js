"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { execFileSync } = require("node:child_process");

test("a long check retains the middle failure and reports its exit status with bounded output", t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "summary-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const log = path.join(cwd, "test.log");
  const output = path.join(cwd, "output");
  const noise = ("x".repeat(800) + "\n").repeat(900);
  fs.writeFileSync(log, "start\n" + noise + "AssertionError: missing result\n" + noise + "end\n");
  execFileSync(process.execPath, [require.resolve("../../scripts/summarize-check-log"), log, "--exit-code", "1"], {
    env: { ...process.env, GITHUB_OUTPUT: output },
  });
  assert.equal(fs.readFileSync(output, "utf8"), "status=failure\n");
  const artifact = fs.readFileSync(path.join(cwd, "test.bounded.txt"));
  assert.ok(artifact.length <= 1024 * 1024);
  assert.match(artifact.toString(), /^start\n.*AssertionError: missing result.*end\n$/s);
});
