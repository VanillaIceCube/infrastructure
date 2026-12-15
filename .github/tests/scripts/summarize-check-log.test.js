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
  fs.writeFileSync(log, noise + "AssertionError: missing result\n" + noise);
  execFileSync(process.execPath, [require.resolve("../../scripts/summarize-check-log"), log, "--exit-code", "1"], {
    env: { ...process.env, GITHUB_OUTPUT: output },
  });
  const report = fs.readFileSync(output, "utf8");
  assert.match(report, /^status=failure\nlog<<LOG_/);
  assert.match(report, /AssertionError: missing result/);
  assert.ok(report.length < 16100);
  assert.ok(fs.statSync(path.join(cwd, "test.bounded.txt")).size < 1050000);
});
