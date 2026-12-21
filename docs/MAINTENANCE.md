# 🛠️ Infrastructure maintenance

<a id="infrastructure-maintenance"></a>

<a id="scope-and-ownership"></a>

## 🧭 Scope and ownership

Infrastructure owns the shared CI gates, scanners, Dependabot merge policy and release tooling. This repo deploys the shared gateway. Applications own their test suites and production configuration. AgentHub owns PR reviews, issue classification and security alert triage. [Shared CI contracts](MAINTENANCE.md#shared-ci-for-applications) · [Reviewer contracts](https://github.com/VanillaIceCube/agent-hub/blob/main/docs/MAINTENANCE.md#-reviewers-and-alert-triage)

Follow FullStackTemplate’s rollout policy for shared changes. Record adoption or an owner-approved deferral for each affected repo before closing the parent ticket. Gateway and host changes also require Infrastructure’s own review and authorization. [Shared ownership and rollout](https://github.com/VanillaIceCube/fullstack-template/blob/main/docs/MAINTENANCE.md#scope-and-ownership) · [Main-first releases](https://github.com/VanillaIceCube/fullstack-template/blob/main/docs/MAINTENANCE.md#main-first-releases)

<a id="shared-ci-for-applications"></a>

## 🔗 Shared CI for applications

The applications and Infrastructure call the same lint and test gates. The required `application` input selects the jobs. The application callers pass `true`, and Infrastructure passes `false`. Forks inherit their repository’s setting. Keep the job IDs and display names in each caller. GitHub builds required check names from both the caller job and the called workflow job.

| Caller job | Infrastructure implementation | Result |
| --- | --- | --- |
| Lints | [gate-lint.yml](../.github/workflows/gate-lint.yml) | Runs frontend and backend lint for changed paths. Returns each status and a bounded log. Auto-fix requires an eligible same-repository branch at the event head. |
| Tests | [gate-test.yml](../.github/workflows/gate-test.yml) | Runs the caller’s test suites and returns evidence for the build reviewer. |
| CodeQL | [alert-codeql.yml](../.github/workflows/alert-codeql.yml) | Selects Python, JavaScript/TypeScript and Actions analysis. Returns the scope decision and language flags. |
| Vulnerability | [gate-vulnerability.yml](../.github/workflows/gate-vulnerability.yml) | Runs Dependency Review and returns a bounded report. A failed scanner still fails the gate. |
| Malware | [gate-malware.yml](../.github/workflows/gate-malware.yml) | Loads the scanner and dependency manifests from the Infrastructure workflow commit. Fetches the caller’s exact base and head into a separate bare Git repository and reads their npm and Python lockfiles as data. Requires only `contents: read`. |
| Secret scan | [gate-secrets.yml](../.github/workflows/gate-secrets.yml) | Runs Gitleaks against the caller’s history. |
| Dependabot follow-up | [ci-auto-merge.yml](../.github/workflows/ci-auto-merge.yml) | Validates a successful CI run, its PR head, independent checks, reviews and branch policy before requesting native auto-merge. The caller owns the `workflow_run` trigger and permissions. |

Inside a shared job, `job.workflow_sha` selects the revision containing its scripts and actions. Jobs that need both checkouts put the calling repository in `subject/`. CodeQL analysis and Gitleaks run on the caller. The application keeps its test suites, trigger policy and secrets. [GitHub workflow identity](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#example-usage-of-job-context-workflow-identity)

The [application validator](../.github/scripts/validate-repository.js) reads the rendered local Compose configuration for each app. The backend and proxy must have distinct addresses in the private subnet. The network, gateway and broadcast addresses are reserved. Check Nginx and the backend Dockerfiles together when changing how the app handles forwarded headers.

### Shared CI policy

The [Agent Hub gate command](../.github/scripts/check-agent-hub.js) runs lint and audit from trusted Infrastructure and executes the caller’s locked Node tests separately. The [result command](../.github/scripts/require-ci.js) uses the [ruleset planner’s repository profiles](../.github/scripts/plan-required-checks.js) to enforce each caller’s full dependency list. The result job reads the native PR event and job results with no write permissions. The head repository name and ID must agree on whether the PR comes from a fork. Missing or inconsistent identity fails the check. Only fork PRs may skip the three reviewers. All independent gates still have to pass.

### Agent workflow checks

Shared calls use `@main`. Run `node .github/scripts/check-workflow-calls.js` with all six repositories checked out as siblings. The command checks local and shared calls against those trees, including inputs, outputs, secret names and permission levels. Check the resolved workflow revisions in GitHub when diagnosing a failed call.

The [workflow validator](../.github/scripts/validate-workflows.js) checks `id-token: write` on every audit and on changed workflows, including jobs that already hold the grant.

| Caller | Allowed use of OIDC |
| --- | --- |
| CI orchestrator | The code, build and security jobs call their corresponding Agent Hub reviewer at `@main`. |
| Project intake | Each caller uses Infrastructure’s project workflow. Infrastructure calls Clerk Kent in Agent Hub. |
| Alert feeds | Only the aggregation job calls RoboCop. Infrastructure separates CodeQL triage from the reusable scanner. |
| Agent Hub | Review and triage jobs call local locks. Review handoffs call the consultation workflow. Within a lock only activation and conclusion may request OIDC. |

The policy checks the repository, workflow path, job and target. It rejects workflow-wide OIDC. Keep third-party pins, source and lock verification, and external identity provider trust reviews separate. For a commit comparison set `GITHUB_REPOSITORY` to the caller’s full name and run `node ../infrastructure/.github/scripts/validate-workflows.js --compare-workflow-grants BASE HEAD` from the caller with full commit SHAs.

Follow [Agent Hub operations](https://github.com/VanillaIceCube/agent-hub/blob/main/docs/MAINTENANCE.md#codex-review-operations) for gateway policy, credentials, metrics, publication controls and shutdown. Verify the exact head checks for human and Dependabot PRs, fork exclusions, board intake and each alert feed.

Agent Hub, FullStackTemplate, MacroMapper, Mera and Notoli call [Triage Project](../.github/workflows/triage-project.yml) at `@main`. Infrastructure also runs it for its own issues. Each caller passes `JUDEVERSE_PROJECT_TOKEN` for [board membership](../.github/actions/judeverse-project/action.yml) and its own `CLERK_KENT_PRIVATE_KEY` and `CLERK_KENT_TRIAGE_KEY` secrets for [issue intake](SETUP.md#judeverse-project-intake).

Callers use `@main` for Infrastructure and AgentHub’s reusable workflows. AgentHub also takes Infrastructure’s validators from `main`. Pin third-party actions and reusable workflows to full commit SHAs. Shared workflows load their own actions at the resolved workflow commit. App releases have a separate Infrastructure pin in `deploy/production/app.json`. [GitHub Actions permissions](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository#managing-github-actions-permissions-for-your-repository)

CodeQL runs the full Actions query suite. Before upload, it filters only `actions/unpinned-tag` findings for the two internal reusable workflow providers at `@main`. Keep `security-events: write` on each caller’s scan job and the shared analyzer jobs that upload results.

<a id="reading-and-changing-the-automation"></a>

## ⚙️ Reading and changing the automation

Use the architecture guide for action and script filenames, test placement, and fixtures. Keep the caller's credential boundary visible in the workflow. [GitHub automation layout](ARCHITECTURE.md#github-automation)

- **Enforcement** runs in the PR test gate when GitHub automation changes. [validate-workflows.js](../.github/scripts/validate-workflows.js) checks layout, local action reachability, workflow script references, pins and explicit permissions. All other write permissions must already belong to the same workflow and job in the trusted base commit. The gateway workflow delegates host operations to Infrastructure’s gateway transport.

Agent Hub compiles Markdown under `agents/shared/review/` and `agents/shared/triage/` into `agent-review.lock.yml` and `agent-triage.lock.yml`. Each has its own tools and matching workflow test. The validator checks the shared name, engine, compiler metadata and detector before recognizing this layout. Actionlint still sees every workflow. For each individually validated pair, the validator recognizes the emitted job workflow fields, read cache mode and maximum concurrency queue that actionlint 1.7.12 cannot parse. The normal pin, trigger, permission and trusted-base checks remain in force. Recompile in Agent Hub to verify the generated bytes. Metadata alone cannot establish provenance or authorize new OIDC grants.

### Main branch required checks

Use the [required check profiles](../.github/config/required-checks.json) to configure GitHub Actions contexts on `main`. All JudeVerse repositories use the common and reviewer profiles. FullStackTemplate, Notoli, MacroMapper, and Mera Mera no Mi Chest also use the application profile. Infrastructure and AgentHub each add their own checks. AgentHub selects CodeQL scope from the repository tree. Preserve the existing PR-only bypass in each ruleset.

`Required CI` runs in each repository’s PR orchestrator and fails on missing, failed, cancelled, or unexpectedly skipped results. Application lint and test summaries and `CodeQL Results` validate scoped child jobs. Fork PRs run independent gates without reviewer credentials. Scheduled alerts, deployments, and the conditional standalone Code Scanning `CodeQL` status stay outside the required profiles.

From the Infrastructure checkout, preview additions and GitHub Actions bindings for each main ruleset.

```sh
gh api "repos/VanillaIceCube/<repository>/rulesets/<main-ruleset-id>" \
  | node .github/scripts/plan-required-checks.js <repository>
```

Verify the proposed checks on fresh human and Dependabot PRs, including docs-only, frontend and backend changes. The planner stops on an unfamiliar requirement. Review it before applying additions and preserve unrelated settings. Read back the rulesets and rerun the preview to confirm parity. Verify that a failed check blocks an ordinary merge and that an intentional bypass appears in the ruleset audit.

### Protected Dependabot auto-merge

The policy must belong to the latest pull request CI run and attempt for the head commit. [GitHub can attach an API-created check to an older suite](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/troubleshooting-required-status-checks#check-runs-created-with-github_token-stay-expected). That check can look green in the commit history while the merge box still says **Expected**. The publisher stops if the suite differs or cannot be verified.

If this happens, leave the PR open. Check the run, head and suite IDs. For an older event, follow the newest CI run. For a misplaced check, request a fresh head from the author or Dependabot and verify the new reviews and required checks in the merge box. A rerun on the same commit can reuse the older suite. Never use an override or a direct merge API call to clear an unresolved policy.

Give each CodeQL analyzer a literal job name. GitHub can report the unevaluated name expression for a skipped job, and Dependabot Policy looks up the check by its exact name.

The policy uses the changed paths returned by GitHub. An empty list selects no file-specific checks. Fetch errors propagate, and the policy still requires the independent gates and current-head reviewer approvals.

The follow-up resolves a successful CI run to its open PR into `main`. Every repo must require `Required CI` from GitHub Actions. The policy checks the signed Dependabot commit, required checks and all three reviewers’ approvals on that head before requesting native auto-merge with `expectedHeadOid`. An open alert on an updated package blocks auto-merge if its CVSS score exceeds 6.9 or is missing or invalid. Production promotion requires separate owner authorization. [Repository configuration](SETUP.md)

Patch, minor and major updates can qualify individually or in groups. Every member needs valid signed metadata. When Dependabot omits the update type, the policy accepts only these cases under the same checks and approvals.

- An indirect npm dependency has a numeric three-part version and the diff changes only npm lockfiles.
- A GitHub Action has a full commit SHA and the diff changes only workflow or action YAML files.
- Infrastructure’s Nginx update identifies a single direct production dependency and supplies the exact SHA-256 digest. The only change allowed is the matching image digest in `compose.yml`.

After the policy check completes, the same action waits up to one minute for an enabled auto-merge. GitHub gets the first chance to delete the branch. If GitHub Actions merges the PR into the default branch `main` and leaves its branch behind, the action checks that the branch belongs to the same repository, starts with `dependabot/`, is unprotected and has no open PR using it as head or base. The deletion requires the reviewed commit to still be the branch tip.

If the wait expires, check the PR timeline and remote branch after the merge. A cleanup error appears in the workflow after the policy decision. The action never sweeps earlier merges.

### Security-alert configuration contract

Infrastructure schedules the feeds and supplies the caller’s `AI_REVIEW_*` settings, read credentials and optional `ROBOCOP_PARENT_ISSUE`. CodeQL scanning and ticket reconciliation run independently. Findings published after a feed is read are available on its next run. [Scheduled runs](WORKFLOWS.md#scheduled-runs) · [Caller setup](SETUP.md)

AgentHub owns issue matching, native field selection and recovery after a partial update. [Alert tickets and recovery](https://github.com/VanillaIceCube/agent-hub/blob/main/docs/MAINTENANCE.md#alert-tickets-and-recovery)

## 🧪 Checks and diagnostics

The automation lint and test jobs read their Node version from `.github/package.json`. Run from the repository root with Git, Bash, `jq`, Node and the locked Python environment. The Actionlint installer verifies the archive's pinned SHA-256 checksum, then extracts only the `actionlint` binary into a fresh directory under `RUNNER_TEMP`.

```sh
npm ci --prefix .github --ignore-scripts --no-audit --no-fund
node .github/scripts/run-automation-tests.js
node .github/scripts/validate-workflows.js --audit
node .github/scripts/validate-workflows.js --check-codeql-pins
docker compose -f compose.yml config --quiet
node .github/scripts/validate-workflows.js --lint
```

The automation runner and layout audit use the same [test locations](ARCHITECTURE.md#github-automation). The four apps keep workflow tests directly in `.github/tests/`. Infrastructure and Agent Hub group tests by source. App runs also include the [shared CI checks](../.github/tests/workflows/ci-orchestrator.test.js) against that app’s workflows and Dockerfiles. The ingress job runs the [gateway checks](../gateway/README.md#checks) separately.

Shared release changes render a disposable application from [the local fixture](../deploy/tests/fixtures) and run its release tests. Use a disposable Docker daemon for ingress and release checks. Gate jobs keep the command’s exit status when writing bounded diagnostics for Lint Eastwood.

## 🎯 Coverage boundaries

CodeQL queries the configured languages. Dependency Review and malware advisories cover known published findings. Infrastructure has a uv lockfile, an npm lockfile for GitHub automation, and an alert-malware tracker. Its PR pipeline has no frontend npm lockfile scanner. Gitleaks checks for potential credentials. Local tests use synthetic responses and disposable data. GitHub runner permissions, credential access and production health require separate live evidence.

<a id="shared-github-actions"></a>

## 🧩 Shared GitHub actions

| Action | What it does |
| --- | --- |
| [detect-lint-fixes](../.github/actions/detect-lint-fixes/action.yml) | Checks the app checkout for tracked changes before the workflow grants the lint bot access. |
| [run-app-checks](../.github/actions/run-app-checks/action.yml) | Runs one app lint or test command and returns the status and bounded log. The workflow requires a successful result. |
| [report-test-result](../.github/actions/report-test-result/action.yml) | Reports each Infrastructure suite as successful, failed or out of scope. |
| [manage-dependabot-auto-merge](../.github/actions/manage-dependabot-auto-merge/action.yml) | Holds the check on the verified PR head, compares grants, checks eligible updates and completes the original check. |
| [record-deployment](../.github/actions/record-deployment/action.yml) | Verifies deployment evidence before writing the outcome to the caller’s GitHub deployment history. |
| [scan-packages-for-malware](../.github/actions/scan-packages-for-malware/action.yml) | Checks changed npm and PyPI dependencies from the bare Git repository against advisory feeds. |
| [judeverse-project](../.github/actions/judeverse-project/action.yml) | Adds the issue to the shared project and verifies its lane. |
| [review-dependencies](../.github/actions/review-dependencies/action.yml) | Runs GitHub Dependency Review at the shared severity threshold and reports the evidence for RoboCop. |
| [setup-uv](../.github/actions/setup-uv/action.yml) | Installs the reviewed uv wheel and exposes the locked Python environment to subsequent steps. |
| [setup-lint-bot](../.github/actions/setup-lint-bot/action.yml) | Configures the Lint Eastwood identity for an eligible application lint fix. |

<a id="authoring-an-action"></a>

## ✍️ Authoring an action

Declare the public inputs in `action.yml` and pass each credential only to the step that uses it. Invoke the implementation through `GITHUB_ACTION_PATH` so the caller can choose its working directory. Exercise the interface and its failure path in the matching suite. [Action and test layout](ARCHITECTURE.md#github-automation) · [Automation checks](#-checks-and-diagnostics)

## 🐍 Python toolchain bootstrap

[setup-uv.js](../.github/actions/setup-uv/setup-uv.js) pins the Linux x64 wheel version and SHA-256. Pip requires that exact hash, accepts only wheels and installs no dependencies. Review the wheel version and hash together. The project directory defaults to `backend`. Infrastructure passes `.` for its own tooling and `subject/backend` in shared application jobs. The `only-dev` input selects the locked development tools for automation jobs.

The three reviewers and RoboCop alert feeds use [AgentHub’s action contracts](https://github.com/VanillaIceCube/agent-hub/tree/main/.github/actions).
