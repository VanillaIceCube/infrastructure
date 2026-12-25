"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const YAML = require("yaml");

const workflow = name => YAML.parse(fs.readFileSync(path.join(".github/workflows", name + ".yml"), "utf8"));
const ci = workflow("ci-orchestrator");
const app = fs.existsSync("deploy/production/app.json");
const owner = "VanillaIceCube/";
const shared = (repo, file) => owner + repo + "/.github/workflows/" + file + ".yml@main";

test("CI and CD follow-ups subscribe to their own workflow titles", () => {
  assert.equal(ci.name, "CI · Orchestrator");
  const merge = workflow("ci-auto-merge");
  assert.equal(merge.name, "CI · Dependabot Auto Merge");
  assert.deepEqual(merge.on.workflow_run.workflows, [ci.name]);
  const deploy = workflow("cd-deploy");
  const report = workflow("cd-record-deployment");
  assert.equal(deploy.name, app ? "CD · Deploy" : "CD · Deploy Gateway");
  assert.equal(report.name, "CD · Record Deployment");
  assert.deepEqual(report.on.workflow_run.workflows, [deploy.name]);
});

test("Required CI fails closed on unacceptable gate or reviewer results", () => {
  const names = ["lints", "tests", "build", "codeql", "dependency-vulnerability", "secrets",
    "code-review", "build-review", "security-review", "bookkeeping-review", "dependency-malware"];
  assert.equal(ci.jobs.result.name, "Required CI");
  assert.equal(ci.jobs.result.if, "always()");
  assert.deepEqual(ci.jobs.result.permissions, {});
  assert.deepEqual([...ci.jobs.result.needs].sort(), names.sort());
  assert.equal(ci.jobs["branch-rules"], undefined);
  assert.equal(ci.jobs["auto-merge"], undefined);
  const [step] = ci.jobs.result.steps;
  assert.equal(step.env.RESULTS, "${{ toJSON(needs) }}");
  assert.equal(step.env.REVIEW_RESULT,
    "${{ vars.AGENT_HUB_PR_REVIEW_ENABLED == 'true' && github.event.pull_request.head.repo.full_name == github.repository && 'success' || 'skipped' }}");
  const shell = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
  function run(results, review = "success") {
    return spawnSync(shell, ["-e", "-c", step.run], {
      env: { ...process.env, RESULTS: JSON.stringify(results), REVIEW_RESULT: review }, encoding: "utf8",
    });
  }
  const results = Object.fromEntries(names.map(name => [name, { result: "success" }]));
  assert.match(run(results).stderr, /Build scope is missing/);
  results.build.outputs = { scope: "not-applicable" };
  assert.equal(run(results).status, 0);
  results.build.outputs.scope = "required";
  const pass = run(results);
  assert.equal(pass.status, 0, pass.stderr);
  for (const name of ["build", "tests", "bookkeeping-review"]) {
    const failed = run({ ...results, [name]: { result: "failure" } });
    assert.notEqual(failed.status, 0);
    assert.ok(failed.stderr.includes(name + ": failure"));
  }
  const missing = { ...results };
  delete missing["code-review"];
  assert.match(run(missing).stderr, /PR job results are missing/);
  results["security-review"].result = "skipped";
  assert.match(run(results).stderr, /security-review: skipped \(expected success\)/);
  for (const name of ["code-review", "build-review", "bookkeeping-review"]) results[name].result = "skipped";
  assert.equal(run(results, "skipped").status, 0);
  results["dependency-malware"].result = "failure";
  results.secrets = {};
  results.codeql.result = "cancelled";
  const failed = run(results, "skipped");
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /dependency-malware: failure/);
  assert.match(failed.stderr, /secrets: missing \(expected success\)/);
  assert.match(failed.stderr, /codeql: cancelled \(expected success\)/);
  assert.match(run({}).stderr, /PR job results are missing/);
});

