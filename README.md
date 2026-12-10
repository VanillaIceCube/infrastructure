# 🏗️ Jude Andrew Alaba Infrastructure

**Shared hosting infrastructure for independent applications**

This repository provides the Docker ingress, Nginx routing, and versioned
release standard for applications on `judeandrewalaba.com`, including Notoli
and MacroMapper. Each application owns its own backend, data, and releases.
[Mera Mera no Mi Chest](https://github.com/VanillaIceCube/mera-mera-no-mi-chest) uses the shared application CI and required checks.

## ✨ Features

- Shared HTTPS ingress and application routing.
- Independent application releases with shared tooling verified against `main`.
- Verified application and gateway launches.
- Application onboarding and optional MCP routing.
- Automated validation, security checks, and AI reviews.

## 🚀 Tech stack

- **Routing and hosting:** Nginx, Docker Compose, Cloudflare, and DigitalOcean.
- **Release tooling:** Python and shell scripts.
- **Automation:** GitHub Actions.

## 📚 Documentation

- **[Architecture](docs/ARCHITECTURE.md):** See how the components fit together.
- **[Agent guide](AGENTS.md):** Follow the working agreements.
- **[Gateway](gateway/README.md):** Configure routes.
- **[Releases](deploy/README.md):** Deploy an application.
- **[Tickets](docs/TICKETS.md):** Write and update tickets.
- **[Setup](docs/SETUP.md):** Configure the repository.
- **[Workflows](docs/WORKFLOWS.md):** Follow the pipelines.
- **[Maintenance](docs/MAINTENANCE.md):** Maintain the automation.
- **[Changelog](CHANGELOG.md):** See what changed.

## 📜 License

[Modified MIT License (Non-Commercial Use Only)](LICENSE.md).
Commercial use requires separate permission from the copyright holder.
