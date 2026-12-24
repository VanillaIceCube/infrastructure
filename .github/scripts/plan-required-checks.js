"use strict";

const fs = require("node:fs");
const checks = require("../config/required-checks.json");
const githubActions = 15368;
const repositoryProfiles = {
  infrastructure: "infrastructure",
  "agent-hub": "agent-hub",
  "fullstack-template": "application",
  notoli: "application",
  macromapper: "application",
  "mera-mera-no-mi-chest": "application",
};

function requiredContexts(repository) {
  if (!Object.hasOwn(repositoryProfiles, repository)) {
    throw new Error("Unknown JudeVerse repository: " + repository);
  }
  return [...checks.common, ...checks.reviews, ...checks[repositoryProfiles[repository]]];
}

function planRequiredChecks(repository, ruleset) {
  const rule = ruleset.rules?.find(item => item.type === "required_status_checks");
  if (ruleset.enforcement !== "active" || !rule) throw new Error("Expected the active main ruleset with required status checks");
  const contexts = requiredContexts(repository);
  const existing = rule.parameters.required_status_checks;
  const retire = [];
  for (const check of existing) {
    if (check.integration_id != null && check.integration_id !== githubActions) {
      throw new Error("Review the existing requirement before applying the plan: " + check.context);
    }
    if (contexts.includes(check.context)) continue;
    if (repositoryProfiles[repository] === "application" && ["Auto Merge", "Tests / Development image builds"].includes(check.context)) retire.push(check.context);
    else if (repository === "agent-hub" && check.context === "Workflow lint") retire.push(check.context);
    else throw new Error("Review the existing requirement before applying the plan: " + check.context);
  }
  return {
    add: contexts.filter(name => !existing.some(check => check.context === name)),
    retire,
    bindToGitHubActions: existing.filter(check => contexts.includes(check.context) && check.integration_id == null)
      .map(check => check.context),
    requiredStatusChecks: contexts.map(context => ({ context, integration_id: githubActions })),
  };
}

if (require.main === module) {
  const plan = planRequiredChecks(process.argv[2], JSON.parse(fs.readFileSync(0, "utf8")));
  console.log(JSON.stringify(plan, null, 2));
}

module.exports = { planRequiredChecks, requiredContexts };
