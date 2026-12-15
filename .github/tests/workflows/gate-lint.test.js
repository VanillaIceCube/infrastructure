"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const YAML = require("yaml");

const workflow = YAML.parse(fs.readFileSync(path.join(__dirname, "../../workflows/gate-lint.yml"), "utf8"));

test("app lint requires every applicable result and fails when scope is unknown", () => {
  const { jobs } = workflow;
  assert.equal(jobs.changes.if, "inputs.application");
  const results = jobs["lint-results"];
  assert.deepEqual(results.needs, ["changes", "lint-frontend", "lint-backend"]);
  for (const area of ["frontend", "backend"]) {
    const guard = results.steps.find(step => step.if.includes("needs.lint-" + area + ".outputs.status"));
    const scope = "needs.changes.outputs." + area;
    assert.equal(guard.if, `always() && ${scope} != 'false' && (${scope} != 'true' || needs.lint-${area}.outputs.status != 'success')`);
    assert.match(guard.run, /exit 1/);
  }
  assert.ok(jobs.lint.steps.some(step => step.run?.includes("node .github/scripts/lint-infrastructure.js")));
});
