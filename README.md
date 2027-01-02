<div align="center">

<img src="public/trestl-mark.svg" alt="" width="80" height="64" />

# Trestl

**Project management, on your terms.**

An open-source, self-hosted workspace where you plan projects, track tasks and build roadmaps, and your AI agents can pick up the work.

For one person or a small team. Every feature is included, with no paid tier and no hosted account.

**[Try the live demo](https://trestl.dev/play/)** · [Website](https://trestl.dev) · [Documentation](https://trestl.dev/docs/)

[![CI](https://img.shields.io/github/actions/workflow/status/saynain/trestl/ci.yml?branch=main&label=CI)](https://github.com/saynain/trestl/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/saynain/trestl?color=c45532)](https://github.com/saynain/trestl/releases/latest)
[![MIT license](https://img.shields.io/github/license/saynain/trestl?color=c45532)](LICENSE)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/readme/overview-dark.webp" />
  <img src="docs/screenshots/readme/overview-light.webp" alt="A Trestl project overview with the latest status update, current focus, milestones and a summary of open work" />
</picture>

## Install

Start Trestl with Docker:

```sh
docker run -d --name trestl \
  -p 127.0.0.1:4317:4317 \
  -e APP_ORIGIN=http://localhost:4317 \
  -e SECURE_COOKIES=false \
  -v trestl-data:/app/.data \
  ghcr.io/saynain/trestl:v0.8.2
```

Open **http://localhost:4317** and create your account. Your data stays in the `trestl-data` volume, and you don't need a separate database. `SECURE_COOKIES=false` is only for plain HTTP on your own computer.

The image runs on x86-64 and ARM64, including Apple Silicon and a Raspberry Pi with a 64-bit operating system.

**Other ways to run it**

- **[Docker Compose](deploy/README.md#docker-compose):** host it for a team with PostgreSQL, behind your HTTPS proxy.
- **[Kubernetes](deploy/kubernetes/README.md):** deploy to an existing cluster with Kustomize.
- **[From source](docs/development.md):** run `pnpm dev` with Node.js. No other services needed.
- **[Desktop app](docs/desktop.md#install-and-get-started):** work offline on macOS, Windows or Linux. Download it from the [latest release](https://github.com/saynain/trestl/releases/latest). It isn't signed by Apple or Microsoft yet, so you allow it once when you first open it.

## Features

### Lists and boards

Organize work in nested projects and save the views you use.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/readme/board-dark.webp" />
  <img src="docs/screenshots/readme/board-light.webp" alt="A project board with work items in Backlog, Todo, In progress and In review" />
</picture>

### Roadmaps

Rank initiatives and move the scope line to decide what fits.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/readme/roadmap-dark.webp" />
  <img src="docs/screenshots/readme/roadmap-light.webp" alt="A ranked roadmap with a scope line between what is planned now and what comes later" />
</picture>

### Gantt

Schedule work, link dependencies and see the critical path.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/readme/gantt-dark.webp" />
  <img src="docs/screenshots/readme/gantt-light.webp" alt="A Gantt chart with milestones and the critical path highlighted between two dependent tasks" />
</picture>

### Agent activity

See what your AI agents changed and jump to the item.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/readme/agent-activity-dark.webp" />
  <img src="docs/screenshots/readme/agent-activity-light.webp" alt="The agent activity page showing a status change made by a connected assistant" />
</picture>

### And more

- **Personal inbox:** capture private tasks, ideas and follow-ups before they belong to a project.
- **Canvases:** sketch together in Excalidraw, or turn a [mind map](docs/user-guide.md#planning-with-mind-maps) into tasks.
- **Project updates:** share progress and health, then catch up in a [weekly review](docs/user-guide.md#project-updates-and-weekly-review).
- **Access control:** keep projects private or share them. Sign in with [local accounts, Google, OpenID Connect or your own proxy](docs/installation.md#authentication).

The [user guide](docs/user-guide.md) covers everything in detail.

## Works with your tools

- **AI agents:** connect Claude Code, Codex, Cursor, GitHub Copilot and other [MCP](docs/mcp.md) clients. They act with your permissions. Claude and ChatGPT connect from their own servers, so they also need a public HTTPS address.
- **Git:** import issues from GitHub, Gitea or GitLab, or [sync them both ways](docs/repository-sync.md).
- **Confluence:** [search and link pages](docs/user-guide.md#confluence-documentation) with your own account.
- **Terminal and launcher:** use the [CLI](cli/README.md) or the [Raycast extension](extensions/raycast/README.md).
- **Your own scripts:** build on the [REST API](https://trestl.dev/docs/api/) with scoped tokens.

## Project status

Trestl is an early release. The core workflows are usable. Email and push notifications are not built yet, and larger installations should read the [current limits](deploy/README.md#current-limits) first. Back up before you upgrade.

## Contributing

[Bug reports, ideas](https://github.com/saynain/trestl/issues) and pull requests are welcome. The [contributing guide](CONTRIBUTING.md) explains how to get set up. Please report security problems [privately](SECURITY.md).

Trestl is released under the [MIT license](LICENSE).
