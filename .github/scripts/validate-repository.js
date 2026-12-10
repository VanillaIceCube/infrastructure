// Validate workflows, scripts, Compose models and the application release guide locally.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const { isIPv4 } = require("node:net");
const os = require("node:os");
const path = require("node:path");
const YAML = require("yaml");
const { lintWorkflows } = require("./validate-workflows");

function run(command, args, env = process.env) {
  execFileSync(command, args, { env, stdio: "inherit" });
}

function checkWhitespace() {
  const { GITHUB_EVENT_NAME: eventName, GITHUB_EVENT_PATH: eventFile, CI } = process.env;
  if (["pull_request", "push"].includes(eventName)) {
    if (!eventFile) throw new Error("CI whitespace validation requires the platform event");
    const event = JSON.parse(fs.readFileSync(eventFile, "utf8"));
    const [first, last] = eventName === "pull_request"
      ? [event.pull_request.base.sha, event.pull_request.head.sha]
      : [event.before, event.after];
    for (const sha of [first, last]) {
      if (typeof sha !== "string" || !/^[0-9a-f]{40}$/i.test(sha)) throw new Error("Invalid platform commit for whitespace validation");
    }
    if (first === "0".repeat(40)) run("git", ["show", "--format=", "--check", last, "--"]);
    else run("git", ["diff", "--check", first, last, "--"]);
  } else if (CI) {
    run("git", ["show", "--format=", "--check", "HEAD", "--"]);
  }
  run("git", ["diff", "--check", "HEAD", "--"]);
}

function ipv4Number(address) {
  if (!isIPv4(address)) throw new Error("Expected a fixed IPv4 address, got " + address);
  return address.split(".").reduce((value, octet) => value * 256 + Number(octet), 0);
}

function checkPrivateAddresses(subnet, backend, proxy) {
  const match = /^([^/]+)\/(\d{1,2})$/.exec(subnet);
  if (!match || Number(match[2]) > 32) throw new Error("Invalid backend_private subnet");
  const network = ipv4Number(match[1]);
  const size = 2 ** (32 - Number(match[2]));
  if (network % size !== 0) throw new Error("Misaligned backend_private subnet");
  const broadcast = network + size - 1;
  for (const address of [backend, proxy]) {
    const ip = ipv4Number(address);
    // Compose reserves the first host for its gateway.
    if (ip <= network + 1 || ip >= broadcast) {
      throw new Error(address + " is outside the usable backend_private range");
    }
  }
  if (backend === proxy) throw new Error("Backend and proxy must have distinct addresses");
}

function checkLocalPolicy(model, development) {
  const { services } = model;
  const ports = Object.values(services).flatMap((service) => service.ports ?? []);
  if (!ports.length || ports.some((port) => port.host_ip !== "127.0.0.1")) {
    throw new Error("Local services must publish only to IPv4 loopback");
  }
  const { backend, frontend, proxy } = services;
  const databases = (backend.volumes ?? []).filter((volume) => volume.target === "/backend/db.sqlite3");
  const createPath = databases[0]?.bind?.create_host_path;
  if (databases.length !== 1 || databases[0].type !== "bind" || (createPath !== undefined && createPath !== false)) {
    throw new Error("Local SQLite must bind an existing file without auto-creating its path");
  }
  const env = backend.environment;
  if (development) {
    if (env.DJANGO_DEBUG !== "1" || env.DJANGO_TRUSTED_PROXY_IPS !== "" || !backend.command?.includes("--no-proxy-headers")) {
      throw new Error("Direct local development must use debug mode and trust no proxy");
    }
    if (frontend.environment.HOST !== "0.0.0.0") throw new Error("The development frontend must listen on its container interface");
    return;
  }
  const targets = new Set(proxy.ports.map((port) => port.target));
  if (backend.ports?.length || frontend.ports?.length || targets.size !== 2 || !targets.has(80) || !targets.has(443)) {
    throw new Error("Standalone HTTPS must publish only its TLS/redirect proxy");
  }
  if (model.networks.backend_private.internal !== true) throw new Error("The backend proxy network must remain internal");
  function hasNetworks(service, expected) {
    return Object.keys(service.networks).length === expected.length && expected.every((name) => Object.hasOwn(service.networks, name));
  }
  if (!hasNetworks(backend, ["backend_egress", "backend_private"]) || Object.hasOwn(frontend.networks, "backend_private")
      || !hasNetworks(proxy, ["backend_private", "default"])) {
    throw new Error("Only the standalone proxy may bridge frontend and backend networks");
  }
  const address = proxy.networks.backend_private.ipv4_address;
  checkPrivateAddresses(
    model.networks.backend_private.ipam?.config?.[0]?.subnet,
    backend.networks.backend_private.ipv4_address,
    address,
  );
  if (!address || env.DJANGO_TRUSTED_PROXY_IPS !== address) throw new Error("Backend trust must match the exact standalone proxy address");
  const origin = proxy.environment.LOCAL_HTTPS_ORIGIN;
  const names = ["DJANGO_FRONTEND_BASE_URL", "DJANGO_MCP_BASE_URL", "DJANGO_CORS_ALLOWED_ORIGINS", "DJANGO_CSRF_TRUSTED_ORIGINS"];
  if (!origin?.startsWith("https://") || names.some((name) => env[name] !== origin)) {
    throw new Error("Standalone browser, OAuth and trusted origins must agree");
  }
}

