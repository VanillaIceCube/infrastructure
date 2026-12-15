const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');

const notoli = 'notoli.judeandrewalaba.com';
const macromapper = 'macromapper.judeandrewalaba.com';
const sabo = 'sabo.judeandrewalaba.com';
function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 120_000 }).trim();
}

test('gateway configuration, forwarding and exact proxy trust', async t => {
  const root = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, 'gateway-check-'));
  const cleanups = [() => fs.rmSync(root, { recursive: true, force: true })];
  t.after(() => {
    const errors = [];
    for (const cleanup of cleanups.reverse()) {
      try { cleanup(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, 'Gateway fixture cleanup failed');
  });

  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=ci.invalid',
    '-addext', `subjectAltName=DNS:${notoli},DNS:${macromapper},DNS:${sabo}`, '-days', '1', '-keyout', path.join(root, 'origin.key'),
    '-out', path.join(root, 'origin.pem')], { stdio: 'pipe' });
  const archive = path.join(root, 'source.tar');
  const staged = path.join(root, 'config');
  fs.mkdirSync(staged, { mode: 0o700 });
  execFileSync('tar', ['-cf', archive, 'compose.yml', 'gateway/nginx']);
  execFileSync('python3', ['-c', [
    'import sys', 'from pathlib import Path', 'from gateway_release import unpack',
    'unpack(Path(sys.argv[1]), Path(sys.argv[2]))',
  ].join('\n'), archive, staged], { cwd: 'gateway/scripts' });
  const model = JSON.parse(execFileSync('docker', ['compose', '-f', 'compose.yml', 'config', '--format', 'json'],
    { cwd: staged, encoding: 'utf8', env: { ...process.env, INGRESS_CERTS_DIR: root } }));
  const proxy = model.services.proxy;
  function checkConfig(config, ...args) {
    const result = spawnSync('python3', ['gateway/scripts/gateway_release.py', 'check-config', '--directory', staged,
      '--certificates', root, ...args], { input: JSON.stringify(config), encoding: 'utf8', timeout: 240_000 });
    if (result.error) throw result.error;
    assert.equal(result.signal, null);
    return result;
  }

  const validated = checkConfig(model, '--syntax');
  assert.equal(validated.status, 0, validated.stderr);
  const invalid = structuredClone(model);
  invalid.services.proxy.networks.macromapper.ipv4_address = '172.20.0.99';
  assert.equal(checkConfig(invalid).status, 1);

  const prefix = 'ingress-fixture-' + randomUUID();
  function network(suffix, ...options) {
    const name = prefix + '-' + suffix;
    const id = docker('network', 'create', '--internal', ...options, name);
    cleanups.push(() => docker('network', 'rm', id));
    return name;
  }
  function container(...args) {
    const id = docker('create', ...args);
    cleanups.push(() => docker('rm', '-f', id));
    return id;
  }
  function address(id, networkName) {
    return JSON.parse(docker('container', 'inspect', id))[0].NetworkSettings.Networks[networkName].IPAddress;
  }
  const front = network('front');
  const backend = network('backend', '--subnet', '172.30.88.0/29');
  const macro = network('macromapper');
  const mera = network('sabo');
  const observer = path.resolve(__dirname, '../fixtures/observer.conf');
  function mount(src, dst) { return 'type=bind,src=' + src + ',dst=' + dst + ',readonly'; }
  const mounts = proxy.volumes.flatMap(v => ['--mount', mount(v.source, v.target)]);
  const ingress = container('--network', front, '--network-alias', notoli, '--network-alias', macromapper,
    '--network-alias', sabo, ...mounts, proxy.image);
  const trustedIp = proxy.networks.notoli_backend.ipv4_address;
  docker('network', 'connect', '--ip', trustedIp, backend, ingress);
  docker('network', 'connect', macro, ingress);
  assert.equal(proxy.networks.sabo.ipv4_address, '172.31.240.2');
  docker('network', 'connect', mera, ingress);
  docker('start', ingress);
  for (const [net, alias] of [[front, 'notoli-frontend'], [backend, 'notoli-backend'],
    [macro, 'macromapper-frontend'], [macro, 'macromapper-backend'],
    [mera, 'mera-mera-no-mi-chest-frontend'], [mera, 'mera-mera-no-mi-chest-backend']]) {
    const upstream = container('--network', net, '--network-alias', alias, '--mount',
      mount(observer, '/etc/nginx/conf.d/default.conf'), proxy.image);
    docker('start', upstream);
  }

  const clientImage = 'curlimages/curl:8.24.0@sha256:7e4453d5b75226300a567e6b7b865d8c0da503d1550bbf5cd57849d69c8d9d4c';
  const client = container('--network', front, '--entrypoint', 'sleep', '--mount',
    mount(path.join(root, 'origin.pem'), '/origin.pem'), clientImage, '120');
  docker('start', client);
  const clientIp = address(client, front);
  const headers = ['X-Forwarded-For: 198.51.100.17', 'X-Real-IP: 198.51.100.17', 'Forwarded: for=198.51.100.17',
    'X-Forwarded-Host: untrusted.invalid', 'X-Forwarded-Proto: http'].flatMap(header => ['--header', header]);
  const macroPeer = address(ingress, macro);
  const saboPeer = address(ingress, mera);
  for (const [domain, frontendPeer, backendPeer] of [
    [notoli, address(ingress, front), trustedIp], [macromapper, macroPeer, macroPeer],
    [sabo, saboPeer, saboPeer],
  ]) {
    for (const [url, port, cache] of [
      ['/', '80', 'public'], ['/settings?tab=profile', '80', 'public'],
      ['/mcp/', '80', 'public'], ['/static/admin/test.css', '8000', 'public'],
      ['/api/notifications/?probe=1', '8000', 'no-store'], ['/auth/login/', '8000', 'no-store'],
      ['/.well-known/oauth-authorization-server', '8000', 'no-store'], ['/mcp', '8000', 'no-store'],
    ]) {
      let response;
      for (let attempt = 1; attempt <= 5; attempt++) {
        response = spawnSync('docker', ['exec', client, 'curl', '--silent', '--show-error', '--fail',
          '--noproxy', '*', '--max-time', '3', '--cacert', '/origin.pem', '--write-out', '%{stderr}%{header_json}',
          ...headers, 'https://' + domain + url], { encoding: 'utf8', timeout: 6000 });
        assert.ifError(response.error);
        if (response.status === 0 || attempt === 5) break;
        await delay(1000);
      }
      assert.equal(response.status, 0, response.stderr || response.stdout);
      const peer = port === '80' ? frontendPeer : backendPeer;
      assert.deepEqual(response.stdout.split('|'), [port, peer, clientIp, clientIp, 'https', '', '', domain, url]);
      const responseHeaders = JSON.parse(response.stderr);
      assert.deepEqual(responseHeaders['cache-control'], [cache], domain + url);
      assert.deepEqual(responseHeaders['strict-transport-security'], ['max-age=3600'], domain + url);
    }
  }
});
