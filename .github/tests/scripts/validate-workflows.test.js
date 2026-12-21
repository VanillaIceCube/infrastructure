"use strict";

const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const YAML = require("yaml");
const { audit, changedGrants, check, checkCodeqlPins, compilerDiagnostic } = require("../../scripts/validate-workflows");

const workflow = ".github/workflows/example.yml";

const revision = "a".repeat(40);

test("policy errors identify the source line", () => {
  for (const snippet of [
    "- uses: actions/checkout@v7",
    "- uses: actions/checkout@" + revision,
    "permissions: write-all", "permissions: {contents: admin}", "permissions: {unknown: write}",
    "on: [pull_request_target]", 'on: {"pull_request_target": {}}', 'on: "pull_request_target"',
    "on: [", "on: push\non: pull_request", "on: &trigger push\nother: *trigger",
    "jobs: {a: &job {permissions: {issues: write}}, b: *job}",
  ]) {
    assert.match(check(snippet, "example.yml")[0], /^example\.yml:\d+:/, snippet);
  }
  assert.match(check("on: push\nsteps:\n- uses: actions/checkout@v7", "example.yml")[0], /^example\.yml:3:/);
});

test("local references and pinned actions are valid", () => {
  const source = [
    "permissions: {contents: read, issues: none}", "steps:",
    "- uses: ./.github/actions/setup-uv", "- uses: ./.github/workflows/example.yml",
    "- uses: actions/checkout@" + revision + " # v7",
  ].join("\n");
  assert.deepEqual(check(source, workflow), []);
  assert.match(check("jobs: {}", workflow)[0], /explicit workflow-level permissions/);
});

test("shared CI follows main and third-party actions still require a commit", () => {
  const checkUse = ref => check("permissions: {}\nsteps:\n- uses: " + ref, workflow);
  for (const target of [
    "VanillaIceCube/infrastructure/.github/workflows/alert-codeql.yml",
    "VanillaIceCube/agent-hub/.github/workflows/review-code.yml",
    "vanillaicecube/infrastructure/.github/workflows/gate-test.yml",
    "VanillaIceCube/infrastructure/.github/workflows/triage-project.yml",
  ]) {
    assert.deepEqual(checkUse(target + "@main"), []);
    for (const other of [revision, "v1", "feature/main"]) {
      assert.match(checkUse(target + "@" + other + " # version")[0], /reusable workflow on @main/);
    }
  }
  assert.match(checkUse("VanillaIceCube/infrastructure/.github/actions/judeverse-project@main")[0], /reusable workflow on @main/);
  assert.match(checkUse("VanillaIceCube/infrastructure/.github/actions/review-dependencies@main")[0], /reusable workflow on @main/);
  assert.match(checkUse("VanillaIceCube/agent-hub/.github/actions/judeverse-project@main")[0], /reusable workflow on @main/);
  for (const target of ["actions/checkout", "another-owner/agent-hub", "VanillaIceCube/infrastructure-fork"]) {
    assert.match(checkUse(target + "@main # main")[0], /immutable SHA/);
    assert.deepEqual(checkUse(target + "@" + revision + " # v1"), []);
  }
});

test("write permission is scoped to the same workflow and job", () => {
  const base = "permissions: {checks: write}\njobs: {lint: {}, build: {permissions: {contents: read}}}";
  for (const [proposal, problem] of [
    [base, null],
    ["permissions: {}\njobs: {lint: {permissions: {checks: write}}}", null],
    ["permissions: {checks: write}\njobs: {other: {}}", "jobs.other requests checks: write"],
    ["permissions: {checks: write}\njobs: {build: {}}", "jobs.build requests checks: write"],
    ["permissions: {}\njobs: {lint: {permissions: {issues: write}}}", "jobs.lint requests issues: write"],
  ]) {
    const result = changedGrants(base, proposal, workflow);
    if (problem) assert.ok(result.join("\n").includes(problem), problem);
    else assert.deepEqual(result, []);
  }
  assert.deepEqual(changedGrants(null, "permissions: {contents: read}", workflow), []);
  assert.match(changedGrants(null, "permissions: {contents: write}", workflow)[0], /workflow requests contents: write/);
  const old = "jobs: {lint: {permissions: {checks: write}}}";
  assert.deepEqual(changedGrants(old, "permissions: {}\n" + old, workflow), []);
});