function checkBackendHeaders(proxy) {
  // The local template uses server blocks with flat locations. Ignore braces in env placeholders.
  const source = proxy.replace(/\$\{LOCAL_\w+\}/g, "local");
  const headers = (block) => [...block.matchAll(/\bproxy_set_header\s+(\S+)\s+([^;]+);/gi)];
  let checked = 0;
  for (const server of source.matchAll(/\bserver\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)) {
    const inherited = headers(server[1].replace(/\{[^{}]*\}/g, ""));
    for (const location of server[1].matchAll(/\blocation\s+([^{}]+)\{([^{}]*)\}/g)) {
      if (!/\bproxy_pass\s+http:\/\/backend:8000\b/.test(location[2])) continue;
      // Any proxy_set_header in a location replaces the entire inherited set.
      const local = headers(location[2]);
      const effective = local.length ? local : inherited;
      for (const [name, value] of [["x-forwarded-for", "$remote_addr"], ["x-forwarded-proto", "$scheme"]]) {
        const matches = effective.filter((header) => header[1].toLowerCase() === name);
        if (matches.length !== 1 || matches[0][2].trim() !== value) {
          throw new Error("Nginx must set " + name + " to " + value + " in " + location[1].trim());
        }
      }
      checked++;
    }
  }
  if (!checked || checked !== [...source.matchAll(/\bproxy_pass\s+http:\/\/backend:8000\b/g)].length) {
    throw new Error("Nginx backend routes must be in standalone server locations");
  }
}

