"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const YAML = require("yaml");

const workflow = YAML.parse(fs.readFileSync(path.join(__dirname, "../../workflows/alert-codeql.yml"), "utf8"));

test("the daily codeql run sends only its own feed and RoboCop credentials to triage", () => {
  const job = workflow.jobs.aggregate;
  assert.deepEqual(workflow.on.schedule, [{ cron: "0 0 * * *", timezone: "America/Los_Angeles" }]);
  assert.deepEqual(workflow.permissions, {});
  assert.equal(job.concurrency ?? workflow.concurrency, "security-alerts-codeql");
  assert.equal(job.uses, "VanillaIceCube/agent-hub/.github/workflows/triage-security.yml@main");
  assert.deepEqual(job.permissions, { contents: "read" });
  assert.deepEqual(job.with, { feed: "codeql", publish: true });
  assert.deepEqual(job.secrets, {
    ROBOCOP_PRIVATE_KEY: "${{ secrets.ROBOCOP_PRIVATE_KEY }}",
    ROBOCOP_OPENAI_API_KEY: "${{ secrets.ROBOCOP_OPENAI_API_KEY }}",
  });
  assert.equal(workflow.on.workflow_dispatch.inputs.scan_only.default, false);
  assert.equal(job.if, "(github.event_name == 'schedule' || github.event_name == 'workflow_dispatch') && !inputs.scan_only");
});

test("the shared scanner runs only the analyzers selected by scope detection", () => {
  const { jobs } = workflow;
  assert.equal(jobs.changes.if, "github.event_name == 'schedule' || inputs.scan_only");
  for (const language of ["python", "javascript", "actions"]) {
    const analyzer = jobs["analyze-" + language];
    assert.equal(analyzer.if, "needs.changes.outputs." + language + " == 'true'");
    assert.equal(analyzer.permissions["security-events"], "write");
    assert.ok(jobs.results.needs.includes("analyze-" + language));
  }
});
