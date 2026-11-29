# 🛠️ Infrastructure maintenance

<a id="infrastructure-maintenance"></a>

<a id="scope-and-ownership"></a>

## 🧭 Scope and ownership

Infrastructure owns the shared CI gates, scanners, Dependabot merge policy and release tooling. This repo deploys the shared gateway. Applications own their test suites and production configuration. AgentHub owns AI reviews and alert triage. [Shared CI contracts](MAINTENANCE.md#shared-ci-for-applications) · [Reviewer contracts](https://github.com/VanillaIceCube/agent-hub/blob/main/docs/MAINTENANCE.md#-reviewers-and-alert-triage)

Follow fullstack-template's [canonical shared ownership and rollout policy](https://github.com/VanillaIceCube/fullstack-template/blob/main/docs/MAINTENANCE.md#scope-and-ownership)
for repository applicability, canonical source ownership, downstream acceptance and
[main-first releases](https://github.com/VanillaIceCube/fullstack-template/blob/main/docs/MAINTENANCE.md#main-first-releases).
Preserve app-specific profiles and Infrastructure's separate owner authorization,
Required CI and host operations. A shared parent closes only after required downstream
adoptions are merged and verified or explicitly deferred with owner/tracking/acceptance.

Flag shared changes in the owning repository and identify affected callers before expanding the rollout. [Setup and permissions](SETUP.md) · [File placement](ARCHITECTURE.md)

<a id="shared-ci-for-applications"></a>

## 🔗 Shared CI for applications

The applications and Infrastructure call the same lint and test gates. The required `application` input selects the jobs. The three app callers pass `true`, and Infrastructure passes `false`. Forks inherit their repository’s setting. Keep the job IDs and display names in each caller. GitHub builds required check names from both the caller job and the called workflow job. The existing application rules require those names individually. Infrastructure and AgentHub use their own `Required CI` and `Dependabot Policy` checks.

| Caller job | Infrastructure implementation | Result |
| --- | --- | --- |
| Lints | [gate-lint.yml](../.github/workflows/gate-lint.yml) | Runs frontend and backend lint for changed paths. Returns each status and a bounded log. Auto-fix requires an eligible same-repository branch at the event head. |
| Tests | [gate-test.yml](../.github/workflows/gate-test.yml) | Runs the caller’s frontend build, tests, Django profiles, repository automation and development image checks. Returns the statuses and logs used by the build reviewer. |
| CodeQL | [alert-codeql.yml](../.github/workflows/alert-codeql.yml) | Selects Python, JavaScript/TypeScript and Actions analysis. Returns the scope decision and language flags. |
| Vulnerability | [gate-vulnerability.yml](../.github/workflows/gate-vulnerability.yml) | Runs Dependency Review and returns a bounded report. A failed scanner still fails the gate. |
| Malware | [gate-malware.yml](../.github/workflows/gate-malware.yml) | Reads npm and Python lockfiles as Git objects at the caller’s base and head. The scanner and its locked parser come from Infrastructure. |
| Secret scan | [gate-secrets.yml](../.github/workflows/gate-secrets.yml) | Runs Gitleaks against the caller’s history. |
| Branch rules | [gate-branch-rules.yml](../.github/workflows/gate-branch-rules.yml) | Checks branch rule access and GitHub’s expected-head auto-merge API on same-repository PRs. The app reports the result as its required `Auto Merge` check. |
| Dependabot follow-up | [ci-auto-merge.yml](../.github/workflows/ci-auto-merge.yml) | Validates a successful CI run, its PR head, independent checks, reviews and branch policy before requesting native auto-merge. The caller owns the `workflow_run` trigger and permissions. |

Inside a shared job, `job.workflow_sha` selects the revision containing its scripts and actions. Jobs that need both checkouts put the calling repository in `subject/`. CodeQL analysis and Gitleaks run on the caller. The application keeps its test suites, trigger policy and secrets. [GitHub workflow identity](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#example-usage-of-job-context-workflow-identity)

### Migration and rollback

Each application keeps six event workflows. PRs call the shared gates and AgentHub reviewers directly so required check names stay stable. All five repositories keep the same three alert entry points. Each passes its feed to AgentHub’s `triage-security.yml` at midnight Pacific or on manual dispatch. CodeQL Alert also calls the shared scanner. The Dependabot completion workflow calls this repository’s policy. Application deployment is generated from the separate release revision in `deploy/production/app.json`.

Cross-repository calls to Infrastructure and AgentHub use reusable workflows at `@main`. AgentHub also checks out Infrastructure’s validation tools from `main`. Each new run picks up compatible changes merged in the provider. GitHub’s full-SHA policy applies to remote actions, so shared workflows run their own composite actions at the resolved workflow commit. Third-party actions and reusable workflows use full commit SHAs. [GitHub Actions settings](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository#managing-github-actions-permissions-for-your-repository)

The Actions analysis runs the full query suite. Before upload, it removes only `actions/unpinned-tag` results for reusable workflows called at `@main` in those two repositories. Other references and other CodeQL rules remain visible.

The CodeQL migration transferred the retired gate’s upload permission to the analyzer jobs in Infrastructure and the scan job in each caller’s `alert-codeql.yml`. The current workflows retain those job-level grants.

Merge a new reusable workflow in the provider before switching callers to it. Keep the named secrets, job names and trigger policy. Compare candidate checks on the same head with lint pushes and review publication disabled. Verify human and Dependabot PRs, failed scans and stale or missing evidence. Revert shared changes in the provider to roll them back for all callers. [Deterministic CI](https://github.com/VanillaIceCube/infrastructure/issues/193) · [Agent migration](https://github.com/VanillaIceCube/agent-hub/issues/8)

Use the successful runs before the migration as examples of the expected jobs. [Infrastructure](https://github.com/VanillaIceCube/infrastructure/actions/runs/46078973999) · [FullStackTemplate](https://github.com/VanillaIceCube/fullstack-template/actions/runs/46078966798) · [Notoli](https://github.com/VanillaIceCube/notoli/actions/runs/46078980131) · [MacroMapper](https://github.com/VanillaIceCube/macromapper/actions/runs/46078986088) · [AgentHub](https://github.com/VanillaIceCube/agent-hub/actions/runs/46078423045)

<a id="reading-and-changing-the-automation"></a>

## ⚙️ Reading and changing the automation

Use the architecture guide for action and script filenames, test placement, and fixtures. Keep the caller's credential boundary visible in the workflow. [GitHub automation layout](ARCHITECTURE.md#github-automation)

- **Enforcement** runs in the PR test gate when GitHub automation changes. [validate-workflows.js](../.github/scripts/validate-workflows.js) checks layout, local action reachability, workflow script references, pins and explicit permissions. Proposed write permissions are compared with the same workflow and job in the trusted base commit. The gateway workflow delegates host operations to Infrastructure’s gateway transport.

### Main branch required checks

`Required CI` waits for every independent gate and all three applicable reviews. It checks for failed, cancelled or unexpectedly skipped jobs. A failed path detector cannot excuse a skipped suite. Fork PRs run the independent gates without reviewer credentials. Applicable same-repository reviewers need a usable current-head verdict.

### Protected Dependabot auto-merge

Give each CodeQL analyzer a literal job name. GitHub can report the unevaluated name expression for a skipped job, and Dependabot Policy looks up the check by its exact name.

The policy uses the changed paths returned by GitHub. An empty list selects no file-specific checks. Fetch errors propagate, and the policy still requires the independent gates and current-head reviewer approvals.

The follow-up resolves the successful CI run to its open PR into `main`. It reads the reviewed policy, the proposed commit as data, the required status checks and the three reviewers’ current-head approvals. Signed patch/minor metadata can qualify for native auto-merge with `expectedHeadOid`. Major updates and SHA-only Action changes without a verified update type need owner review. An open alert on an updated package blocks automatic eligibility if its CVSS score exceeds 6.9 or is missing or invalid. Production promotion has separate owner authorization. [Repository configuration](SETUP.md)

### Security-alert configuration contract

Infrastructure schedules the feeds and supplies the caller’s `AI_REVIEW_*` settings, read credentials and optional `ROBOCOP_PARENT_ISSUE`. CodeQL scanning and ticket reconciliation run independently. Findings published after a feed is read are available on its next run. [Scheduled runs](WORKFLOWS.md#scheduled-runs) · [Caller setup](SETUP.md)

AgentHub owns issue matching, native field selection and recovery after a partial update. [Alert tickets and recovery](https://github.com/VanillaIceCube/agent-hub/blob/main/docs/MAINTENANCE.md#alert-tickets-and-recovery)

## 🧪 Checks and diagnostics

The automation lint and test jobs read their Node version from `.github/package.json`. Run from the repository root with Git, Bash, Node and the locked Python environment. The Actionlint installer verifies the archive's pinned SHA-256 checksum, then extracts only the `actionlint` binary into a fresh directory under `RUNNER_TEMP`.

```sh
npm ci --prefix .github --ignore-scripts --no-audit --no-fund
node .github/scripts/run-automation-tests.js
node .github/scripts/validate-workflows.js --audit
node .github/scripts/validate-workflows.js --check-codeql-pins
docker compose -f compose.yml config --quiet
node .github/scripts/validate-workflows.js --lint
```

The automation runner discovers suites in both directories, with two exceptions. The ingress step runs the [gateway suite](../.github/tests/integration/gateway.test.js) with Docker, isolated networks, OpenSSL and fixture images. Each application’s automation job runs the [uv bootstrap suite](../.github/tests/integration/uv-bootstrap.test.js) against its two backend Dockerfiles.

Shared release changes render a disposable application from [the local fixture](../deploy/tests/fixtures) and run its release tests. Use a disposable Docker daemon for ingress and release checks. Gate jobs keep the command’s exit status when writing bounded diagnostics for Lint Eastwood.

## 🎯 Coverage boundaries

CodeQL queries the configured languages. Dependency Review and malware advisories cover known published findings. Infrastructure has a uv lockfile, an npm lockfile for GitHub automation, and an alert-malware tracker. Its PR pipeline has no frontend npm lockfile scanner. Gitleaks checks for potential credentials. Local tests use synthetic responses and disposable data. GitHub runner permissions, credential access and production health require separate live evidence.

<a id="shared-github-actions"></a>

## 🧩 Shared GitHub actions

| Action | What it does |
| --- | --- |
| [review-dependencies](../.github/actions/review-dependencies/action.yml) | Runs GitHub Dependency Review at the shared severity threshold and reports the evidence for RoboCop. |
| [setup-uv](../.github/actions/setup-uv/action.yml) | Installs the reviewed uv wheel and exposes the locked Python environment to subsequent steps. |
| [setup-lint-bot](../.github/actions/setup-lint-bot/action.yml) | Configures the Lint Eastwood identity for an eligible application lint fix. |
| [verify-branch-rules](../.github/actions/verify-branch-rules/action.yml) | Checks the branch rules and native auto-merge API using the read-only workflow token. |

<a id="authoring-an-action"></a>

## ✍️ Authoring an action

Declare the public inputs in `action.yml` and pass each credential only to the step that uses it. Invoke the implementation through `GITHUB_ACTION_PATH` so the caller can choose its working directory. Exercise the interface and its failure path in the matching suite. [Action and test layout](ARCHITECTURE.md#github-automation) · [Automation checks](#-checks-and-diagnostics)

## 🐍 Python toolchain bootstrap

[setup-uv.js](../.github/actions/setup-uv/setup-uv.js) pins the Linux x64 wheel version and SHA-256. Pip requires that exact hash, accepts only wheels and installs no dependencies. Review the wheel version and hash together. The project directory defaults to `backend`. Infrastructure passes `.` for its own tooling and `subject/backend` in shared application jobs. The `only-dev` input selects the locked development tools for automation jobs.

The three reviewers and RoboCop alert feeds use [AgentHub’s action contracts](https://github.com/VanillaIceCube/agent-hub/tree/main/.github/actions).
