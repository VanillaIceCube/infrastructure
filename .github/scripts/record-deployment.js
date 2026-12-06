"use strict";

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const deployWorkflow = ".github/workflows/ci-deploy.yml";
const evidenceStep = "Upload release image evidence";
const roles = ["backend", "frontend"];
const revisionPattern = /^[0-9a-f]{40}$/;
const numberPattern = /^[1-9][0-9]*$/;
const digestPattern = /^sha256:[0-9a-f]{64}$/;

function githubApi(endpoint, { data, raw = false } = {}) {
  const args = ["api", endpoint];
  if (data !== undefined) args.push("--method", "POST", "--input", "-");
  const output = execFileSync("gh", args, { input: data === undefined ? undefined : JSON.stringify(data) });
  return raw ? output : JSON.parse(output);
}

function readReleaseManifest(archive) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "release-images-"));
  const filename = path.join(directory, "evidence.zip");
  try {
    fs.writeFileSync(filename, archive);
    const options = { encoding: "utf8", maxBuffer: 2048 };
    const entries = execFileSync("unzip", ["-Z1", filename], options);
    if (entries.trimEnd() !== "release.json") throw new Error("Unexpected release evidence contents");
    // Read the sole entry to stdout so archive paths never reach the filesystem.
    return JSON.parse(execFileSync("unzip", ["-p", filename, "release.json"], options));
  } finally {
    fs.rmSync(filename, { force: true });
    fs.rmdirSync(directory);
  }
}

function deployedFile(api, filename, revision) {
  return Buffer.from(api(`contents/${filename}?ref=${revision}`).content, "base64").toString("utf8");
}

function releaseApp(api, revision) {
  const { app } = JSON.parse(deployedFile(api, "deploy/production/app.json", revision));
  if (typeof app !== "string" || !/^[a-z0-9][a-z0-9._-]*$/.test(app)) {
    throw new Error("Invalid release application name");
  }
  return app;
}

function imageReference(owner, app, role, digest) {
  if (!digestPattern.test(digest)) throw new Error("Supply both image digests as sha256 references");
  return `ghcr.io/${owner}/${app}-${role}@${digest}`;
}

function releaseImages(api, readManifest, owner, payload) {
  const { run_id: runId, run_attempt: attempt, app, revision, release_id: releaseId } = payload;
  const query = new URLSearchParams({ name: `release-images-${attempt}` });
  const { artifacts } = api(`actions/runs/${runId}/artifacts?${query}`);
  if (!artifacts.length) return {};
  if (artifacts.length !== 1 || artifacts[0].size_in_bytes > 8192) {
    throw new Error("Unexpected release image evidence artifact");
  }
  const artifact = artifacts[0];
  if (artifact.expired) return {};
  const manifest = readManifest(api(`actions/artifacts/${artifact.id}/zip`, { raw: true }));
  if (manifest.app !== app || manifest.revision !== revision || manifest.id !== releaseId) {
    throw new Error("Release evidence does not match this run attempt");
  }
  const images = {};
  for (const role of roles) {
    const image = manifest[role];
    const digest = typeof image === "string" ? image.split("@").at(-1) : "";
    if (!digestPattern.test(digest) || image !== imageReference(owner, app, role, digest)) {
      throw new Error("Release evidence contains invalid image references");
    }
    images[role] = image;
  }
  return { images, artifact: artifact.id };
}

function promotion(api, readManifest, repository, event) {
  const [runId, attempt] = [event.workflow_run.id, event.workflow_run.run_attempt].map(String);
  if (![runId, attempt].every(value => numberPattern.test(value))) {
    throw new Error("Invalid deployment workflow run attempt");
  }
  const runPath = `actions/runs/${runId}/attempts/${attempt}`;
  const run = api(runPath);
  const owner = repository.split("/")[0].toLowerCase();
  if (run.path !== deployWorkflow ||
      run.head_branch !== "env-prod" ||
      !["push", "workflow_dispatch"].includes(run.event) ||
      run.head_repository?.full_name.toLowerCase() !== repository.toLowerCase() ||
      run.actor?.login.toLowerCase() !== owner ||
      run.triggering_actor?.login.toLowerCase() !== owner ||
      run.status !== "completed") return null;

  const revision = run.head_sha;
  if (!revisionPattern.test(revision)) throw new Error("Invalid promoted commit");
  // Older deploy revisions can still be retried.
  if (!deployedFile(api, deployWorkflow, revision).includes(evidenceStep)) return null;
  const app = releaseApp(api, revision);
  const { jobs } = api(`${runPath}/jobs`);
  const deploymentJob = jobs.find(job => job.name === "build-and-deploy");
  const activated = deploymentJob?.steps?.some(
    step => step.name === `Activate only ${app}` && step.conclusion === "success"
  ) ?? false;
  const payload = {
    app, revision, run_id: runId, run_attempt: attempt,
    release_id: `${revision}-${runId}-${attempt}`,
    images: {}, conclusion: run.conclusion, activation_confirmed: activated,
  };
  Object.assign(payload, releaseImages(api, readManifest, owner, payload));
  const { conclusion } = run;
  let state = "error";
  let description;
  if (conclusion === "success" && activated) {
    state = "success";
    description = "Activation and readiness passed";
  } else if (conclusion === "success") {
    description = "Activation and readiness were not confirmed";
  } else if (conclusion === "failure") {
    state = "failure";
    description = "Deployment workflow failed";
  } else {
    description = conclusion === "cancelled"
      ? "Deployment workflow cancelled" : `Deployment outcome: ${conclusion}`;
  }
  if (activated && state !== "success") description += " after activation";
  return { payload, state, description };
}

