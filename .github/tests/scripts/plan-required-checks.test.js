"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { planRequiredChecks, requiredContexts } = require("../../scripts/plan-required-checks");
const { reviews } = require("../../config/required-checks.json");

test("required check profiles keep application parity and reject unknown requirements", () => {
  const expected = requiredContexts("fullstack-template");
  for (const repo of ["notoli", "macromapper", "mera-mera-no-mi-chest"]) assert.deepEqual(requiredContexts(repo), expected);
  for (const repository of ["infrastructure", "agent-hub", "fullstack-template", "notoli", "macromapper", "mera-mera-no-mi-chest"]) {
    const contexts = requiredContexts(repository);
    assert.equal(new Set(contexts).size, contexts.length);
    for (const name of ["Required CI", "Dependabot Policy", "Secret scan / Gitleaks", "CodeQL / CodeQL Results", ...reviews]) {
      assert.ok(contexts.includes(name), repository + ": " + name);
    }
    assert.ok(!contexts.includes("CodeQL"));
  }
  const ruleset = {
    enforcement: "active",
    bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "pull_request" }],
    rules: [
      { type: "pull_request" },
      { type: "required_status_checks", parameters: { required_status_checks: [
        { context: "Dependabot Policy" },
      ] } },
    ],
  };
  const original = structuredClone(ruleset);
  const plan = planRequiredChecks("notoli", ruleset);
  assert.deepEqual(ruleset, original);
  assert.deepEqual(plan.add, expected.filter(name => name !== "Dependabot Policy"));
  assert.deepEqual(plan.bindToGitHubActions, ["Dependabot Policy"]);
  assert.deepEqual(plan.requiredStatusChecks, expected.map(context => ({ context, integration_id: 15368 })));
  ruleset.rules[1].parameters.required_status_checks.push({ context: "Unknown job", integration_id: 15368 });
  assert.throws(() => planRequiredChecks("notoli", ruleset), /Review the existing requirement.*Unknown job/);
  ruleset.rules[1].parameters.required_status_checks.pop();
  ruleset.rules[1].parameters.required_status_checks.push({ context: "Required CI", integration_id: 1 });
  assert.throws(() => planRequiredChecks("notoli", ruleset), /Review the existing requirement/);
});
