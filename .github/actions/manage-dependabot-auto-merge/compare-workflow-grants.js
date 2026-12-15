"use strict";

const { execFileSync } = require("node:child_process");

function compare(env, exec = execFileSync) {
  const { BASE_SHA, HEAD_SHA, PR_NUMBER } = env;
  if (![BASE_SHA, HEAD_SHA].every(sha => /^[a-f0-9]{40}$/.test(sha)) || !/^[1-9][0-9]*$/.test(PR_NUMBER)) {
    throw new Error('Invalid pull request or commit reference');
  }
  // Fetch only Git objects. Proposed files are never checked out.
  exec('git', ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential',
    'fetch', '--no-tags', '--depth=1', 'origin', BASE_SHA, 'refs/pull/' + PR_NUMBER + '/head'], { stdio: 'inherit', env });
  delete env.GH_TOKEN;
  exec(process.execPath, [require.resolve("../../scripts/validate-workflows"), '--compare-workflow-grants',
    BASE_SHA, HEAD_SHA], { stdio: 'inherit', env });
}

if (require.main === module) compare(process.env);
module.exports = { compare };
