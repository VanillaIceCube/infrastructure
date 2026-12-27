"use strict";

const { treeLanguages } = require("../../scripts/set-codeql-scope");
const requiredChecks = require("../../config/required-checks.json");
const { scopedChecks: appScopedChecks } = require("./check-dependabot-skip-scope");
const { requiredContexts } = require("../../scripts/plan-required-checks");
const { spawnSync } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const path = require("node:path");
const policyContext = "Dependabot Policy";

const reviewerDefaults = {
  OBI_WAN_REVIEWER_LOGIN: "obi-wan-code-nobi-reviewer[bot]",
  LINT_EASTWOOD_REVIEWER_LOGIN: "lint-eastwood-build-sheriff[bot]",
  ROBOCOP_REVIEWER_LOGIN: "robocop-security-officer[bot]",
  CLERK_KENT_REVIEWER_LOGIN: "clerk-kent-bookkeeper[bot]",
};
const defaultReviewerLogins = Object.values(reviewerDefaults);
const codeqlChecks = {
  python: "CodeQL / Analyze Python",
  javascript: "CodeQL / Analyze JavaScript/TypeScript",
  actions: "CodeQL / Analyze GitHub Actions",
};
const scopedChecks = new Set(Object.values(codeqlChecks));
const independentChecks = requiredContexts("infrastructure").filter(name => name !== policyContext);

function repositoryChecks(repo, headSha) {
  if (repo === "infrastructure") return { independentChecks, scopedChecks };
  const checks = requiredContexts(repo).filter(name => name !== policyContext);
  if (repo !== "agent-hub") {
    return { independentChecks: checks, scopedChecks: appScopedChecks, application: true };
  }

  // AgentHub scans every language present at the PR head.
  if (!/^[a-f0-9]{40}$/.test(headSha)) throw new Error("Expected a full PR head SHA");
  const languages = treeLanguages(headSha);
  const outOfScope = new Set();
  for (const language of ["python", "javascript"]) {
    if (!languages[language]) outOfScope.add(codeqlChecks[language]);
  }
  return { independentChecks: checks.filter(name => !outOfScope.has(name)), scopedChecks: new Set(), outOfScope };
}

function trusted(pr, repository) {
  return pr?.user?.login === "dependabot[bot]" && pr.user.type === "Bot" &&
    pr.head?.repo?.full_name === repository && pr.base?.repo?.full_name === repository &&
    pr.base.ref === "main";
}

