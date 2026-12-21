"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const YAML = require("yaml");

const workflow = YAML.parse(fs.readFileSync(path.join(__dirname, "../../workflows/triage-codeql.yml"), "utf8"));

test("codeql triage runs on schedule or manual dispatch in its own queue", () => {
  const job = workflow.jobs.aggregate;
  assert.deepEqual(Object.keys(workflow.on).sort(), ["schedule", "workflow_dispatch"]);
  assert.deepEqual(workflow.on.schedule, [{ cron: "0 0 * * *", timezone: "America/Los_Angeles" }]);
  assert.equal(workflow.concurrency, "security-alerts-codeql");
  assert.deepEqual(job.with, { feed: "codeql", publish: true });
  assert.equal(job.if, undefined);
});
