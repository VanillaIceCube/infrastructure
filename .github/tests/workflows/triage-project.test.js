"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const YAML = require("yaml");

test("the project workflow forwards newly opened issues, including public feedback, to Agent Hub", () => {
  const workflow = YAML.parse(readFileSync(path.join(__dirname, "../../workflows/triage-project.yml"), "utf8"));
  const { triage } = workflow.jobs;
  assert.equal(triage.uses, "VanillaIceCube/agent-hub/.github/workflows/triage-issues.yml@main");
  assert.match(triage.if, /github\.event\.action == 'opened'/);
  assert.doesNotMatch(triage.if, /issue\.user|issue\.labels|issue\.body|reopened/);
  assert.match(triage.if, /github\.event_name == 'workflow_dispatch'/);
  assert.deepEqual(Object.keys(workflow.on.workflow_dispatch.inputs), ["number"]);
  assert.equal(triage.secrets.CLERK_KENT_OPENAI_API_KEY, "${{ secrets.CLERK_KENT_OPENAI_API_KEY }}");
  assert.equal(triage.secrets.CLERK_KENT_PRIVATE_KEY, "${{ secrets.CLERK_KENT_PRIVATE_KEY }}");
});