test("deployment and scanner writes must already belong to the same job", () => {
  for (const [name, scope] of [["ci-record-deployment", "deployments"], ["alert-codeql", "security-events"]]) {
    const file = ".github/workflows/" + name + ".yml";
    const source = "permissions: {}\njobs: {record: {permissions: {" + scope + ": write}}}";
    assert.deepEqual(changedGrants(source, source, file), []);
    assert.match(changedGrants(null, source, file)[0], /outside the trusted base grant/);
    assert.match(changedGrants(source, source.replace("record:", "other:"), file)[0], /jobs.other requests/);
  }
});

test("Dependabot updates all CodeQL entry points together", () => {
  const config = YAML.parse(fs.readFileSync(path.join(__dirname, "../../dependabot.yml"), "utf8"));
  const updates = config.updates.find((item) => item["package-ecosystem"] === "github-actions");
  for (const [group, kind] of [["codeql", "version-updates"], ["codeql-security", "security-updates"]]) {
    const rule = updates.groups[group];
    assert.equal(rule["applies-to"], kind);
    for (const pattern of ["github/codeql-action", "github/codeql-action/*"]) assert.ok(rule.patterns.includes(pattern));
  }
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "workflow-fixture-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function git(...args) {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  }
  function write(name, source) {
    const destination = path.join(root, name);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, source);
  }
  function commit() {
    git("add", ".github");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false",
      "commit", "--quiet", "-m", "workflow fixture");
    return git("rev-parse", "HEAD");
  }
  git("init", "--quiet");
  return { root, write, commit };
}

test("compares immutable Git objects even if working files change", (t) => {
  const { root, write, commit } = fixture(t);
  write(workflow, "permissions: {contents: read}");
  const base = commit();
  write(workflow, "permissions: {contents: write}");
  const head = commit();
  write(workflow, "permissions: {contents: read}");
  function compare(first, last) {
    return spawnSync(process.execPath, [require.resolve("../../scripts/validate-workflows"), "--compare-workflow-grants", first, last], {
      cwd: root, encoding: "utf8",
    });
  }
  assert.equal(compare(base, base).status, 0);
  const result = compare(base, head);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /workflow requests contents: write/);
  assert.notEqual(compare("0".repeat(40), head).status, 0);
});

test("audits the layout, referenced scripts and reachable composite actions", (t) => {
  const { root, write } = fixture(t);
  const command = ".github/scripts/run-example.js";
  const call = "permissions: {}\njobs:\n  test:\n    steps:\n      - uses: ./.github/actions/example\n      - run: node " + command + "\n";
  write(command, "process.exitCode = 0;\n");
  write(workflow, call);
  write(".github/actions/example/example.js", "");
  write(".github/actions/example/action.yml", "runs: {using: composite, steps: [{shell: bash, run: node $GITHUB_ACTION_PATH/example.js}]}");
  write(".github/tests/workflows/example.test.js", "");
  write(".github/tests/actions/example.test.js", "");
  write(".github/tests/scripts/run-example.test.js", "");
  write(".github/tests/fixtures/example.yml", "on: ["); // Data fixtures are outside policy discovery.
  assert.deepEqual(audit(root), []);
  const oldCommand = ".github/workflows/scripts/run-example.js";
  write(workflow, call.replace(command, oldCommand));
  assert.ok(audit(root).includes(workflow + ": missing workflow script " + oldCommand));
  write(workflow, call.replace("actions/example", "actions/missing") + "      - run: node .github/scripts/run-missing.js\n");
  write(".github/actions/example/example.test.js", "");
  write(".github/actions/orphan/check.js", "");
  write(".github/workflows/nested/bad.yml", "");
  write(".github/scripts/nested/run-example.js", "");
  write(".github/scripts/old.py", "");
  write(".github/actions/example/old.sh", "");
  write(".github/actions/example/action.yml", "runs: {using: composite, steps: [{run: node $GITHUB_ACTION_PATH/missing.js}]}");
  write(".github/tests/scripts/untested.js", "");
  write(".github/tests/nested/unwired.test.js", "");
  write(".github/tests/scripts/no-owner.test.js", "");
  write(".github/old.sh", "");
  write(".github/tests/fixtures/example.json", "{}");
  write(".github/tests/fixtures/example.test.js", "");
  write(".github/tests/fixtures/review_Bodies.json", "{}");
  write(".github/workflows/embedded.yml", "permissions: {}\njobs:\n  read:\n    steps:\n      - run: |\n          python3 - <<'PY'\n          print(1)\n          PY\n");
  write(".github/actions/loop/action.yml", "runs: {using: composite, steps: [{uses: ./.github/actions/loop}]}");
  const report = audit(root).join("\n");
  for (const problem of [
    "local uses target", "missing workflow script", "no local workflow or action calls",
    "each reusable action needs", "keep automation tests", "directly in .github/workflows",
    "directly in .github/scripts", "<implementation-name>.test.js",
    ".github/tests/nested/unwired.test.js: put automation suites directly in .github/tests",
    ".github/tests/scripts/no-owner.test.js: name the test after its script, action implementation or workflow",
    "composite run step needs its shell", "missing action implementation",
    "embedded Python or JavaScript", ".github/actions/loop: no local workflow",
    ".github/tests/fixtures/review_Bodies.json: use a lowercase, hyphen-separated fixture name",
    ".github/old.sh:", ".github/scripts/old.py:", ".github/actions/example/old.sh:", ".github/tests/fixtures/example.test.js:",
  ]) {
    assert.ok(report.includes(problem), problem + "\n" + report);
  }
});

