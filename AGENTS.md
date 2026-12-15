# 🏗️ Working in Infrastructure

## 🧭 Scope and ownership

Mera Mera no Mi Chest, Notoli, and MacroMapper are JudeVerse applications built on FullStackTemplate. Notoli owns boards, lists, and collaboration. MacroMapper owns food, meal estimates, and the nutrition diary. Each app owns its product data, credentials, authorization, and app-specific MCP tools.

- **FullStackTemplate** owns the reusable React/Django foundation and the canonical Python MCP framework.
- **Infrastructure** owns shared hosting, ingress, release tooling, CI gates, scanners and JudeVerse project membership.
- **AgentHub** (`agent-hub`) owns the AI reviewers, prompts, review actions, issue classification and security alert triage.

In this repository, change the shared gateway, release engine, or CI checks. Verify changes to a shared contract against each affected app’s configuration.

## 🤝 Working agreements

### Human-first engineering

Write code that a human maintainer can read, debug, and own. A reviewer should be able to follow a request from its entry point to its result and understand what happens on failure.

- Use the framework’s familiar patterns, descriptive names, and explicit control flow. Give a complicated condition a name or break it into steps when that makes the decision easier to follow.
- Keep a behavior near the code that uses it. Add a helper, class, file, or dependency when it solves a concrete problem in this change. A single-use wrapper that only forwards arguments makes the reader follow an extra call.
- Write comments for decisions the code cannot explain, such as why an operation must happen before a transaction commits. Remove narration that repeats what the next line does.

### Simplify the change

- Solve the requested problem at its source. Build for the inputs and callers the project supports today. Leave speculative options, extension points, and unrelated cleanup out of the diff.
- When you change a path, interface, or configuration, update its callers, tests, and documentation together. Let outdated callers fail clearly. Do not keep old entry points, aliases, or fallback behavior to make them work.
- Keep one implementation of each business rule. Before consolidating paths, trace their callers, permissions, side effects, and failure behavior. Preserve meaningful differences between the sister apps.
- Trace environment variables from their documented inputs through workflows and actions to the code that reads them. Define the default where the decision is made and pass overrides through callers. Verify behavior with the variable unset and with an explicit value.
- Remove dead code, unused imports, stale configuration, and obsolete fallbacks that the change exposes. Check references, including registrations and configuration-driven callers, before deleting. Flag uncertain deletions for human review.
- Validate inputs where they enter the system. Handle failures where recovery is possible and make unexpected failures visible. Preserve authorization, data integrity, concurrency controls, and error details callers rely on.

### Cross-repository parity

