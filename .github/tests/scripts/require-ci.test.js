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
    const run = (expected = "success") => requireCI("VanillaIceCube/" + repo, results, expected);
    run();
    for (const gate of extra) {
      delete results[gate];
      assert.throws(() => run(), new RegExp(gate + ": missing"));
      results[gate] = { result: "failure" };
      assert.throws(() => run(), new RegExp(gate + ": failure"));
      results[gate] = { result: "success" };
    }
    assert.throws(() => run("skipped"), /code-review/);
    for (const name of reviews) results[name].result = "skipped";
    run("skipped");
    assert.throws(() => run(), /security-review/);
    results.secrets.result = "cancelled";
    delete results.codeql;
    assert.throws(() => run("skipped"), /codeql: missing/);
    assert.throws(() => run("skipped"), /secrets: cancelled/);
    assert.throws(() => requireCI("other/" + repo, results, "success"), /owner/);
  });
}

test("unknown repositories cannot inherit a gate profile", () => {
  assert.throws(() => requireCI("VanillaIceCube/example", {}, "success"), /Unknown JudeVerse repository/);
});
