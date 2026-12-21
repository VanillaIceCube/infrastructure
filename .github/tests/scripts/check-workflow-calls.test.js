"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { checkWorkflowCalls } = require("../../scripts/check-workflow-calls");

function workflows() {
  return new Map([
    ["notoli/ci.yml", {
      permissions: { contents: "read", "id-token": "write" },
      jobs: {
        review: {
          uses: "VanillaIceCube/agent-hub/.github/workflows/review.yml@main",
          with: { publish: false }, secrets: { OPENAI_API_KEY: "expression" },
        },
      },
    }],
    ["agent-hub/review.yml", {
      on: { workflow_call: { inputs: { publish: { type: "boolean", required: true } }, secrets: { OPENAI_API_KEY: { required: true } } } },
      jobs: { draft: { uses: "./.github/workflows/draft.lock.yml", permissions: { "id-token": "write" } } },
    }],
    ["agent-hub/draft.lock.yml", {
      on: { workflow_call: null },
      jobs: { activation: { permissions: { "id-token": "write" } } },
    }],
  ]);
}

test("a local lock and its cross-repository caller resolve against the proposed trees", () => {
  assert.deepEqual(checkWorkflowCalls(workflows()), { count: 2, errors: [] });
});

test("a job override cannot inherit missing workflow permissions or hide a nested grant", () => {
  const files = workflows();
  files.get("notoli/ci.yml").jobs.review.permissions = {};
  files.get("agent-hub/draft.lock.yml").jobs.activation.permissions.actions = "read";
  const { errors } = checkWorkflowCalls(files);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /notoli.*draft requires id-token: write/);
  assert.match(errors[1], /agent-hub.*activation requires actions: read/);
});

test("unknown, absent or inherited caller fields fail without reporting values", () => {
  const files = workflows();
  const job = files.get("notoli/ci.yml").jobs.review;
  job.secrets = { WRONG_KEY: "sensitive" };
  job.with = {};
  const { errors } = checkWorkflowCalls(files);
  assert.equal(errors.length, 3);
  assert.match(errors.join("\n"), /missing inputs.publish/);
  assert.match(errors.join("\n"), /missing secrets.OPENAI_API_KEY/);
  assert.match(errors.join("\n"), /unknown secrets.WRONG_KEY/);
  assert.doesNotMatch(errors.join("\n"), /sensitive/);
  job.secrets = "inherit";
  assert.match(checkWorkflowCalls(files).errors.join("\n"), /explicit secret names/);
});

test("missing providers and non-callable workflows fail", () => {
  const files = workflows();
  files.delete("agent-hub/draft.lock.yml");
  files.get("agent-hub/review.yml").on = { workflow_dispatch: null };
  assert.equal(checkWorkflowCalls(files).errors.length, 2);
});

test("a quoted boolean or a stale named output cannot silently change a caller", () => {
  const files = workflows();
  const { jobs } = files.get("notoli/ci.yml");
  jobs.review.with.publish = "false";
  jobs.result = { needs: "review", if: "needs.review.outputs.approved == 'true'" };
  const { errors } = checkWorkflowCalls(files);
  assert.equal(errors.length, 2);
  assert.match(errors.join("\n"), /inputs.publish expects boolean/);
  assert.match(errors.join("\n"), /unknown outputs.approved/);

  jobs.review.with.publish = "${{ inputs.publish }}";
  files.get("agent-hub/review.yml").on.workflow_call.outputs = { approved: { value: "${{ jobs.draft.outputs.result }}" } };
  assert.deepEqual(checkWorkflowCalls(files).errors, []);
});
