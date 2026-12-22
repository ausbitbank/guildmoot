# Changelog

All notable changes to this project are documented here.

## Unreleased

- Setup is dry-runnable, reports updated/failed entities per item, reconciles
  role menus by fingerprint, and shares preset validation with the kit. Added
  `doctor --json|--local|--check`, `map`, hierarchical backup verification and
  restore checks.
- Added `/doctor`, `/audit`, `/recap`, `/event`, `/invites`, `/schedule preview`,
  self-service `/warnings`, warning expiry, stale-report/suggestion sweeps,
  appeal outcomes and recusal, help claiming/escalation, FAQ search, preset-aware
  `/help`, member pruning, and monthly summary posts; `schedule.json` drives
  local rhythm posts.
- Added structured `LOG_FORMAT=json` logging with secret redaction and
  `x-request-id` request tracing to both services.
- Sources: per-source poll cadence, dead-letter control endpoints, optional TTL,
  durable digest catch-up/health, webhook repo/actor enforcement, cross-source
  GitHub dedupe groups, CI recovery notices, idempotent `/issue`, and verified
  backups.
- Kit: schema parity checks, reference dataset builder, three-way preset upgrade
  with provenance, placeholder catalog/checker, language catalog/removal guard,
  and release/version consistency check.
- Fleet: `new`/`adopt`/`plan`/`validate`/`upgrade`/`rotate-tokens`/`rm`
  workflows, export from a live server, and shared preset tooling.
- README links the Guildmoot support server as the live `oss-project`
  reference deployment and support forum. Its invite code is the one entry in
  the privacy check's invite allowlist.
- Sources space announcements per channel: `minGapSeconds` applies to each
  `channelKey` independently, so a busy GitHub feed no longer delays devlogs or
  other channels.

- Digests can run on a restricted five-field `cron` schedule in an IANA
  `timezone`, instead of only `intervalHours`.
- GitHub sources accept `ignoredActors`, and merged-PR digests accept the same,
  to drop automation accounts beyond `[bot]`.
- `/announce` takes an optional `image` URL, matching the HTTP API.
- Added `fleet/`: one image, one single-guild container per server, with
  configuration kept in a private directory. The reference bot stays
  single-guild.
- Added `fleet/cli.mjs new <server>`: scaffold a server directory from a preset,
  generate paired local API tokens, add the next free port pair, and update
  `fleet.json` without touching the Discord bot token.
- Added `fleet/export.mjs`: adopt a live server as a fleet preset, inferring
  channels, access, roles, AutoMod, onboarding, and pinned starter copy.
- Refactored the reference bot: setup, handlers, moderation and community are
  split into focused modules behind thin facades; command dispatch is a handler
  map; `Store.open()` applies the schema explicitly.
- Refactored the sources bridge around `SourcesRuntime`, with shared HTTP JSON
  plumbing and per-type config validators.
- Hardened error handling: `UserError` for expected failures, a generic reply
  with a log reference for unexpected ones, `bestEffort()` for user-visible
  writes, and quarantine for corrupt queue rows.
- Added a Prettier gate to `bun run check`, moved CLIs under `src/cli/`, removed
  dead exports, and replaced `as any`/`as never` casts with typed branches.
- Added reconciler, doctor, reference HTTP, format, tag, embed and routing
  tests; `npm run check` now guards the duplicated logger copies.

## 0.9.0 — 2026-12-10

Feature parity with a live production bot: community commands, grouped digests,
CI and deploy alerts, Hive, and thread-to-issue escalation. Integrations stay in
`sources/` (ADR-014).

- Added `/suggest`: a modal that posts a structured suggestion to the
  suggestions forum, tagged `idea`, with a per-user cooldown.
- Added `/faq`: preset `copy/faq.md` is parsed into a select menu of short
  answers. `/faq` is only registered when the copy exists; all five presets ship
  a starter FAQ.
- Moved suggestions now announce `shipped` work in the announcements channel
  once, with the `updates` ping when the role exists.
- `/report` and `/appeal` have per-user cooldowns, and reports still block
  self-reports.
