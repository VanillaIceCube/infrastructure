"use strict";

const { repositoryProfile } = require("./plan-required-checks");

const reviewers = ["code-review", "build-review", "security-review"];
const gates = {
  application: ["lints", "tests", "codeql", "dependency-vulnerability", "dependency-malware", "secrets"],
  "agent-hub": ["lint", "codeql", "secrets", "dependencies", "dependency-malware"],
  infrastructure: ["lints", "tests", "codeql", "dependency-vulnerability", "secrets"],
};

function requireCI(repository, results, review) {
  if (!repository?.startsWith("VanillaIceCube/")) throw new Error("Unexpected repository owner");
  const required = gates[repositoryProfile(repository.slice("VanillaIceCube/".length))];
  if (!required || !["success", "skipped"].includes(review) || !results || typeof results !== "object" ||
      Array.isArray(results) || !Object.keys(results).length) throw new Error("PR job results are missing or invalid");
  const failures = [];
  for (const name of new Set([...required, ...reviewers, ...Object.keys(results)])) {
    const expected = reviewers.includes(name) ? review : "success";
    const actual = results[name]?.result;
    if (actual !== expected) failures.push(name + ": " + (actual || "missing") + " (expected " + expected + ")");
  }
  if (failures.length) throw new Error(failures.join("\n"));
}

if (require.main === module) {
  requireCI(process.env.GITHUB_REPOSITORY, JSON.parse(process.env.RESULTS), process.env.REVIEW_RESULT);
}
module.exports = { requireCI };
