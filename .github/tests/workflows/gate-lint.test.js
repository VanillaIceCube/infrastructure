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

test("Agent Hub runs its own checks independently of applications and Infrastructure", () => {
  const gate = workflow.jobs["agent-hub"];
  assert.equal(gate.if, "${{ !inputs.application && github.event.repository.name == 'agent-hub' }}");
  assert.equal(workflow.jobs.lint.if, "${{ !inputs.application && github.event.repository.name != 'agent-hub' }}");
  assert.deepEqual(gate.permissions, { contents: "read" });
  for (const step of gate.steps.filter(step => step.uses?.startsWith("actions/checkout@"))) {
    assert.equal(step.with["persist-credentials"], false);
  }
  const [provider, subject] = gate.steps;
  assert.equal(provider.with.repository, "${{ job.workflow_repository }}");
  assert.equal(provider.with.ref, "${{ job.workflow_sha }}");
  assert.equal(subject.with.path, "subject");
  assert.equal(subject.with["fetch-depth"], 0);
  const audit = gate.steps.at(-1);
  assert.equal(audit["working-directory"], "subject");
  assert.match(audit.run, /validate-workflows.js --lint/);
  assert.match(audit.run, /validate-workflows.js --audit/);
});
