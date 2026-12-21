"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { requireCI } = require("../../scripts/require-ci");

const application = ["lints", "tests", "dependency-vulnerability", "dependency-malware"];
for (const [repo, extra] of [
  ["agent-hub", ["lint", "dependencies", "dependency-malware"]],
  ["infrastructure", ["lints", "tests", "dependency-vulnerability"]],
  ["fullstack-template", application],
  ["notoli", application],
  ["macromapper", application],
  ["mera-mera-no-mi-chest", application],
]) {
  test(repo + " enforces every gate even when a caller drops a dependency", () => {
    const reviews = ["code-review", "build-review", "security-review"];
    const results = Object.fromEntries([...extra, "codeql", "secrets", ...reviews].map(name => [name, { result: "success" }]));
    const repository = "VanillaIceCube/" + repo;
    const base = { repo: { id: 1, full_name: repository } };
    const fork = { repo: { id: 2, full_name: "contributor/" + repo } };
    const run = (head = base) => requireCI(repository, results, { base, head });
    run();
    results.extra = { result: "cancelled" };
    assert.throws(() => run(), /extra: cancelled/);
    delete results.extra;
    for (const gate of extra) {
      delete results[gate];
      assert.throws(() => run(), new RegExp(gate + ": missing"));
      results[gate] = { result: "failure" };
      assert.throws(() => run(), new RegExp(gate + ": failure"));
      results[gate] = { result: "success" };
    }
    assert.throws(() => run(fork), /code-review/);
    for (const name of reviews) results[name].result = "skipped";
    run(fork);
    assert.throws(() => run(), /security-review/);
    results.secrets.result = "cancelled";
    delete results.codeql;
    assert.throws(() => run(fork), /codeql: missing/);
    assert.throws(() => run(fork), /secrets: cancelled/);
    assert.throws(() => requireCI("other/" + repo, results, { base, head: fork }), /owner/);
  });
}

test("unknown repositories cannot inherit a gate profile", () => {
  assert.throws(() => requireCI("VanillaIceCube/example", {}), /Unknown JudeVerse repository/);
});

test("missing or conflicting PR identity cannot excuse skipped reviewers", () => {
  const repository = "VanillaIceCube/notoli";
  const base = { repo: { id: 1, full_name: repository } };
  const run = head => requireCI(repository, {}, { base, head });
  assert.throws(() => run({ repo: null }), /Missing or foreign/);
  assert.throws(() => run({ repo: { id: 2, full_name: "unknown" } }), /Missing or foreign/);
  assert.throws(() => run(base), /PR job results are missing/);
  assert.throws(() => run({ repo: { id: 2, full_name: repository } }), /Inconsistent/);
  assert.throws(() => run({ repo: { id: 1, full_name: "other/notoli" } }), /Inconsistent/);
});
