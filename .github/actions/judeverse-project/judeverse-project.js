"use strict";

// Agent Hub's current intake imports this path until all callers move to triage-issues.
module.exports = require("../../scripts/judeverse-project");

if (require.main === module) {
  const { ISSUE_ID } = process.env;
  if (!ISSUE_ID) throw new Error("The issue event must include its node ID.");
  console.log(module.exports.addIssueToProject(ISSUE_ID));
}
