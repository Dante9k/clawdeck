# ClawDeck

**Enterprise OpenClaw management. On your infrastructure.**

ClawDeck is an open-source OpenClaw management platform for enterprise IT operations and AI platform teams. Centralize instance operations, model/provider configuration and channels, with change review, backup recovery and operation records on your own infrastructure.

The current release candidate is a **single-host pilot edition** for trusted administrators. Local administrator and owner accounts are available. Custom roles, enterprise SSO, approval workflows, encrypted credential storage and multi-server management remain planned. See the [enterprise roadmap](docs/ROADMAP.md).

[Website](https://clawdeck.jupyter-community.chatgpt.site/) · [Interactive demo](https://clawdeck.jupyter-community.chatgpt.site/demo.html) · [Quick start](docs/GETTING_STARTED.md) · [简体中文](README.zh-CN.md)

[![Release checks](https://github.com/Dante9k/clawdeck/actions/workflows/ci.yml/badge.svg)](https://github.com/Dante9k/clawdeck/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-476c51.svg)](LICENSE)

> **1.0.0-rc.5 — release candidate.** Built for trusted administrators of a single server. The dashboard currently uses Chinese; the website and deployment guide are bilingual. Validate your exact OpenClaw image before production rollout. See the [acceptance checklist](docs/RELEASE.md).

## Why ClawDeck?

Enterprise teams need a consistent way to operate OpenClaw instances, review configuration changes and recover from mistakes. ClawDeck brings those tasks into one console while preserving existing Compose deployments. Administrators create individual owner accounts and assign specific containers. Owners can view status and logs, and start, stop or restart assigned instances. Mutations record the acting account; the bootstrap admin remains a single shared identity.

| Task                  | What ClawDeck does                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------- |
| Understand your fleet | Discover containers; view Docker health, CPU, memory, ports, Compose projects and recent logs.    |
| Manage instances      | Start, stop and restart individual containers or a selected batch.                                |
| Organize models       | Edit default/fallback models, providers, endpoints, API types, keys and model lists per instance. |
| Configure channels    | Forms for Feishu, Telegram and Discord, plus JSON editing for other channel configurations.       |
| Review changes        | Mask secrets, preview diffs, run the native OpenClaw validator and reject stale revisions.        |
| Recover safely        | Create pre-write backups; preview and restore the editable configuration sections.                |
| Track outcomes        | Persist operation IDs and results; distinguish success, failure and an unknown outcome.           |

Batch model changes preserve each instance’s own credentials and channels. All targets are checked before the first write. If a write fails, the remaining targets are skipped; earlier successful changes remain applied.

## Try it without a server

[Open the interactive demo](https://clawdeck.jupyter-community.chatgpt.site/demo.html), or open `preview.html` from this repository in a browser. It bundles the same UI with an in-memory API. Nothing connects to Docker or a model provider; refreshing resets the sample data.

To try the full HTTP demo locally with Node.js 22.14+:

```sh
node server.mjs --demo
```

Visit <http://127.0.0.1:3210>.

## Deploy on Linux

Prerequisites: Docker Engine, Docker Compose, and permission to use the local Docker socket.

```sh
git clone https://github.com/Dante9k/clawdeck.git
cd clawdeck
sh scripts/install.sh
```

The installer creates a random administrator password in `.env` without overwriting an existing file, builds the panel and waits for its health check. Host Node.js is not required. Read the password on the server; keep `.env` private.

From your computer, open a tunnel:

```sh
ssh -N -L 3210:127.0.0.1:3210 user@your-server
```

Visit <http://127.0.0.1:3210> and sign in as `admin` using `PANEL_PASSWORD`. Add these labels to an existing OpenClaw Compose service, then reapply that service’s Compose configuration:

```yaml
labels:
  io.clawdeck.managed: 'true'
  io.clawdeck.name: 'Atlas'
```

Automatically discovered containers stay read-only until explicitly labelled. Do not replace your existing volumes or environment settings. Follow the [deployment guide](docs/GETTING_STARTED.md) for config paths, persistent storage, rootless Docker and HTTPS.

## Delegate instance operations

Open **用户管理 → 创建负责人** as `admin`. Set a unique username, display name and 16–128 character initial password, then select managed instances. Owners receive status, logs and lifecycle controls only; model keys, channels, configuration, cloning and account management stay administrator-only. Owners can change their own passwords. Administrators can reset passwords, disable accounts and update assignments. Changes revoke existing sessions. See [account operations](docs/OPERATIONS.md).

## Trust and compatibility

### Copy an instance

Open a running, explicitly managed instance and choose **概览 → 复制龙虾**. Preview the transfer report, then create a sibling container with a new volume and a loopback-only port. Configure fresh model keys and channels on the copy. Default/fallback models, provider definitions, Agent identities and UTF-8 workspace files (including Markdown memory) are transferred. Model credentials, source environment, authentication profiles, channels, external mounts and source startup commands are excluded; the Gateway token is regenerated.

This is a filtered workspace copy, not a full state-volume clone: binary files, databases/vector indexes, chat sessions, environment/authentication files, backups and links are excluded. Files are limited to 256 KB each, 2 MB total and 300 files. Known credential values and common key patterns are removed from text, but arbitrary or encoded secrets cannot be reliably detected; review your workspace before copying. Keep workspace writers idle for a consistent snapshot. See the [Chinese transfer specification](README.zh-CN.md#复制龙虾).

The copy pins the existing image ID and requires a trusted credential-free Linux image with Node.js/OpenClaw CLI and no declared automatic volumes. It uses UID/GID 1000, a fresh `clawdeck-copy-*` Docker volume and a fixed launcher. Image environment values are cleared. It is managed directly by ClawDeck, independently of the source Compose project. Custom plugins, tools, networks and advanced settings require separate setup.

Docker socket access grants host-level authority. The panel is for trusted server administrators; it offers two fixed roles and per-container assignment, without tenant isolation, custom roles or SSO. It binds to loopback by default. Use an SSH tunnel, a private network or a properly authenticated HTTPS proxy.

Secrets are masked in API responses and diffs. Actual configurations and backups remain in the OpenClaw container’s storage; this is **not a central encrypted credential vault**. Log masking is best-effort and cannot cover every third-party log format.

Supported editing requires a running container with Node.js, a readable regular configuration file and a working `openclaw config validate --json` command. Native validation must return explicit success. Include-based and read-only configurations are refused. See [compatibility and acceptance](docs/RELEASE.md) before adopting an image.

ClawDeck is an independent community project, not affiliated with or endorsed by OpenClaw.

## Dynamic resource limits

As an administrator, open **实例 → 管理 → 总览 → 调整资源** to preview and apply CPU, memory and PID limits per container. Running Linux containers update without a restart; stopped containers use the limits on their next start. Owners can view limits but cannot edit them. Live shrink checks, revision conflicts, idempotency and operation records are included.

Changes persist for the existing container. Merge the generated service snippet into your original Compose file before recreation; ClawDeck does not edit host deployment files. Limits are ceilings, not reserved capacity or automatic balancing. See the [resource guide and acceptance checks](docs/RESOURCES.md).

## Development

The production server has zero third-party runtime dependencies. Development uses Node.js 22.14+ and pnpm 11.25.0.

```sh
npm install --global pnpm@11.25.0
pnpm install --frozen-lockfile
pnpm format:check
pnpm lint
pnpm build:preview
pnpm test
pnpm build:site
```

The CI matrix checks Linux and Windows on Node 22 and 24. A separate Linux job builds the Docker image and exercises a real Docker socket against a deliberately small OpenClaw CLI protocol fixture. That fixture does not certify every OpenClaw release.

See [CONTRIBUTING.md](CONTRIBUTING.md), the [architecture](docs/ARCHITECTURE.md), [security policy](SECURITY.md) and [roadmap](docs/ROADMAP.md).

## Help the project grow

Useful issue reports include an image tag/digest, a minimal reproduction and sanitized logs. Contributions to real-image compatibility, accessibility, dashboard translations and deployment documentation are particularly welcome. If ClawDeck helps you, a star makes it easier for others to discover it.

## License

[MIT](LICENSE). OpenClaw and third-party provider names belong to their respective owners.