function rollback(api, repository, event, runId) {
  const { inputs } = event;
  if (String(inputs.restore_verified).toLowerCase() !== "true") {
    throw new Error("Confirm restored images and production readiness");
  }
  const releaseId = inputs.restored_release.trim();
  if (!/^[0-9a-f]{40}-[1-9][0-9]*-[1-9][0-9]*$/.test(releaseId)) {
    throw new Error("Use the ID of the restored release bundle");
  }
  const [revision, sourceRun, attempt] = releaseId.split("-");
  const app = releaseApp(api, revision);
  const owner = repository.split("/")[0].toLowerCase();
  const images = Object.fromEntries(roles.map(role => [
    role, imageReference(owner, app, role, inputs[`${role}_digest`]?.trim()),
  ]));
  return {
    payload: {
      app, revision, run_id: runId, release_id: releaseId, images,
      restored_from_run: sourceRun, restored_from_attempt: attempt, owner_verified: true,
    },
    state: "success",
    description: "Owner verified rollback and readiness",
  };
}

function writeDeployment(api, repositoryUrl, task, result) {
  const { artifact, ...payload } = result.payload;
  const { revision, run_id: runId, run_attempt: attempt } = payload;
  const runUrl = `${repositoryUrl}/actions/runs/${runId}`;
  payload.run_url = attempt ? `${runUrl}/attempts/${attempt}` : runUrl;
  if (artifact) payload.evidence_url = `${runUrl}/artifacts/${artifact}`;
  if (task === "rollback") {
    payload.restored_from_url =
      `${repositoryUrl}/actions/runs/${payload.restored_from_run}/attempts/${payload.restored_from_attempt}`;
  }

  // A replay can repair an interrupted status write. A new attempt gets its own record.
  const key = `jude:${task}:${runId}:${attempt ?? "restore"}`;
  const query = new URLSearchParams({ sha: revision, environment: "production", task: key });
  const deployments = api(`deployments?${query}`);
  if (deployments.length > 1) throw new Error("Multiple GitHub deployments match this attempt");
  const deployment = deployments[0] ?? api("deployments", { data: {
    ref: revision,
    task: key,
    environment: "production",
    production_environment: true,
    auto_merge: false,
    required_contexts: [],
    description: `${payload.app} production ${task}`,
    payload,
  } });
  const statusesPath = `deployments/${deployment.id}/statuses`;
  if (!deployments.length || !api(statusesPath).length) {
    api(statusesPath, { data: {
      state: result.state,
      description: result.description,
      log_url: payload.run_url,
      auto_inactive: false, // Completion events can arrive out of order.
    } });
  }
  return deployment;
}

function recordDeployment({ env = process.env, request = githubApi, readManifest = readReleaseManifest } = {}) {
  const event = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  const repository = env.GITHUB_REPOSITORY;
  const repositoryUrl = `${env.GITHUB_SERVER_URL}/${repository}`;
  const api = (endpoint, options) => request(`repos/${repository}/${endpoint}`, options);
  let task;
  let result;
  if (env.GITHUB_EVENT_NAME === "workflow_run") {
    task = "deploy";
    result = promotion(api, readManifest, repository, event);
    if (!result) {
      console.log("No authorized reporting-enabled production attempt to record");
      return;
    }
  } else if (env.GITHUB_EVENT_NAME === "workflow_dispatch") {
    task = "rollback";
    result = rollback(api, repository, event, env.GITHUB_RUN_ID);
  } else {
    throw new Error("Unsupported deployment reporting event");
  }

  const { images, revision } = result.payload;
  const missingEvidence = result.state === "success" && !Object.keys(images).length;
  if (missingEvidence) result.description = "Readiness passed; image evidence unavailable";
  const deployment = writeDeployment(api, repositoryUrl, task, result);
  const summary = [
    `[GitHub Deployment](${deployment.url}) for \`${revision}\``,
    "",
    result.description,
    ...Object.entries(images).map(([role, image]) => `- ${role}: \`${image}\``),
  ];
  fs.appendFileSync(env.GITHUB_STEP_SUMMARY, summary.join("\n") + "\n");
  if (missingEvidence) throw new Error(result.description);
}

if (require.main === module) {
  try {
    recordDeployment();
  } catch (error) {
    console.error(`Could not record production deployment: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { recordDeployment };
