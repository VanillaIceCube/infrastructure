"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const YAML = require("yaml");

const workflow = YAML.parse(fs.readFileSync(path.join(__dirname, "../../workflows/ci-record-deployment.yml"), "utf8"));

test("only completed production deployments and verified restores are reported", () => {
  const deploy = YAML.parse(fs.readFileSync(path.join(__dirname, "../../workflows/ci-deploy.yml"), "utf8"));
  assert.deepEqual(workflow.on.workflow_run, { workflows: [deploy.name], branches: ["env-prod"], types: ["completed"] });
  const { restore_verified } = workflow.on.workflow_dispatch.inputs;
  assert.equal(restore_verified.type, "boolean");
  assert.equal(restore_verified.required, true);
  assert.deepEqual(workflow.permissions, {});
  const { record } = workflow.jobs;
  assert.deepEqual(record.permissions, { actions: "read", contents: "read", deployments: "write" });
  assert.ok(record.if.includes("github.event.inputs.restore_verified == 'true'"));
  assert.ok(record.if.includes("github.event.workflow_run.head_repository.full_name == github.repository"));
  assert.equal(record.steps[0].with.ref, "${{ job.workflow_sha }}");
  assert.equal(record.steps.at(-1).uses, "./.github/actions/record-deployment");
  assert.deepEqual(record.steps.at(-1).with, { github_token: "${{ github.token }}" });
  assert.equal(record.steps.length, 2);
  assert.equal(record.steps[0].with.repository, "${{ job.workflow_repository }}");
  assert.equal(record.steps[0].with["persist-credentials"], false);
  assert.ok(record.if.includes("github.triggering_actor == github.repository_owner"));
  assert.ok(workflow.on.workflow_call !== undefined);
  assert.ok(workflow.on.workflow_dispatch.inputs.restored_revision.required);
  assert.doesNotMatch(JSON.stringify(workflow), /secrets\./);
});
