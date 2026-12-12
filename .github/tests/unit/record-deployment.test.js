"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { recordDeployment } = require("../../scripts/record-deployment");

const repository = "Owner/fullstack-template";
const app = "fullstacktemplate";
const revision = "a".repeat(40);
const restoredRevision = "d".repeat(40);
const digests = { backend: "sha256:" + "b".repeat(64), frontend: "sha256:" + "c".repeat(64) };
const nginx = "nginx@sha256:" + "e".repeat(64);
const images = Object.fromEntries(Object.entries(digests).map(
  ([role, digest]) => [role, `ghcr.io/owner/${app}-${role}@${digest}`]
));

function fixture(t, { repo = repository, application = app } = {}) {
  const gateway = repo === "VanillaIceCube/infrastructure";
  const owner = repo.split("/")[0];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "report-deployment-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = {
    GITHUB_EVENT_PATH: path.join(dir, "event.json"),
    GITHUB_EVENT_NAME: "workflow_run",
    GITHUB_REPOSITORY: repo,
    GITHUB_SERVER_URL: "https://github.test",
    GITHUB_RUN_ID: "48",
    GITHUB_STEP_SUMMARY: path.join(dir, "summary.md"),
  };
  const event = { workflow_run: { id: 12, run_attempt: 1 } };
  const run = {
    path: ".github/workflows/ci-deploy.yml",
    head_sha: revision,
    head_branch: "env-prod",
    head_repository: { full_name: repo },
    actor: { login: owner },
    triggering_actor: { login: owner },
    event: "push",
    status: "completed",
    conclusion: "success",
  };
  const deployments = [];
  const statuses = [];
  const settings = {
    activatedAt: "2026-12-10T08:00:00Z", dispatchedAt: "2026-12-10T09:00:00Z",
    activation: "success", hasArtifact: true, reporting: true,
    imageNames: Object.fromEntries(Object.entries(digests).map(
      ([role, digest]) => [role, `ghcr.io/${owner.toLowerCase()}/${application}-${role}@${digest}`]
    )),
    authorization: "success", readiness: { origin_ready: true, edge_ready: true }, nginx,
  };
  const jsonContents = value => ({ content: Buffer.from(value).toString("base64") });

  function request(endpoint, { data, raw } = {}) {
    if (endpoint === "graphql") {
      assert.match(data.query, /environments:\["production"\]/);
      assert.equal(data.variables.repo, repo.split("/")[1]);
      assert.equal(data.variables.owner, owner);
      const offset = Number(data.variables.after ?? 0);
      const nodes = deployments.slice(offset, offset + 1).map(({ id, task }) => ({
        databaseId: id, task, latestStatus: { state: statuses[id - 1]?.[0]?.state.toUpperCase() },
      }));
      const pageInfo = { hasNextPage: offset + 1 < deployments.length, endCursor: String(offset + 1) };
      return { data: { repository: { deployments: { nodes, pageInfo } } } };
    }
    const prefix = `repos/${repo}/`;
    assert.ok(endpoint.startsWith(prefix));
    const [route, queryString] = endpoint.slice(prefix.length).split("?");
    const query = new URLSearchParams(queryString);
    const attempt = event.workflow_run.run_attempt;
    if (route === "actions/runs/48") return { created_at: settings.dispatchedAt };
    const runId = event.workflow_run.id;
    if (route === `actions/runs/${runId}/attempts/${attempt}`) return run;
    if (/^actions\/runs\/\d+\/attempts\/\d+\/jobs$/.test(route)) {
      const completed_at = settings.jobTimes?.[route] ?? settings.activatedAt;
      if (gateway) {
        return { jobs: [{ name: "deploy", steps: [
          { name: "Authorize reviewed gateway deployment", conclusion: settings.authorization },
          { name: "Launch the gateway", conclusion: settings.activation, completed_at },
        ] }] };
      }
      return { jobs: settings.activation === null ? [] : [{
        name: "build-and-deploy",
        steps: [{ name: `Activate only ${application}`, conclusion: settings.activation, completed_at }],
      }] };
    }
    if (route === "contents/deploy/production/app.json") {
      assert.equal(gateway, false);
      assert.equal(query.get("ref"), env.GITHUB_EVENT_NAME === "workflow_dispatch" ? restoredRevision : revision);
      return jsonContents(JSON.stringify({ app: application, workflow: { deployment_records: settings.reporting } }));
    }
    if (route === `actions/runs/${runId}/artifacts`) {
      assert.equal(query.get("name"), `${gateway ? "gateway-release" : "release-images"}-${attempt}`);
      return { artifacts: settings.hasArtifact ? [{ id: 106, size_in_bytes: 500, expired: false }] : [] };
    }
    if (route === "actions/artifacts/106/zip") {
      assert.equal(raw, true);
      const id = `${revision}-${runId}-${settings.evidenceAttempt ?? attempt}`;
      const manifest = gateway ? { id, nginx: settings.nginx, ...settings.readiness } :
        { app: application, revision, id, ...settings.imageNames };
      return Buffer.from(JSON.stringify(manifest));
    }
    if (/^deployments\/\d+$/.test(route)) return deployments[Number(route.split("/")[1]) - 1];
    if (route === "deployments") {
      if (data) {
        const id = deployments.length + 1;
        const deployment = { ...data, id, sha: data.ref, creator: { login: "github-actions[bot]" },
          url: `https://api.github.test/deployments/${id}` };
        deployments.push(deployment);
        return deployment;
      }
      return deployments.filter(item => item.ref === query.get("sha") &&
        item.task === query.get("task") && item.environment === query.get("environment"));
    }
    const statusRoute = route.match(/^deployments\/(\d+)\/statuses$/);
    assert.ok(statusRoute, `Unexpected API request ${endpoint}`);
    const index = Number(statusRoute[1]) - 1;
    statuses[index] ??= [];
    if (data) {
      if (settings.failStatus) throw new Error("Interrupted GitHub status write");
      if (settings.failInactive && data.state === "inactive") throw new Error("Interrupted retirement");
      statuses[index].unshift(data);
    }
    return statuses[index];
  }

  function report() {
    fs.writeFileSync(env.GITHUB_EVENT_PATH, JSON.stringify(event));
    recordDeployment({ env, request, readManifest: buffer => JSON.parse(buffer) });
  }
  return { env, event, run, deployments, statuses, settings, report };
}

