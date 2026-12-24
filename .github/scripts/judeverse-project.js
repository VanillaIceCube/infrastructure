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
    state status { name }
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

function readLane(issue, request) {
  const { node } = request(issueLane, { issue });
  const item = node.projectItems.nodes.find(entry => entry.project.id === projectId);
  return { state: node.state, status: node.status?.name, item, lane: item?.fieldValueByName?.name };
}

function ensureIssueLane(issue, { verifyStatus = false, request = graphql } = {}) {
  const previous = readLane(issue, request);
  if (!verifyStatus && previous.lane) return { id: previous.item.id, lane: previous.lane };
  const id = previous.item?.id ?? addIssueToProject(issue, request);

  const current = readLane(issue, request);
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
  const saved = readLane(issue, request);
  if (saved.item?.id !== id || saved.lane !== "Backlog" || (verifyStatus && saved.status !== "Backlog")) {
    throw new Error("Could not verify Backlog on both the issue and the JudeVerse project.");
  }
  return { id, lane: saved.lane };
}

// Reviewers may repair a missing or stale board lane, never promote an issue
// past the native status chosen by its owner or GitHub.
async function syncReviewLane(issue, verifyWrite, request = graphql) {
  const before = readLane(issue, request);
  if (before.state !== "OPEN") throw new Error("Issue closed during review.");
  if (!["Backlog", "Todo", "In progress", "In review"].includes(before.status)) return false;
  if (before.lane === before.status) return false;
  if (!before.item) await verifyWrite();
  const id = before.item?.id ?? addIssueToProject(issue, request);
  const current = readLane(issue, request);
  if (current.state !== "OPEN" || id !== current.item?.id || current.status !== before.status ||
      (before.item && current.lane !== before.lane)) {
    throw new Error("Issue or project changed during review.");
  }
  if (current.lane !== current.status) {
    const field = current.item.project.field;
    const option = field?.options.find(entry => entry.name === current.status);
    if (!option) throw new Error("No matching JudeVerse lane.");
    await verifyWrite();
    request(setLane, { project: projectId, item: id, field: field.id, option: option.id });
  }
  const saved = readLane(issue, request);
  if (saved.state !== "OPEN" || saved.item?.id !== id || saved.status !== before.status || saved.lane !== before.status) {
    throw new Error("Could not verify the project lane after review.");
  }
  return true;
}

if (require.main === module) {
  const { ISSUE_ID } = process.env;
  if (!ISSUE_ID) throw new Error("The issue event must include its node ID.");
  console.log(addIssueToProject(ISSUE_ID));
}

module.exports = { addIssueToProject, ensureIssueLane, syncReviewLane };
