"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { addIssueToProject } = require("../../actions/judeverse-project/judeverse-project");

const project = {
  id: "PVT_kwHOAYDAa84BuX5I",
  field: { id: "status-field", options: [{ name: "Backlog", id: "backlog" }] },
};
const issue = "I_shared_feedback";
const opened = {
  action: "opened",
  issue: {
    node_id: issue,
    user: { login: "clerk-kent-bookkeeper[bot]" },
    body: "Outcome\n\n<!-- feedback-shared-parent-v1:00000000-0000-0000-0000-00000000001c -->",
  },
};

function projectFixture({ exists = false, lane, status = "Backlog" } = {}) {
  const calls = [];
  const request = (query, variables) => {
    if (query.includes("addProjectV2ItemById")) {
      calls.push("add");
      assert.deepEqual(variables, { project: project.id, issue });
      exists = true;
      return { addProjectV2ItemById: { item: { id: "item" } } };
    }
    if (query.includes("updateProjectV2ItemFieldValue")) {
      calls.push("set");
      assert.deepEqual(variables, {
        project: project.id, item: "item", field: "status-field", option: "backlog",
      });
      lane = "Backlog";
      return { updateProjectV2ItemFieldValue: { projectV2Item: { id: "item" } } };
    }
    calls.push("read");
    assert.equal(variables.issue, issue);
    return {
      node: {
        status: { name: status },
        projectItems: { nodes: exists ? [
          { id: "item", project, fieldValueByName: lane ? { name: lane } : null },
        ] : [] },
      },
    };
  };
  return { request, calls };
}

test("new Clerk Kent parent is added to JudeVerse and its Backlog lane is read back", () => {
  const { request, calls } = projectFixture();
  assert.equal(addIssueToProject(issue, opened, request), "item");
  assert.deepEqual(calls, ["read", "add", "read", "set", "read"]);
});

test("reruns preserve an existing lane and do not add the issue twice", () => {
  const existing = projectFixture({ exists: true, lane: "Backlog" });
  assert.equal(addIssueToProject(issue, opened, existing.request), "item");
  assert.deepEqual(existing.calls, ["read", "read"]);
  const progressed = projectFixture({ exists: true, lane: "In progress", status: "In progress" });
  assert.equal(addIssueToProject(issue, opened, progressed.request), "item");
  assert.deepEqual(progressed.calls, ["read", "read"]);
});

test("another author cannot invoke shared-parent behavior by copying the marker", () => {
  const { request, calls } = projectFixture();
  const event = { ...opened, issue: { ...opened.issue, user: { login: "contributor" } } };
  assert.equal(addIssueToProject(issue, event, request), "item");
  assert.deepEqual(calls, ["add"]);
});

test("lane mismatches on existing project cards are reported without overwriting them", () => {
  const { request, calls } = projectFixture({ exists: true, lane: "Todo" });
  assert.throws(() => addIssueToProject(issue, opened, request), /existing project status/);
  assert.deepEqual(calls, ["read", "read"]);
});