test("records the app's configured image name, readiness, and exact attempt", t => {
  const { deployments, statuses, env, report } = fixture(t);
  report();
  const [deployment] = deployments;
  assert.equal(deployment.ref, revision);
  assert.equal(deployment.environment, "production");
  assert.equal(deployment.production_environment, true);
  assert.equal(deployment.payload.app, app);
  assert.deepEqual(deployment.payload.images, images);
  assert.match(deployment.payload.evidence_url, /\/actions\/runs\/12\/artifacts\/106$/);
  assert.equal(statuses[0][0].state, "success");
  assert.match(statuses[0][0].log_url, /\/actions\/runs\/12\/attempts\/1$/);
  assert.ok(fs.readFileSync(env.GITHUB_STEP_SUMMARY, "utf8").includes(deployment.url));
});

test("records failure, cancellation and a successful retry separately", t => {
  const { event, run, statuses, settings, report } = fixture(t);
  run.conclusion = settings.activation = "failure";
  report();
  assert.equal(statuses[0][0].state, "failure");

  event.workflow_run.run_attempt = 2;
  run.conclusion = "cancelled";
  settings.activation = null;
  settings.hasArtifact = false;
  report();
  assert.equal(statuses[1][0].state, "error");
  assert.match(statuses[1][0].description, /cancelled/);

  event.workflow_run.run_attempt = 3;
  run.conclusion = settings.activation = "success";
  settings.hasArtifact = true;
  report();
  assert.equal(statuses[2][0].state, "success");
  assert.match(statuses[2][0].log_url, /\/attempts\/3$/);
});

test("replaying a reporter run repairs an interrupted status write", t => {
  const { deployments, statuses, settings, report } = fixture(t);
  settings.failStatus = true;
  assert.throws(report, /Interrupted GitHub status write/);
  settings.failStatus = false;
  report();
  report();
  assert.equal(deployments.length, 1);
  assert.equal(statuses[0].length, 1);
});

test("workflow success without confirmed host activation is an error", t => {
  const { statuses, settings, report } = fixture(t);
  settings.activation = "skipped";
  report();
  assert.equal(statuses[0][0].state, "error");
});

