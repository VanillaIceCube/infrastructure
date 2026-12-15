"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { checkLocalProxy, checkPrivateAddresses, checkReleaseDocumentation } = require("../../scripts/validate-repository");

test("the local backend and proxy need distinct, usable addresses on their private subnet", () => {
  const subnet = "172.30.88.0/29";
  const proxy = "172.30.88.2";
  const backend = "172.30.88.3";
  assert.doesNotThrow(() => checkPrivateAddresses(subnet, backend, proxy));
  assert.throws(() => checkPrivateAddresses(subnet, proxy, proxy), /distinct/);
  for (const invalid of ["172.30.88.0", "172.30.88.1", "172.30.88.7", "172.30.89.3"]) {
    assert.throws(() => checkPrivateAddresses(subnet, invalid, proxy), /usable/);
    assert.throws(() => checkPrivateAddresses(subnet, backend, invalid), /usable/);
  }
  assert.throws(() => checkPrivateAddresses(subnet, undefined, proxy), /IPv4/);
  assert.throws(() => checkPrivateAddresses(subnet, backend, "invalid"), /IPv4/);
  assert.throws(() => checkPrivateAddresses("172.30.88.1/29", backend, proxy), /subnet/);
  assert.throws(() => checkPrivateAddresses(undefined, backend, proxy), /subnet/);
});

test("the local proxy overwrites client headers and Uvicorn leaves proxy trust to Django", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "local-proxy-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.mkdirSync(path.join(directory, "deploy"));
  const docker = path.join(directory, "backend/docker");
  fs.mkdirSync(docker, { recursive: true });
  const nginx = path.join(directory, "deploy/nginx.conf");
  const headers = [
    "proxy_set_header X-Forwarded-Proto $scheme;",
    "proxy_set_header X-Forwarded-For $remote_addr;",
  ].join("\n");
  const routes = [
    "location ^~ /static/admin/ { proxy_pass http://backend:8000; }",
    "location ^~ /static/rest_framework/ { proxy_pass http://backend:8000; }",
  ].join("\n");
  const config = ["server {", headers, routes, "}"].join("\n");
  const backend = path.join(docker, "Dockerfile");
  const hotswap = path.join(docker, "Dockerfile.hotswap");
  const uvicorn = 'CMD ["uvicorn", "config.asgi:application", "--no-proxy-headers"]';
  fs.writeFileSync(backend, uvicorn);
  fs.writeFileSync(hotswap, 'CMD ["python", "manage.py", "runserver"]');
  fs.writeFileSync(nginx, config);
  assert.doesNotThrow(() => checkLocalProxy(directory));
  const api = "proxy_pass http://backend:8000;";
  for (const misplaced of [
    ["server {", routes, "location / {", headers, "}", "}"],
    ["server {", headers, "}", "server {", routes, "}"],
    ["server {", headers, routes, "location /api/ { proxy_set_header Host $host;", api, "}", "}"],
    ["server {", headers, routes, "location /api/ {", headers, "proxy_set_header X-Forwarded-For $http_x_forwarded_for;", api, "}", "}"],
  ]) {
    fs.writeFileSync(nginx, misplaced.join("\n"));
    assert.throws(() => checkLocalProxy(directory), /Nginx must set/);
  }
  fs.writeFileSync(nginx, ["server {", headers, routes, "location /api/ {", headers, api, "}", "}"].join("\n"));
  assert.doesNotThrow(() => checkLocalProxy(directory));
  for (const header of ["$http_x_forwarded_proto", "$proxy_add_x_forwarded_for"]) {
    fs.writeFileSync(nginx, config + "\nproxy_set_header X-Test " + header + ";");
    assert.throws(() => checkLocalProxy(directory), /Nginx/);
  }
  fs.writeFileSync(nginx, config);
  fs.writeFileSync(hotswap, uvicorn);
  assert.doesNotThrow(() => checkLocalProxy(directory));
  fs.writeFileSync(hotswap, 'CMD ["uvicorn", "config.asgi:application"]');
  assert.throws(() => checkLocalProxy(directory), /Dockerfile.hotswap/);
  fs.writeFileSync(hotswap, uvicorn);
  fs.writeFileSync(backend, 'CMD ["uvicorn", "config.asgi:application", "--no-proxy-headers", "--forwarded-allow-ips=*"]');
  assert.throws(() => checkLocalProxy(directory), /leave proxy trust to Django/);
  fs.writeFileSync(backend, "# " + uvicorn);
  assert.throws(() => checkLocalProxy(directory), /missing its CMD/);
});

for (const guidePath of ["README.md", "production/README.md"]) {
  test(`checks the Infrastructure main link in deploy/${guidePath}`, (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "release-guide-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const production = path.join(directory, "production");
    fs.mkdirSync(production);
    fs.writeFileSync(path.join(directory, "README.md"), "# Local Docker\n");

    const guide = path.join(directory, guidePath);
    const link = "[Shared release guide](https://github.com/VanillaIceCube/infrastructure/blob/main/deploy/README.md)";
    fs.writeFileSync(guide, link.replace("main", "b".repeat(40)));
    assert.throws(() => checkReleaseDocumentation(directory), /release guide on main/);
    fs.writeFileSync(guide, link);
    assert.doesNotThrow(() => checkReleaseDocumentation(directory));
  });
}
