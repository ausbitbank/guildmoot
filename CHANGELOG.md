# Changelog

All notable changes to this project are documented here.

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
- Unit tests and CI across Node 20, 22, and 24.
