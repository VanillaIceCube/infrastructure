"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const YAML = require("yaml");

test("Triage Project accepts both caller versions and only uses the board token", () => {
  const source = fs.readFileSync(path.join(__dirname, "../../workflows/triage-project.yml"), "utf8");
  const workflow = YAML.parse(source);
  const secrets = workflow.on.workflow_call.secrets;
  assert.equal(secrets.JUDEVERSE_PROJECT_TOKEN.required, true);
  assert.equal(secrets.CLERK_KENT_PRIVATE_KEY.required, false);
  assert.equal(secrets.CLERK_KENT_OPENAI_API_KEY.required, false);
  assert.deepEqual(workflow.on.issues.types, ["opened", "reopened"]);
  assert.deepEqual(Object.keys(workflow.jobs), ["add-issue"]);
  const board = workflow.jobs["add-issue"].steps.find(step => step.uses === "./.github/actions/judeverse-project");
  assert.deepEqual(board.with, { "project-token": "${{ secrets.JUDEVERSE_PROJECT_TOKEN }}" });
  assert.doesNotMatch(JSON.stringify(workflow.jobs), /CLERK_KENT/);
});
