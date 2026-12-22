"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const YAML = require("yaml");

const workflow = YAML.parse(fs.readFileSync(path.join(__dirname, "../../workflows/gate-codeql.yml"), "utf8"));

test("the shared scanner runs only the analyzers selected by scope detection", () => {
  const { jobs } = workflow;
  assert.deepEqual(Object.keys(workflow.on), ["workflow_call"]);
  assert.deepEqual(Object.keys(workflow.on.workflow_call.inputs), ["languages_in_tree"]);
  assert.deepEqual(Object.keys(workflow.on.workflow_call.outputs).sort(), ["scope_actions", "scope_javascript", "scope_python", "scope_status"]);
  assert.equal(jobs.changes.if, undefined);
  assert.equal(jobs.aggregate, undefined);
  assert.equal(jobs.results.if, "always() && github.event_name == 'pull_request'");
  for (const language of ["python", "javascript", "actions"]) {
    const analyzer = jobs["analyze-" + language];
    assert.equal(analyzer.if, "needs.changes.outputs." + language + " == 'true'");
    assert.equal(analyzer.permissions["security-events"], "write");
    assert.ok(jobs.results.needs.includes("analyze-" + language));
  }
});