- Added an optional public join welcome (`onboarding.welcomeMessage`) alongside
  the existing welcome DM.
- `/status` now reports announcement counts and, when a sources bridge is
  configured, queue depth and last poll.
- Setup adds missing forum tags to an existing forum instead of waiting for a
  recreate, and warns when Discord's 20-tag limit is reached.
- Added `/issue`: a thread-to-GitHub escalation with a preset allow-list,
  redacted transcript, `triaged` tag, and a prefilled-link fallback. The bot
  holds no Issues token; the sources bridge does.
- Added `/digest`, `/sync`, and `/queue` as authenticated proxies to the sources
  bridge, registered only when `SOURCES_URL` is set.
- Added `GET /pulse`: aggregate 7-day community activity for digest headers.
- Sources: added a `hive` adapter (devlog/tour/release classification, links
  default to `https://banksia.io`), a `github-ci` adapter, and a
  `github-webhook` source verified with HMAC-SHA256 and delivery-ID dedupe.
- Sources: GitHub feeds now ignore bot accounts and group commits per branch.
- Sources: digests gained a `merged-pulls` mode with label sections, contributor
  credits, per-section caps, and an optional community pulse.
- Sources: added `POST /sync`, `/queue/flush`, `/digest`, `/issue`, and
  `/deploy` behind `ADMIN_TOKEN`, with `bun run sync`, `digest`, `queue:flush`,
  and `notify:deploy` CLIs.
- Sources: added repeated-failure alerts with a cooldown, and deploy notices
  that link a compare view against the previous commit.
- Added `integrations.github.issueRepos` and `issueLabels` to the preset schema
  and validator.
- Docs: preset reference, bot specification, operations runbook, field notes,
  security guarantees, and ADR-014.

## 0.8.0 — 2026-12-10

Reference lookups, and feeds that can be split by section.

- Added `/lookup`: a preset can ship a static `reference.json` (wiki, catalogue,
  glossary, FAQ index) and the bot exposes it as a public command with
  autocomplete, ranked matching, fact cards, and ambiguity handling. `/lookup` is
  only registered when the dataset exists, and `/help` points at it.
- Added `reference` to the preset schema, the loader, the validator, the docs,
  and [`templates/reference.example.json`](templates/reference.example.json).
  Paths are preset-relative and may not escape the preset folder.
- Sources `include` / `exclude` now also match the feed category and the absolute
  item URL, so one mixed feed can be split into several channels with
  `"include": "/devblog/"`.
- Sources webhooks accept `native`, inherit it from the source, and validate it,
  so a POST can post a bare URL and let Discord build the Open Graph card.

## 0.7.0 — 2026-12-10

Renamed the project to Guildmoot.

The previous name shared a page with three unrelated companies, a GitHub
organisation, and an existing Discord access product, and the `-wright`
construction is already used for the same community-building idea elsewhere.
Guildmoot keeps Discord's own vocabulary — a guild is a server — and names what
the kit actually provides: an assembly and the rules it settles. See
[ADR-013](docs/DECISIONS.md).

Breaking for existing deployments:

- `GUILDWRIGHT_URL` is now `GUILDMOOT_URL` in `sources/` and `compose.yml`.
- The default database file is `data/guildmoot.sqlite`. Rename the existing file
  before upgrading, or the bot starts with empty state.
- The systemd unit is `guildmoot.service`, running as `guildmoot`.
- Package names are `guildmoot`, `guildmoot-reference`, and `guildmoot-sources`.

## 0.6.0 — 2026-12-10

Operating a live server: admin change guidance, stable AutoMod matching, and
sources backups.

- Added [changing a live server](docs/ADMIN-CHANGES.md): what admins can edit by
  hand, what `/setup` overwrites, what breaks the bot, and how to make permanent
  changes through presets and sources config. Linked from the README,
  documentation index, operations runbook, and `llms.txt`.
- AutoMod rules are now matched by stored rule ID, then exact name, then the
  ` · <Rule>` suffix, so renaming the guild and running `/setup` updates rules
  instead of creating duplicates. Setup records rule IDs in its `managed` table.
