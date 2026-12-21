# 🧰 Infrastructure setup

<a id="infrastructure-setup"></a>

## 💻 Local development

Use Node.js 24 for GitHub automation and uv for the Python gateway and release tools. From the repository root, install the locked dependencies.

```sh
npm ci --prefix .github --ignore-scripts --no-audit --no-fund
uv sync --locked
```

## 🧪 Verify locally

Run `node .github/scripts/run-automation-tests.js` for the automation suite and `docker compose config --quiet` to validate the gateway Compose model. Use a disposable Docker environment for gateway integration and release tests. [Workflow diagnostics](MAINTENANCE.md#-checks-and-diagnostics) · [Gateway checks](../gateway/README.md#checks)

### Playwright MCP

Set up Playwright MCP once on the machine that runs Codex. You need Node.js 20 or later, npm, and a supported browser. Codex launches the server with an isolated browser profile. [Playwright MCP setup](https://github.com/microsoft/playwright-mcp#codex)

On Windows, run this in PowerShell with the Codex desktop CLI available. It uses the active Node installation and keeps generated browser artifacts in the temporary directory.

```powershell
$node = (Get-Command node.exe -CommandType Application).Source
$npx = Join-Path (Split-Path -Parent $node) 'node_modules/npm/bin/npx-cli.js'
$outputDir = Join-Path $env:TEMP 'codex-playwright-mcp'
codex.exe mcp add playwright -- $node $npx -y '@playwright/mcp@0.0.86' --isolated --output-dir $outputDir
```

On macOS or Linux, use the `codex` and `npx` commands on your `PATH`.

```sh
codex mcp add playwright -- npx -y '@playwright/mcp@0.0.86' --isolated --output-dir "${TMPDIR:-/tmp}/codex-playwright-mcp"
```

Restart Codex and type `/mcp` to confirm `playwright` is connected. Use a disposable test gateway and the affected local app for browser routing checks. Follow the [gateway verification guide](../gateway/README.md#checks) for the existing integration checks. [Codex MCP setup](https://learn.chatgpt.com/docs/extend/mcp?surface=app#connect-codex-to-an-mcp-server)

> Use Playwright MCP to open the disposable gateway URL I provide. Verify that the configured route reaches the expected local frontend and report the final URL and page.

## ⚙️ Repository settings

### Agent switches

After authorization, use `CODEX_REVIEWS_ENABLED=true` to allow PR inference and `CODEX_TRIAGE_ENABLED=true` to allow issue and alert work. Set `AGENT_HUB_REVIEW_PUBLISHING_ENABLED=true` to post PR reviews and `AGENT_HUB_SECURITY_TRIAGE_ENABLED=true` to maintain alert tickets. Enable Clerk Kent with `AGENT_HUB_ISSUE_TRIAGE_ENABLED=true` after configuring access. [Agent switches](https://github.com/VanillaIceCube/agent-hub/blob/main/docs/SETUP.md#agent-switches)

### JudeVerse project intake

Store a dedicated credential as the `JUDEVERSE_PROJECT_TOKEN` Actions repository secret in infrastructure, agent-hub, fullstack-template, macromapper, mera-mera-no-mi-chest and notoli. For the user-owned project and these public repositories, use a classic personal access token with the `project` scope from an account with write access to JudeVerse. Rotate it in each caller before expiry. [GitHub Projects API authentication](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-api-to-manage-projects)

Check each branch against the [test layout](ARCHITECTURE.md#github-automation) before rollout. Ship [workflow validation](../.github/scripts/validate-workflows.js) before Agent Hub adopts the grouped directories. Branches that omit matching tests or use the old directories will fail the audit. Publish Agent Hub’s reusable `triage-issues.yml` before enabling Infrastructure’s `triage-project.yml` and `judeverse-project` action. Enable the external callers after both are on `main`. Opening or reopening an issue starts the repository's **Triage Project** workflow, which adds the issue to project 14. RoboCop publishes tickets with its GitHub App installation token, so its issue events trigger intake too. GitHub suppresses issue-triggered runs for tickets created with the default `GITHUB_TOKEN`. [GitHub Actions trigger rules](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)

In [Project 14](https://github.com/users/VanillaIceCube/projects/14), keep **Sync with issue status** on and use matching status names. **Item added to project** (workflow 6) is the only enabled built-in workflow. With sync on, it copies the native status when a matching option exists. Keep both **Backlog** and **Todo**. [GitHub advances Backlog to Todo when assigning a person](https://docs.github.com/en/issues/tracking-your-work-with-issues/learning-about-issues/about-issue-statuses#automatic-status-changes). Agent Hub sends Backlog with the assignment to prevent that transition. Disabling sync would leave the issue and card free to diverge.

To verify intake after rollout, open an unassigned issue and follow the next new RoboCop alert. For each, compare the native status with the [Detailed Kanban](https://github.com/users/VanillaIceCube/projects/14/views/2) after assignment. Both should show Backlog. Check the full timeline for a transient Todo event, even when the final values match. After the owner selects Todo and edits the issue, rerun intake and verify both statuses and the edit survive. Close and reopen a test issue and check that the project item ID stays the same. [Verification timeline](https://github.com/VanillaIceCube/infrastructure/issues/266)

Clerk Kent recognizes its own generated parents. Its workflow asks Infrastructure’s project helper to verify the native Backlog status and project lane using the project token. Reruns preserve an existing lane and report a mismatch. The model step stays off for generated parents and RoboCop reports.

For new issues and manual runs, the workflow calls [Agent Hub’s Clerk Kent workflow](https://github.com/VanillaIceCube/agent-hub/blob/main/docs/SETUP.md#github-issue-intake). In each source repository, configure `CLERK_KENT_APP_ID`, `REVIEW_GATEWAY_HOST`, `CLERK_KENT_PRIVATE_KEY` and the dedicated metering secret `CLERK_KENT_TRIAGE_KEY`. Keep upstream model keys on the gateway. [Triggers and recovery](WORKFLOWS.md#new-github-issues)

### CI and release settings

Infrastructure owns the shared gateway, release tooling and reusable CI gates. Enable advanced CodeQL, the dependency graph, Dependabot alerts and security updates, and available secret scanning and push protection. RoboCop uses this repo's native issue fields. [Pipeline and workflow contracts](WORKFLOWS.md) · [Ticket fields](TICKETS.md)

- **Reviewer credentials.** The installed Apps are Obi-Wan (`4276219`), Lint Eastwood (`4271110`) and RoboCop (`4271112`). Keep the App IDs and individual PEMs. Calls use `OBI_WAN_REVIEW_KEY`, `LINT_EASTWOOD_REVIEW_KEY` and `ROBOCOP_REVIEW_KEY` in Actions and Dependabot. Alert jobs use `ROBOCOP_TRIAGE_KEY` separately. Set `GH_AW_OTEL_METRICS=false`, verify the caller’s metering endpoint and check the [job-specific OIDC policy](MAINTENANCE.md#agent-workflow-checks). Keep deployment secrets isolated. [Caller requirements](https://github.com/VanillaIceCube/agent-hub/blob/main/docs/MAINTENANCE.md#caller-changes)
- **Branch protection.** Both `main` and `env-prod` require PRs. On `main`, require resolved review threads and the common, Infrastructure, and reviewer profiles from GitHub Actions. Preserve the existing PR-only bypass. Verify the policy on a successful current-head PR before activating native auto-merge. Gateway promotion remains owner-authorized. [Required checks](MAINTENANCE.md#main-branch-required-checks)
- **Verification after settings changes.** Confirm the independent checks and three native review identities on a same-repository PR and a Dependabot PR. After the authorized merge, check the CodeQL baseline and RoboCop's access to alerts and issue fields. [Workflow diagnostics](MAINTENANCE.md#-checks-and-diagnostics)
- **Host and release setup.** For gateway certificates, networks and the deployment identity, use the gateway guide. For the launcher and its application contract, use the release guide. [Gateway setup](../gateway/README.md) · [Shared releases](../deploy/README.md)
