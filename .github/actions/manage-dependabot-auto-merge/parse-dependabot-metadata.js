// Read update types from the API-verified, signed Dependabot commit message.
const fs = require("node:fs");
const YAML = require("yaml");

function parseMetadata(message) {
  const blocks = [...message.matchAll(/^---\r?\n([\s\S]*?)^\.\.\.[ \t]*(?:\r?\n|$)/gm)];
  if (blocks.length !== 1) throw new Error("Dependabot update metadata is missing or ambiguous");
  const dependencies = YAML.parse(blocks[0][1])?.["updated-dependencies"];
  if (!Array.isArray(dependencies) || !dependencies.length) throw new Error("Dependabot update metadata is missing");
  return dependencies.map((dependency) => {
    const dependencyName = dependency?.["dependency-name"];
    if (typeof dependencyName !== "string" || !dependencyName.trim()) {
      throw new Error("Dependabot update metadata is missing or incomplete");
    }
    const updateType = dependency["update-type"];
    const unclassified = !Object.hasOwn(dependency, "update-type");
    const version = dependency["dependency-version"];
    // Docker tags can stay fixed while Dependabot updates only the pinned digest.
    if (unclassified && (dependencyName === "python" || dependencyName === "node") &&
        dependency["dependency-type"] === "direct:production" &&
        typeof version === "string" && /^[\w][\w.-]{0,127}$/.test(version)) {
      return { dependencyName, dockerTag: version };
    }
    // The policy compares this digest with the exact Compose edit.
    if (unclassified && dependencyName === "nginx" && dependency["dependency-type"] === "direct:production"
        && typeof version === "string" && /^[a-f0-9]{64}$/.test(version)) {
      return { dependencyName, gatewayDigest: version };
    }
    // Actions pinned to a commit can omit the SemVer classification.
    const shaOnly = unclassified
      && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_./-]+)?$/.test(dependencyName)
      && typeof version === "string" && /^[a-f0-9]{40}$/.test(version);
    // An indirect npm update can report the new version without classifying the change.
    const indirectLockfile = unclassified && dependency["dependency-type"] === "indirect"
      && typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version);
    if (!shaOnly && !indirectLockfile && !["version-update:semver-patch", "version-update:semver-minor", "version-update:semver-major"].includes(updateType)) {
      throw new Error("Dependabot update metadata is missing or invalid");
    }
    return { dependencyName, shaOnly, indirectLockfile };
  });
}

module.exports = { parseMetadata };
if (require.main === module) {
  console.log(JSON.stringify(parseMetadata(JSON.parse(fs.readFileSync(0, "utf8")))));
}
