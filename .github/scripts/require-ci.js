"use strict";

const fs = require("node:fs");
const { repositoryProfile } = require("./plan-required-checks");

const reviewers = ["code-review", "build-review", "security-review"];
const gates = {
  application: ["lints", "tests", "codeql", "dependency-vulnerability", "dependency-malware", "secrets"],
  "agent-hub": ["lint", "codeql", "secrets", "dependencies", "dependency-malware"],
  infrastructure: ["lints", "tests", "codeql", "dependency-vulnerability", "secrets"],
};

function expectedReview(repository, pull) {
  const base = pull?.base?.repo;
  const head = pull?.head?.repo;
  if (base?.full_name !== repository || !/^[\w.-]+\/[\w.-]+$/.test(head?.full_name) ||
      ![base.id, head.id].every(id => Number.isSafeInteger(id) && id > 0)) {
    throw new Error("Missing or foreign pull request repository");
  }
  const sameName = head.full_name.toLowerCase() === repository.toLowerCase();
  if (sameName !== (head.id === base.id)) throw new Error("Inconsistent pull request repository identity");
  return sameName ? "success" : "skipped";
}

function requireCI(repository, results, pull) {
  if (!repository?.startsWith("VanillaIceCube/")) throw new Error("Unexpected repository owner");
  const required = gates[repositoryProfile(repository.slice("VanillaIceCube/".length))];
  const review = expectedReview(repository, pull);
  if (!results || typeof results !== "object" ||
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
  const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  requireCI(process.env.GITHUB_REPOSITORY, JSON.parse(process.env.RESULTS), event.pull_request);
}
module.exports = { requireCI };
