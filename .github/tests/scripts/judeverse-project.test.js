"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { addIssueToProject, ensureIssueLane, syncReviewLane } = require("../../scripts/judeverse-project");

const project = {
  id: "PVT_kwHOAYDAa84BuX5I",
  field: { id: "status-field", options: [{ name: "Backlog", id: "backlog" }] },
};
const issue = "I_example";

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
        state: "OPEN", status: { name: status },
        projectItems: { nodes: exists ? [
          { id: "item", project, fieldValueByName: lane ? { name: lane } : null },
        ] : [] },
      },
    };
  };
  return { request, calls };
}

test("single-issue intake verifies membership and fills only an empty lane", () => {
  const missing = projectFixture({ status: null });
  assert.equal(ensureIssueLane(issue, { request: missing.request }).lane, "Backlog");
  assert.deepEqual(missing.calls, ["read", "add", "read", "set", "read"]);
  const manual = projectFixture({ exists: true, lane: "Todo" });
  assert.equal(ensureIssueLane(issue, { request: manual.request }).lane, "Todo");
  assert.deepEqual(manual.calls, ["read"]);
});

test("verified intake adds a missing card and reads back both Backlog statuses", () => {
  const { request, calls } = projectFixture();
  assert.equal(ensureIssueLane(issue, { request, verifyStatus: true }).id, "item");
  assert.deepEqual(calls, ["read", "add", "read", "set", "read"]);
});

test("reruns preserve an existing lane and do not add the issue twice", () => {
  const existing = projectFixture({ exists: true, lane: "Backlog" });
  assert.equal(ensureIssueLane(issue, { request: existing.request, verifyStatus: true }).id, "item");
  assert.deepEqual(existing.calls, ["read", "read"]);
  const progressed = projectFixture({ exists: true, lane: "In progress", status: "In progress" });
  assert.equal(ensureIssueLane(issue, { request: progressed.request, verifyStatus: true }).id, "item");
  assert.deepEqual(progressed.calls, ["read", "read"]);
});

test("project membership alone never changes the lane", () => {
  const { request, calls } = projectFixture();
  assert.equal(addIssueToProject(issue, request), "item");
  assert.deepEqual(calls, ["add"]);
});

test("a lane selected while adding an issue is never overwritten", () => {
  const { request, calls } = projectFixture({ lane: "Todo" });
  assert.throws(() => ensureIssueLane(issue, { request, verifyStatus: true }), /existing project status/);
  assert.deepEqual(calls, ["read", "add", "read"]);
});

test("lane mismatches on existing project cards are reported without overwriting them", () => {
  const { request, calls } = projectFixture({ exists: true, lane: "Todo" });
  assert.throws(() => ensureIssueLane(issue, { request, verifyStatus: true }), /existing project status/);
  assert.deepEqual(calls, ["read", "read"]);
});

test("the board CLI receives the project token without Clerk Kent credentials", t => {
  const previous = process.env;
  t.after(() => { process.env = previous; });
  const cli = { PATH: "/bin", HOME: "/home/runner", GH_TOKEN: "project" };
  process.env = { ...cli, CLERK_KENT_PRIVATE_KEY: "app", CLERK_KENT_OPENAI_API_KEY: "model" };
  t.mock.method(require("node:child_process"), "execFileSync", (command, args, { env }) => {
    assert.equal(command, "gh");
    assert.deepEqual(env, cli);
    return JSON.stringify({ data: { addProjectV2ItemById: { item: { id: "item" } } } });
  });
  assert.equal(addIssueToProject(issue), "item");
  delete process.env.GH_TOKEN;
  assert.throws(() => addIssueToProject(issue), /JUDEVERSE_PROJECT_TOKEN/);
});

test("bookkeeping reconciles project membership to the native lane without promoting a ticket", async () => {
  const verify = async () => {};
  const missing = projectFixture();
  assert.equal(await syncReviewLane(issue, verify, missing.request), true);
  assert.equal(await syncReviewLane(issue, verify, missing.request), false);
  assert.deepEqual(missing.calls, ["read", "add", "read", "set", "read", "read"]);
  const active = projectFixture({ exists: true, lane: "In review", status: "In review" });
  assert.equal(await syncReviewLane(issue, verify, active.request), false);
  assert.deepEqual(active.calls, ["read"]);
  const done = projectFixture({ exists: true, lane: "Done", status: "Done" });
  assert.equal(await syncReviewLane(issue, verify, done.request), false);
  assert.deepEqual(done.calls, ["read"]);
});

test("a closed issue cannot be added to the board by a late review", async () => {
  const fixture = projectFixture();
  const request = (...args) => {
    const data = fixture.request(...args);
    data.node.state = "CLOSED";
    return data;
  };
  await assert.rejects(syncReviewLane(issue, assert.fail, request), /closed/);
  assert.deepEqual(fixture.calls, ["read"]);
});

test("board changes stop if the PR loses eligibility before either write", async () => {
  for (const exists of [true, false]) {
    const fixture = projectFixture({ exists });
    const verify = async () => { throw new Error("PR changed"); };
    await assert.rejects(syncReviewLane(issue, verify, fixture.request), /PR changed/);
    assert.deepEqual(fixture.calls, exists ? ["read", "read"] : ["read"]);
  }
});
