"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const YAML = require("yaml");
const { compare } = require("../../actions/manage-dependabot-auto-merge/compare-workflow-grants");

test("grant comparison fetches Git objects from main and drops the token before examining immutable revisions", () => {
  const manifest = YAML.parse(fs.readFileSync(path.join(__dirname, "../../actions/manage-dependabot-auto-merge/action.yml"), "utf8"));
  const step = manifest.runs.steps.find(step => step.id === "grants");
  assert.equal(step["working-directory"], "subject");
  assert.equal(step.run, 'node "$GITHUB_ACTION_PATH/compare-workflow-grants.js"');
  assert.deepEqual(step.env, {
    GH_TOKEN: "${{ github.token }}", BASE_SHA: "${{ steps.pr.outputs.base_sha }}",
    HEAD_SHA: "${{ steps.pr.outputs.head_sha }}", PR_NUMBER: "${{ steps.pr.outputs.number }}",
  });
  const base = "a".repeat(40), head = "b".repeat(40);
  const env = { BASE_SHA: base, HEAD_SHA: head, PR_NUMBER: "17", GH_TOKEN: "fixture-token" };
  const commands = [];
  function exec(program, args, { env }) {
    commands.push({ program, args, token: env.GH_TOKEN });
  }
  compare(env, exec);
  assert.deepEqual(commands, [
    { program: "git", args: ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential",
      "fetch", "--no-tags", "--depth=1", "origin", base, "refs/pull/17/head"], token: "fixture-token" },
    { program: process.execPath, args: [require.resolve("../../scripts/validate-workflows"), "--compare-workflow-grants", base, head], token: undefined },
  ]);
  for (const override of [{ BASE_SHA: "main" }, { HEAD_SHA: "HEAD" }, { PR_NUMBER: "refs/heads/main" }]) {
    assert.throws(() => compare({ ...env, ...override }, exec), /Invalid pull request or commit reference/);
    assert.equal(commands.length, 2);
  }
});
