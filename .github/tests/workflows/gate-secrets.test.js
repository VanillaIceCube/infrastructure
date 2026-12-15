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