- Compare the proposed change with the corresponding implementation or convention in JudeVerse. Use [FullStackTemplate](https://github.com/VanillaIceCube/fullstack-template) for shared app foundations, [Infrastructure](https://github.com/VanillaIceCube/infrastructure) for CI and releases, and [AgentHub](https://github.com/VanillaIceCube/agent-hub) for reviewers and triage. Compare implementations in [Notoli](https://github.com/VanillaIceCube/notoli), [MacroMapper](https://github.com/VanillaIceCube/macromapper), and [Mera Mera no Mi Chest](https://github.com/VanillaIceCube/mera-mera-no-mi-chest) when they share the behavior.
- **Flag a core change** when it alters a shared contract, default, or convention. Tell the owner what is changing, which repo owns it, and which repos need the same update for parity. Call out any intentional exception and its reason. Keep the current task within its agreed scope and wait for explicit direction before opening rollout tickets or changing other repositories.

### Library Documentation

Use Context7 when working with unfamiliar, version-sensitive, or recently updated libraries and APIs.

- Check the project's installed dependency version first.
- Consult the official documentation for that version if Context7 is unavailable or its results do not cover the installed version.
- Prefer native library capabilities over custom implementations.
- Avoid deprecated APIs and unnecessary compatibility wrappers.
- Do not upgrade dependencies solely to match documentation examples.
- Keep Context7 queries focused on public APIs. Exclude secrets and proprietary code.

### Review and verification

- Test observable behavior with realistic inputs and focused assertions. Mock external boundaries where needed. Preserve meaningful coverage when simplifying tests.
- Read the final diff as the next maintainer. Trace the normal path and a failure path. Look for duplicated rules, unnecessary branches, and layers you can remove while preserving behavior.
- Follow the boundaries in [ARCHITECTURE.md](docs/ARCHITECTURE.md). When a requested change moves ownership, changes which components depend on each other, or alters a documented flow, identify affected consumers and update the architecture and implementation in the same PR. Surface consequential design decisions for owner review.
- Before editing docs, check what the repository already covers. Update the owning guide when a change makes it inaccurate or when readers need new information to understand or act on the change. Link to existing guidance where it covers the detail. Cut filler and repetition.
- For changes affecting users, contributors, or operators, update [CHANGELOG.md](CHANGELOG.md) in the same PR and describe the effect on the reader. Use the existing date or add one newest-first. Include only categories that have entries, in this order: Added, Fixed, Changed, Removed.

### Commit attribution

Check the active session's system-provided agent identity before adding Codex attribution. In commit and squash commit messages you write, add `Co-authored-by: Codex <codex@openai.com>` exactly once, and only if that identity confirms you are OpenAI Codex and you helped make the changes. Put the trailer in the final block after a blank line and preserve other trailers.

## 📌 Repository constraints

- The owner's promotion of reviewed `main` to `env-prod` authorizes the automatic gateway deployment. Manual retries must also be owner-triggered. Initial host setup requires separate operator authorization. Follow the [gateway operations guide](gateway/README.md) and use disposable infrastructure for tests.
- Keep independent app networks, exact proxy trust, private backups, readiness checks, and consumer parity with `main` intact. Scope cleanup to the operator-authorized resources.
- Keep the retired shared issuer and YNAB integration out of gateway routing. Follow the [owner decision](https://github.com/VanillaIceCube/infrastructure/issues/96).
- Preserve required CI and Dependabot gates. Only eligible verified Dependabot updates may request protected auto-merge. Other merges require the owner’s decision.

## 📁 Where to work

- Changing ingress, host preparation, routes, or trust? Read the [gateway guide](gateway/README.md).
- Changing the launcher, bundle, backups, or consumer parity check? Read the [application release standard](deploy/README.md).
- Keep triggers, permissions, credentials and job order in workflows. Give each reusable operation an action with its private helpers. Reserve `.github/scripts/` for shared utilities and standalone commands.
- Pair each GitHub script, action and workflow with a matching `<name>.test.js` in `.github/tests/scripts/`, `actions/` or `workflows/`. Keep `fixtures/` alongside those groups.
- Keep gateway tests under `gateway/tests/` and application release tests under `deploy/tests/`. Use `unit/`, `integration/` and `fixtures/` in both.
- Changing shared checks, alert coverage, or settings? Read the [workflow guide](docs/MAINTENANCE.md#shared-ci-for-applications) and [GitHub setup](docs/SETUP.md).

## 🎟️ Ticket workflow

Use the existing ticket when it covers the task. Keep its description, fields, and links current as decisions are made or the implementation changes. Follow the [ticket guide](docs/TICKETS.md) for status changes and closure.

## 🧪 Verification

- After an authorized production deployment, the DigitalOcean Docker Agent can help verify what is running. Compare the observed gateway image digest with the release record and check the readiness evidence relevant to the ticket. Record what was observed alongside the deployed revision and the acceptance checks.
- For routing changes, validate `docker compose -f compose.yml config --quiet` and run the gateway integration test in a disposable environment. [Gateway checks](gateway/README.md)
- For shared release changes, run the release suite and verify source parity and the affected consumer suites. For automation, run `node .github/scripts/run-automation-tests.js` with the locked dependencies installed. [Release verification](deploy/README.md)
- Use Playwright MCP to verify browser-visible routing changes against a disposable test gateway. [Playwright MCP setup](docs/SETUP.md#playwright-mcp)
