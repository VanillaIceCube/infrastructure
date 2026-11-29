"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { checkReleaseDocumentation } = require("../../scripts/validate-repository");

for (const guidePath of ["README.md", "production/README.md"]) {
  test(`checks the pinned Infrastructure link in deploy/${guidePath}`, (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "release-guide-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const production = path.join(directory, "production");
    fs.mkdirSync(production);
    const repository = "VanillaIceCube/infrastructure";
    const commit = "a".repeat(40);
    fs.writeFileSync(path.join(production, "app.json"), JSON.stringify({ shared_source: { repository, commit } }));
    fs.writeFileSync(path.join(directory, "README.md"), "# Local Docker\n");

    const guide = path.join(directory, guidePath);
    const pinned = `[Shared release guide](https://github.com/${repository}/blob/${commit}/deploy/README.md)`;
    fs.writeFileSync(guide, pinned.replace(commit, "b".repeat(40)));
    assert.throws(() => checkReleaseDocumentation(directory), /commit pinned in app.json/);
    fs.writeFileSync(guide, pinned);
    assert.doesNotThrow(() => checkReleaseDocumentation(directory));
  });
}
