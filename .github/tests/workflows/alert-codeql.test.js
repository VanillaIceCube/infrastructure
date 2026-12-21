"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const YAML = require("yaml");

const workflow = YAML.parse(fs.readFileSync(path.join(__dirname, "../../workflows/alert-codeql.yml"), "utf8"));

test("the shared scanner runs only the analyzers selected by scope detection", () => {
  const { jobs } = workflow;
  assert.deepEqual(workflow.on.schedule, [{ cron: "0 0 * * *", timezone: "America/Los_Angeles" }]);
  assert.equal(workflow.on.workflow_dispatch, null);
  assert.equal(jobs.changes.if, "github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' || inputs.scan_only");
  for (const job of Object.values(jobs)) {
    assert.equal(job.permissions?.["id-token"], undefined);
    assert.equal(job.secrets, undefined);
  }
  for (const language of ["python", "javascript", "actions"]) {
    const analyzer = jobs["analyze-" + language];
    assert.equal(analyzer.if, "needs.changes.outputs." + language + " == 'true'");
    assert.equal(analyzer.permissions["security-events"], "write");
    assert.ok(jobs.results.needs.includes("analyze-" + language));
  }
});