test("the CodeQL result checks selected analyzers and rejects invalid scope", () => {
  const provider = path.join(__dirname, "../../workflows/gate-codeql.yml");
  const [step] = YAML.parse(fs.readFileSync(provider, "utf8")).jobs.results.steps;
  const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
  const inputs = {
    changes: { result: "success", outputs: { scope_status: "success", python: "false", javascript: "true", actions: "true" } },
    "analyze-python": { result: "skipped" },
    "analyze-javascript": { result: "success" },
    "analyze-actions": { result: "success" },
  };
  function run(results) {
    return spawnSync(bash, ["-e", "-c", step.run], { env: { ...process.env, RESULTS: JSON.stringify(results) }, encoding: "utf8" });
  }
  const passed = run(inputs);
  assert.equal(passed.status, 0, passed.stderr);
  const docsOnly = structuredClone(inputs);
  for (const language of ["javascript", "actions"]) {
    docsOnly.changes.outputs[language] = "false";
    docsOnly["analyze-" + language].result = "skipped";
  }
  const skipped = run(docsOnly);
  assert.equal(skipped.status, 0, skipped.stderr);
  inputs["analyze-javascript"].result = "skipped";
  assert.match(run(inputs).stderr, /javascript: scope=true, result=skipped/);
  delete inputs.changes.outputs.actions;
  assert.match(run(inputs).stderr, /actions: scope=null/);
  inputs.changes.result = "failure";
  assert.match(run(inputs).stderr, /CodeQL scope detection failed/);
});

test("the Actions upload omits only accepted shared workflow findings", t => {
  const file = path.join(__dirname, "../../workflows/gate-codeql.yml");
  const steps = YAML.parse(fs.readFileSync(file, "utf8")).jobs["analyze-actions"].steps;
  const [analyze, filter, upload] = steps.slice(-3);
  assert.equal(analyze.with.upload, "failure-only");
  assert.equal(upload.with.sarif_file, analyze.with.output);
  assert.equal(upload.with.category, analyze.with.category);
  const unpinned = "actions/unpinned-tag";
  const finding = (repo, ref = "main", ruleId = unpinned) => ({
    ruleId, message: { text: "Job [Job: scan](1) in 'CI' uses reusable workflow '" + repo +
      "/.github/workflows/scan.yml' with ref '" + ref + "', not a pinned commit hash" },
  });
  const keep = [finding("third-party/infrastructure"), finding("VanillaIceCube/other"),
    finding("VanillaIceCube/infrastructure", "feature"), finding("VanillaIceCube/agent-hub", "main", "other-rule"),
    { ruleId: unpinned, message: { text: "Unpinned 3rd party Action step" } }];
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "codeql-actions-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const directory = path.join(temp, "codeql-actions");
  fs.mkdirSync(directory);
  const report = path.join(directory, "actions.sarif");
  const metadata = { tool: { driver: { name: "CodeQL" } } };
  fs.writeFileSync(report, JSON.stringify({ runs: [{ ...metadata, results: [
    finding("VanillaIceCube/infrastructure"), ...keep, finding("VanillaIceCube/agent-hub"),
  ] }, metadata] }));
  const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
  const run = spawnSync(bash, ["-e", "-c", filter.run], { encoding: "utf8",
    env: { ...process.env, ...filter.env, RUNNER_TEMP: temp.replaceAll("\\", "/") } });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(report)), { runs: [{ ...metadata, results: keep }, metadata] });
});

