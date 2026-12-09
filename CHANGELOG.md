# Changelog

All notable changes to this project are documented here.

## 0.2.0 — 2026-12-09

Reference implementation.

- Bun + TypeScript + discord.js bot in `reference/`.
- Idempotent preset setup: roles, categories, channels, permissions, starter
  content, role menus, AutoMod rules, verification level.
- Moderation: warnings, timeouts, purge, slowmode, lockdown/unlock, staff log.
- Reports with claim/resolve buttons and reporter notification; appeals with a
  review button and member notification.
- Honeypot channel with account-age context, join-burst alerts, AutoMod action
  logging.
- Help forum tagging, `/solved`, unanswered-thread nudges, suggestion statuses.
- Optional HTTP `/health` and bearer-protected `/announce`.
- Read-only `doctor` audit and repeatable setup CLI.
- Dockerfile, compose file, and a hardened systemd unit with install/backup notes.
- Added `automod.honeypotChannel` to the preset schema and public presets.
- Added an architecture-decisions record covering the choices that are
  expensive to reverse.
- Added an agent-first entry point: `AGENTS.md`, `llms.txt`, a bootstrap prompt,
  a prompts index, and Claude/Copilot pointer files.
- Added a relative-link check so the agent index and docs cannot silently rot.
- Added a human getting-started guide covering the Discord Developer Portal,
  application ID, bot token, exact invite permissions, server ID, Community,
  role hierarchy, first run, and troubleshooting.
- CI now typechecks and tests the reference implementation with Bun.

## 0.1.0 — 2026-12-09

Initial public kit.

- Five presets: `oss-project`, `creator-community`, `gaming-community`,
  `token-community`, `small-team`.
- JSON Schema for presets and a dependency-free validator that checks
  cross-references, Discord AutoMod constraints, and safety policy.
- Privacy check for snowflakes, invite links, webhooks, tokens, private keys,
  populated secret assignments, and committed secret files.
- Documentation: philosophy, server model, moderation, anti-spam, playbook,
  operations, bot specification, agent prompts.
- Six agent prompts: install, audit, generate copy, review AutoMod, run an
  incident, plan a launch.
- Fill-in templates: server brief, moderation policy, incident note, launch
  brief.
- Unit tests and CI across Node 22 and 24.
