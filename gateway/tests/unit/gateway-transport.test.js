const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

test('gateway transport isolates credentials and rejects unauthorized deployments before connecting', t => {
  const dir = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, 'gateway-transport-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sha = 'a'.repeat(40);
  const nginx = 'nginx@sha256:' + 'b'.repeat(64);
  const repo = 'VanillaIceCube/infrastructure';
  const ref = 'refs/heads/env-prod';
  const commands = {
    gh: `case "$4" in
      */git/ref/heads/env-prod) printf '{"object":{"sha":"%s"}}' "$FIXTURE_PROD_SHA" ;;
      */git/ref/heads/main) printf '{"object":{"sha":"%s"}}' "$FIXTURE_MAIN_SHA" ;;
      */compare/*) printf '{"status":"%s"}' "$FIXTURE_COMPARE_STATUS" ;;
      */git/commits/*) printf '{"tree":{"sha":"%s"}}' "\${4##*/}" ;;
      */contents/*) printf '{"sha":"%s"}' "\${4##*=}" ;;
      *) exit 1 ;;
    esac`,
    git: 'case "$1" in rev-parse) echo "$GITHUB_SHA";; archive) touch "${3#--output=}";; *) exit 1;; esac',
    'ssh-keyscan': 'echo "fixture.invalid ssh-ed25519 fixture-public"',
    'ssh-keygen': 'echo "256 SHA256:fixture gateway-host"',
    scp: 'touch "$HOME/remote-contact"; test "$(cat "$(dirname "$2")/key")" = fixture-key',
    ssh: `touch "$HOME/remote-contact"
      case "$4" in systemd-run*)
        id="$GITHUB_SHA-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
        printf '{"id":"%s","nginx":"%s","origin_ready":true,"edge_ready":true}\\n' "$id" '${nginx}'
        echo "Gateway launched $id"
      ;; esac`,
  };
  for (const [name, command] of Object.entries(commands)) {
    const tokenCheck = name === 'gh' ? 'test "$GH_TOKEN" = fixture-token' : 'test -z "${GH_TOKEN+x}"';
    const script = ['#!/bin/sh', 'set -eu', 'test -z "${DEPLOY_SSH_KEY+x}"', tokenCheck, command];
    fs.writeFileSync(path.join(dir, name), script.join('\n') + '\n', { mode: 0o700 });
  }
  const env = {
    PATH: dir + path.delimiter + process.env.PATH, HOME: dir, TMPDIR: dir,
    GH_TOKEN: 'fixture-token', DEPLOY_SSH_KEY: 'fixture-key', GATEWAY_DEPLOY_ENABLED: 'true',
    DEPLOY_HOST: 'fixture.invalid', DEPLOY_PORT: '22', DEPLOY_USER: 'operator', DEPLOY_HOST_FINGERPRINT: 'SHA256:fixture',
    GITHUB_REPOSITORY: repo, GITHUB_REF: ref, GITHUB_SHA: sha, GITHUB_EVENT_NAME: 'push',
    GITHUB_ACTOR: 'VanillaIceCube', GITHUB_TRIGGERING_ACTOR: 'VanillaIceCube',
    GITHUB_WORKFLOW_REF: repo + '/.github/workflows/ci-deploy.yml@' + ref, GITHUB_WORKFLOW_SHA: sha,
    GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1',
    GATEWAY_EVIDENCE_PATH: path.join(dir, 'evidence', 'release.json'),
    FIXTURE_PROD_SHA: sha, FIXTURE_MAIN_SHA: sha, FIXTURE_COMPARE_STATUS: 'identical',
  };
  function transport(args, environment) {
    return spawnSync('python3', ['gateway/scripts/gateway_transport.py', ...args], { env: environment, encoding: 'utf8', timeout: 15000 });
  }
  for (const args of [['authorize'], []]) {
    const result = transport(args, env);
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    if (!args.length) {
      assert.match(result.stdout, /Gateway launched from reviewed source/);
      assert.deepEqual(JSON.parse(fs.readFileSync(env.GATEWAY_EVIDENCE_PATH, 'utf8')), {
        id: sha + '-1-1', nginx, origin_ready: true, edge_ready: true,
      });
    } else {
      assert.equal(fs.existsSync(env.GATEWAY_EVIDENCE_PATH), false);
    }
  }

  const contact = path.join(dir, 'remote-contact');
  const unavailablePath = transport([], { ...env, GATEWAY_EVIDENCE_PATH: path.join(contact, 'release.json') });
  assert.equal(unavailablePath.status, 0, unavailablePath.stderr);
  assert.match(unavailablePath.stdout, /Could not save verified gateway deployment evidence/);
  fs.unlinkSync(contact);
  const otherSha = 'b'.repeat(40);
  const rejected = [
    [{ GATEWAY_DEPLOY_ENABLED: 'false' }, 'Gateway deployment is disabled'],
    [{ GATEWAY_DEPLOY_ENABLED: undefined }, 'Gateway deployment is disabled'],
    [{ GITHUB_WORKFLOW_REF: repo + '/.github/workflows/other.yml@' + ref }, 'Only the promoted gateway workflow may deploy'],
    [{ GITHUB_ACTOR: 'contributor' }, 'Only the owner may authorize'],
    [{ GITHUB_TRIGGERING_ACTOR: 'contributor' }, 'Only the owner may authorize'],
    [{ FIXTURE_PROD_SHA: otherSha }, 'Promotion advanced'],
    [{ FIXTURE_MAIN_SHA: otherSha, FIXTURE_COMPARE_STATUS: 'diverged' }, 'Promotion must belong to reviewed main history'],
    [{ GITHUB_WORKFLOW_SHA: otherSha }, 'Executing workflow differs'],
    [{ DEPLOY_HOST_FINGERPRINT: 'SHA256:other' }, 'Expected one SSH host key matching the configured fingerprint'],
  ];
  for (const [overrides, message] of rejected) {
    const result = transport([], { ...env, ...overrides });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.stderr.includes(message), result.stderr);
    assert.equal(fs.existsSync(contact), false, `Unexpected SSH or SCP call for ${message}`);
  }
});
