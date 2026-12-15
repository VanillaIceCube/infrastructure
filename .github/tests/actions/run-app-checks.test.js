"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const childProcess = require("node:child_process");
const YAML = require("yaml");

const root = path.resolve(__dirname, "../../..");
const load = file => YAML.parse(fs.readFileSync(path.join(root, ".github", file), "utf8"));
const action = load("actions/run-app-checks/action.yml");

test("every app check runs in its subject directory and requires a successful result", () => {
  const lint = load("workflows/gate-lint.yml").jobs;
  const tests = load("workflows/gate-test.yml").jobs;
  for (const [job, name] of [
    [lint["lint-frontend"], "lint-frontend"],
    [lint["lint-backend"], "lint-backend"],
    [tests["frontend-tests"], "test-frontend"],
    [tests["backend-tests"], "test-backend"],
    [tests["automation-tests"], "test-automation"],
  ]) {
    const check = job.steps.find(step => step.id === "checks");
    assert.equal(check.uses, "./.github/actions/run-app-checks");
    assert.equal(check.with.check, name);
    assert.equal(check.with.working_directory, job.defaults.run["working-directory"]);
    assert.equal(job.steps.at(-1).if, "steps.checks.outputs.status != 'success'");
    assert.equal(job.steps.at(-1).run, "exit 1");
    assert.equal(job.outputs.status, "${{ steps.checks.outputs.status || 'failure' }}");
    assert.match(job.outputs.log, /steps\.checks\.outputs\.log/);
  }
});

test("a failing command survives tee and reports bounded diagnostics", t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "app-checks-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const [check, summary] = action.runs.steps;
  assert.equal(check["continue-on-error"], true);
  assert.equal(summary.if, "always()");
  assert.equal(summary.env.EXIT_CODE, "${{ steps.check.outcome == 'success' && '0' || '1' }}");
  assert.equal(action.outputs.status.value, "${{ steps.summary.outputs.status }}");
  assert.equal(action.outputs.log.value, "${{ steps.summary.outputs.log }}");
  const output = path.join(cwd, "output");
  const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
  const env = { ...process.env, CHECK: "invalid", GITHUB_OUTPUT: output,
    GITHUB_ACTION_PATH: path.join(root, ".github/actions/run-app-checks"), GITHUB_WORKSPACE: root };
  const run = step => childProcess.spawnSync(bash, ["-eo", "pipefail", "-c", step.run], { cwd, env, encoding: "utf8" });
  assert.equal(run(check).status, 1);
  env.EXIT_CODE = "1";
  const result = run(summary);
  assert.equal(result.status, 0, result.stderr);
  const report = fs.readFileSync(output, "utf8");
  assert.match(report, /^status=failure\nlog<<LOG_/);
  assert.match(report, /Unknown application check: invalid/);
  assert.ok(fs.existsSync(path.join(cwd, "check_output.bounded.txt")));
});

test("app automation keeps policy, release and local workflow tests in the same gate", t => {
  const argv = process.argv;
  t.after(() => { process.argv = argv; });
  process.argv = [process.execPath, require.resolve("../../actions/run-app-checks/run-app-checks"), "test-automation"];
  const steps = [];
  t.mock.method(childProcess, "spawnSync", (tool, args) => {
    steps.push(tool === process.execPath ? path.basename(args[0]) : args.join(" "));
    return { status: 0 };
  });
  require("../../actions/run-app-checks/run-app-checks");
  assert.deepEqual(steps, [
    "validate-workflows.js", "validate-repository.js", "deploy/production/build_bundle.py --check-parity",
    "-m unittest discover -s deploy/tests -v", "run-automation-tests.js",
  ]);
});
