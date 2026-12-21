"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const YAML = require("yaml");

const workflow = YAML.parse(fs.readFileSync(path.join(__dirname, "../../workflows/triage-codeql.yml"), "utf8"));

test("the daily codeql run sends only its own feed and RoboCop credentials to triage", () => {
  const job = workflow.jobs.aggregate;
  assert.deepEqual(workflow.on.schedule, [{ cron: "0 0 * * *", timezone: "America/Los_Angeles" }]);
  assert.deepEqual(workflow.permissions, {});
  assert.equal(job.concurrency ?? workflow.concurrency, "security-alerts-codeql");
  assert.equal(job.uses, "VanillaIceCube/agent-hub/.github/workflows/triage-security.yml@main");
  assert.deepEqual(job.permissions, { contents: "read", actions: "read", issues: "read", checks: "read", "pull-requests": "read", "id-token": "write" });
  assert.deepEqual(job.with, { feed: "codeql", publish: true });
  assert.deepEqual(job.secrets, {
    ROBOCOP_PRIVATE_KEY: "${{ secrets.ROBOCOP_PRIVATE_KEY }}",
    ROBOCOP_TRIAGE_KEY: "${{ secrets.ROBOCOP_TRIAGE_KEY }}",
  });
  assert.deepEqual(Object.keys(workflow.on).sort(), ["schedule", "workflow_dispatch"]);
  assert.equal(job.if, undefined);
});
