"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { execFileSync } = require("node:child_process");
const YAML = require("yaml");

test("both linters check the app checkout before requesting the bot credential", () => {
  const load = file => YAML.parse(fs.readFileSync(path.resolve(__dirname, "../..", file), "utf8"));
  const action = load("actions/detect-lint-fixes/action.yml");
  const [diff] = action.runs.steps;
  assert.equal(diff["working-directory"], "subject");
  assert.equal(diff.env.AUTOFIX_ENABLED, "${{ inputs.enabled }}");
  assert.equal(action.outputs.changed.value, "${{ steps.diff.outputs.changed }}");
  const { jobs } = load("workflows/gate-lint.yml");
  for (const area of ["frontend", "backend"]) {
    const steps = jobs["lint-" + area].steps;
    const detect = steps.find(step => step.id === "git-changes");
    const bot = steps.find(step => step.id === "lint-eastwood-bot");
    assert.equal(detect.uses, "./.github/actions/detect-lint-fixes");
    assert.equal(detect.with.enabled, "${{ needs.changes.outputs.autofix == 'true' }}");
    assert.ok(steps.indexOf(detect) < steps.indexOf(bot));
    assert.match(bot.if, /steps.git-changes.outputs.changed == 'true'/);
  }
});

test("only enabled fixes with a tracked change set the changed output", t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "lint-fixes-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd });
  const file = path.join(cwd, "example.js");
  const output = path.join(cwd, "output");
  git("init", "-q");
  fs.writeFileSync(file, "before\n");
  git("add", "example.js");
  function check(enabled) {
    fs.writeFileSync(output, "");
    execFileSync(process.execPath, [require.resolve("../../actions/detect-lint-fixes/detect-lint-fixes")], {
      cwd, env: { ...process.env, GITHUB_OUTPUT: output, AUTOFIX_ENABLED: String(enabled) },
    });
    return fs.readFileSync(output, "utf8").trim();
  }
  assert.equal(check(true), "changed=false");
  fs.writeFileSync(file, "after\n");
  assert.equal(check(false), "changed=false");
  assert.equal(check(true), "changed=true");
});
