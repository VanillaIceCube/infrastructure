"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const YAML = require("yaml");

const workflow = YAML.parse(fs.readFileSync(path.join(__dirname, "../../workflows/gate-secrets.yml"), "utf8"));

test("secret scanning reads full history without persisting credentials or publishing findings", () => {
  assert.deepEqual(workflow.permissions, { contents: "read" });
  const [checkout, scan] = workflow.jobs.scan.steps;
  assert.match(checkout.uses, /^actions\/checkout@/);
  assert.equal(checkout.with["fetch-depth"], 0);
  assert.equal(checkout.with["persist-credentials"], false);
  assert.match(scan.uses, /^gitleaks\/gitleaks-action@/);
  assert.equal(scan.env.GITLEAKS_ENABLE_COMMENTS, "false");
  assert.equal(scan.env.GITLEAKS_ENABLE_UPLOAD_ARTIFACT, "false");
  assert.ok(!scan["continue-on-error"]);
});

test("only rule, path and line cross the secret scanner boundary", () => {
  const { spawnSync } = require("node:child_process");
  const { scan } = workflow.jobs;
  assert.equal(scan.outputs.report, "${{ steps.locations.outputs.report }}");
  assert.equal(workflow.on.workflow_call.outputs.report.value, "${{ jobs.scan.outputs.report }}");
  const step = scan.steps.find(step => step.id === "locations");
  assert.match(step.if, /steps.gitleaks.outcome == 'failure'/);
  const query = step.run.match(/jq -ces '([\s\S]+?)' results\.sarif/)[1];
  const result = {
    ruleId: "api-key", message: { text: "sensitive" }, partialFingerprints: { secret: "sensitive" },
    locations: [{ physicalLocation: { artifactLocation: { uri: "src/app.ts" },
      region: { startLine: 12, snippet: { text: "sensitive" } } } }],
  };
  const run = spawnSync("jq", ["-ces", query], {
    input: JSON.stringify({ runs: [{ results: Array(102).fill(result) }] }), encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  const data = JSON.parse(run.stdout);
  assert.equal(data.status, "partial");
  assert.equal(data.count, 102);
  assert.equal(data.locations.length, 100);
  assert.deepEqual(data.locations[0], { rule: "api-key", path: "src/app.ts", line: 12 });
  assert.doesNotMatch(run.stdout, /sensitive/);
});
