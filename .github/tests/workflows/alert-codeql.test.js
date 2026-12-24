"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const YAML = require("yaml");

const workflow = YAML.parse(fs.readFileSync(path.join(__dirname, "../../workflows/alert-codeql.yml"), "utf8"));

test("the daily codeql run sends only its own feed and RoboCop credentials to triage", () => {
  const job = workflow.jobs.aggregate;
  assert.equal(workflow.jobs.scan.uses, "./.github/workflows/gate-codeql.yml");
  assert.equal(workflow.jobs.scan.permissions["security-events"], "write");
  assert.equal(job.needs, undefined);
  assert.deepEqual(workflow.on.schedule, [{ cron: "0 0 * * *", timezone: "America/Los_Angeles" }]);
  assert.deepEqual(workflow.permissions, {});
  assert.equal(job.concurrency ?? workflow.concurrency, "security-alerts-codeql");
  assert.equal(job.uses, "VanillaIceCube/agent-hub/.github/workflows/triage-security.yml@main");
  assert.deepEqual(job.permissions, YAML.parse(fs.readFileSync(path.join(__dirname, "../../workflows/ci-orchestrator.yml"), "utf8")).jobs["code-review"].permissions);
  assert.deepEqual(job.with, { feed: "codeql", publish: true });
  assert.deepEqual(job.secrets, {
    ROBOCOP_PRIVATE_KEY: "${{ secrets.ROBOCOP_PRIVATE_KEY }}",
    ROBOCOP_OPENAI_API_KEY: "${{ secrets.ROBOCOP_TRIAGE_OPENAI_API_KEY }}",
  });
  assert.equal(workflow.on.workflow_dispatch.inputs.scan_only.default, false);
  assert.equal(job.if, "github.event_name == 'schedule' || !inputs.scan_only");
});
