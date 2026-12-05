"use strict";

const { execFileSync } = require("node:child_process");

const { GH_TOKEN, ISSUE_ID } = process.env;
if (!GH_TOKEN) throw new Error("Set the JUDEVERSE_PROJECT_TOKEN Actions secret.");
if (!ISSUE_ID) throw new Error("The issue event must include its node ID.");

// JudeVerse project 14, owned by VanillaIceCube.
const projectId = "PVT_kwHOAYDAa84BuX5I";
const mutation = `mutation($project: ID!, $issue: ID!) {
  addProjectV2ItemById(input: {projectId: $project, contentId: $issue}) {
    item { id }
  }
}`;
execFileSync("gh", [
  "api", "graphql", "-f", `query=${mutation}`, "-f", `project=${projectId}`,
  "-f", `issue=${ISSUE_ID}`, "--jq", ".data.addProjectV2ItemById.item.id",
], { stdio: "inherit" });
