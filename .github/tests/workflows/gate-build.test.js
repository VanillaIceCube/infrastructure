"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const YAML = require("yaml");
const workflow = file => YAML.parse(fs.readFileSync(path.join(__dirname, "../../workflows", file), "utf8"));
const build = workflow("gate-build.yml");
const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";

test("builds run independently from frontend tests and never publish images", () => {
  const tests = workflow("gate-test.yml");
  const command = job => job.steps.find(step => step.id === "checks").with.check;
  assert.equal(command(tests.jobs["frontend-tests"]), "test-frontend");
  assert.equal(command(build.jobs["frontend-build"]), "build-frontend");
  assert.equal(tests.jobs["development-images"], undefined);
  assert.equal(build.jobs["frontend-build"].needs, "changes");
  assert.equal(build.jobs["development-images"].needs, "changes");
  assert.doesNotMatch(JSON.stringify(build), /docker push|packages: write/);
  assert.deepEqual(build.permissions, { contents: "read", "pull-requests": "read" });
  const paths = file => YAML.parse(file.jobs.changes.steps.find(step => step.id === "filter").with.filters);
  assert.deepEqual(paths(build).frontend, paths(tests).frontend);
});

test("build summary requires positive scope and completed applicable jobs", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-build-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = changes => {
    const env = { ...process.env, APPLICATION: "true", DETECTION: "success", FRONTEND: "true", IMAGES: "false",
      FRONTEND_RESULT: "success", IMAGE_RESULT: "skipped", GITHUB_STEP_SUMMARY: "summary", GITHUB_OUTPUT: "output", ...changes };
    fs.writeFileSync(path.join(dir, "output"), "");
    const result = spawnSync(bash, ["-e", "-c", build.jobs.results.steps[0].run], { cwd: dir, encoding: "utf8", env });
    return result.status === 0 ? fs.readFileSync(path.join(dir, "output"), "utf8").trim() : "blocked";
  };
  assert.equal(run({}), "scope=required");
  assert.equal(run({ IMAGES: "true", IMAGE_RESULT: "success" }), "scope=required");
  assert.equal(run({ FRONTEND: "false", FRONTEND_RESULT: "skipped" }), "scope=not-applicable");
  assert.equal(run({ APPLICATION: "false", DETECTION: "skipped" }), "scope=not-applicable");
  for (const value of ["failure", "cancelled", "skipped", ""]) {
    assert.equal(run({ DETECTION: value }), "blocked");
    assert.equal(run({ FRONTEND_RESULT: value }), "blocked");
    assert.equal(run({ IMAGES: "true", IMAGE_RESULT: value }), "blocked");
  }
  assert.equal(run({ FRONTEND: "" }), "blocked");
});