test("workflow-only repositories require one matching test directly in .github/tests", t => {
  const { root, write } = fixture(t);
  write(workflow, "permissions: {}\njobs: {}");
  const missing = workflow + ": missing .github/tests/example.test.js";
  assert.deepEqual(audit(root), [missing]);
  write(".github/tests/example.test.js", "");
  write(".github/tests/fixtures/example.json", "{}");
  assert.deepEqual(audit(root), []);

  write(".github/tests/workflows/example.test.js", "");
  assert.deepEqual(audit(root), [
    ".github/tests/workflows/example.test.js: put automation suites directly in .github/tests",
  ]);
});

test("a suite has a matching test for each script, action and workflow in the right directory", t => {
  const { root, write } = fixture(t);
  write(".github/workflows/gate-test.yml", "permissions: {}\njobs: {build: {steps: [{uses: ./.github/actions/example}]}}");
  write(".github/actions/example/action.yml", 'runs: {using: composite, steps: [{shell: bash, run: \'node "$GITHUB_ACTION_PATH/example.js"\'}]}');
  write(".github/actions/example/example.js", "");
  write(".github/scripts/run-example.js", "");
  write(".github/tests/scripts/run-example.test.js", "");
  write(".github/tests/actions/example.test.js", "");
  write(".github/tests/workflows/gate-test.test.js", "");
  write(".github/tests/fixtures/example.json", "{}");
  assert.deepEqual(audit(root), []);

  fs.unlinkSync(path.join(root, ".github/tests/scripts/run-example.test.js"));
  write(".github/tests/workflows/run-example.test.js", "");
  write(".github/tests/scripts/nested/run-example.test.js", "");
  write(".github/tests/gate-test.test.js", "");
  const errors = audit(root);
  assert.equal(errors.length, 4);
  assert.ok(errors.includes(".github/scripts/run-example.js: missing .github/tests/scripts/run-example.test.js"));
  assert.ok(errors.some(message => message.startsWith(".github/tests/workflows/run-example.test.js: name the test")));
  assert.equal(errors.filter(message => message.includes("put automation suites directly")).length, 2);
});