test("ignores promotions from revisions with deployment reporting disabled or unset", t => {
  const { deployments, settings, report } = fixture(t);
  for (const reporting of [false, undefined]) {
    settings.reporting = reporting;
    report();
  }
  assert.deepEqual(deployments, []);
});

test("ignores attempts from another branch, workflow, or retrying actor", t => {
  const { run, deployments, report } = fixture(t);
  for (const [key, value] of Object.entries({
    head_branch: "main", path: ".github/workflows/different.yml", triggering_actor: { login: "Other" },
  })) {
    const original = run[key];
    run[key] = value;
    report();
    run[key] = original;
  }
  assert.deepEqual(deployments, []);
});

test("rejects image evidence from a different run attempt", t => {
  const { deployments, settings, report } = fixture(t);
  settings.evidenceAttempt = 2;
  assert.throws(report, /does not match this run attempt/);
  assert.deepEqual(deployments, []);
});

test("rejects image evidence named for the repository slug", t => {
  const { deployments, settings, report } = fixture(t);
  settings.imageNames.backend = `ghcr.io/${repository.toLowerCase()}-backend@${digests.backend}`;
  assert.throws(report, /invalid image references/);
  assert.deepEqual(deployments, []);
});

test("records an owner-verified rollback at the restored revision", t => {
  const { env, event, deployments, statuses, settings, report } = fixture(t);
  env.GITHUB_EVENT_NAME = "workflow_dispatch";
  settings.reporting = undefined;
  event.inputs = {
    restored_release: `${restoredRevision}-17-2`,
    backend_digest: digests.backend,
    frontend_digest: digests.frontend,
    restore_verified: "false",
  };
  assert.throws(report, /Confirm restored images and production readiness/);
  assert.deepEqual(deployments, []);

  event.inputs.restore_verified = "true";
  report();
  assert.equal(deployments[0].ref, restoredRevision);
  assert.deepEqual(deployments[0].payload.images, images);
  assert.match(deployments[0].payload.restored_from_url, /\/17\/attempts\/2$/);
  assert.match(statuses[0][0].log_url, /\/runs\/48$/);
  assert.equal(statuses[0][0].state, "success");
});

for (const application of ["notoli", "macromapper", "mera-mera-no-mi-chest"]) {
  test(`keeps two-image deployment records for ${application}`, t => {
    const { deployments, settings, statuses, report } = fixture(t, { repo: `VanillaIceCube/${application}`, application });
    report();
    assert.equal(deployments[0].payload.app, application);
    assert.deepEqual(deployments[0].payload.images, settings.imageNames);
    assert.equal(statuses[0][0].state, "success");
  });
}

const gatewayOptions = { repo: "VanillaIceCube/infrastructure" };

for (const [kind, options] of [["app", {}], ["gateway", gatewayOptions]]) {
  test(`${kind} keeps the current success through failure and cancellation, then activates a verified retry`, t => {
    const { event, run, statuses, settings, report } = fixture(t, options);
    report();
    const original = statuses[0][0];
    event.workflow_run.id = 13;
    for (const conclusion of ["failure", "cancelled"]) {
      run.conclusion = conclusion;
      report();
      assert.deepEqual(statuses[0], [original]);
      event.workflow_run.run_attempt++;
    }
    run.conclusion = "success";
    settings.activatedAt = "2026-12-10T08:30:00Z";
    report();
    report();
    assert.deepEqual(statuses.map(history => history.map(status => status.state)),
      [["inactive", "success"], ["failure"], ["error"], ["success"]]);
    assert.equal(statuses[0][0].log_url, original.log_url);
    assert.equal(statuses[0][0].auto_inactive, false);
    assert.match(statuses[3][0].log_url, /13\/attempts\/3$/);
  });

  test(`${kind} orders a rollback by verification, even with late reports and replays`, t => {
    const { env, event, deployments, statuses, settings, report } = fixture(t, options);
    report();
    env.GITHUB_EVENT_NAME = "workflow_dispatch";
    event.inputs = {
      restored_revision: restoredRevision, nginx_digest: nginx.split("@")[1],
      restored_release: `${restoredRevision}-17-2`, restore_verified: "true",
      backend_digest: digests.backend, frontend_digest: digests.frontend,
    };
    report();
    assert.equal(deployments[1].sha, restoredRevision);
    assert.equal(deployments[1].payload.effective_at, settings.dispatchedAt);
    delete deployments[1].payload.effective_at; // Legacy rollback records use the original dispatch.
    env.GITHUB_EVENT_NAME = "workflow_run";
    report(); // Replaying the retired attempt must never revive it.
    event.workflow_run.id = 99;
    settings.activatedAt = "2026-12-10T08:45:00Z";
    report();
    assert.deepEqual(statuses.map(history => history.map(status => status.state)),
      [["inactive", "success"], ["success"], ["inactive", "success"]]);

    event.workflow_run.id = 12;
    event.workflow_run.run_attempt = 2;
    settings.activatedAt = "2026-12-10T10:00:00Z";
    report();
    env.GITHUB_EVENT_NAME = "workflow_dispatch";
    report();
    assert.deepEqual(statuses.map(history => history[0].state), ["inactive", "inactive", "inactive", "success"]);
    assert.match(statuses[1][0].log_url, /runs\/48$/);
  });
}

