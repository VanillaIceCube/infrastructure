"use strict";

const { execFileSync } = require("node:child_process");
const path = require("node:path");

// Run in the unprivileged source checkout. Policy and dependencies live separately.
function checkAgentHub(stage, run = execFileSync) {
  const options = { stdio: "inherit" };
  if (stage === "lint") {
    const validate = path.join(__dirname, "validate-workflows.js");
    for (const mode of ["--lint", "--audit"]) run(process.execPath, [validate, mode], options);
  } else if (stage === "test") {
    run("npm", ["ci", "--prefix", ".github", "--ignore-scripts", "--no-audit", "--no-fund"], options);
    run("npm", ["test", "--prefix", ".github"], options);
  } else throw new Error("Unknown Agent Hub gate");
}

if (require.main === module) checkAgentHub(process.argv[2]);
module.exports = { checkAgentHub };
