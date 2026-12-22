"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const YAML = require("yaml");

test("the privileged workflow gives the policy only the trusted checkouts and configured reviewers", () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(__dirname, "../../workflows/ci-auto-merge.yml"), "utf8"));
  assert.deepEqual(workflow.on.workflow_run, { workflows: ["CI", "CI · Orchestrator"], types: ["completed"] });
  assert.deepEqual(Object.keys(workflow.on).sort(), ["workflow_call", "workflow_run"]);
  const job = workflow.jobs["dependabot-auto-merge"];
  assert.match(job.if, /github.event.workflow_run.conclusion == 'success'/);
  assert.match(job.if, /github.event.workflow_run.event == 'pull_request'/);
  assert.deepEqual(job.permissions, {
    actions: "read", checks: "write", contents: "write", "pull-requests": "write", "vulnerability-alerts": "read",
  });
  assert.equal(job.steps.length, 3);
  const [policy, subject, run] = job.steps;
  for (const checkout of [policy, subject]) {
    assert.match(checkout.uses, /^actions\/checkout@[a-f0-9]{40}$/);
    assert.equal(checkout.with["persist-credentials"], false);
  }
  assert.equal(policy.with.repository, "${{ job.workflow_repository }}");
  assert.equal(policy.with.ref, "${{ job.workflow_sha }}");
  assert.equal(subject.with.ref, "${{ github.sha }}");
  assert.equal(subject.with.path, "subject");
  assert.equal(run.uses, "./.github/actions/manage-dependabot-auto-merge");
  for (const [key, name] of Object.entries({
    obi_wan_reviewer_login: "obi-wan-code-nobi-reviewer[bot]",
    lint_eastwood_reviewer_login: "lint-eastwood-build-sheriff[bot]",
    robocop_reviewer_login: "robocop-security-officer[bot]",
  })) {
    assert.equal(run.with[key], "${{ vars." + key.toUpperCase() + " || '" + name + "' }}");
  }
  assert.doesNotMatch(JSON.stringify(workflow), /secrets\.|download-artifact|actions\/cache|GITHUB_EVENT_PATH/);
  const ci = YAML.parse(fs.readFileSync(path.join(__dirname, "../../workflows/ci-orchestrator.yml"), "utf8"));
  assert.doesNotMatch(JSON.stringify(ci), /ci-auto-merge.yml/);
  assert.deepEqual(ci.jobs.result.needs, [
    "lints", "tests", "codeql", "dependency-vulnerability", "dependency-malware", "secrets",
    "code-review", "build-review", "security-review",
  ]);
});
