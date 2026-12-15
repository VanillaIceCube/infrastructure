"use strict";

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const deployWorkflow = ".github/workflows/ci-deploy.yml";
const gatewayRepository = "vanillaicecube/infrastructure";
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

function releaseConfig(api, revision) {
  const { content } = api(`contents/deploy/production/app.json?ref=${revision}`);
  const config = JSON.parse(Buffer.from(content, "base64").toString("utf8"));
  if (typeof config.app !== "string" || !/^[a-z0-9][a-z0-9._-]*$/.test(config.app)) {
    throw new Error("Invalid release application name");
  }
  return config;
}

function imageReference(owner, app, role, digest) {
  if (!digestPattern.test(digest)) throw new Error("Supply both image digests as sha256 references");
  return `ghcr.io/${owner}/${app}-${role}@${digest}`;
}

function attemptEvidence(api, readManifest, runId, name) {
  const query = new URLSearchParams({ name });
  const { artifacts } = api(`actions/runs/${runId}/artifacts?${query}`);
  if (!artifacts.length) return null;
  if (artifacts.length !== 1 || artifacts[0].size_in_bytes > 8192) {
    throw new Error("Unexpected release image evidence artifact");
  }
  const artifact = artifacts[0];
  if (artifact.expired) return null;
  const manifest = readManifest(api(`actions/artifacts/${artifact.id}/zip`, { raw: true }));
  return { manifest, artifact: artifact.id };
}

function releaseImages(api, readManifest, owner, payload) {
  const { run_id: runId, run_attempt: attempt, app, revision, release_id: releaseId } = payload;
  const evidence = attemptEvidence(api, readManifest, runId, `release-images-${attempt}`);
  if (!evidence) return {};
  const { manifest, artifact } = evidence;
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
  return { images, artifact };
}

function gatewayEvidence(api, readManifest, payload) {
  const evidence = attemptEvidence(api, readManifest, payload.run_id, `gateway-release-${payload.run_attempt}`);
  if (!evidence) return {};
  const { manifest, artifact } = evidence;
  if (manifest.id !== payload.release_id ||
      !/^nginx@sha256:[0-9a-f]{64}$/.test(manifest.nginx) ||
      typeof manifest.origin_ready !== "boolean" || typeof manifest.edge_ready !== "boolean") {
    console.warn("Invalid gateway evidence for this run attempt");
    return {};
  }
  return {
    images: { nginx: manifest.nginx },
    readiness: { loopback_origin: manifest.origin_ready, public_edge: manifest.edge_ready },
    artifact,
  };
}