test("PR gates deliver independent results to the same four trusted reviewers", () => {
  assert.deepEqual(ci.on.pull_request.types, ["opened", "synchronize", "reopened", "ready_for_review"]);
  assert.deepEqual(ci.on.pull_request["branches-ignore"], ["env-prod"]);
  assert.deepEqual(Object.keys(ci.on), ["pull_request"]);
  const security = ["codeql", "dependency-vulnerability", "dependency-malware", "secrets"];
  const code = ci.jobs["code-review"];
  const gates = ["lints", "tests", "build", ...security];
  for (const [job, file] of [["lints", "gate-lint"], ["tests", "gate-test"], ["build", "gate-build"]]) {
    assert.equal(ci.jobs[job].uses, app ? shared("infrastructure", file) : `./.github/workflows/${file}.yml`);
    assert.equal(ci.jobs[job].with.application, app);
  }
  for (const [id, file, name, secrets] of [
    ["code-review", "review-code", "AI Code Review", ["OBI_WAN_OPENAI_API_KEY", "OBI_WAN_CODE_NOBI_PRIVATE_KEY"]],
    ["build-review", "review-build", "AI Build Sheriff Review", ["LINT_EASTWOOD_OPENAI_API_KEY", "LINT_EASTWOOD_PRIVATE_KEY"]],
    ["bookkeeping-review", "review-bookkeeping", "AI Bookkeeping Review", ["CLERK_KENT_OPENAI_API_KEY", "CLERK_KENT_PRIVATE_KEY", "JUDEVERSE_PROJECT_TOKEN"]],
    ["security-review", "review-security", "AI Security Review", ["ROBOCOP_OPENAI_API_KEY", "ROBOCOP_PRIVATE_KEY"]],
  ]) {
    const job = ci.jobs[id];
    assert.equal(job.uses, shared("agent-hub", file));
    assert.equal(job.name, name);
    assert.equal(job.permissions.actions, "read");
    assert.equal(job.permissions["vulnerability-alerts"], "read");
    assert.equal(job.permissions["security-events"], "read");
    assert.deepEqual(job.needs, gates);
    assert.deepEqual(job.with, code.with);
    assert.deepEqual(job.permissions, code.permissions);
    assert.equal(job.with.publish, true);
    assert.deepEqual(Object.keys(job.secrets).sort(), secrets.sort());
    for (const key of secrets) {
      const source = key === "CLERK_KENT_OPENAI_API_KEY" ? "CLERK_KENT_REVIEW_OPENAI_API_KEY" : key;
      assert.equal(job.secrets[key], "${{ secrets." + source + " }}");
    }
    const event = app ? "github.event_name == 'pull_request' && " : "";
    assert.equal(job.if, "always() && " + event +
      "vars.AGENT_HUB_PR_REVIEW_ENABLED == 'true' && github.event.pull_request.head.repo.full_name == github.repository");
    assert.ok(!job["continue-on-error"]);
  }
  assert.equal(ci.jobs["security-review"].with.dependency_vulnerability_report,
    "${{ needs.dependency-vulnerability.outputs.vulnerability_report }}");
  assert.equal(code.with.dependency_vulnerability_result, "${{ needs.dependency-vulnerability.result }}");
  assert.equal(code.with.dependency_malware_result, "${{ needs.dependency-malware.result }}");
  assert.equal(code.with.dependency_malware_report, "${{ needs.dependency-malware.outputs.malware_report }}");
  for (const [id, gate] of Object.entries({
    codeql: "gate-codeql", secrets: "gate-secrets",
    "dependency-vulnerability": "gate-vulnerability", "dependency-malware": "gate-malware",
  })) {
    assert.equal(ci.jobs[id].uses, app ? shared("infrastructure", gate) : "./.github/workflows/" + gate + ".yml");
  }
});

test("CodeQL can scan and update tickets independently, with a scan-only manual option", () => {
  const alerts = workflow("alert-codeql");
  const { aggregate } = alerts.jobs;
  const scan = alerts.jobs.scan;
  const manual = alerts.on.workflow_dispatch.inputs.scan_only;
  assert.equal(manual.type, "boolean");
  assert.equal(manual.default, false);
  assert.equal(scan.if, "github.event_name == 'schedule' || inputs.scan_only");
  assert.equal(scan.needs, undefined);
  assert.equal(ci.jobs.codeql.name, "CodeQL");
  assert.equal(ci.jobs.codeql.with, undefined);
  assert.equal(ci.jobs.codeql.uses, app ? shared("infrastructure", "gate-codeql") : "./.github/workflows/gate-codeql.yml");
  assert.equal(scan.uses, ci.jobs.codeql.uses);
  assert.equal(scan.with, undefined);
  assert.equal(aggregate.if, "github.event_name == 'schedule' || !inputs.scan_only");
});

