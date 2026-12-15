"use strict";

const childProcess = require("node:child_process");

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
  // Do not pass other credentials from the calling job to gh.
  const { PATH, HOME, GH_TOKEN } = process.env;
  if (!GH_TOKEN) throw new Error("Set the JUDEVERSE_PROJECT_TOKEN Actions secret.");
  const output = childProcess.execFileSync("gh", args, { encoding: "utf8", env: { PATH, HOME, GH_TOKEN } });
  const result = JSON.parse(output);
  if (result.errors?.length) throw new Error("Could not verify the GitHub project response.");
  return result.data;
}

function addIssueToProject(issue, request = graphql) {
  return request(addItem, { project: projectId, issue }).addProjectV2ItemById.item.id;
}

function ensureIssueLane(issue, { verifyStatus = false, request = graphql } = {}) {
  const readLane = () => {
    const result = request(issueLane, { issue }).node;
    const item = result.projectItems.nodes.find((entry) => entry.project.id === projectId);
    return { status: result.status?.name, item, lane: item?.fieldValueByName?.name };
  };
  const previous = readLane();
  if (!verifyStatus && previous.lane) return { id: previous.item.id, lane: previous.lane };
  const id = previous.item?.id ?? addIssueToProject(issue, request);

  const current = readLane();
  if (current.item?.id !== id) throw new Error("Could not verify JudeVerse membership.");
  if (!verifyStatus && current.lane) return { id, lane: current.lane };
  if (verifyStatus && !current.status) throw new Error("Could not verify the new issue's native status.");
  if (current.status && current.status !== "Backlog") {
    if (previous.item && current.status === current.lane) return { id, lane: current.lane };
    throw new Error("Cannot default a project lane for an issue outside Backlog.");
  }
  if (current.lane === "Backlog") return { id, lane: current.lane };
  if (previous.lane || current.lane) {
    throw new Error("The existing project status differs from the native Backlog status.");
  }
  const field = current.item.project.field;
  const backlog = field?.options.find((option) => option.name === "Backlog");
  if (!backlog) throw new Error("JudeVerse is missing the Backlog status option.");
  request(setLane, { project: projectId, item: id, field: field.id, option: backlog.id });
  const saved = readLane();
  if (saved.item?.id !== id || saved.lane !== "Backlog" || (verifyStatus && saved.status !== "Backlog")) {
    throw new Error("Could not verify Backlog on both the issue and the JudeVerse project.");
  }
  return { id, lane: saved.lane };
}

if (require.main === module) {
  const { ISSUE_ID } = process.env;
  if (!ISSUE_ID) throw new Error("The issue event must include its node ID.");
  console.log(addIssueToProject(ISSUE_ID));
}

module.exports = { addIssueToProject, ensureIssueLane };