function activation(api, runPath, app, gateway) {
  const { jobs } = api(`${runPath}/jobs`);
  const job = jobs.find(job => job.name === (gateway ? "deploy" : "build-and-deploy"));
  const passed = name => job?.steps?.find(step => step.name === name && step.conclusion === "success");
  return {
    authorized: !gateway || Boolean(passed("Authorize reviewed gateway deployment")),
    step: passed(gateway ? "Launch the gateway" : `Activate only ${app}`),
  };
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
  const gateway = repository.toLowerCase() === gatewayRepository;
  const config = gateway ? { app: "gateway" } : releaseConfig(api, revision);
  if (!gateway && config.workflow?.deployment_records !== true) return null;
  const { app } = config;
  const { authorized, step } = activation(api, runPath, app, gateway);
  if (!authorized) return null;
  const activated = Boolean(step);
  const payload = {
    app, revision, run_id: runId, run_attempt: attempt,
    release_id: `${revision}-${runId}-${attempt}`,
    images: {}, conclusion: run.conclusion, activation_confirmed: activated,
  };
  if (gateway) {
    if (activated) Object.assign(payload, gatewayEvidence(api, readManifest, payload));
  } else {
    Object.assign(payload, releaseImages(api, readManifest, owner, payload));
  }
  const { conclusion } = run;
  let state = "error";
  let description;
  if (conclusion === "success" && activated && gateway) {
    if (payload.readiness?.loopback_origin && payload.readiness.public_edge) {
      state = "success";
      description = "Gateway activated and origin and edge readiness passed";
    } else {
      description = payload.readiness ? "Gateway readiness checks did not both pass" :
        "Verified gateway image and readiness evidence unavailable";
    }
  } else if (conclusion === "success" && activated) {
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
  if (activated && conclusion !== "success") description += " after activation";
  if (state === "success") payload.effective_at = step.completed_at;
  return { payload, state, description };
}

function rollback(api, repository, event, runId) {
  const { inputs } = event;
  if (String(inputs.restore_verified).toLowerCase() !== "true") {
    throw new Error("Confirm restored images and production readiness");
  }
  if (repository.toLowerCase() === gatewayRepository) {
    const revision = inputs.restored_revision?.trim();
    const digest = inputs.nginx_digest?.trim();
    if (!revisionPattern.test(revision) || !digestPattern.test(digest)) {
      throw new Error("Supply the restored gateway commit and verified NGINX digest");
    }
    return {
      payload: {
        app: "gateway", revision, run_id: runId, images: { nginx: `nginx@${digest}` },
        readiness: { loopback_origin: true, public_edge: true }, owner_verified: true,
      },
      state: "success",
      description: "Owner verified gateway rollback and origin and edge readiness",
    };
  }
  const releaseId = inputs.restored_release.trim();
  if (!/^[0-9a-f]{40}-[1-9][0-9]*-[1-9][0-9]*$/.test(releaseId)) {
    throw new Error("Use the ID of the restored release bundle");
  }
  const [revision, sourceRun, attempt] = releaseId.split("-");
  const { app } = releaseConfig(api, revision);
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

// Read the latest status in batches, even when most of the history is inactive.
function activeProductionIds(request, repository) {
  const [owner, repo] = repository.split("/");
  const query = `query($owner:String!, $repo:String!, $after:String) {
    repository(owner:$owner, name:$repo) {
      deployments(environments:["production"], first:100, after:$after) {
        pageInfo { hasNextPage endCursor }
        nodes { databaseId task latestStatus { state } }
      }
    }
  }`;
  const ids = [];
  let after;
  do {
    const response = request("graphql", { data: { query, variables: { owner, repo, after } } });
    if (response.errors) throw new Error("Could not read production deployment history");
    const { nodes, pageInfo } = response.data.repository.deployments;
    for (const node of nodes) {
      if (node.latestStatus?.state === "SUCCESS" && /^jude:(deploy|rollback):/.test(node.task)) {
        ids.push(node.databaseId);
      }
    }
    after = pageInfo.hasNextPage ? pageInfo.endCursor : null;
  } while (after);
  return ids;
}

function effectiveTime(api, deployment, app) {
  const { payload, task, sha } = deployment;
  if (deployment.production_environment !== true || deployment.environment !== "production" ||
      deployment.creator?.login !== "github-actions[bot]" || payload?.app !== app ||
      payload.revision !== sha || !numberPattern.test(payload.run_id)) {
    throw new Error(`Unexpected production deployment ${deployment.id}`);
  }
  const { run_id: runId, run_attempt: attempt } = payload;
  let time = payload.effective_at;
  // Older records predate effective_at. Recover the original event, even on reporter retries.
  if (task === `jude:rollback:${runId}:restore` && payload.owner_verified === true) {
    time ??= api(`actions/runs/${runId}`).created_at;
  } else if (task === `jude:deploy:${runId}:${attempt}` && numberPattern.test(attempt) &&
             payload.activation_confirmed === true && payload.conclusion === "success") {
    if (!time) {
      const { authorized, step } = activation(api, `actions/runs/${runId}/attempts/${attempt}`, app, app === "gateway");
      if (authorized) time = step?.completed_at;
    }
  } else {
    throw new Error(`Unverified production deployment ${deployment.id}`);
  }
  const timestamp = Date.parse(time);
  if (!Number.isFinite(timestamp)) throw new Error(`Missing verification time for ${deployment.id}`);
  return timestamp;
}

function reconcileProduction(api, ids, reported, app) {
  if (!ids.includes(reported.id)) throw new Error("Reported success is missing from production history");
  const active = ids.map(id => {
    const deployment = id === reported.id ? reported : api(`deployments/${id}`);
    return { deployment, time: effectiveTime(api, deployment, app) };
  });
  active.sort((a, b) => b.time - a.time);
  const [current, ...older] = active;
  if (current.time === older[0]?.time) throw new Error("Ambiguous production activation order");

  // Only a durable, strictly newer success can retire another record. Concurrent
  // reports may observe different snapshots, but neither can retire a newer release.
  for (const { deployment } of older) {
    const statusesPath = `deployments/${deployment.id}/statuses`;
    const [latest] = api(`${statusesPath}?per_page=1`);
    if (latest?.state !== "success") continue;
    api(statusesPath, { data: {
      state: "inactive",
      description: `Superseded by production deployment ${current.deployment.id}`,
      log_url: latest.log_url || deployment.payload.run_url,
      auto_inactive: false,
    } });
  }
}

function writeDeployment(api, repositoryUrl, task, result) {
  const { artifact, ...payload } = result.payload;
  const { revision, run_id: runId, run_attempt: attempt } = payload;
  const runUrl = `${repositoryUrl}/actions/runs/${runId}`;
  payload.run_url = attempt ? `${runUrl}/attempts/${attempt}` : runUrl;
  if (artifact) payload.evidence_url = `${runUrl}/artifacts/${artifact}`;
  if (payload.restored_from_run) {
    payload.restored_from_url =
      `${repositoryUrl}/actions/runs/${payload.restored_from_run}/attempts/${payload.restored_from_attempt}`;
  }
  if (payload.app === "gateway") {
    payload.image_source_url = `${repositoryUrl}/blob/${revision}/compose.yml`;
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
  const previous = deployments.length ? api(statusesPath)[0] : null;
  if (!previous) {
    api(statusesPath, { data: {
      state: result.state,
      description: result.description,
      log_url: payload.run_url,
      auto_inactive: false, // Completion events can arrive out of order.
    } });
  }
  return { deployment, evidenceUrl: payload.evidence_url, state: previous?.state ?? result.state };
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
    // Dispatch time is stable across reruns and independent of the restored commit.
    result.payload.effective_at = api(`actions/runs/${env.GITHUB_RUN_ID}`).created_at;
  } else {
    throw new Error("Unsupported deployment reporting event");
  }

  const { images, revision } = result.payload;
  const missingEvidence = result.state === "success" && !Object.keys(images).length;
  if (missingEvidence) result.description = "Readiness passed; image evidence unavailable";
  if (result.state === "success" && !Number.isFinite(Date.parse(result.payload.effective_at))) {
    throw new Error("Missing production verification time");
  }
  const { deployment, evidenceUrl, state } = writeDeployment(api, repositoryUrl, task, result);
  if (state === "success" && result.state === "success") {
    reconcileProduction(api, activeProductionIds(request, repository), deployment, result.payload.app);
  }
  const summary = [
    `[GitHub Deployment](${deployment.url}) for \`${revision}\``,
    "",
    result.description,
    ...Object.entries(images).map(([role, image]) => `- ${role}: \`${image}\``),
  ];
  if (result.payload.app === "gateway" && evidenceUrl) {
    summary.push("", `[Verified gateway evidence](${evidenceUrl})`);
  }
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