test("all three feeds update tickets independently at midnight Pacific or on manual dispatch", () => {
  for (const feed of ["codeql", "malware", "vulnerability"]) {
    const alerts = workflow("alert-" + feed);
    const job = alerts.jobs.aggregate;
    const events = ["schedule", "workflow_dispatch"];
    assert.deepEqual(Object.keys(alerts.on).sort(), events);
    assert.deepEqual(alerts.on.schedule, [{ cron: "0 0 * * *", timezone: "America/Los_Angeles" }]);
    assert.equal(job.needs, undefined);
    if (feed !== "codeql") assert.equal(job.if, undefined);
    assert.equal(job.uses, shared("agent-hub", "triage-security"));
    assert.equal(job.with.feed, feed);
    assert.deepEqual(job.permissions, ci.jobs["code-review"].permissions);
    assert.equal(job.with.publish, true);
  }
});

if (app) {
  test("application lint fixes exclude forks and Dependabot", () => {
    const condition = ci.jobs.lints.with.enable_autofix.trim().replace(/\s+/g, " ");
    assert.equal(condition,
      "${{ github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.user.login != 'dependabot[bot]' }}");
  });

  test("the application Dockerfiles require hashed uv wheels and propagate pip failures", t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uv-bootstrap-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const stub = path.join(dir, 'python');
    fs.writeFileSync(stub, [
      '#!/usr/bin/env node',
      'const fs = require("node:fs");',
      'fs.writeFileSync("pip.args", process.argv.slice(2).join("\\n"));',
      'fs.writeFileSync("requirements", fs.readFileSync(0));',
      'process.exitCode = Number(process.env.PIP_EXIT);',
    ].join('\n'), { mode: 0o755 });
    const shell = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
    let canonical;
    for (const name of ['Dockerfile', 'Dockerfile.hotswap']) {
      const text = fs.readFileSync(path.join('backend', 'docker', name), 'utf8').replace(/\\\r?\n/g, ' ');
      const install = text.split('\n').find(line => line.startsWith('RUN ') && line.includes('python -m pip'));
      assert.ok(install, name + ' must install uv with pip');
      const run = install.slice(4);
      if (canonical) assert.equal(run, canonical);
      canonical = run;
      for (const status of [0, 1]) {
        const result = spawnSync(shell, ['-c', run], {
          cwd: dir, encoding: 'utf8', timeout: 15000,
          env: { ...process.env, PATH: dir + path.delimiter + process.env.PATH, MSYS2_ARG_CONV_EXCL: '/dev/stdin', PIP_EXIT: String(status) },
        });
        assert.equal(result.status, status, result.stderr);
        const args = fs.readFileSync(path.join(dir, 'pip.args'), 'utf8').trim().split('\n');
        for (const flag of ['--isolated', '--no-cache-dir', '--force-reinstall', '--no-deps', '--only-binary=:all:', '--require-hashes']) assert.ok(args.includes(flag), flag);
        assert.equal(args[args.indexOf('--index-url') + 1], 'https://pypi.org/simple');
        assert.equal(args[args.indexOf('--requirement') + 1], '/dev/stdin');
        const requirements = fs.readFileSync(path.join(dir, 'requirements'), 'utf8');
        assert.match(requirements, /^uv==0\.13\.8(?:\s+--hash=sha256:[a-f0-9]{64}){7}\s*$/);
      }
    }
  });
}
