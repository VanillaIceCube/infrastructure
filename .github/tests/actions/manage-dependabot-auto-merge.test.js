"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const YAML = require("yaml");
const { reviews: reviewerContexts } = require("../../config/required-checks.json");
const {
  enableAutoMerge,
  startPolicy,
  checkAndEnable,
  finishPolicy,
  cleanMergedBranch,
  independentChecks,
  policyContext,
  defaultReviewerLogins,
  resolveRun,
  verifyAlerts,
  verifyReviews,
} = require("../../actions/manage-dependabot-auto-merge/manage-dependabot-auto-merge");

test("policy checks the grants before enabling auto-merge and always concludes its original check", () => {
  const folder = path.resolve(__dirname, "../../actions/manage-dependabot-auto-merge");
  const manifest = fs.readFileSync(path.join(folder, "action.yml"), "utf8");
  const steps = YAML.parse(manifest).runs.steps;
  const [start, install, grants, enable, finish, cleanup] = steps;
  assert.equal(steps.length, 6);
  assert.equal(start.id, "pr");
  assert.equal(install.if, "steps.pr.outputs.policy_id != ''");
  assert.equal(grants.if, install.if);
  assert.equal(grants.id, "grants");
  assert.equal(enable.if, "steps.grants.outcome == 'success' && steps.pr.outputs.eligible == 'true'");
  assert.equal(enable.id, "enable");
  assert.equal(finish.if, "always() && steps.pr.outputs.policy_id != ''");
  assert.equal(finish.env.POLICY_CHECK_ID, "${{ steps.pr.outputs.policy_id }}");
  assert.equal(finish.env.JOB_STATUS, "${{ job.status }}");
  assert.equal(finish.env.GRANTS_RESULT, "${{ steps.grants.outcome }}");
  assert.equal(finish.env.ELIGIBLE, "${{ steps.pr.outputs.eligible }}");
  assert.equal(finish.env.ENABLE_RESULT, "${{ steps.enable.outcome }}");
  assert.equal(enable.with["result-encoding"], "string");
  assert.match(enable.with.script, /^return await /);
  assert.equal(cleanup.if, "steps.enable.outputs.result == 'enabled' || steps.enable.outputs.result == 'already-enabled'");
  assert.equal(cleanup.env.PR_NUMBER, "${{ steps.pr.outputs.number }}");
  for (const [step, method] of [[start, "startPolicy"], [enable, "checkAndEnable"], [finish, "finishPolicy"], [cleanup, "cleanMergedBranch"]]) {
    assert.match(step.uses, /^actions\/github-script@[a-f0-9]{40}$/);
    assert.equal(step.env.ACTION_DIRECTORY, "${{ github.action_path }}");
    assert.ok(step.with.script.includes("'/manage-dependabot-auto-merge.js')." + method + "("));
  }
  assert.doesNotMatch(manifest, /secrets\.|download-artifact|actions\/cache|skip-verification|skip-commit-verification|GITHUB_EVENT_PATH/);
  const source = fs.readFileSync(path.join(folder, "manage-dependabot-auto-merge.js"), "utf8");
  assert.doesNotMatch(source, /pulls\.merge|mergePullRequest\(/);
  assert.match(source, /enablePullRequestAutoMerge\(input: \{pullRequestId: \$id, expectedHeadOid: \$head/);
});

function harness() {
  const h = {
    pr: {
      number: 1, node_id: "PR_1", state: "open", merged: false, draft: false,
      user: { login: "dependabot[bot]", type: "Bot" },
      head: { sha: "a".repeat(40), repo: { full_name: "owner/infrastructure" } },
      base: { ref: "main", repo: { full_name: "owner/infrastructure" } },
      mergeable: true, mergeable_state: "blocked", auto_merge: null,
    },
    metadata: { updateType: "version-update:semver-patch" },
    calls: [],
    policyCheckId: 10000,
  };
  h.expected = { number: h.pr.number, nodeId: h.pr.node_id, headSha: h.pr.head.sha };
  const event = { id: 8, head_sha: h.expected.headSha, run_attempt: 2, check_suite_id: 93 };
  h.context = { eventName: "workflow_run", repo: { owner: "owner", repo: "infrastructure" }, payload: { workflow_run: event } };
  const names = independentChecks;
  h.rules = [{ type: "pull_request" }, { type: "required_status_checks", parameters: { required_status_checks: [{ context: "Required CI", integration_id: 15368 }, { context: policyContext, integration_id: 15368 }] } }];
  h.checks = names.map((name, id) => ({ id, name, status: "completed", conclusion: "success", app: { id: 15368, slug: "github-actions" } }));
  h.checks.push({ id: h.policyCheckId, name: policyContext, status: "in_progress", conclusion: null, app: { id: 15368, slug: "github-actions" } });
  h.reviews = defaultReviewerLogins.map((login, id) => ({ id, user: { login, type: "Bot" }, state: "APPROVED", commit_id: h.pr.head.sha }));
  h.run = { ...event, workflow_id: 7, event: "pull_request", conclusion: "success", head_repository: { full_name: "owner/infrastructure" } };
  h.github = {
    rest: {
      pulls: { get: async () => ({ data: structuredClone(h.pr) }), listReviews() {}, listFiles() {}, listCommits() {} },
      dependabot: { listAlertsForRepo() {} },
      repos: { getBranchRules() {}, listPullRequestsAssociatedWithCommit() {} },
      checks: { listForRef() {} },
      actions: {
        getWorkflow: async () => ({ data: { id: 7 } }),
        listWorkflowRuns: async params => {
          assert.deepEqual(params, { ...h.context.repo, workflow_id: 7, event: "pull_request", head_sha: h.expected.headSha, per_page: 1 });
          return { data: { workflow_runs: h.run ? [h.run] : [] } };
        },
      },
    },
    async paginate(method, params) {
      assert.equal(params.per_page, 100);
      if (method === h.github.rest.pulls.listReviews) return h.reviews;
      if (method === h.github.rest.pulls.listFiles) return h.files || [];
      if (method === h.github.rest.pulls.listCommits) return h.commits || [{ sha: h.pr.head.sha, author: { login: "dependabot[bot]" }, commit: { verification: { verified: true }, message: `Update\n\n---\n${JSON.stringify({ "updated-dependencies": h.dependencies || [{ "dependency-name": "example", "update-type": h.metadata.updateType }] })}\n...\n` } }];
      if (method === h.github.rest.dependabot.listAlertsForRepo) return h.alerts || [];
      if (method === h.github.rest.repos.getBranchRules) return h.rules;
      if (method === h.github.rest.repos.listPullRequestsAssociatedWithCommit) return [h.pr];
      assert.equal(params.ref, h.expected.headSha);
      return h.checks;
    },
    async graphql(query, variables) {
      h.calls.push({ query, variables });
      h.pr.auto_merge = { merge_method: "merge" };
    },
  };
  h.core = { info() {} };
  h.sleep = async () => {};
  h.enable = () => enableAutoMerge(h);
  h.resolve = () => resolveRun(h);
  return h;
}

function mergedBranch() {
  const h = harness();
  const branch = "dependabot/npm_and_yarn/frontend/jsdom-31.2.0";
  h.context.payload.workflow_run.head_branch = h.pr.head.ref = branch;
  Object.assign(h.pr.base.repo, { default_branch: "main", node_id: "repo-id" });
  Object.assign(h.pr, { merged: true, state: "closed", merged_by: { login: "github-actions[bot]" }, auto_merge: {} });
  h.tip = { name: branch, protected: false, commit: { sha: h.pr.head.sha } };
  h.github.rest.repos.getBranch = async request => {
    assert.deepEqual(request, { ...h.context.repo, branch });
    if (!h.tip) throw Object.assign(new Error("missing"), { status: 404 });
    return { data: h.tip };
  };
  h.github.rest.pulls.list = () => {};
  h.github.paginate = async (method, params) => {
    assert.equal(method, h.github.rest.pulls.list);
    assert.deepEqual(params, { ...h.context.repo, state: "open", per_page: 100 });
    return h.open || [];
  };
  h.clean = () => cleanMergedBranch(h, h.pr.number);
  return h;
}

test("after a delayed auto-merge, delete only if the server still sees the reviewed tip", async () => {
  const h = mergedBranch();
  let elapsed = 0;
  h.sleep = async ms => {
    elapsed += ms;
    h.pr.merged = elapsed >= 30000;
    h.pr.state = h.pr.merged ? "closed" : "open";
  };
  h.open = [{ head: { ref: "dependabot/docker/other" }, base: { ref: "main" } }];
  await h.clean();
  assert.equal(h.calls.length, 1);
  assert.match(h.calls[0].query, /updateRefs\(input: \$input\)/);
  assert.deepEqual(h.calls[0].variables.input, { repositoryId: "repo-id", refUpdates: [
    { name: "refs/heads/" + h.pr.head.ref, beforeOid: h.expected.headSha, afterOid: "0".repeat(40) },
  ] });
});

test("cleanup leaves unrelated, active, changed, protected and already deleted branches alone", async () => {
  for (const change of [
    h => { h.pr.user.login = "human"; }, h => { h.pr.head.repo.full_name = "fork/repo"; },
    h => { h.pr.base.ref = "env-prod"; }, h => { h.pr.head.sha = "other"; },
    h => { h.pr.merged_by.login = "owner"; }, h => { h.pr.merged = false; },
    h => { h.pr.base.repo.default_branch = h.pr.head.ref; },
    h => { h.pr.head.ref = "dependabot/other"; },
    ...["main", "release/v1", "env-prod"].map(name => h => {
      h.tip.name = h.context.payload.workflow_run.head_branch = h.pr.head.ref = name;
    }),
    h => { h.tip = null; }, h => { h.tip.protected = true; }, h => { h.tip.commit.sha = "changed"; },
    h => { h.open = [{ head: h.pr.head, base: h.pr.base }]; },
    h => { h.open = [{ head: { ref: "feature" }, base: h.pr.head }]; },
  ]) {
    const h = mergedBranch();
    change(h);
    await h.clean();
    assert.equal(h.calls.length, 0, change.toString());
  }
});

test("pending auto-merge times out visibly without deleting a branch", async () => {
  const h = mergedBranch();
  Object.assign(h.pr, { merged: false, state: "open" });
  let elapsed = 0;
  h.sleep = async ms => { elapsed += ms; };
  let warning;
  h.core.warning = message => { warning = message; };
  await h.clean();
  assert.match(warning, /still pending/);
  assert.equal(elapsed, 60000);
  assert.equal(h.calls.length, 0);
});

test("concurrent deletion or movement is harmless, but other API failures surface", async () => {
  for (const tip of [null, { commit: { sha: "new" } }]) {
    const h = mergedBranch();
    h.github.graphql = async () => { h.tip = tip; throw new Error("ref changed"); };
    await h.clean();
  }
  const h = mergedBranch();
  h.github.graphql = async () => { throw new Error("update denied"); };
  await assert.rejects(h.clean(), /update denied/);
  h.github.rest.repos.getBranch = async () => { throw new Error("lookup failed"); };
  await assert.rejects(h.clean(), /lookup failed/);
});

test("enables only native auto-merge with an atomic expected head; repeats are idempotent", async () => {
  const h = harness();
  assert.equal(await h.enable(), "enabled");
  assert.equal(await h.enable(), "already-enabled");
  assert.equal(h.calls.length, 1);
  assert.match(h.calls[0].query, /enablePullRequestAutoMerge/);
  assert.match(h.calls[0].query, /expectedHeadOid: \$head/);
  assert.equal(h.calls[0].variables.head, h.pr.head.sha);
});

test("only a same-repository Dependabot PR is eligible when opening its exact-head policy", async () => {
  for (const change of ["dependabot", "human", "fork", "production", "closed-after-listing"]) {
    const h = harness();
    if (change === "human") h.pr.user = { login: "maintainer", type: "User" };
    if (change === "fork") h.pr.head.repo.full_name = h.run.head_repository.full_name = "fork/app";
    if (change === "production") h.pr.base.ref = "env-prod";
    if (change === "closed-after-listing") h.github.rest.pulls.get = async () => ({ data: { ...h.pr, state: "closed" } });
    const outputs = {};
    h.core.setOutput = (name, value) => { outputs[name] = value; };
    h.github.rest.checks.create = async request => {
      assert.equal(request.head_sha, h.expected.headSha);
      assert.equal(request.status, "in_progress");
      return { data: { id: h.policyCheckId, check_suite: { id: h.run.check_suite_id } } };
    };
    await startPolicy(h);
    if (change === "production" || change === "closed-after-listing") assert.deepEqual(outputs, {});
    else {
      assert.equal(outputs.eligible, change === "dependabot");
      assert.equal(outputs.policy_id, h.policyCheckId);
      assert.equal(outputs.node_id, h.pr.node_id);
    }
    assert.equal(h.calls.length, 0);
  }
});

test("a policy attached to an older or unknown suite stops before the auto-merge handoff", async () => {
  for (const suite of [{ id: 91 }, null]) {
    const h = harness();
    const outputs = {};
    h.core.setOutput = (name, value) => { outputs[name] = value; };
    h.github.rest.checks.create = async () => ({ data: { id: h.policyCheckId, check_suite: suite } });
    await assert.rejects(startPolicy(h), /Dependabot Policy.*suite.*93.*new head/);
    assert.deepEqual(outputs, { policy_id: h.policyCheckId });
    assert.equal(h.calls.length, 0);
  }
});

test("an older run or attempt on the same head cannot start a new policy", async () => {
  for (const newer of [{ id: 9 }, { run_attempt: 3 }, { check_suite_id: 94 }, null]) {
    const h = harness();
    h.run = newer && { ...h.run, ...newer };
    await assert.rejects(startPolicy(h), /latest/);
    assert.equal(h.calls.length, 0);
  }
});

test("the workflow enable step uses its verified PR identity and the configured reviewer logins", async () => {
  const h = harness();
  const clerk = "custom-clerk[bot]";
  h.reviews.find(review => review.user.login === "clerk-kent-bookkeeper[bot]").user.login = clerk;
  const handoff = {
    POLICY_CHECK_ID: String(h.policyCheckId), HEAD_SHA: h.pr.head.sha, PR_NUMBER: String(h.pr.number), PR_NODE_ID: h.pr.node_id,
    OBI_WAN_REVIEWER_LOGIN: "", LINT_EASTWOOD_REVIEWER_LOGIN: "", ROBOCOP_REVIEWER_LOGIN: "", CLERK_KENT_REVIEWER_LOGIN: clerk,
  };
  const saved = Object.fromEntries(Object.keys(handoff).map(key => [key, process.env[key]]));
  try {
    Object.assign(process.env, handoff);
    assert.equal(await checkAndEnable(h), "enabled");
    process.env.PR_NODE_ID = "different-PR";
    await assert.rejects(checkAndEnable(h), /identity or head changed/);
    assert.equal(h.calls.length, 1);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("inapplicable events and stale handoffs cannot authorize a merge", async () => {
  for (const change of [
    h => { h.pr.user.login = "human"; }, h => { h.pr.head.repo.full_name = "fork/app"; },
    h => { h.pr.base.ref = "env-prod"; }, h => { h.context.eventName = "push"; },
    h => { h.context.payload = {}; }, h => { h.expected.nodeId = "PR_other"; },
  ]) {
    const h = harness(); change(h);
    await assert.rejects(h.enable(), /identity|head changed/);
    assert.equal(h.calls.length, 0);
  }
});

test("the original check passes only after grants and every applicable policy step succeed", async () => {
  for (const [job, grants, eligible, enable, expected] of [
    ["success", "success", "true", "success", "success"],
    ["success", "success", "false", "skipped", "success"],
    ["failure", "success", "true", "success", "failure"],
    ["cancelled", "success", "false", "skipped", "failure"],
    ["success", "skipped", "", "skipped", "failure"],
    ["success", "failure", "false", "skipped", "failure"],
    ["success", "success", "true", "failure", "failure"],
    ["success", "success", "true", "skipped", "failure"],
    ["success", "success", "", "skipped", "failure"],
  ]) {
    let check;
    const github = { rest: { checks: { update: async input => { check = input; } } } };
    await finishPolicy({ github, context: { repo: { owner: "example", repo: "infrastructure" } } }, {
      POLICY_CHECK_ID: "42", JOB_STATUS: job, GRANTS_RESULT: grants, ELIGIBLE: eligible, ENABLE_RESULT: enable,
    });
    assert.equal(check.check_run_id, 42);
    assert.equal(check.conclusion, expected);
  }
});

test("patch, minor and major updates request native auto-merge for the reviewed head", async () => {
  for (const version of ["patch", "minor", "major"]) {
    const h = harness();
    h.metadata.updateType = "version-update:semver-" + version;
    assert.equal(await h.enable(), "enabled");
    assert.equal(h.calls[0].variables.head, h.pr.head.sha);
  }
});

test("missing or unknown update classifications require a supported signed alternative", async () => {
  for (const updateType of [undefined, "version-update:unknown"]) {
    const h = harness();
    h.metadata.updateType = updateType;
    await assert.rejects(h.enable(), /metadata is missing or invalid/);
    assert.equal(h.calls.length, 0);
  }
});

test("failed, missing, pending, cancelled and skipped reviewers cannot enable auto-merge", async () => {
  for (const conclusion of ["failure", "cancelled", "skipped", "neutral", null]) {
    const h = harness(); h.checks.find((check) => check.name === reviewerContexts[0]).conclusion = conclusion;
    await assert.rejects(h.enable(), /Required check/);
    assert.equal(h.calls.length, 0);
  }
  const h = harness(); h.checks = h.checks.filter((check) => check.name !== reviewerContexts[0]);
  await assert.rejects(h.enable(), /Required check/);
});

test("all required gates, integration identity, and protected-branch rules are checked", async () => {
  for (const mutate of [
    (h) => { h.checks[0].conclusion = "failure"; },
    (h) => { h.checks[0].status = "in_progress"; },
    (h) => { h.checks[0].app.slug = "other-app"; },
    (h) => { h.rules = []; },
    (h) => { h.rules[1].parameters.required_status_checks.pop(); },
    (h) => { h.rules[1].parameters.required_status_checks[0].integration_id = 9; },
  ]) {
    const h = harness(); mutate(h);
    await assert.rejects(h.enable());
    assert.equal(h.calls.length, 0);
  }
});

test("latest check rerun supersedes an earlier failure, but not a newer pending rerun", async () => {
  const h = harness();
  h.checks.push({ ...h.checks[0], id: 100, conclusion: "failure" });
  await assert.rejects(h.enable(), /Required check/);
  h.checks.push({ ...h.checks[0], id: 101 });
  assert.equal(await h.enable(), "enabled");
  h.checks.push({ ...h.checks[0], id: 102, status: "queued", conclusion: null });
  await assert.rejects(h.enable(), /Required check/);
});

test("a new external required provider holds auto-merge for an owner decision", async () => {
  const h = harness();
  const context = "External policy";
  h.rules[1].parameters.required_status_checks.push({ context, integration_id: 67890 });
  h.checks.push({ id: 2000, name: context, status: "completed", conclusion: "success",
    app: { id: 67890, slug: "external-provider" } });
  await assert.rejects(h.enable(), /Manual merge required: External policy/);
  assert.equal(h.calls.length, 0);
});

test("CodeQL skips follow Infrastructure path filters and consider both sides of a rename", async () => {
  const python = "CodeQL / Analyze Python";
  const h = harness();
  h.checks.find(check => check.name === python).conclusion = "skipped";
  h.files = [];
  assert.equal(await h.enable(), "enabled");
  h.files = [{ filename: "README.md" }];
  assert.equal(await h.enable(), "already-enabled");
  h.files = [{ filename: "README.md", previous_filename: "service.py" }];
  await assert.rejects(h.enable(), /Required check/);
});

test("eligible Dependabot merges require the aggregate, independent checks and four reviewer jobs", async () => {
  for (const name of independentChecks) {
    const h = harness();
    h.checks = h.checks.filter(check => check.name !== name);
    await assert.rejects(h.enable(), /Required check/, name);
    assert.equal(h.calls.length, 0);
  }
  const h = harness();
  h.rules[1].parameters.required_status_checks.shift();
  await assert.rejects(h.enable(), /Required CI must be required/);
  assert.equal(h.calls.length, 0);
});

test("only a verified suggestion from this successful attempt can substitute for approval", async () => {
  const h = harness();
  const head = h.pr.head.sha;
  const body = `Suggestions\n\n<!-- agent-hub-run:8:${head}:2 -->`;
  const suggestion = { ...h.reviews[2], state: "COMMENTED", body };
  h.reviews[2] = suggestion;
  assert.equal(await h.enable(), "enabled");

  for (const change of [
    { body: "An ordinary comment" },
    { body: body.replace("run:8", "run:7") },
    { body: body.replace(":2 -->", ":1 -->") },
    { body: body.replace(head, "old") },
    { commit_id: "old" },
    { state: "DISMISSED" },
    { user: { ...suggestion.user, type: "User" } },
    { user: { login: "other[bot]", type: "Bot" } },
  ]) {
    const blocked = harness();
    blocked.reviews[2] = { ...suggestion, ...change };
    await assert.rejects(blocked.enable(), /Missing current-head/);
    assert.equal(blocked.calls.length, 0);
  }

  const blocked = harness();
  blocked.reviews[2].state = "CHANGES_REQUESTED";
  blocked.reviews.push({ ...suggestion, id: 100 });
  await assert.rejects(blocked.enable(), /requesting changes/);
});

test("reviews must come from every persona on this head and comments do not clear blockers", async () => {
  for (const mutate of [
    (h) => { h.reviews.pop(); },
    (h) => { h.reviews[0].state = "COMMENTED"; },
    (h) => { h.reviews[0].commit_id = "old"; },
    (h) => { h.reviews[0].user.type = "User"; },
    (h) => { h.reviews.push({ id: 100, user: { login: "human" }, state: "CHANGES_REQUESTED" }); },
  ]) {
    const h = harness(); mutate(h);
    await assert.rejects(h.enable(), /approval|requesting changes/);
    assert.equal(h.calls.length, 0);
  }
  const h = harness();
  h.reviews.push({ id: 100, user: { login: "human" }, state: "CHANGES_REQUESTED" });
  h.reviews.push({ id: 101, user: { login: "human" }, state: "COMMENTED" });
  assert.throws(() => verifyReviews(h.reviews, h.pr.head.sha), /requesting changes/);
});

test("unstable, conflicting, unknown and changed heads cannot merge", async () => {
  for (const state of ["unstable", "dirty", "unknown", "behind"]) {
    const h = harness(); h.pr.mergeable_state = state;
    await assert.rejects(h.enable(), /not stable/);
    assert.equal(h.calls.length, 0);
  }
  const h = harness(); h.pr.head.sha = "new";
  await assert.rejects(h.enable(), /head changed/);
  for (const field of ["draft", "merged"]) {
    const h = harness(); h.pr[field] = true;
    assert.equal(await h.enable(), "inactive");
  }
});

test("mutation races are idempotent only when the same head is already enabled", async () => {
  const pending = gatewayUpdate();
  const getPull = pending.github.rest.pulls.get;
  pending.github.rest.pulls.get = async () => {
    const result = await getPull();
    pending.pr.auto_merge = { merge_method: "merge" };
    return result;
  };
  assert.equal(await pending.enable(), "already-enabled");
  assert.equal(pending.calls.length, 0);

  const h = harness();
  h.github.graphql = async () => { h.pr.auto_merge = {}; throw new Error("concurrent event"); };
  assert.equal(await h.enable(), "already-enabled");
  const failed = harness();
  failed.github.graphql = async () => { throw new Error("permission denied"); };
  await assert.rejects(failed.enable(), /permission denied/);
  const moved = harness();
  moved.github.graphql = async () => { moved.pr.head.sha = "new"; moved.pr.auto_merge = {}; throw new Error("head moved"); };
  await assert.rejects(moved.enable(), /head moved/);
});

test("transient unknown mergeability settles with bounded polling and head revalidation", async () => {
  const h = harness();
  h.pr.mergeable = null; h.pr.mergeable_state = "unknown";
  let retries = 0;
  h.sleep = async (ms) => {
    assert.equal(ms, 2000);
    retries += 1;
    h.pr.mergeable = true; h.pr.mergeable_state = "blocked";
  };
  assert.equal(await h.enable(), "enabled");
  assert.equal(retries, 1);
  const stuck = harness(); stuck.pr.mergeable = null; stuck.pr.mergeable_state = "unknown";
  let waits = 0; stuck.sleep = async () => { waits += 1; };
  await assert.rejects(stuck.enable(), /not stable/);
  assert.equal(waits, 5);
  assert.equal(stuck.calls.length, 0);
  const moved = harness(); moved.pr.mergeable = null;
  moved.sleep = async () => { moved.pr.head.sha = "new"; };
  await assert.rejects(moved.enable(), /head changed/);
});

test("follow-up validates authoritative CI identity, result and head, independent of rerun actor", async () => {
  const h = harness();
  assert.equal((await h.resolve()).number, 1);
  for (const patch of [
    { workflow_id: 99 }, { event: "push" }, { conclusion: "failure" },
    { conclusion: "cancelled" }, { head_sha: "new" },
  ]) {
    const h = harness(); Object.assign(h.run, patch);
    await assert.rejects(h.resolve(), /not successful/);
  }
  const human = harness(); human.pr.user.login = "human";
  assert.equal((await human.resolve()).user.login, "human");
  const fork = harness(); fork.pr.head.repo.full_name = "fork/app";
  fork.run.head_repository.full_name = "fork/app";
  assert.equal((await fork.resolve()).head.repo.full_name, "fork/app");
});

test("a mixed group can include a major update but every member needs valid metadata and alert checks", async () => {
  const h = harness();
  h.dependencies = [{ "dependency-name": "one", "update-type": "version-update:semver-patch" }, { "dependency-name": "two", "update-type": "version-update:semver-major" }];
  h.alerts = [{ state: "open", dependency: { package: { name: "two" } }, security_advisory: { cvss: { score: 8 } } }];
  await assert.rejects(h.enable(), /CVSS/);
  h.alerts = [];
  delete h.dependencies[1]["update-type"];
  await assert.rejects(h.enable(), /metadata is missing/);
  assert.equal(h.calls.length, 0);
  h.dependencies[1]["update-type"] = "version-update:semver-major";
  assert.equal(await h.enable(), "enabled");
});

test("signed metadata is bound to the only PR commit and exact current head", async () => {
  for (const commits of [[], [{ sha: "other", author: { login: "dependabot[bot]" }, commit: { verification: { verified: true } } }],
    [{ sha: "a".repeat(40), author: { login: "human" }, commit: { verification: { verified: true } } }],
    [{ sha: "a".repeat(40), author: { login: "dependabot[bot]" }, commit: { verification: { verified: false } } }],
    [{}, {}]]) {
    const h = harness(); h.commits = commits;
    await assert.rejects(h.enable(), /exactly one verified Dependabot commit/);
    assert.equal(h.calls.length, 0);
  }
});

test("all open alerts across all group members enforce the CVSS ceiling", async () => {
  const dependencies = [{ dependencyName: "one" }, { dependencyName: "two" }];
  const alert = (name, state, score) => ({ state, dependency: { package: { name } }, security_advisory: { cvss: { score } } });
  for (const score of [0, 6.9]) verifyAlerts(dependencies, [alert("one", "open", score)]);
  for (const score of [7, -1, NaN, "6.9garbage", null, Infinity]) {
    assert.throws(() => verifyAlerts(dependencies, [alert("one", "open", score)]), /CVSS/);
  }
  verifyAlerts(dependencies, [alert("one", "dismissed", 9.8), alert("two", "fixed", 9.8)]);
  assert.throws(() => verifyAlerts(dependencies, [alert("one", "open", 1), alert("two", "open", 9.8)]), /CVSS/);
  assert.throws(() => verifyAlerts(dependencies, [alert("two", "open", null)]), /CVSS/);
  assert.throws(() => verifyAlerts([{ dependencyName: "github/codeql-action/init" }], [alert("github/codeql-action", "open", 9.8)]), /CVSS/);
  const h = harness(); h.alerts = Array.from({ length: 101 }, () => alert("other", "open", 1));
  h.alerts.push(alert("example", "open", 9.8));
  await assert.rejects(h.enable(), /CVSS/);
  assert.equal(h.calls.length, 0);
});

test("a required pending per-head policy holds native auto-merge through later pushes", async () => {
  const h = harness(); h.rules[1].parameters.required_status_checks.pop();
  await assert.rejects(h.enable(), /Policy must be required/);
  const changed = harness(); changed.checks.at(-1).id = 20000;
  await assert.rejects(changed.enable(), /Required check/);
  const clean = harness(); clean.pr.mergeable_state = "clean";
  await assert.rejects(clean.enable(), /not stable/);
});

test("a previous successful policy check cannot stand in for this run's pending check", async () => {
  const h = harness();
  const pending = h.checks.pop();
  h.checks.push({ ...pending, id: pending.id - 1, status: "completed", conclusion: "success" });
  let waits = 0;
  h.sleep = async () => { waits++; };
  await assert.rejects(h.enable(), /Required check/);
  assert.equal(waits, 5);
  assert.equal(h.calls.length, 0);

  h.sleep = async () => { h.checks.push(pending); };
  assert.equal(await h.enable(), "enabled");
});

test("policy check visibility is polled boundedly without trusting a stale head", async () => {
  const h = harness(); const paginate = h.github.paginate.bind(h.github);
  let reads = 0; let waits = 0;
  h.github.paginate = async (method, params) => {
    if (method === h.github.rest.checks.listForRef && reads++ === 0) return h.checks.filter((check) => check.name !== policyContext);
    return paginate(method, params);
  };
  h.sleep = async () => { waits += 1; };
  assert.equal(await h.enable(), "enabled");
  assert.equal(reads, 2); assert.equal(waits, 1);
  const stuck = harness(); stuck.checks = stuck.checks.filter((check) => check.name !== policyContext);
  let stuckWaits = 0; stuck.sleep = async () => { stuckWaits += 1; };
  await assert.rejects(stuck.enable(), /Required check/);
  assert.equal(stuckWaits, 5); assert.equal(stuck.calls.length, 0);
  const moved = harness(); moved.checks = moved.checks.filter((check) => check.name !== policyContext);
  moved.sleep = async () => { moved.pr.head.sha = "new"; };
  await assert.rejects(moved.enable(), /head changed/);
});

test("generated apps can configure four distinct reviewer bot identities", () => {
  const head = "head";
  const logins = ["app-code[bot]", "app-build[bot]", "app-security[bot]", "app-clerk[bot]"];
  verifyReviews(logins.map((login, id) => ({ id, state: "APPROVED", commit_id: head, user: { login, type: "Bot" } })), head, logins);
  assert.throws(() => verifyReviews([], head, ["same[bot]", "same[bot]", "other[bot]", "clerk[bot]"]), /Four distinct/);
});

test("the policy checks the job contexts emitted by every Required CI dependency", () => {
  const root = path.resolve(__dirname, "../../..");
  const readJobs = relative => YAML.parse(fs.readFileSync(path.join(root, relative), "utf8")).jobs;
  const jobs = readJobs(".github/workflows/ci-orchestrator.yml");
  const contexts = [jobs.result.name];
  for (const dependency of jobs.result.needs) {
    const caller = jobs[dependency];
    if (caller.uses.startsWith("VanillaIceCube/agent-hub/")) {
      const review = reviewerContexts.find(name => name.startsWith(caller.name + " / "));
      assert.ok(review, "Missing required reviewer for " + caller.name);
      contexts.push(review);
      continue;
    }
    const children = readJobs(caller.uses);
    if (dependency === "lints" || dependency === "tests") {
      assert.equal(caller.with.application, false);
      assert.equal(children.changes.if, "inputs.application");
    }
    for (const [id, job] of Object.entries(children)) {
      // Only the Infrastructure job runs in each shared lint and test gate.
      if (caller.with?.application === false &&
          (["agent-hub", "changes", "lint-results", "test-results"].includes(id) || job.needs === "changes")) continue;
      contexts.push(caller.name + " / " + (job.name ?? id));
    }
  }
  assert.deepEqual([...independentChecks].sort(), contexts.sort());
});

test("a signed SHA-only Action update can auto-merge only in an approved Actions diff", async () => {
  const h = harness();
  h.dependencies = [{ "dependency-name": "dorny/paths-filter", "dependency-version": "f3360c560367c9daf72b88c0e6164162034c5721", "dependency-type": "direct:production" }];
  h.files = [{ filename: ".github/workflows/gate-test.yml" }];
  const sha = h.dependencies[0]["dependency-version"];
  h.dependencies[0]["dependency-version"] = [sha];
  await assert.rejects(h.enable(), /metadata is missing or invalid/);
  h.dependencies[0]["dependency-version"] = sha;
  assert.equal(await h.enable(), "enabled");
  h.reviews.pop();
  await assert.rejects(h.enable(), /approval/);
  h.reviews = harness().reviews;
  h.files.push({ filename: "frontend/package.json" });
  await assert.rejects(h.enable(), /exclusively GitHub Actions/);
  h.files = [{ filename: ".github/workflows/gate-test.yml" }];
  h.dependencies.push({ "dependency-name": "other" });
  await assert.rejects(h.enable(), /metadata is missing/);
});

test("a signed indirect npm update can auto-merge only in an approved lockfile-only diff", async () => {
  const h = harness();
  h.dependencies = [{ "dependency-name": "cross-spawn", "dependency-type": "indirect", "dependency-version": "7.1.2" }];
  h.files = [{ filename: "frontend/package-lock.json" }];
  assert.equal(await h.enable(), "enabled");
  h.reviews.pop();
  await assert.rejects(h.enable(), /Missing current-head approval/);
  h.reviews = harness().reviews;
  h.files[0].previous_filename = "frontend/package.json";
  await assert.rejects(h.enable(), /lockfile-only/);
  h.files = [];
  await assert.rejects(h.enable(), /lockfile-only/);
  h.dependencies[0]["update-type"] = null;
  await assert.rejects(h.enable(), /metadata is missing or invalid/);
});

function gatewayUpdate() {
  const h = harness();
  const digest = "6a3df739b6312289e87d70947d900669c1b3087474ece5814b9c01bbf2e6dde3";
  h.dependencies = [{ "dependency-name": "nginx", "dependency-type": "direct:production", "dependency-version": digest }];
  h.files = [{
    filename: "compose.yml", status: "modified", additions: 1, deletions: 1,
    patch: [
      "@@ -3,3 +3,3 @@", "   proxy:",
      `-    image: nginx@sha256:${"a".repeat(64)}`,
      `+    image: nginx@sha256:${digest}`,
      "     container_name: host-ingress-proxy",
    ].join("\n"),
  }];
  return h;
}

test("a signed gateway digest auto-merges only after passing checks and current approvals", async () => {
  const h = gatewayUpdate();
  h.reviews[0].state = "COMMENTED";
  await assert.rejects(h.enable(), /Missing current-head approval/);
  h.reviews[0].state = "APPROVED";
  h.reviews[0].commit_id = "b".repeat(40);
  await assert.rejects(h.enable(), /Missing current-head approval/);
  h.reviews[0].commit_id = h.pr.head.sha;
  const check = h.checks.find(check => check.name === "Tests / validate");
  check.conclusion = "failure";
  await assert.rejects(h.enable(), /Required check is not passing/);
  check.conclusion = "success";
  h.alerts = [{ state: "open", dependency: { package: { name: "nginx" } } }];
  await assert.rejects(h.enable(), /CVSS/);
  assert.deepEqual(h.calls, []);
  h.alerts = [];
  assert.equal(await h.enable(), "enabled");
  assert.match(h.calls[0].query, /enablePullRequestAutoMerge/);
  assert.equal(h.calls[0].variables.head, h.pr.head.sha);
});

test("gateway digest metadata must match the only change to the pinned Compose image", async () => {
  const h = gatewayUpdate();
  const [file] = h.files;
  for (const files of [
    [], [file, { filename: "gateway/README.md" }], [{ ...file, filename: "other/compose.yml" }],
    [{ ...file, previous_filename: "old.yml" }], [{ ...file, status: "added" }], [{ ...file, additions: 2 }],
    [{ ...file, patch: undefined }], [{ ...file, patch: file.patch.replace("6a3df7", "123456") }],
    [{ ...file, patch: file.patch.replace("nginx", "other") }],
  ]) {
    h.files = files;
    await assert.rejects(h.enable(), /gateway digest/);
  }
  h.files = [file];
  h.dependencies.push({ "dependency-name": "extra", "update-type": "version-update:semver-minor" });
  await assert.rejects(h.enable(), /gateway digest/);
  assert.deepEqual(h.calls, []);
});

test("malformed or misclassified gateway updates cannot qualify for automatic merge", async () => {
  for (const metadata of [
    { "dependency-name": "other" }, { "dependency-version": "a".repeat(63) },
    { "dependency-type": "indirect" }, { "update-type": null }, { "update-type": "version-update:semver-patch" },
  ]) {
    const h = gatewayUpdate();
    Object.assign(h.dependencies[0], metadata);
    await assert.rejects(h.enable(), /metadata is missing or invalid|gateway digest/);
    assert.deepEqual(h.calls, []);
  }
});

test("inconsistent success/in-progress checks wait for actual completion, boundedly", async () => {
  const h = harness();
  const detector = h.checks.find(check => check.name === "Tests / validate");
  detector.status = "in_progress";
  detector.completed_at = "2026-11-05T00:06:10Z";
  let waits = 0;
  h.sleep = async () => { waits++; detector.status = "completed"; };
  assert.equal(await h.enable(), "enabled");
  assert.equal(waits, 1);
  const stuck = harness();
  Object.assign(stuck.checks[2], { status: "in_progress", conclusion: "success", completed_at: detector.completed_at });
  let attempts = 0;
  stuck.sleep = async () => { attempts++; };
  await assert.rejects(stuck.enable(), /Required check.*in_progress/);
  assert.equal(attempts, 5);
  assert.equal(stuck.calls.length, 0);
});

test("delayed checks cannot authorize failed or changed heads", async () => {
  for (const state of ["failure", "skipped", "cancelled"]) {
    const h = harness(); h.checks[0].conclusion = state;
    let waits = 0; h.sleep = async () => { waits++; };
    await assert.rejects(h.enable(), /Required check/);
    assert.equal(waits, 0); assert.equal(h.calls.length, 0);
  }
  const h = harness(); h.checks[0].status = "queued";
  h.sleep = async () => { h.pr.head.sha = "new"; };
  await assert.rejects(h.enable(), /head changed/);
  assert.equal(h.calls.length, 0);
});

function appHarness() {
  const h = harness();
  h.pr.head.repo.full_name = h.pr.base.repo.full_name = "owner/notoli";
  h.context.repo.repo = "notoli";
  const { requiredContexts } = require("../../scripts/plan-required-checks");
  const names = requiredContexts("notoli").filter(name => name !== policyContext);
  const direct = names.filter(name => name !== "Secret scan / Gitleaks" && name !== "Build / Development image builds");
  h.rules[1].parameters.required_status_checks = [...direct.map(context => context === "Required CI"
    ? { context, integration_id: 15368 } : { context }),
    { context: policyContext, integration_id: 15368 }];
  h.checks = [...h.checks.filter(check => check.name === policyContext), ...names.map((name, id) => ({
    id, name, status: "completed", conclusion: "success", app: { id: 15368, slug: "github-actions" },
  }))];
  h.checks.find(check => check.name === "Lints / Lint Backend (Ruff)").conclusion = "skipped";
  h.checks.find(check => check.name === "Build / Development image builds").conclusion = "skipped";
  return h;
}

function dockerUpdate(image = "python") {
  const h = appHarness();
  const tag = image === "python" ? "3.12-slim-bookworm" : "26";
  const directory = image === "python" ? "backend/docker" : "frontend/docker";
  h.dependencies = [{ "dependency-name": image, "dependency-version": tag, "dependency-type": "direct:production" }];
  h.files = ["Dockerfile", "Dockerfile.hotswap"].map(name => {
    const stage = image === "node" && name === "Dockerfile" ? " AS build" : "";
    const from = `FROM ${image}:${tag}@sha256:`;
    return {
      filename: directory + "/" + name, status: "modified", additions: 1, deletions: 1,
      patch: `@@ -1 +1 @@\n-${from}${"a".repeat(64)}${stage}\n+${from}${"b".repeat(64)}${stage}`,
    };
  });
  for (const check of h.checks) if (check.conclusion === "skipped") check.conclusion = "success";
  return h;
}

test("paired Docker digest refreshes can merge with or without a signed update type", async () => {
  const python = dockerUpdate();
  python.files.reverse();
  assert.equal(await python.enable(), "enabled");
  const node = dockerUpdate("node");
  assert.equal(await node.enable(), "enabled");
  const classified = dockerUpdate("node");
  classified.dependencies[0]["update-type"] = "version-update:semver-patch";
  assert.equal(await classified.enable(), "enabled");
});

test("unclassified Docker metadata only permits the same pinned replacement in both Dockerfiles", async () => {
  for (const mutate of [
    h => h.files.pop(),
    h => h.files.push({ filename: "README.md" }),
    h => h.dependencies.push({ "dependency-name": "other", "update-type": "version-update:semver-minor" }),
    h => { h.dependencies[0]["dependency-version"] = "3.13"; },
    h => { h.dependencies[0]["dependency-type"] = "indirect"; },
    h => { h.files[0].previous_filename = "unrelated"; },
    h => { h.files[0].additions++; },
    h => { delete h.files[0].patch; },
    h => { h.files[0].patch = h.files[0].patch.replace("+FROM python", "+FROM other"); },
    h => { h.files[1].patch = h.files[1].patch.replace("b".repeat(64), "c".repeat(64)); },
    h => { h.files[1].patch += "\n+RUN echo unexpected"; },
  ]) {
    const h = dockerUpdate();
    mutate(h);
    await assert.rejects(h.enable(), /Docker digest|metadata is missing/);
    assert.equal(h.calls.length, 0);
  }
});

test("application policy requires each native reviewer check and honors the matching app path filters", async () => {
  const allowed = appHarness();
  allowed.files = [{ filename: "README.md" }];
  assert.equal(await enableAutoMerge(allowed), "enabled");
  const misplaced = appHarness();
  const gateway = gatewayUpdate();
  misplaced.dependencies = gateway.dependencies;
  misplaced.files = gateway.files;
  for (const check of misplaced.checks) check.conclusion = check.status === "completed" ? "success" : null;
  await assert.rejects(misplaced.enable(), /gateway digest/);
  assert.deepEqual(misplaced.calls, []);
  const missingAggregate = appHarness();
  const requirements = missingAggregate.rules[1].parameters.required_status_checks;
  requirements.splice(requirements.findIndex(check => check.context === "Required CI"), 1);
  await assert.rejects(enableAutoMerge(missingAggregate), /Required CI must be required/);
  assert.equal(missingAggregate.calls.length, 0);
  const badSecretScan = appHarness();
  badSecretScan.checks.find(check => check.name === "Secret scan / Gitleaks").conclusion = "failure";
  await assert.rejects(enableAutoMerge(badSecretScan), /Secret scan \/ Gitleaks/);
  const imageBuild = appHarness();
  imageBuild.files = [{ filename: "frontend/package-lock.json" }];
  imageBuild.dependencies = [{ "dependency-name": "semver", "dependency-type": "indirect", "dependency-version": "6.3.2" }];
  await assert.rejects(enableAutoMerge(imageBuild), /Build \/ Development image builds/);
  imageBuild.checks.find(check => check.name === "Build / Development image builds").conclusion = "success";
  const malware = imageBuild.checks.find(check => check.name === "Malware / Malware");
  malware.status = "in_progress";
  malware.conclusion = null;
  await assert.rejects(enableAutoMerge(imageBuild), /Malware \/ Malware/);
  assert.equal(imageBuild.calls.length, 0);
  malware.status = "completed";
  malware.conclusion = "success";
  assert.equal(await enableAutoMerge(imageBuild), "enabled");
  for (const filename of ["backend/uv.lock", ".github/workflows/ci-orchestrator.yml"]) {
    const changed = appHarness();
    changed.files = [{ filename }];
    await assert.rejects(enableAutoMerge(changed), /Required check is not passing/);
  }
  const missing = appHarness();
  missing.rules[1].parameters.required_status_checks = missing.rules[1].parameters.required_status_checks
    .filter(check => check.context !== reviewerContexts[0]);
  await assert.rejects(enableAutoMerge(missing), /Reviewer is not required/);
});
