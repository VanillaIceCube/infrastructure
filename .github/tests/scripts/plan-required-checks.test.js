"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const YAML = require("yaml");
const { planRequiredChecks, requiredContexts } = require("../../scripts/plan-required-checks");
const { reviews } = require("../../config/required-checks.json");

test("required check profiles keep application parity and restrict legacy check retirement by repository", () => {
  const expected = requiredContexts("fullstack-template");
  for (const repo of ["notoli", "macromapper", "mera-mera-no-mi-chest"]) assert.deepEqual(requiredContexts(repo), expected);
  for (const repository of ["infrastructure", "agent-hub", "fullstack-template", "notoli", "macromapper", "mera-mera-no-mi-chest"]) {
    const contexts = requiredContexts(repository);
    assert.equal(new Set(contexts).size, contexts.length);
    for (const name of ["Required CI", "Dependabot Policy", "Secret scan / Gitleaks", "Malware / Malware", "CodeQL / CodeQL Results", ...reviews]) {
      assert.ok(contexts.includes(name), repository + ": " + name);
    }
    assert.ok(!contexts.includes("Auto Merge"));
    assert.ok(!contexts.includes("CodeQL"));
  }
  const ruleset = {
    enforcement: "active",
    bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "pull_request" }],
    rules: [
      { type: "pull_request" },
      { type: "required_status_checks", parameters: { required_status_checks: [
        { context: "Auto Merge", integration_id: 15368 }, { context: "Dependabot Policy" },
      ] } },
    ],
  };
  const original = structuredClone(ruleset);
  const plan = planRequiredChecks("notoli", ruleset);
  assert.deepEqual(ruleset, original);
  assert.deepEqual(plan.add, expected.filter(name => name !== "Dependabot Policy"));
  assert.deepEqual(plan.retire, ["Auto Merge"]);
  assert.deepEqual(plan.bindToGitHubActions, ["Dependabot Policy"]);
  assert.deepEqual(plan.requiredStatusChecks, expected.map(context => ({ context, integration_id: 15368 })));
  assert.throws(() => planRequiredChecks("agent-hub", ruleset), /Review the existing requirement.*Auto Merge/);
  ruleset.rules[1].parameters.required_status_checks.push({ context: "External check", integration_id: 1 });
  assert.throws(() => planRequiredChecks("notoli", ruleset), /Review the existing requirement/);
});

test("only Agent Hub replaces Workflow lint with independent lint and test checks", () => {
  const ruleset = {
    enforcement: "active",
    rules: [{ type: "required_status_checks", parameters: { required_status_checks: [
      { context: "Workflow lint", integration_id: 15368 },
    ] } }],
  };
  const plan = planRequiredChecks("agent-hub", ruleset);
  assert.deepEqual(plan.retire, ["Workflow lint"]);
  for (const [file, caller] of [["gate-lint", "Lints"], ["gate-test", "Tests"]]) {
    const workflow = YAML.parse(fs.readFileSync(path.join(__dirname, "../../workflows", file + ".yml"), "utf8"));
    assert.ok(plan.add.includes(caller + " / " + workflow.jobs["agent-hub"].name));
  }
  assert.throws(() => planRequiredChecks("infrastructure", ruleset), /Review the existing requirement/);
});

test("only applications replace the old development image job with scoped Build checks", () => {
  const context = "Tests / Development image builds";
  const ruleset = { enforcement: "active", rules: [{ type: "required_status_checks",
    parameters: { required_status_checks: [{ context, integration_id: 15368 }] } }] };
  const plan = planRequiredChecks("notoli", ruleset);
  assert.deepEqual(plan.retire, [context]);
  assert.deepEqual(plan.add.filter(name => name.startsWith("Build / ")).sort(), [
    "Build / Build Results", "Build / Detect Changes", "Build / Development image builds", "Build / Frontend production build",
  ]);
  assert.ok(plan.add.includes("AI Bookkeeping Review / Clerk Kent bookkeeping review"));
  for (const repo of ["agent-hub", "infrastructure"]) {
    assert.throws(() => planRequiredChecks(repo, ruleset), /Review the existing requirement/);
  }
});