- AutoMod names shorten the guild prefix, not the rule name, when the combined
  name would exceed Discord's 100-character limit.
- `bun run doctor` now reports duplicate managed AutoMod rule names, stale stored
  channel/category IDs, and managed category type mismatches.
- Added `bun run backup` to `sources/`, matching the reference bot: a consistent
  online SQLite snapshot, `sources-<timestamp>.sqlite` naming, retention pruning,
  and separate prefixes so both services can share a backup directory.
- Documented sources backup retention and restore steps in `sources/README.md`
  and the operations runbook.

## 0.5.0 — 2026-12-10

Language rooms and kit cleanup.

- Added `npm run languages` / `scripts/add-languages.mjs`, a no-duplicate
  language-room generator with a 12-language catalog, aliases, dry runs, topic
  refresh, and optional ordering.
- Added [language rooms](docs/LANGUAGES.md) documentation and tests.
- Added field notes and language links to the README and `llms.txt`.
- Neutralized live-test examples in the X adapter docs and tests so the public
  kit contains no project-specific names or accounts.

## 0.4.0 — 2026-12-09

Onboarding and live-server polish.

- Added optional welcome-screen and native-onboarding configuration to the preset
  schema, validator, reference types, and setup.
- Native onboarding supports prompts, options, role/channel grants, and default
  channels.
- The bot now deletes its own “pinned a message” system notices without removing
  the pins, both on startup and as they happen.
- Added a sources `backfill` command for deliberately posting an existing feed
  backlog, with a configurable gap.
- Added an additive migration for pre-baseline source rows.
- Added an `x` source adapter that reads a public X profile timeline without an
  API key, including photos and video thumbnails.
- Added a per-source `native` mode that posts the URL bare so Discord builds its
  own playable preview. Custom embeds suppress Discord's YouTube and X video
  players, so video feeds should use this mode.
- RSS now understands nested `media:group` thumbnails and descriptions, used by
  YouTube feeds, and no longer repeats a title as the description.
- Announcement embeds omit a description when it would only repeat the title.
- The X adapter retries transient 404/429/5xx responses.
- Added [field notes](docs/FIELD-NOTES.md) covering Discord previews, feed
  parsing, moderation constraints, and migration checks.

## 0.3.1 — 2026-12-09

Live-guild fixes.

- The bot now requests **Mention Everyone** so it can deny `@everyone` mentions
  in managed channels. Setup warns and continues if the permission is missing
  instead of failing midway.
- Discord allows only one Member Profile AutoMod rule. The validator enforces
  that limit and the token preset no longer declares two.
- Setup now applies the preset's server description and orders categories and
  channels to match the preset.
- The privacy check ignores local, gitignored secret files such as `.env` while
  still rejecting tracked ones.
- The setup CLI prints a stack trace with `LOG_LEVEL=debug`.
- The getting-started guide and permission test use the updated invite integer.
- Added baseline-on-first-run so adopting an existing feed does not dump its
  backlog into the server, plus a `backfill` command to post it deliberately.

## 0.3.0 — 2026-12-09

Dynamic content bridge.

- Added `sources/`: a separate Bun service for RSS/Atom, GitHub releases,
  commits, issues and pulls, and authenticated webhooks.
- Deduplication by source and external ID, a minimum post gap, retry/backoff,
  dead-letter handling, and a health endpoint.
- Scheduled digests that group recently sent items into one post.
- GitHub label filters, RSS include/exclude filters, media images, and a
  configurable queue.
- Added `/announce` to the reference bot and richer `POST /announce` fields:
  kind, image, thread, role ping, source/external ID.
- Announcement deduplication in the bot database, crossposting, and discussion
  threads.
- Added a sources test suite, Dockerfile, compose file, and CI job.
- Added an all-in-one root compose file for the bot and sources.
- Added a consistent SQLite backup command with retention pruning.
- Added `npm run init`: a human/agent-friendly wizard that writes
  `reference/.env`, optionally creates a private local preset, and optionally
  seeds the sources config.
- Agent instructions, decisions, and docs now cover the bridge.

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
