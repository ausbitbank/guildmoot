# Architecture decisions

Short records of the choices that are expensive to reverse. Change them
deliberately, with a migration note.

## ADR-001 — Presets are data, not code

**Context.** Every community wants slightly different channels, roles, and
wording. Hard-coding a server means forking a bot.

**Decision.** A server is described by `preset.json` plus Markdown copy. The
validator enforces structure; the reference bot reconciles it.

**Consequences.** Presets are reviewable, diffable, and portable across bots.
Anything semantic that a preset cannot express (feeds, dashboards) belongs in a
separate service.

## ADR-002 — Single guild

**Context.** Multi-guild support changes configuration, rate limits, data
isolation, and command registration.

**Decision.** One bot instance manages one guild.

**Consequences.** Simpler state and permissions. A fleet needs a supervisor and
per-guild configuration; do not bolt it onto this reference.

## ADR-003 — No Message Content intent

**Context.** Reading every message is the easy way to build moderation features,
and the fastest way to lose trust.

**Decision.** Do not request Message Content or Presence. Use slash commands,
AutoMod, thread events, and message metadata for the honeypot.

**Consequences.** Some content-based features are impossible by design. If a
feature needs content, it needs a separate, explicit consent model.

## ADR-004 — Security vocabulary is alert-only

**Context.** Scammers say "seed phrase" and so do people warning about scams.
Blocking the vocabulary breaks the community's ability to protect itself.

**Decision.** High-confidence abuse blocks. Ambiguous security, recovery, and
finance vocabulary alerts a human.

**Consequences.** Staff see some noise. That is cheaper than punishing the
conversation the community exists to have.

## ADR-005 — Idempotent setup by stored IDs

**Context.** Re-running setup must repair a partial install without duplicating
roles or channels.

**Decision.** Match entities by configured ID, then stored ID, then name and
compatible type. Create only what is missing. Report created, reused, and
warnings. Never delete in setup.

**Consequences.** Renaming a managed channel may be reverted on the next run.
Adopting a human-managed channel needs `CHANNEL_<KEY>` so setup leaves its name
alone.

## ADR-006 — AutoMod rule names carry the guild prefix

**Context.** Discord rules are matched by name. A second bot or a renamed preset
must not create duplicates.

**Decision.** The reference bot writes `<Guild> · <Rule>`, stores the rule ID in
its `managed` table, and matches by stored ID, exact name, then the
` · <Rule>` suffix.

**Consequences.** A guild rename updates rules in place instead of creating
duplicates. Duplicate names are reported by `doctor` and never deleted
automatically; a human removes the extra rule.

## ADR-007 — Join bursts alert, they do not ban

**Context.** Launches and raids both produce join spikes. Automated bans during a
launch are unrecoverable.

**Decision.** A join burst posts a staff alert. Verification, slowmode, and
lockdown are explicit actions.

**Consequences.** A human must respond quickly. The bot buys time; it does not
make identity judgements.

## ADR-008 — No feed ingestion in the reference bot

**Context.** Announcement feeds are project-specific: GitHub, blogs, Hive,
YouTube, RSS, a CMS.

**Decision.** The reference bot accepts announcements through a protected HTTP
endpoint and a `/announce` command. RSS/Atom, GitHub, and webhook ingestion live
in the separate `sources/` service.

**Consequences.** Integrations stay small and replaceable. The bot can run
without feeds; the bridge can run without a Discord token. The preset and
moderation model remain the reusable core.

## ADR-009 — Raid controls are authorised by Moderate Members

**Context.** Moderators need to stop a raid quickly, but Manage Channels lets
them reshape the server.

**Decision.** `/lockdown`, `/unlock`, and `/slowmode` require Moderate Members;
the bot applies them with its own Manage Channels permission.

**Consequences.** Channel administration stays with admins. The bot's role must
remain above the channels it manages.

## ADR-010 — Bun and discord.js for the reference

**Context.** The kit needs a concrete implementation that is easy to read, run,
and adapt.

