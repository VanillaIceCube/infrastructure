# 🏗️ Infrastructure architecture

<a id="infrastructure-architecture"></a>

Infrastructure owns JudeVerse’s shared Nginx gateway, the release engine, and the CI gates used by FullStackTemplate, Notoli, MacroMapper and Mera Mera no Mi Chest. Each application owns its services, data, credentials, production Compose file and readiness policy. Agent Hub owns gh-aw sources, generated workflows, Codex tools and trusted App publishers for PR review, issue intake and alert grouping. Infrastructure supplies deterministic GitHub Actions policy, including the [Agent Hub gate commands](../.github/scripts/check-agent-hub.js) and [Required CI decision](../.github/scripts/require-ci.js). Each PR orchestrator retains its own triggers and required check names. The [local workflow check](../.github/scripts/check-workflow-calls.js) compares the six proposed trees before a coordinated change. CodeQL scanning and RoboCop’s ticket reconciliation run in separate Infrastructure workflows so scan callers need no agent access.

Each repository owns its `triage-project.yml` triggers and credentials. Infrastructure’s [workflow](../.github/workflows/triage-project.yml) adds opened and reopened issues to the board. It forwards only new issues and manual requests by number to Agent Hub. Clerk Kent decides whether to classify a report, skip it or verify a generated parent. Infrastructure’s [board helper](../.github/actions/judeverse-project/judeverse-project.js) takes an issue ID, preserves an existing lane and can check it against the native status. [Project intake setup](SETUP.md#judeverse-project-intake) · [Triggers and recovery](WORKFLOWS.md#new-github-issues)

<a id="repository-root"></a>

## 📁 Repository root

| Location | What belongs here |
| --- | --- |
| [compose.yml](../compose.yml) | The shared gateway service, pinned Nginx image, certificate and configuration mounts, published ports and external app networks. The services behind the gateway belong in their application repositories. |
| [pyproject.toml](../pyproject.toml) and [uv.lock](../uv.lock) | The Python version and locked development tools for gateway and release work. Change dependencies in the manifest and regenerate the lockfile with uv. Node dependencies for GitHub automation live in `.github/`. |
| Root Markdown and Git settings | `README.md` introduces the project, `AGENTS.md` describes contributor and operator responsibilities, and `CHANGELOG.md` records changes for readers. `LICENSE.md` holds the license. Put checkout conventions in `.gitattributes` and exclusion patterns for local environments, generated output and private files in `.gitignore`. |
| [docs/](./) | Keep repository-wide guides here. This guide covers file placement. [SETUP.md](SETUP.md) covers configuration and [TICKETS.md](TICKETS.md) covers issue tracking. Put pipeline diagrams in [WORKFLOWS.md](WORKFLOWS.md) and automation upkeep in [MAINTENANCE.md](MAINTENANCE.md). |

<a id="gateway-configuration-and-host-tools"></a>

## 🌐 Gateway configuration and host tools

A request comes through Cloudflare to the gateway. Nginx selects a virtual host by hostname and sends the request to the app’s frontend or backend on its configured network. The gateway sets forwarded headers. Each backend trusts its designated proxy address and owns authentication, authorization and data access. [Gateway operations and network assignments](../gateway/README.md)

| Location | Where to make a change |
| --- | --- |
| [gateway/](../gateway/README.md) | Keep host preparation, promotion and operator checks in the gateway guide. The root Compose file mounts the configuration below read-only. |
| [gateway/nginx/](../gateway/nginx/nginx.conf) | Put process-wide and HTTP-wide directives in `nginx.conf`, including log format and the include that loads the virtual hosts. |
| [gateway/nginx/vhosts/](../gateway/nginx/vhosts/) | Add a numbered `NN-app.conf` for a served hostname, following `00-notoli.conf`, `10-macromapper.conf` and `20-sabo.conf`. Set the app’s upstream service names here. Keep app-specific route behavior here too, such as MacroMapper’s longer API timeout. |
| [gateway/nginx/helpers/](../gateway/nginx/helpers/) | Put directives reused by hosts in descriptive `.conf` includes. `app-routes.conf` defines shared locations such as `/mcp`, `headers.conf` sets forwarding headers, `private-backend.conf` handles private backend responses, and `tls.conf` configures certificates. Include a new fragment from its owning server or location. |
| [gateway/scripts/](../gateway/scripts/) | Write gateway tools as Python `.py` files with underscore-separated names. `gateway_transport.py` authorizes the run and transfers the reviewed source. `gateway_release.py` validates and starts it on the host. `check_host.py` checks network membership, addresses and port bindings. The transport explicitly uploads the host scripts, so include any new host-side dependency in that transfer. |

For a new routed app, update its vhost, the Compose attachment, the network checks in the host scripts and the app’s trusted-proxy configuration together. Exercise the route and forwarded headers in the [gateway integration suite](../gateway/tests/integration/routing.test.js) using disposable Docker networks. Gateway promotion and individual app releases have separate workflows and authorization.

<a id="shared-application-release"></a>

## 🚀 Shared application release

| Location | Where to make a change |
| --- | --- |
| [deploy/](../deploy/README.md) | Change bundle construction, parity checks and consumer-file mappings in `build_bundle.py`. Change locking, backup, migration, service startup and readiness in `release.py`. Change the template for **application** deployment in `workflow.yml`. Infrastructure’s own gateway workflow is `.github/workflows/ci-deploy.yml`. |
| [deploy/tests/](../deploy/tests/) | Keep the shared Python `unittest` suite here. Add `test_*.py` modules under `unit/` or `integration/` and retain their `__init__.py` package markers for discovery. Register tests distributed to consumers under `FILES` in `build_bundle.py`. |
| [deploy/tests/unit/](../deploy/tests/unit/test_guards.py) | Extend `test_guards.py` for isolated release rules such as accepted port bindings, readiness responses and failure messages. |
| [deploy/tests/integration/](../deploy/tests/integration/) | Use `test_contract.py` for consumer parity or packaging contracts, `test_preflight.py` for host topology, `test_production.py` for bundle and launcher behavior, and `test_launch_docker.py` for backups, retries and failures with real disposable containers. |
| [deploy/tests/fixtures/](../deploy/tests/fixtures/) | Edit `app.json` and `compose.yml` here when the test consumer needs new policy or services. Its example configuration is copied into a temporary app’s `deploy/production/` before the suite runs. |

Each remote parity check resolves Infrastructure's `main` once and verifies all shared files against that commit. The builder syncs shared Python files and tests and renders the app’s `.github/workflows/ci-deploy.yml`. Check a common change against the fixture and each affected consumer’s own policy. A release uses image digests and a private backup before migration. Failed post-start readiness takes that app’s services offline while the gateway and other apps continue serving. [Consumer update and verification steps](../deploy/README.md)

<a id="github-automation"></a>

## ⚙️ GitHub automation

Write standalone programs, action implementations and tests under `.github/` in JavaScript (`.js`). YAML declares workflows, permissions, step order and short runner commands. Markdown documents contracts, JSON stores package metadata and fixtures, and `dependabot.yml` configures updates. The gateway and application release programs invoked by CI live in their Python directories above. [GitHub setup](SETUP.md)

Infrastructure owns the local Compose network, Nginx forwarding and backend launch checks in [validate-repository.js](../.github/scripts/validate-repository.js). Each application tests how Django handles requests from trusted and untrusted peers.

Each app owns its deployment reporting triggers in `.github/workflows/ci-record-deployment.yml`. The caller invokes [Infrastructure's reusable workflow](../.github/workflows/ci-record-deployment.yml) and [reporter](../.github/actions/record-deployment/action.yml), which record completed Actions attempts in the calling repository.

In Infrastructure, the reusable workflow also listens for completed gateway attempts and accepts owner-verified rollback reports. It records the host's verified Nginx digest and readiness results. [Gateway Deployment records](../gateway/README.md#github-deployment-records)

After recording a success, the reporter reads production deployment statuses in the calling repository and marks superseded releases inactive. The [active release](../deploy/README.md#active-production-release) follows verified activation or rollback order, independent of when the reporting workflows finish.

| Location | Where to make a change |
| --- | --- |
| [.github/](../.github/) | Update `dependabot.yml` for ecosystems and schedules, and `package.json` with its `package-lock.json` for the Node automation environment. |
| [.github/config/](../.github/config/) | Keep shared CI policy data here. [Required check profiles](../.github/config/required-checks.json) list the exact GitHub Actions contexts for each ruleset. The [reviewer audit](../.github/scripts/validate-reviewer-gates.js) and [Dependabot policy](../.github/actions/manage-dependabot-auto-merge/action.yml) both read the `reviews` list. Native approvals are checked separately on the current head. |
| [.github/workflows/](../.github/workflows/) | Put lowercase, hyphenated `.yml` files directly here. The shared validator also recognizes [Agent Hub’s Codex sources and generated locks](MAINTENANCE.md#shared-ci-for-applications). `ci-orchestrator.yml` wires PR jobs, `gate-*.yml` implement reusable checks, `alert-*.yml` handle scanner or alert entry points, `ci-auto-merge.yml` implements the protected Dependabot follow-up, and `ci-deploy.yml` starts gateway deployment. Preserve caller job names that feed required checks. |
| [.github/scripts/](../.github/scripts/) | Keep shared utilities and commands that maintainers run directly here. For example, the policy and CodeQL workflow share language detection. Agent Hub also uses [workflow validation](../.github/scripts/validate-workflows.js), [Actionlint setup](../.github/scripts/install-actionlint.js) and [diagnostic summaries](../.github/scripts/summarize-check-log.js). |
| [.github/actions/](../.github/actions/) | Package each reusable operation with its private helpers. For example, [Dependabot policy](../.github/actions/manage-dependabot-auto-merge/) owns the metadata parser, grant comparison, skipped-check rules and post-merge branch cleanup. [Action reference](MAINTENANCE.md#shared-github-actions) |
| [.github/tests/](../.github/tests/) | Match each implementation to one `<name>.test.js`. Repositories with only workflows keep tests directly here. Repositories with local actions or scripts use the groups below. The audit checks names, placement and coverage. |
| [.github/tests/scripts/](../.github/tests/scripts/) | Unit-test each standalone command or helper using its filename. |
| [.github/tests/actions/](../.github/tests/actions/) | Test the action manifest and implementation together. Give private JavaScript helpers their own matching tests. |
| [.github/tests/workflows/](../.github/tests/workflows/) | Check each workflow’s triggers, permissions and job behavior. For example, `gate-test.yml` pairs with `gate-test.test.js`. |
| [.github/tests/fixtures/](../.github/tests/fixtures/) | Store sample input or expected output as data. Use lowercase hyphenated names and put the scenario last, as in `github-check-runs-failing.json` and `github-check-runs-passing.json`. |

Keep triggers, job order, permissions and credential selection visible in each workflow. Use direct commands for simple tool calls. In each action directory, declare inputs, outputs and composite steps in `action.yml`. Have a step invoke the adjacent `<directory-name>.js` entry point and place action-specific helpers beside it. Reference the action from a workflow or another reachable action. A reusable job loads its implementation at the selected workflow revision and places the caller in `subject/` when it needs both checkouts. The caller owns its triggers, credentials and merge policy. [Workflow authoring conventions](MAINTENANCE.md#shared-ci-for-applications)

<a id="running-the-matching-suite"></a>

## 🧪 Running the matching suite

| Change | Check from the repository root |
| --- | --- |
| GitHub scripts, actions or workflow contracts | With Node 24, install with `npm ci --prefix .github --ignore-scripts --no-audit --no-fund` and run `node .github/scripts/run-automation-tests.js`. The runner discovers `*.test.js` directly under each of the three groups. Run `node .github/scripts/validate-workflows.js --audit` for layout, permissions and references. [Lint and runner prerequisites](MAINTENANCE.md#shared-ci-for-applications) |
| Gateway routing or launch | Run the [gateway checks](../gateway/README.md#checks) on a disposable Docker host. The ingress job runs [unit](../gateway/tests/unit/) and [integration](../gateway/tests/integration/) tests. Keep test data in [fixtures](../gateway/tests/fixtures/). |
| App Dockerfile uv bootstrap | From the app root, run `node ../infrastructure/.github/scripts/run-automation-tests.js`. It runs the app’s workflow tests and the [shared CI checks](../.github/tests/workflows/ci-orchestrator.test.js), including both backend Dockerfiles. [Application checks](../.github/actions/run-app-checks/action.yml) |
| Shared app release | Use the locked Python environment and a disposable Docker daemon. Run `node .github/scripts/run-release-consumer-tests.js` here. The script renders a temporary consumer, checks parity and runs `python -m unittest discover -s deploy/tests -v` there. [Fixture runner](../.github/scripts/run-release-consumer-tests.js) |