function checkLocalProxy(directory = ".") {
  const proxy = fs.readFileSync(path.join(directory, "deploy/nginx.conf"), "utf8").replace(/#.*$/gm, "");
  if (proxy.includes("$http_x_forwarded_proto") || proxy.includes("$proxy_add_x_forwarded_for")) {
    throw new Error("Nginx must not trust client-supplied forwarded headers");
  }
  checkBackendHeaders(proxy);
  for (const file of ["backend/docker/Dockerfile", "backend/docker/Dockerfile.hotswap"]) {
    const source = fs.readFileSync(path.join(directory, file), "utf8");
    const command = source.replace(/\\\r?\n/g, " ").split(/\r?\n/).findLast((line) => /^\s*CMD\s/i.test(line));
    if (!command) throw new Error(file + " is missing its CMD");
    if (file.endsWith(".hotswap") && command.includes('"runserver"') && !command.includes("uvicorn")) continue;
    if (!command.includes("--no-proxy-headers") || command.includes("--proxy-headers") ||
        command.includes("--forwarded-allow-ips")) {
      throw new Error(file + " must leave proxy trust to Django");
    }
  }
  for (const prefix of ["/static/admin/", "/static/rest_framework/"]) {
    const location = new RegExp("^\\s*location\\s+\\^~\\s+" + prefix + "\\s*\\{([^{}]*)\\}", "m").exec(proxy);
    if (!location || !/^\s*proxy_pass\s+http:\/\/backend:8000\s*;/m.test(location[1])) {
      throw new Error("Standalone HTTPS must route " + prefix + " to backend:8000");
    }
  }
}

function checkReleaseDocumentation(deployDirectory = "deploy") {
  const production = path.join(deployDirectory, "production");
  // Older app branches keep the release instructions in a separate production guide.
  const nestedGuide = path.join(production, "README.md");
  const guidePath = fs.existsSync(nestedGuide) ? nestedGuide : path.join(deployDirectory, "README.md");
  const guide = fs.readFileSync(guidePath, "utf8");
  const source = "https://github.com/VanillaIceCube/infrastructure/blob/main/deploy/README.md";
  if (!guide.includes("(" + source + ")")) {
    throw new Error(`Link ${guidePath} to the Infrastructure release guide on main`);
  }
}

function checkSyntax(temporary) {
  lintWorkflows();
  const tracked = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { encoding: "utf8" });
  const powershellParser = [
    "$errors=$null",
    "[void][System.Management.Automation.Language.Parser]::ParseFile($env:CHECK_PS_FILE,[ref]$null,[ref]$errors)",
    'if ($errors) { $errors | ForEach-Object { Write-Error ("{0}:{1}: {2}" -f $env:CHECK_PS_FILE,$_.Extent.StartLineNumber,$_.Message) }; exit 1 }',
  ].join("; ");
  const python = [];
  for (const name of tracked.split("\0").filter(Boolean)) {
    if (!fs.statSync(name, { throwIfNoEntry: false })?.isFile()) continue;
    if (name.endsWith(".sh")) run("bash", ["-n", "--", name]);
    else if (name.endsWith(".py") && /^(?:scripts|\.github|deploy)\//.test(name)) python.push(name);
    else if (name.startsWith(".github/") && name.endsWith(".js")) run(process.execPath, ["--check", name]);
    else if (name.endsWith(".ps1")) {
      run("pwsh", ["-NoProfile", "-NonInteractive", "-Command", powershellParser], { ...process.env, CHECK_PS_FILE: path.resolve(name) });
    }
  }
  if (python.length) {
    run(process.platform === "win32" ? "python" : "python3", ["-m", "py_compile", ...python], {
      ...process.env, PYTHONPYCACHEPREFIX: path.join(temporary, "bytecode"),
    });
  }
}

function checkCompose(temporary) {
  const fixture = path.join(temporary, "synthetic.env");
  fs.writeFileSync(fixture, "DJANGO_SECRET_KEY=disposable-fixture-only\n");
  for (const name of ["deploy/compose.yml", "deploy/compose.hotswap.yml", "deploy/production/compose.yml"]) {
    if (!fs.existsSync(name)) continue;
    console.log("Compose configuration: " + name);
    const source = fs.readFileSync(name, "utf8");
    const model = YAML.parse(source, { merge: true });
    // Substitute only private env-file locations and use an isolated interpolation environment.
    for (const service of Object.values(model.services ?? {})) {
      if (Object.hasOwn(service, "env_file")) service.env_file = fixture;
    }
    const rendered = path.join(temporary, path.basename(name));
    fs.writeFileSync(rendered, YAML.stringify(model));
    const retained = new Set(["PATH", "HOME", "SYSTEMROOT", "WINDIR", "PROGRAMFILES", "COMSPEC", "TEMP", "TMP"]);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => retained.has(key.toUpperCase())));
    Object.assign(env, {
      BACKEND_IMAGE: "example/backend@sha256:" + "a".repeat(64),
      FRONTEND_IMAGE: "example/frontend@sha256:" + "b".repeat(64),
      APP_DB_PATH: path.join(temporary, "db.sqlite3"),
    });
    for (const [, variable] of source.matchAll(/\$\{([A-Z][A-Z0-9_]*):?\?/g)) env[variable] ??= path.join(temporary, "fixture");
    const args = ["compose", "--project-directory", path.resolve(path.dirname(name)), "--env-file", fixture, "-f", rendered, "config"];
    run("docker", [...args, "--quiet"], env);
    if (path.dirname(name) === "deploy") {
      const result = execFileSync("docker", [...args, "--format", "json", "--no-env-resolution"], { env, encoding: "utf8" });
      checkLocalPolicy(JSON.parse(result), name === "deploy/compose.hotswap.yml");
    }
  }
}

function main() {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "local-compose-"));
  try {
    checkSyntax(temporary);
    checkCompose(temporary);
    checkLocalProxy();
    checkReleaseDocumentation();
    checkWhitespace();
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  console.log("Repository files: workflow/composite syntax, script parsers and synthetic Compose validation passed");
}

if (require.main === module) main();

module.exports = { checkLocalProxy, checkPrivateAddresses, checkReleaseDocumentation };