test("composite steps invoke the adjacent JavaScript entry point named for their directory", (t) => {
  const { root, write } = fixture(t);
  write(workflow, "permissions: {}\njobs: {build: {steps: [{uses: ./.github/actions/example}]}}");
  const directory = ".github/actions/example";
  const manifest = directory + "/action.yml";
  const run = (file) => ({ shell: "bash", run: 'node "$GITHUB_ACTION_PATH/' + file + '"' });
  const githubScript = (script) => ({ uses: "actions/github-script@" + revision, with: { script } });
  function action(step) {
    const source = YAML.stringify({ description: "example.js", runs: { using: "composite", steps: [step] } });
    write(manifest, source.replace("actions/github-script@" + revision, "actions/github-script@" + revision + " # v9"));
  }

  write(directory + "/helper.js", "module.exports = {};\n");
  write(".github/tests/actions/helper.test.js", "");
  write(".github/tests/actions/example.test.js", "");
  write(".github/tests/workflows/example.test.js", "");
  action(run("helper.js"));
  assert.ok(audit(root).includes(manifest + ": missing primary action implementation example.js"));
  write(directory + "/example.js", "require('./helper.js');\n");
  for (const step of [
    run("helper.js"),
    { shell: "bash", run: '# node "$GITHUB_ACTION_PATH/example.js"\nnode "$GITHUB_ACTION_PATH/helper.js"' },
    githubScript("require(process.env.ACTION_DIRECTORY + '/example.js')"),
    githubScript("// require(process.env.GITHUB_WORKSPACE + '/.github/actions/example/example.js')"),
    githubScript("require(process.env.GITHUB_WORKSPACE + '/.github/actions/other/example.js')"),
  ]) {
    action(step);
    assert.ok(audit(root).includes(manifest + ": a composite step must invoke example.js"));
  }
  for (const step of [
    run("example.js"),
    { ...githubScript("require(process.env.ACTION_DIRECTORY + '/example.js')"), env: { ACTION_DIRECTORY: "${{ github.action_path }}" } },
    githubScript("require(process.env.GITHUB_WORKSPACE + '/.github/actions/example/example.js')"),
    githubScript("require(\n  `${process.env.GITHUB_WORKSPACE}/.github/actions/example/example.js`,\n)"),
  ]) {
    action(step);
    assert.deepEqual(audit(root), []);
  }
});

test("CodeQL entry points use one immutable revision across YAML files", (t) => {
  const { root, write } = fixture(t);
  for (const entry of ["init", "analyze"]) write(".github/workflows/" + entry + ".yml", "- uses: GitHub/CodeQL-Action/" + entry + "@" + revision);
  assert.equal(checkCodeqlPins(root), 2);
  const extra = ".github/actions/example/action.yml";
  for (const step of [
    "- {uses: github/codeql-action/upload-sarif@REF}",
    '- "uses": github/codeql-action/upload-sarif@REF',
    "- uses: >-\n    github/codeql-action/upload-sarif@REF",
    "- value: &ref github/codeql-action/upload-sarif@REF\n- uses: *ref",
  ]) {
    write(extra, step.replace("REF", revision));
    assert.equal(checkCodeqlPins(root), 3);
    for (const [pin, error] of [["v4", /immutable SHA/], ["abc1234", /immutable SHA/], ["b".repeat(40), /revisions differ/]]) {
      write(extra, step.replace("REF", pin));
      assert.throws(() => checkCodeqlPins(root), error);
    }
  }
  write(extra, "");
  write(".github/workflows/analyze.yml", "");
  assert.throws(() => checkCodeqlPins(root), /Missing CodeQL analyze/);
});

test("external scripts come from an earlier checkout of shared main or a pinned third party in the same job", t => {
  const { root, write } = fixture(t);
  write(".github/tests/example.test.js", "");
  const checkout = { uses: "actions/checkout@" + revision,
    with: { repository: "owner/policy", ref: revision, path: "policy" } };
  const use = { run: "node policy/.github/scripts/external.js" };
  function inspect(jobs) {
    const yaml = YAML.stringify({ permissions: {}, jobs });
    write(workflow, yaml.replace(checkout.uses, checkout.uses + " # v7"));
    return audit(root);
  }
  assert.deepEqual(inspect({ lint: { steps: [checkout, use] } }), []);
  const error = workflow + ": missing workflow script .github/scripts/external.js";
  for (const repository of ["VanillaIceCube/infrastructure", "VanillaIceCube/agent-hub"]) {
    const shared = { ...checkout, with: { ...checkout.with, repository, ref: "main" } };
    assert.deepEqual(inspect({ lint: { steps: [shared, use] } }), []);
    assert.ok(inspect({ lint: { steps: [use, shared] } }).includes(error));
    assert.ok(inspect({ lint: { steps: [{ ...shared, with: { ...shared.with, ref: revision } }, use] } }).includes(error));
  }
  assert.ok(inspect({ lint: { steps: [use, checkout] } }).includes(error));
  assert.ok(inspect({ lint: { steps: [checkout] }, test: { steps: [use] } }).includes(error));
  assert.ok(inspect({ lint: { steps: [{ ...checkout, with: { ...checkout.with, ref: "main" } }, use] } }).includes(error));
  assert.ok(inspect({ lint: { steps: [checkout, { run: "node .github/scripts/external.js" }] } }).includes(error));
});

