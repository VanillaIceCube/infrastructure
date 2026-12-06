"use strict";

const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");

const projectId = "PVT_kwHOAYDAa84BuX5I";
const addItem = `mutation($project: ID!, $issue: ID!) {
  addProjectV2ItemById(input: {projectId: $project, contentId: $issue}) {
    item { id }
  }
}`;
const issueLane = `query($issue: ID!) {
  node(id: $issue) { ... on Issue {
    status { name }
    projectItems(first: 100) {
      nodes {
        id
        project { id field(name: "Status") {
          ... on ProjectV2SingleSelectField { id options { id name } }
        } }
        fieldValueByName(name: "Status") {
          ... on ProjectV2ItemFieldSingleSelectValue { name }
        }
      }
    }
  } }
}`;
const setLane = `mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) {
  updateProjectV2ItemFieldValue(input: {
    projectId: $project, itemId: $item, fieldId: $field,
    value: {singleSelectOptionId: $option}
  }) { projectV2Item { id } }
}`;

function graphql(query, variables) {
  const args = ["api", "graphql", "-f", `query=${query}`];
  for (const [name, value] of Object.entries(variables)) args.push("-f", `${name}=${value}`);
  return JSON.parse(execFileSync("gh", args, { encoding: "utf8" })).data;
}

function addIssueToProject(issue, event, request = graphql) {
  const sharedParent = event.action === "opened"
    && event.issue?.node_id === issue
    && event.issue.user?.login === "clerk-kent-bookkeeper[bot]"
    && /\n<!-- feedback-shared-parent-v1:[\da-f-]{36} -->\s*$/u.test(event.issue.body ?? "");
  const readLane = () => {
    const result = request(issueLane, { issue }).node;
    const item = result.projectItems.nodes.find((entry) => entry.project.id === projectId);
    return { status: result.status?.name, item, lane: item?.fieldValueByName?.name };
  };
  const previous = sharedParent ? readLane() : null;
  const id = previous?.item?.id
    ?? request(addItem, { project: projectId, issue }).addProjectV2ItemById.item.id;
  if (!sharedParent) return id;

  const current = readLane();
  if (current.item?.id !== id) throw new Error("Could not verify JudeVerse membership.");
  if (!current.status) throw new Error("Could not verify the new issue's native status.");
  if (current.status !== "Backlog") {
    if (previous?.item && current.status === current.lane) return id;
    throw new Error("Could not verify the new parent in native Backlog.");
  }
  if (current.lane === "Backlog") return id;
  if (previous?.lane || (previous?.item && current.lane)) {
    throw new Error("The existing project status differs from the native Backlog status.");
  }
  const field = current.item.project.field;
  const backlog = field?.options.find((option) => option.name === "Backlog");
  if (!backlog) throw new Error("JudeVerse is missing the Backlog status option.");
  request(setLane, { project: projectId, item: id, field: field.id, option: backlog.id });
  const saved = readLane();
  if (saved.item?.id !== id || saved.lane !== "Backlog" || saved.status !== "Backlog") {
    throw new Error("Could not verify Backlog on both the issue and the JudeVerse project.");
  }
  return id;
}

if (require.main === module) {
  const { GH_TOKEN, ISSUE_ID, GITHUB_EVENT_PATH } = process.env;
  if (!GH_TOKEN) throw new Error("Set the JUDEVERSE_PROJECT_TOKEN Actions secret.");
  if (!ISSUE_ID) throw new Error("The issue event must include its node ID.");
  const event = GITHUB_EVENT_PATH ? JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8")) : {};
  console.log(addIssueToProject(ISSUE_ID, event));
}

module.exports = { addIssueToProject };
