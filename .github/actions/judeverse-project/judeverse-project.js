"use strict";

const { execFileSync } = require("node:child_process");

const { GH_TOKEN, ISSUE_URL } = process.env;
if (!GH_TOKEN) throw new Error("Set the JUDEVERSE_PROJECT_TOKEN Actions secret.");
if (!ISSUE_URL) throw new Error("The issue event must include an issue URL.");

execFileSync("gh", [
  "project", "item-add", "14", "--owner", "VanillaIceCube",
  "--url", ISSUE_URL, "--format", "json", "--jq", ".id",
], { stdio: "inherit" });