test("a replay repairs interrupted retirement across pages and recovers legacy activation times", t => {
  const { event, deployments, statuses, settings, report } = fixture(t);
  report();
  delete deployments[0].payload.effective_at;
  settings.jobTimes = { "actions/runs/12/attempts/1/jobs": settings.activatedAt };
  settings.activatedAt = "2026-12-10T08:30:00Z";
  event.workflow_run.run_attempt++;
  settings.failInactive = true;
  assert.throws(report, /Interrupted retirement/);
  assert.deepEqual(statuses.map(history => history[0].state), ["success", "success"]);
  settings.failInactive = false;
  report();
  report();
  assert.deepEqual(statuses.map(history => history.map(status => status.state)), [["inactive", "success"], ["success"]]);
});

test("repairing an older success after a newer promotion retires only the late record", t => {
  const { event, statuses, settings, report } = fixture(t);
  settings.failStatus = true;
  assert.throws(report, /Interrupted GitHub status write/);
  settings.failStatus = false;
  event.workflow_run.id = 11; // A lower run ID can activate later.
  settings.activatedAt = "2026-12-10T10:00:00Z";
  report();
  event.workflow_run.id = 12;
  settings.activatedAt = "2026-12-10T08:00:00Z";
  report();
  report();
  assert.deepEqual(statuses.map(history => history.map(status => status.state)),
    [["inactive", "success"], ["success"]]);
  assert.match(statuses[1][0].log_url, /11\/attempts\/1$/);
});

test("missing or tied verification times never retire the serving release", t => {
  const { event, deployments, statuses, settings, report } = fixture(t);
  report();
  event.workflow_run.run_attempt++;
  const original = settings.activatedAt;
  settings.activatedAt = null;
  assert.throws(report, /Missing production verification time/);
  assert.equal(deployments.length, 1);
  settings.activatedAt = original;
  assert.throws(report, /Ambiguous production activation order/);
  assert.equal(statuses[0][0].state, "success");
});

test("leaves unrelated deployment history untouched and fails closed on inconsistent evidence", t => {
  const { event, deployments, statuses, settings, report } = fixture(t);
  report();
  deployments[0].task = "deploy";
  event.workflow_run.id++;
  settings.activatedAt = "2026-12-10T09:00:00Z";
  report();
  assert.equal(statuses[0][0].state, "success");
  deployments[1].payload.revision = restoredRevision;
  event.workflow_run.id++;
  settings.activatedAt = "2026-12-10T10:00:00Z";
  assert.throws(report, /Unexpected production deployment/);
  assert.equal(statuses[1][0].state, "success");
});