test("only the matching strict Codex source, generated workflow and test can use the compiler layout", t => {
  const { root, write } = fixture(t);
  const lock = ".github/workflows/agent-review.lock.yml";
  const source = "agents/shared/review/agent-review.md";
  const tools = "agents/shared/review/review-tools.md";
  const testFile = ".github/tests/workflows/agent-review.lock.test.js";
  const metadata = { schema_version: "v4", strict: true, agent_id: "codex", compiler_version: "v1.4.8",
    agent_model: "fixture", engine_versions: { codex: "1.0.0" } };
  const manifest = { actions: [{ repo: "github/gh-aw-actions/setup", version: "v1.4.8", sha: revision }],
    threat_detection: { mode: "enabled" } };
  const generated = [
    "# gh-aw-metadata: " + JSON.stringify(metadata), "# gh-aw-manifest: " + JSON.stringify(manifest),
    "name: Review", "on: {workflow_call: {}}", "permissions: {}",
    "jobs:", "  agent: {runs-on: ubuntu-latest}", "  detection: {runs-on: ubuntu-latest}",
  ].join("\n");
  const markdown = "---\nname: Review\ninlined-imports: true\nimports: [./review-tools.md]\non: {workflow_call: {}}\nengine: {id: codex, version: 1.0.0, model: fixture}\n---\nReview";
  write(".github/scripts/fixture.js", "");
  write(".github/tests/scripts/fixture.test.js", "");
  write(lock, generated);
  assert.match(audit(root).join("\n"), /agent-review.lock.yml: put kebab/);
  write(source, markdown);
  assert.match(audit(root).join("\n"), /agent-review.lock.yml: put kebab/);
  write(tools, "Shared tools");
  assert.match(audit(root).join("\n"), /missing .+agent-review.lock.test.js/);
  write(testFile, "");
  assert.deepEqual(audit(root), []);
  write(tools, "x".repeat(1024 * 1024 + 1));
  assert.match(audit(root).join("\n"), /agent-review.lock.yml: put kebab/);
  if (fs.constants.O_NOFOLLOW !== undefined) {
    const target = path.join(root, tools);
    fs.unlinkSync(target);
    fs.symlinkSync(path.basename(source), target);
    assert.match(audit(root).join("\n"), /agent-review.lock.yml: put kebab/);
    fs.unlinkSync(target);
  }
  write(tools, "Shared tools");
  const read = fs.readFileSync;
  const guard = t.mock.method(fs, "readFileSync", (file, ...args) => {
    assert.notEqual(file, path.join(root, tools), "read the validated handle without reopening the path");
    return read(file, ...args);
  });
  assert.deepEqual(audit(root), []);
  guard.mock.restore();
  for (const invalid of [generated + "\n# {{#runtime-import ./review-tools.md}}", generated.replace('"strict":true', '"strict":false'), generated.replace("v4", "v1"),
    generated.replace("gh-aw-manifest", "other"), generated.replace("1.0.0", "2.0.0")]) {
    write(lock, invalid);
    assert.match(audit(root).join("\n"), /agent-review.lock.yml: put kebab/);
  }
  write(lock, generated);
  write(lock.replace("review", "triage"), generated);
  write(testFile.replace("review", "triage"), "");
  assert.match(audit(root).join("\n"), /agent-triage.lock.yml: put kebab/);
  write(source.replaceAll("review", "triage"), markdown.replace("review-tools", "triage-tools"));
  write(tools.replaceAll("review", "triage"), "Triage tools");
  assert.deepEqual(audit(root), []);
  write(lock, generated + "\n  unsafe: {uses: third/party@main}");
  assert.match(audit(root).join("\n"), /immutable SHA/);
  write(lock, generated);
  write(".github/workflows/agent-review.md", markdown);
  assert.match(audit(root).join("\n"), /agent-review.md: put kebab/);
  write(".github/workflows/unrelated.lock.yml", generated);
  assert.match(audit(root).join("\n"), /unrelated.lock.yml: put kebab/);
  const proposed = generated + "\n  activation: {permissions: {id-token: write}}";
  assert.match(changedGrants(null, proposed, lock).join("\n"), /id-token: write outside/);
});