**Decision.** Use Bun with TypeScript and discord.js. Use `bun:sqlite` for state.

**Consequences.** Fast install and a single runtime. The design is not tied to
Bun: the permission profiles, AutoMod builder, store contract, and command
surface can be ported.

## ADR-011 — SQLite in WAL mode

**Context.** One guild produces small, transactional state: warnings, reports,
threads, suggestions, joins, IDs.

**Decision.** Use SQLite with WAL and idempotent schema creation plus small
additive migrations.

**Consequences.** Backups are a single file. Multi-process writers are not
supported; run one bot instance per database.

## ADR-012 — Copy lives with the preset

**Context.** Generic copy is bland, and project copy drifts from configuration.

**Decision.** Each preset folder owns its `copy/*.md`. Setup links `#channel`
names to real mentions and warns about remaining `[PLACEHOLDERS]`.

**Consequences.** Editing copy is a file edit, not a code change. Every preset
must keep its copy in sync with its channel keys; the validator checks starters,
and copy references are checked for stale names.

## ADR-013 — The project is named Guildmoot

**Context.** The previous name collided with three unrelated companies, a GitHub
organisation, and an existing Discord access product. The `-wright` construction
is also already used for the same community-building idea by another studio, and
`Guild*` names compete with Guilded and GuildWard in this market.

**Decision.** Guildmoot: *guild* is Discord's own word for a server, and a
*moot* is an assembly that settles the rules. The name describes governance
rather than decoration, which is what the kit actually sells.

**Consequences.** The wordmark is one word, capital G. Derived identifiers are
`guildmoot`, `GUILDMOOT_URL`, `guildmoot.sqlite`, and `guildmoot.service`. Do not
abbreviate to initials. The `-wright` construction is retired: a future rename
needs the same collision check, not a synonym swap.

## ADR-014 — Integrations live in the sources bridge

**Context.** A live community wants GitHub activity, CI failure alerts, deploy
notifications, Hive devlogs, and thread-to-issue escalation. Each needs a
credential with write or deploy scope, and each is a source of inbound data.
ADR-008 keeps feed ingestion out of the favour of the moderation bot.

**Decision.** Every integration lives in `sources/`. The bot exposes only
`GET /health`, `GET /pulse`, and `POST /announce`. Staff commands `/digest`,
`/sync`, `/queue`, and `/issue` proxy to authenticated control endpoints on the
sources service. The bot never holds a GitHub Issues token, a webhook secret, or
deploy credentials. The sources bridge can run without a Discord token, and the
bot can run without feeds.

**Consequences.** One more optional service to deploy for the richer features.
`SOURCES_URL` and `SOURCES_ADMIN_TOKEN` enable the proxy commands; without them
the bot is exactly the smaller reference implementation. Secrets stay split:
`GITHUB_TOKEN` (read), `GITHUB_ISSUE_TOKEN` (issues write),
`GITHUB_WEBHOOK_SECRET` (HMAC), and `ADMIN_TOKEN` (control API). Do not move feed
polling or write credentials back into the bot.

## ADR-015 — Small utilities are duplicated per package, not shared by import

**Context.** `reference/` and `sources/` are deployed as separate Bun
packages with separate lockfiles and images. They share a handful of tiny
helpers: the logger, `truncate`, `json`/`safeEqual`, and the backup routine.
Importing across package roots would force a workspace build and couple the
two release cycles for under 100 lines of code.

**Decision.** Keep the small helpers local to each package and treat the
duplication as a boundary, not an accident. The logger is byte-identical and a
root test fails if the copies drift. Package-specific differences (the
`guildmoot-` vs `sources-` backup prefix, HTTP error wording) stay local. Do
not add a shared package for helpers this small; revisit only if a third
consumer appears or the shared surface grows past a few hundred lines.

**Consequences.** A deliberate edit to the logger must be made twice; the
parity test makes the omission loud. Larger shared logic (preset shape,
announcement payload) belongs in the documented JSON/HTTP contracts instead of
imported code.
