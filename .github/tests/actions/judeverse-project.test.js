"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const YAML = require("yaml");

test("the project action and Clerk Kent still use the same board helper during cutover", () => {
  const file = path.join(__dirname, "../../actions/judeverse-project/action.yml");
  const [step] = YAML.parse(fs.readFileSync(file, "utf8")).runs.steps;
  assert.equal(step.run, 'node "$GITHUB_ACTION_PATH/judeverse-project.js"');
  const current = require("../../actions/judeverse-project/judeverse-project");
  assert.equal(current.ensureIssueLane, require("../../scripts/judeverse-project").ensureIssueLane);
});