test("the gateway reporter records an authorized failure, cancellation and verified retry", t => {
  const { deployments, statuses, run, event, settings, report } = fixture(t, gatewayOptions);
  run.conclusion = settings.activation = "failure";
  report();
  assert.equal(statuses[0][0].state, "failure");
  assert.deepEqual(deployments[0].payload.images, {});

  event.workflow_run.run_attempt = 2;
  run.conclusion = settings.activation = "cancelled";
  report();
  assert.equal(statuses[1][0].state, "error");
  assert.match(statuses[1][0].description, /cancelled/);

  event.workflow_run.run_attempt = 3;
  run.conclusion = settings.activation = "success";
  settings.failStatus = true;
  assert.throws(report, /Interrupted GitHub status write/);
  settings.failStatus = false;
  report();
  report();
  assert.equal(deployments.length, 3);
  assert.equal(statuses[2].length, 1);
  assert.equal(statuses[2][0].state, "success");
  assert.match(statuses[2][0].log_url, /\/runs\/12\/attempts\/3$/);
  const { ref, payload } = deployments[2];
  assert.equal(ref, revision);
  assert.deepEqual(payload.images, { nginx });
  assert.deepEqual(payload.readiness, { loopback_origin: true, public_edge: true });
  assert.match(payload.evidence_url, /\/runs\/12\/artifacts\/106$/);
});

test("the gateway cannot report success with either readiness check missing or skipped", t => {
  const { event, settings, statuses, report } = fixture(t, gatewayOptions);
  for (const [index, skippedCheck] of ["origin_ready", "edge_ready"].entries()) {
    event.workflow_run.run_attempt = index + 1;
    settings.readiness[skippedCheck] = false;
    report();
    assert.equal(statuses[index][0].state, "error");
    settings.readiness[skippedCheck] = true;
  }
  event.workflow_run.run_attempt = 3;
  settings.hasArtifact = false;
  report();
  assert.equal(statuses[2][0].state, "error");
  assert.match(statuses[2][0].description, /evidence unavailable/);
});

test("the gateway ignores attempts that did not pass authorization and excludes mismatched evidence", t => {
  const { deployments, run, settings, statuses, report } = fixture(t, gatewayOptions);
  settings.authorization = "failure";
  report();
  settings.authorization = "success";
  run.triggering_actor = { login: "SomeoneElse" };
  report();
  assert.deepEqual(deployments, []);
  run.triggering_actor = run.actor;
  settings.evidenceAttempt = 2;
  report();
  assert.deepEqual(deployments[0].payload.images, {});
  assert.equal(statuses[0][0].state, "error");
});

test("the owner can record a verified gateway rollback at the restored commit", t => {
  const { env, event, deployments, statuses, report } = fixture(t, gatewayOptions);
  env.GITHUB_EVENT_NAME = "workflow_dispatch";
  event.inputs = {
    restored_revision: restoredRevision,
    nginx_digest: nginx.split("@")[1],
    restore_verified: "false",
  };
  assert.throws(report, /Confirm restored images and production readiness/);
  event.inputs.restore_verified = "true";
  const digest = event.inputs.nginx_digest;
  event.inputs.nginx_digest = "nginx:latest";
  assert.throws(report, /Supply the restored gateway commit/);
  assert.deepEqual(deployments, []);
  event.inputs.nginx_digest = digest;
  report();
  report();
  assert.equal(deployments.length, 1);
  assert.equal(deployments[0].ref, restoredRevision);
  assert.deepEqual(deployments[0].payload.images, { nginx });
  assert.equal(deployments[0].payload.owner_verified, true);
  assert.match(deployments[0].payload.image_source_url, new RegExp(`/blob/${restoredRevision}/compose.yml$`));
  assert.equal(statuses[0][0].state, "success");
});

test("the reusable workflow checks out its own revision and runs the GitHub reporter", () => {
  const workflow = fs.readFileSync(path.join(__dirname, "../../workflows/ci-record-deployment.yml"), "utf8");
  assert.match(workflow, /workflow_call:/);
  assert.match(workflow, /workflows: \[Deploy gateway\]\s+branches: \[env-prod\]\s+types: \[completed\]/);
  assert.match(workflow, /workflow_dispatch:\s+inputs:\s+restored_revision:/);
  assert.match(workflow, /repository: \$\{\{ job\.workflow_repository \}\}/);
  assert.match(workflow, /ref: \$\{\{ job\.workflow_sha \}\}/);
  assert.match(workflow, /run: node \.github\/scripts\/record-deployment\.js/);
  assert.match(workflow, /deployments: write/);
  assert.match(workflow, /github\.triggering_actor == github\.repository_owner/);
  assert.match(workflow, /github\.event\.inputs\.restore_verified == 'true'/);
  assert.doesNotMatch(workflow, /secrets\./);
});