function verifyReviews(reviews, head, reviewerLogins = defaultReviewerLogins, run) {
  if (reviewerLogins.length !== defaultReviewerLogins.length || new Set(reviewerLogins).size !== reviewerLogins.length ||
      !reviewerLogins.every((login) => /^[\w-]+\[bot\]$/.test(login))) {
    throw new Error("Four distinct configured reviewer bot logins are required");
  }
  const marker = run?.id && run.run_attempt && `\n\n<!-- agent-hub-run:${run.id}:${head}:${run.run_attempt} -->`;
  const latest = new Map();
  for (const review of [...reviews].sort((a, b) => a.id - b.id)) {
    const login = review.user?.login;
    if (["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state)) {
      latest.set(login, review);
    } else if (review.state === "COMMENTED" && marker && review.body?.endsWith(marker) &&
        latest.get(login)?.state !== "CHANGES_REQUESTED") {
      // Only a published verdict from this successful CI attempt can stand in for approval.
      latest.set(login, review);
    }
  }
  if ([...latest.values()].some((review) => review.state === "CHANGES_REQUESTED")) {
    throw new Error("A reviewer is requesting changes");
  }
  for (const login of reviewerLogins) {
    const review = latest.get(login);
    if (!["APPROVED", "COMMENTED"].includes(review?.state) || review.user.type !== "Bot" || review.commit_id !== head) {
      throw new Error(`Missing current-head approval or verified suggestion: ${login}`);
    }
  }
}

function scopeAllowsSkip(name, files) {
  if (!Array.isArray(files)) return false;
  const result = spawnSync(process.execPath, [path.join(__dirname, "check-dependabot-skip-scope.js")], {
    input: JSON.stringify({ name, files }), encoding: "utf8", maxBuffer: 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error("Unable to authorize skipped check against the reviewed scope detector");
  return JSON.parse(result.stdout) === true;
}

function verifyChecks(rules, checks, files, policyCheckId, policy) {
  const required = rules.filter((rule) => rule.type === "required_status_checks")
    .flatMap((rule) => rule.parameters.required_status_checks);
  if (!rules.some((rule) => rule.type === "pull_request") || required.length === 0) {
    throw new Error("Protected-branch PR and status-check rules are required");
  }
  if (!required.some((check) => check.context === policyContext && check.integration_id === 15368)) {
    throw new Error("Dependabot Policy must be required from GitHub Actions before activation");
  }
  if (!required.some((check) => check.context === "Required CI" && check.integration_id === 15368)) {
    throw new Error("Required CI must be required from GitHub Actions before activation");
  }
  if (policy.application) {
    for (const name of requiredChecks.reviews) {
      if (!required.some(check => check.context === name)) throw new Error(`Reviewer is not required by branch rules: ${name}`);
    }
  }
  const externalCheck = required.find((check) => check.integration_id != null &&
    check.integration_id !== 15368);
  if (externalCheck) {
    throw new Error(`Manual merge required: ${externalCheck.context} is bound to a provider outside this policy`);
  }
  const requirements = [...required];
  for (const context of policy.independentChecks) {
    if (!requirements.some((item) => item.context === context)) requirements.push({ context });
  }
  for (const requirement of requirements) {
    const check = checks.filter((item) => item.name === requirement.context &&
      item.app?.slug === "github-actions" &&
      (!requirement.integration_id || item.app.id === requirement.integration_id))
      .sort((a, b) => b.id - a.id)[0];
    if (requirement.context === policyContext) {
      if (check && check.id === policyCheckId && check.status === "in_progress" && !check.conclusion) continue;
      const error = new Error("Required check Dependabot Policy is not pending for this run");
      error.retryable = !check || check.id < policyCheckId || (check.id === policyCheckId && check.status === "queued");
      throw error;
    }
    const expectedSkip = check?.conclusion === "skipped" &&
      (policy.outOfScope?.has(requirement.context) ||
        (policy.scopedChecks.has(requirement.context) && scopeAllowsSkip(requirement.context, files)));
    if (check?.status !== "completed" || (check.conclusion !== "success" && !expectedSkip)) {
      const error = new Error(`Required check is not passing: ${requirement.context} (status=${check?.status ?? "missing"}, conclusion=${check?.conclusion ?? "none"})`);
      error.retryable = !check || ["queued", "in_progress", "waiting", "pending"].includes(check.status);
      throw error;
    }
  }
}

async function resolveRun({ github, context }) {
  const { owner, repo } = context.repo;
  const eventRun = context.payload.workflow_run;
  if (context.eventName !== "workflow_run" || !eventRun?.id) throw new Error("Expected a CI workflow_run event");
  const { data: workflow } = await github.rest.actions.getWorkflow({ owner, repo, workflow_id: "ci-orchestrator.yml" });
  // An older successful workflow_run can arrive after another run on the same commit.
  const { data } = await github.rest.actions.listWorkflowRuns({
    owner, repo, workflow_id: workflow.id, event: "pull_request", head_sha: eventRun.head_sha, per_page: 1,
  });
  const [run] = data.workflow_runs;
  if (!run || run.id !== eventRun.id || run.run_attempt !== eventRun.run_attempt ||
      !run.check_suite_id || run.check_suite_id !== eventRun.check_suite_id) {
    throw new Error("Policy requires the latest CI run, attempt and check suite for this head");
  }
  if (run.workflow_id !== workflow.id || run.event !== "pull_request" || run.conclusion !== "success" ||
      !run.head_repository?.full_name || run.head_sha !== eventRun.head_sha) {
    throw new Error("Run is not successful PR CI from the configured workflow");
  }
  const candidates = await github.paginate(github.rest.repos.listPullRequestsAssociatedWithCommit,
    { owner, repo, commit_sha: run.head_sha, per_page: 100 });
  const matches = candidates.filter((pr) => pr.base?.repo?.full_name === `${owner}/${repo}` &&
    pr.base.ref === "main" && pr.head.repo?.full_name === run.head_repository.full_name && pr.head.sha === run.head_sha && pr.state === "open");
  if (matches.length === 0) return null;
  if (matches.length !== 1) throw new Error("CI head matches multiple open main pull requests");
  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: matches[0].number });
  if (pr.base?.repo?.full_name !== `${owner}/${repo}` || pr.base.ref !== "main" ||
      pr.head.repo?.full_name !== run.head_repository.full_name || pr.head.sha !== run.head_sha) throw new Error("PR changed after CI");
  return pr.state === "open" ? pr : null;
}

// Read update types from the API-verified, signed Dependabot commit message.

function parseMetadata(message) {
  const result = spawnSync(process.execPath, [path.join(__dirname, "parse-dependabot-metadata.js")], {
    input: JSON.stringify(message), encoding: "utf8", maxBuffer: 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error(`Dependabot update metadata is missing or invalid: ${result.error?.message || result.stderr}`);
  return JSON.parse(result.stdout);
}

function verifyGatewayDigest(repo, dependencies, files) {
  const [file] = files;
  const digest = dependencies[0].gatewayDigest;
  if (repo !== "infrastructure" || dependencies.length !== 1 || !digest ||
      files.length !== 1 || file.filename !== "compose.yml" || file.previous_filename ||
      file.status !== "modified" || file.additions !== 1 || file.deletions !== 1) {
    throw new Error("Expected one signed gateway digest update in Infrastructure compose.yml");
  }
  const edits = file.patch?.split("\n").filter(line => /^[+-]/.test(line)) ?? [];
  const previous = /^-    image: nginx@sha256:([a-f0-9]{64})$/.exec(edits[0])?.[1];
  if (edits.length !== 2 || !previous || previous === digest || edits[1] !== `+    image: nginx@sha256:${digest}`) {
    throw new Error("Compose image change does not match the signed gateway digest");
  }
}

function verifyDockerDigest(dependencies, files) {
  const { dependencyName, dockerTag } = dependencies[0];
  if (dependencies.length !== 1 || files.length !== 2) {
    throw new Error("Expected one Docker digest update in exactly two Dockerfiles");
  }
  const directory = dependencyName === "python" ? "backend/docker" : "frontend/docker";
  const image = `${dependencyName}:${dockerTag}@sha256:`;
  let replacement;
  for (const name of ["Dockerfile", "Dockerfile.hotswap"]) {
    const file = files.find(item => item.filename === `${directory}/${name}`);
    if (file?.status !== "modified" || file.previous_filename || file.additions !== 1 || file.deletions !== 1) {
      throw new Error(`Expected only a Docker digest change in ${directory}/${name}`);
    }
    const edits = file.patch?.split("\n").filter(line => /^[+-]/.test(line)) ?? [];
    const stage = dependencyName === "node" && name === "Dockerfile" ? " AS build" : "";
    const [before, after] = edits.map(line => line.match(/@sha256:([a-f0-9]{64})/)?.[1]);
    if (edits.length !== 2 || !before || !after || before === after ||
        edits[0] !== `-FROM ${image}${before}${stage}` || edits[1] !== `+FROM ${image}${after}${stage}`) {
      throw new Error("Docker digest change does not match the signed image and tag");
    }
    if (replacement && (replacement.before !== before || replacement.after !== after)) {
      throw new Error("Docker digest changes must match in both Dockerfiles");
    }
    replacement = { before, after };
  }
}

function verifyAlerts(dependencies, alerts) {
  const normalize = (name) => name.toLowerCase().replace(/[-_.]+/g, "-");
  for (const alert of alerts) {
    const packageName = normalize(alert.dependency?.package?.name || "");
    if (alert.state !== "open" || !packageName || !dependencies.some((dependency) => {
      const name = normalize(dependency.dependencyName);
      return name === packageName || name.startsWith(packageName + "/") || packageName.startsWith(name + "/");
    })) continue;
    const scores = [alert.security_advisory?.cvss?.score,
      alert.security_advisory?.cvss_severities?.cvss_v3?.score,
      alert.security_advisory?.cvss_severities?.cvss_v4?.score].filter((score) => typeof score === "number" && Number.isFinite(score));
    if (!scores.length || Math.max(...scores) > 6.9 || Math.min(...scores) < 0) {
      throw new Error("An updated dependency has an open alert above the CVSS ceiling or without a valid score");
    }
  }
}

async function enableAutoMerge({ github, context, core, policyCheckId, expected, reviewerLogins, sleep = delay }) {
  const { owner, repo } = context.repo;
  const repository = `${owner}/${repo}`;
  if (context.eventName !== "workflow_run" || !expected?.headSha ||
      expected.headSha !== context.payload.workflow_run?.head_sha || !Number.isSafeInteger(expected.number) ||
      expected.number <= 0 || !expected.nodeId) throw new Error("Missing verified PR identity for this CI head");
  const policy = repositoryChecks(repo, expected.headSha);
  const request = { owner, repo, pull_number: expected.number };
  let pr;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    ({ data: pr } = await github.rest.pulls.get(request));
    if (!trusted(pr, repository) || pr.head.sha !== expected.headSha || pr.node_id !== expected.nodeId) {
      throw new Error("PR identity or head changed; run CI for the current head");
    }
    if (pr.state !== "open" || pr.merged || pr.draft) return "inactive";
    if (pr.mergeable !== null && pr.mergeable_state !== "unknown" && pr.mergeable_state !== "clean") break;
    if (attempt < 5) {
      core.info("GitHub is calculating mergeability; retrying in two seconds.");
      await sleep(2000);
    }
  }
  if (pr.mergeable !== true || pr.mergeable_state !== "blocked") {
    throw new Error(`PR merge state is not stable: ${pr.mergeable_state}`);
  }
  const rules = await github.paginate(github.rest.repos.getBranchRules, {
    owner, repo, branch: pr.base.ref, per_page: 100,
    headers: { "X-GitHub-Api-Version": "2026-03-10" },
  });
  // Use API diff paths, including renames, for skip authorization on every read.
  const files = await github.paginate(github.rest.pulls.listFiles, { ...request, per_page: 100 });
  const paths = files.flatMap((file) => [file.filename, file.previous_filename].filter(Boolean));
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const checks = await github.paginate(github.rest.checks.listForRef, { owner, repo, ref: pr.head.sha, per_page: 100 });
    try {
      verifyChecks(rules, checks, paths, policyCheckId, policy);
      break;
    } catch (error) {
      if (!error.retryable || attempt === 5) throw error;
      core.info(error.message);
    }
    const { data: current } = await github.rest.pulls.get(request);
    if (!trusted(current, repository) || current.head.sha !== pr.head.sha || current.node_id !== pr.node_id) {
      throw new Error("PR identity or head changed while waiting for policy check visibility");
    }
    core.info("Waiting for exact-head required checks to become consistently completed; retrying in two seconds.");
    await sleep(2000);
  }
  const commits = await github.paginate(github.rest.pulls.listCommits, { ...request, per_page: 100 });
  if (commits.length !== 1 || commits[0].sha !== pr.head.sha || commits[0].author?.login !== "dependabot[bot]" ||
      !commits[0].commit?.verification?.verified) {
    throw new Error("Automatic merge requires exactly one verified Dependabot commit matching the current head");
  }
  const { data: currentHead } = await github.rest.pulls.get(request);
  if (!trusted(currentHead, repository) || currentHead.head.sha !== pr.head.sha || currentHead.node_id !== pr.node_id || currentHead.state !== "open") {
    throw new Error("PR identity or head changed after check readiness validation");
  }
  const dependencies = parseMetadata(commits[0].commit.message);
  if (dependencies.some(dependency => dependency.dockerTag)) {
    if (!policy.application) throw new Error("Docker digest updates require an application repository");
    verifyDockerDigest(dependencies, files);
  }
  const changesGateway = repo === "infrastructure" && paths.includes("compose.yml");
  if (changesGateway || dependencies.some(dependency => dependency.gatewayDigest)) {
    verifyGatewayDigest(repo, dependencies, files);
  }
  if (dependencies.some((dependency) => dependency.indirectLockfile) &&
      (!paths.length || !paths.every((file) => /(?:^|\/)package-lock\.json$/.test(file)))) {
    throw new Error("Unclassified indirect dependency requires an npm lockfile-only diff");
  }
  if (dependencies.some((dependency) => dependency.shaOnly) &&
      (!paths.length || !paths.every((file) => /^\.github\/(?:workflows\/[^/]+\.ya?ml|actions\/.+\/action\.ya?ml)$/.test(file)))) {
    throw new Error("SHA-only metadata requires an exclusively GitHub Actions YAML diff; manual investigation required");
  }
  const reviews = await github.paginate(github.rest.pulls.listReviews, { ...request, per_page: 100 });
  verifyReviews(reviews, pr.head.sha, reviewerLogins, context.payload.workflow_run);
  const alerts = await github.paginate(github.rest.dependabot.listAlertsForRepo, { owner, repo, state: "open", per_page: 100 });
  verifyAlerts(dependencies, alerts);
  if (currentHead.auto_merge) {
    core.info("Auto-merge is already enabled for this reviewed head.");
    return "already-enabled";
  }
  try {
    // GitHub's live EnablePullRequestAutoMergeInput includes expectedHeadOid.
    // The required policy check stays pending during this head-guarded request.
    await github.graphql(`mutation($id: ID!, $head: GitObjectID!) {
      enablePullRequestAutoMerge(input: {pullRequestId: $id, expectedHeadOid: $head, mergeMethod: MERGE}) {
        pullRequest { number }
      }
    }`, { id: pr.node_id, head: pr.head.sha });
  } catch (error) {
    // A concurrent copy may have enabled auto-merge; every other error remains visible.
    const { data: current } = await github.rest.pulls.get(request);
    if (!current.auto_merge || current.head.sha !== pr.head.sha) throw error;
    core.info("A concurrent event already enabled auto-merge for this head.");
    return "already-enabled";
  }
  core.info("Native protected-branch auto-merge enabled; GitHub enforces remaining branch requirements.");
  return "enabled";
}

async function startPolicy({ github, context, core }) {
  const pr = await resolveRun({ github, context });
  if (!pr) {
    core.info("No current open main PR for this successful CI head.");
    return;
  }
  const { data: check } = await github.rest.checks.create({
    ...context.repo, name: policyContext, head_sha: pr.head.sha,
    status: "in_progress", external_id: String(context.payload.workflow_run.id),
  });
  core.setOutput("policy_id", check.id);
  // GitHub chooses the suite. Leave only the ID for the always-run failure step.
  const suite = check.check_suite?.id;
  const expected = context.payload.workflow_run.check_suite_id;
  if (suite !== expected) {
    throw new Error(`Dependabot Policy landed in suite ${suite ?? "unknown"}, expected CI suite ${expected}. Request a new head and fresh CI. Do not bypass the gate.`);
  }
  core.setOutput("base_sha", pr.base.sha);
  core.setOutput("head_sha", pr.head.sha);
  core.setOutput("number", pr.number);
  core.setOutput("node_id", pr.node_id);
  core.setOutput("eligible", trusted(pr, `${context.repo.owner}/${context.repo.repo}`));
}

async function checkAndEnable({ github, context, core }) {
  const env = process.env;
  return enableAutoMerge({ github, context, core, policyCheckId: Number(env.POLICY_CHECK_ID),
    expected: { number: Number(env.PR_NUMBER), headSha: env.HEAD_SHA, nodeId: env.PR_NODE_ID },
    reviewerLogins: Object.entries(reviewerDefaults).map(([key, login]) => env[key] || login),
  });
}

async function finishPolicy({ github, context }, env = process.env) {
  // A composite can still be running when its job reports success. Check the required steps directly.
  const eligiblePassed = env.ELIGIBLE === "true" && env.ENABLE_RESULT === "success";
  const passed = env.JOB_STATUS === "success" && env.GRANTS_RESULT === "success" &&
    (env.ELIGIBLE === "false" || eligiblePassed);
  await github.rest.checks.update({
    ...context.repo, check_run_id: Number(env.POLICY_CHECK_ID), status: "completed",
    conclusion: passed ? "success" : "failure",
    output: { title: "Dependabot policy for this exact head", summary: passed
      ? "Workflow write grants passed. Eligible Dependabot updates also met the auto-merge policy. GitHub enforces all branch requirements."
      : "Policy validation failed; native auto-merge remains blocked by this required check." },
  });
}

async function cleanMergedBranch({ github, context, core, sleep = delay }, number) {
  const { owner, repo } = context.repo;
  const { head_branch: branch, head_sha: sha } = context.payload.workflow_run;
  if (!branch?.startsWith("dependabot/") || !/^[a-f0-9]{40}$/.test(sha)) return;

  // Give GitHub time to merge and delete the branch before checking for a leftover.
  let pr;
  for (const wait of [15000, 15000, 30000]) {
    await sleep(wait);
    ({ data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: number }));
    if (!trusted(pr, `${owner}/${repo}`) || pr.head.ref !== branch || pr.head.sha !== sha ||
        pr.base.repo.default_branch !== "main") return core.info("PR identity or branch changed. Skipping cleanup.");
    if (pr.merged) break;
    if (pr.state !== "open" || !pr.auto_merge) return core.info("Auto-merge is no longer pending.");
  }
  if (!pr.merged) return core.warning(`PR #${number} is still pending after one minute. Check its branch after merge.`);
  if (pr.merged_by?.login !== "github-actions[bot]") return core.info("Skipping a manual merge.");

  async function readBranch() {
    try {
      return (await github.rest.repos.getBranch({ owner, repo, branch })).data;
    } catch (error) {
      if (error.status !== 404) throw error;
      return null;
    }
  }

  const tip = await readBranch();
  if (!tip) return core.info("Branch already deleted.");
  if (tip.name !== branch || tip.protected !== false || tip.commit.sha !== sha) {
    return core.info("Keeping a protected or changed branch.");
  }
  const open = await github.paginate(github.rest.pulls.list, { owner, repo, state: "open", per_page: 100 });
  if (open.some(pull => pull.head.ref === branch || pull.base.ref === branch)) {
    return core.info("Keeping a branch used by an open PR.");
  }

  // Unlike deleteRef, updateRefs checks the expected tip atomically with the deletion.
  try {
    await github.graphql(`mutation($input: UpdateRefsInput!) { updateRefs(input: $input) { clientMutationId } }`, {
      input: { repositoryId: pr.base.repo.node_id, refUpdates: [
        { name: `refs/heads/${branch}`, beforeOid: sha, afterOid: "0".repeat(40) },
      ] },
    });
    core.info(`Deleted the merged branch for PR #${number} at ${sha}.`);
  } catch (error) {
    const current = await readBranch();
    if (current && current.commit.sha === sha) throw error;
    core.info("Branch disappeared or moved during cleanup.");
  }
}

module.exports = { startPolicy, checkAndEnable, finishPolicy, cleanMergedBranch, scopeAllowsSkip, enableAutoMerge, independentChecks, parseMetadata, policyContext, defaultReviewerLogins, resolveRun, verifyAlerts, verifyReviews };