test("compiler compatibility leaves other workflows, fields, values and diagnostics visible", () => {
  const filepath = ".github/workflows/agent-review.lock.yml";
  for (const [message, snippet] of [
    ['unexpected key "queue" for "concurrency" section', "queue: max"],
    ['unexpected key "cache-mode" for "job" section', "cache-mode: read"],
    ['property "workflow_ref" is not defined in object type {check_run_id: number}', 'JOB_WORKFLOW_REF: ${{ job.workflow_ref }}'],
    ['property "workflow_file_path" is not defined in object type {check_run_id: number}', 'JOB_WORKFLOW_FILE_PATH: ${{ job.workflow_file_path }}'],
  ]) {
    assert.equal(compilerDiagnostic({ filepath, message, snippet }), false);
    assert.equal(compilerDiagnostic({ filepath, message, snippet }, ["review"]), true);
    assert.equal(compilerDiagnostic({ filepath, message, snippet }, ["triage"]), false);
    assert.equal(compilerDiagnostic({ filepath: workflow, message, snippet }, ["review"]), false);
    assert.equal(compilerDiagnostic({ filepath, message, snippet: snippet + "-typo" }, ["review"]), false);
    assert.equal(compilerDiagnostic({ filepath, message: "unrelated error", snippet }, ["review"]), false);
  }
});
test("OIDC follows the named agent call on every edit, including existing grants", () => {
  const file = ".github/workflows/triage-codeql.yml";
  const source = fs.readFileSync(path.join(__dirname, "../../workflows/triage-codeql.yml"), "utf8");
  const compare = (text, name = file, repo = "VanillaIceCube/infrastructure") =>
    changedGrants(source, text, name, repo);
  assert.deepEqual(compare("# updated schedule\n" + source), []);
  for (const errors of [
    compare(source, workflow), compare(source, file, "VanillaIceCube/notoli"), compare(source, file, "other/infrastructure"),
    compare(source.replace("@main", "@other")), compare(source.replace("triage-security", "review-build")),
    compare(source.replace("aggregate:", "scanner:")),
    compare(source + "\n  extra: {permissions: {id-token: write}}"),
    compare(source.replace("aggregate:", "aggregate:\n    steps: []")),
  ]) assert.match(errors.join("\n"), /requests id-token: write/);
  assert.match(compare(source.replace("issues: read", "issues: write")).join("\n"), /requests issues: write/);
  assert.match(compare(source.replace("permissions: {}", "permissions: {id-token: write}")).join("\n"),
    /workflow requests id-token: write/);
});

test("only Agent Hub can call the local review lock with OIDC", () => {
  const file = ".github/workflows/review-code.yml";
  const source = "permissions: {}\njobs: {draft: {uses: ./.github/workflows/agent-review.lock.yml, permissions: {id-token: write}}}";
  assert.deepEqual(changedGrants(null, source, file, "VanillaIceCube/agent-hub"), []);
  assert.match(changedGrants(source, source, file, "VanillaIceCube/notoli")[0], /id-token/);
  assert.match(changedGrants(source, source.replace("agent-review", "agent-triage"), file, "VanillaIceCube/agent-hub")[0], /id-token/);
});

test("OIDC on generated jobs is confined to the Agent Hub activation and conclusion", () => {
  const file = ".github/workflows/agent-review.lock.yml";
  const repository = "VanillaIceCube/agent-hub";
  const job = { permissions: { "id-token": "write" }, steps: [{ uses: "github/gh-aw-actions/setup@" + revision }] };
  const source = YAML.stringify({
    name: "Codex review", on: { workflow_call: {} }, permissions: {},
    jobs: { agent: {}, detection: {}, activation: { ...job, needs: "pre_activation" },
      conclusion: { ...job, needs: ["activation", "agent", "detection"] } },
  });
  assert.deepEqual(changedGrants(null, source, file, repository), []);
  for (const text of [
    source.replace("workflow_call", "push"), source.replace("activation:", "scan:"),
    source.replace("github/gh-aw-actions/setup", "other/action"), source.replace("pre_activation", "other"),
  ]) assert.match(changedGrants(source, text, file, repository)[0], /id-token/);
  assert.match(changedGrants(source, source, file, "VanillaIceCube/notoli")[0], /id-token/);
});
