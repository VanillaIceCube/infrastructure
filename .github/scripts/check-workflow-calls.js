"use strict";

const fs = require("node:fs");
const path = require("node:path");
const YAML = require("yaml");
const { repositories } = require("./plan-required-checks");

// Resolve @main against sibling working trees so an unpublished change can be checked as a unit.
function readWorkflows(root) {
  const files = new Map();
  for (const repo of repositories) {
    const directory = path.join(root, repo, ".github/workflows");
    const names = fs.readdirSync(directory).filter(name => /\.ya?ml$/.test(name));
    if (!names.length) throw new Error("Missing workflows in " + repo);
    for (const name of names) {
      files.set(repo + "/" + name, YAML.parse(fs.readFileSync(path.join(directory, name), "utf8")));
    }
  }
  return files;
}

function checkWorkflowCalls(files) {
  const errors = [];
  const levels = { none: 0, read: 1, write: 2 };
  let count = 0;
  for (const [source, workflow] of files) {
    // A named output reference can silently evaluate to an empty string after a provider rename.
    const references = [...JSON.stringify(workflow.jobs).matchAll(/\bneeds\.([\w-]+)\.outputs\.([\w-]+)/g)];
    for (const [id, job] of Object.entries(workflow.jobs)) {
      if (!job.uses) continue;
      count++;
      const local = job.uses.match(/^\.\/\.github\/workflows\/([^/]+)$/);
      const shared = job.uses.match(/^VanillaIceCube\/(agent-hub|infrastructure)\/\.github\/workflows\/([^/]+)@main$/);
      const target = local ? source.split("/")[0] + "/" + local[1] : shared && shared[1] + "/" + shared[2];
      const provider = files.get(target);
      const report = problem => errors.push(source + " job " + id + " -> " + job.uses + " " + problem);
      if (!provider?.on || !Object.hasOwn(provider.on, "workflow_call")) {
        report("cannot resolve a reusable workflow");
        continue;
      }

      const contract = provider.on.workflow_call;
      for (const [kind, passed] of [["inputs", job.with], ["secrets", job.secrets]]) {
        const declared = contract?.[kind] ?? {};
        if (passed === "inherit") {
          report("requires explicit secret names");
          continue;
        }
        for (const [key, value] of Object.entries(passed ?? {})) {
          const spec = declared[key];
          if (!Object.hasOwn(declared, key)) report("unknown " + kind + "." + key);
          else if (kind === "inputs" && typeof value !== spec.type && !String(value).includes("${{")) {
            report("inputs." + key + " expects " + spec.type);
          }
        }
        for (const [key, spec] of Object.entries(declared)) {
          if (spec.required && !Object.hasOwn(passed ?? {}, key)) report("missing " + kind + "." + key);
        }
      }

      for (const [, producer, name] of references) {
        if (producer === id && !Object.hasOwn(contract?.outputs ?? {}, name)) report("unknown outputs." + name);
      }

      // Check each edge, including nested calls. Conditions cannot expand a caller's permissions.
      const grants = job.permissions ?? workflow.permissions ?? {};
      for (const [child, definition] of Object.entries(provider.jobs)) {
        const required = definition.permissions ?? provider.permissions ?? {};
        for (const [scope, level] of Object.entries(required)) {
          if (levels[level] > (levels[grants[scope]] ?? 0)) report(child + " requires " + scope + ": " + level);
        }
      }
    }
  }
  return { count, errors };
}

if (require.main === module) {
  const { count, errors } = checkWorkflowCalls(readWorkflows(path.resolve(__dirname, "../../..")));
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log("Checked " + count + " reusable workflow calls across " + repositories.length + " repositories.");
  }
}

module.exports = { checkWorkflowCalls };
