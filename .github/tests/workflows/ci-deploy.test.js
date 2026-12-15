"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const YAML = require("yaml");

const workflow = YAML.parse(fs.readFileSync(path.join(__dirname, "../../workflows/ci-deploy.yml"), "utf8"));

test("production runs require the owner on env-prod and serialize deployments", () => {
  const job = workflow.jobs["deploy"];
  assert.deepEqual(workflow.on.push.branches, ["env-prod"]);
  assert.deepEqual(workflow.concurrency, { group: "gateway-production", "cancel-in-progress": false });
  assert.ok(job.if.includes("github.ref == 'refs/heads/env-prod'"));
  for (const actor of ["github.actor", "github.triggering_actor"]) {
    assert.ok(job.if.includes(actor + " == github.repository_owner"));
  }
  assert.ok(job.if.includes("vars.DEPLOY_ENABLED == 'true'"));
  assert.ok(job.if.includes("github.repository == 'VanillaIceCube/infrastructure'"));
  assert.deepEqual(job.permissions, { contents: "read" });
});
