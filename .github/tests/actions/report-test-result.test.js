"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const YAML = require("yaml");

const root = path.resolve(__dirname, "../../..");

const workflow = YAML.parse(fs.readFileSync(path.join(root, ".github/workflows/gate-test.yml"), "utf8"));

const steps = new Map(workflow.jobs.validate.steps.map((step) => [step.id, step]));

test("reports distinguish out-of-scope and failed checks", (t) => {
  const action = YAML.parse(fs.readFileSync(path.join(root, ".github/actions/report-test-result/action.yml"), "utf8"));
  const [report] = action.runs.steps;
  assert.equal(report.run, 'node "$GITHUB_ACTION_PATH/report-test-result.js" "$SUITE"');
  for (const name of ["SUITE", "SCOPE", "APPLICABLE", "OUTCOME"]) {
    assert.equal(report.env[name], "${{ inputs." + name.toLowerCase() + " }}");
  }
  for (const output of ["log", "status"]) {
    assert.equal(action.outputs[output].value, "${{ steps.report.outputs." + output + " }}");
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "report-test-result-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const output = path.join(directory, "outputs");
  const summary = path.join(directory, "summary");
  for (const [name, source] of [["ingress", "ingress.log"], ["release", "release-tests.log"], ["automation", "automation.log"]]) {
    const step = steps.get(name + "-report");
    assert.equal(step.uses, "./.github/actions/report-test-result");
    assert.equal(step.with.suite, name);
    assert.equal(step.if, "always()");
    assert.equal(workflow.jobs.validate.outputs[name + "_status"], "${{ steps." + name + "-report.outputs.status }}");
    assert.equal(workflow.jobs.validate.outputs[name + "_log"], "${{ steps." + name + "-report.outputs.log }}");
    fs.writeFileSync(path.join(directory, source), "Synthetic check diagnostics\n");
    for (const [scope, applicable, outcome, expected] of [
      ["success", "false", "skipped", "not-applicable"], ["failure", "", "skipped", "failure"],
      ["success", "true", "skipped", "failure"], ["success", "true", "success", "success"], ["success", "true", "failure", "failure"],
    ]) {
      fs.writeFileSync(output, "");
      fs.writeFileSync(summary, "");
      const result = spawnSync(process.execPath, [require.resolve("../../actions/report-test-result/report-test-result"), name], {
        cwd: root, encoding: "utf8", timeout: 10000,
        env: { ...process.env, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, RUNNER_TEMP: directory,
          SCOPE: scope, APPLICABLE: applicable, AUTOMATION: applicable, OUTCOME: outcome },
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      const values = fs.readFileSync(output, "utf8");
      assert.ok(values.startsWith("status=" + expected + "\n"), values);
      if (["success", "failure"].includes(outcome)) {
        assert.match(values, /Synthetic check diagnostics/);
        assert.ok(fs.statSync(path.join(directory, source.replace(/\.log$/, ".bounded.txt"))).isFile());
      }
    }
  }
});
