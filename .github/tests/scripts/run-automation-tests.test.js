"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { testFiles } = require("../../scripts/run-automation-tests");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "automation-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function add(file) {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, "");
    return full;
  }
  return { root, add };
}

test("repositories with local actions or scripts run the three test groups", t => {
  const { root, add } = fixture(t);
  add(".github/scripts/example.js");
  add(".github/tests/fixtures/example.test.js");
  add(".github/tests/example.test.js");
  assert.throws(() => testFiles(root), /No automation tests/);
  const local = ["actions", "scripts", "workflows"].map(group => add(`.github/tests/${group}/example.test.js`));
  assert.deepEqual(testFiles(root), local);
});

test("workflow-only apps run tests directly under tests plus the shared CI checks", t => {
  const { root, add } = fixture(t);
  add("deploy/production/app.json");
  add(".github/workflows/example.yml");
  add(".github/tests/fixtures/example.test.js");
  add(".github/tests/workflows/example.test.js");
  assert.throws(() => testFiles(root), /No automation tests/);
  const local = add(".github/tests/example.test.js");
  assert.deepEqual(testFiles(root), [local, require.resolve("../workflows/ci-orchestrator.test.js")]);
});
