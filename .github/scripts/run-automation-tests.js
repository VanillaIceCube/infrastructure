"use strict";

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { testLayout } = require("./validate-workflows");

function testFiles(root) {
  const patterns = Object.values(testLayout(root)).map(dir => dir + "/*.test.js");
  const files = fs.globSync(patterns, { cwd: root });
  if (!files.length) throw new Error("No automation tests found in " + root);
  const suites = files.sort().map(file => path.join(root, file));
  if (fs.existsSync(path.join(root, "deploy/production/app.json"))) {
    // The shared CI contract and Dockerfile checks run against each application checkout.
    suites.push(path.join(__dirname, "../tests/workflows/ci-orchestrator.test.js"));
  }
  return suites;
}

if (require.main === module) {
  const result = spawnSync(process.execPath, ["--test", ...testFiles(process.cwd())], {
    stdio: "inherit",
    env: { ...process.env, NODE_PATH: path.resolve(__dirname, "../node_modules") },
  });
  if (result.error) throw result.error;
  if (result.signal) console.error(`Automation tests stopped by ${result.signal}`);
  process.exitCode = result.status ?? 1;
}

module.exports = { testFiles };
