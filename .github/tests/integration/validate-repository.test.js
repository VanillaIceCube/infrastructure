"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { checkReleaseDocumentation } = require("../../scripts/validate-repository");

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
