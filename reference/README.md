# Guildmoot reference bot

A working Bun + TypeScript implementation of the Guildmoot model. It reads a
preset and reconciles a Discord server into that shape, then runs the moderation
and community workflows.

This is a **reference implementation**, not a hardened multi-tenant product. It
is typechecked, unit-tested, and designed to be inspected and adapted. Verify it
against a test server before using it on a community you care about.

## What it does

| Area | Behaviour |
| --- | --- |
| Setup | Idempotent roles, categories, channels, permissions, starter posts, AutoMod rules, role menus, welcome screen, native onboarding |
| Roles | Self-serve ping and interest menus, hierarchy checks |
| Moderation | Warnings, timeouts, purge, slowmode, lockdown/unlock, staff log |
| Reports | `/report` → mod-log with claim/resolve buttons, reporter notification |
| Appeals | `/appeal` → mod-log with a review button and member notification |
| Anti-spam | AutoMod provisioning from the preset, honeypot channel, join-burst alerts, pin-notice cleanup |
| Community | Help forum tagging, `/solved`, nudges, suggestion statuses, optional welcome DM |
| Operations | `/status`, `/announce`, health endpoint, protected HTTP announcements |
| Safety | Preset validation, dry-run audit, no Administrator, no Message Content intent |

It deliberately does **not** include external source feeds, a web dashboard,
tickets, music, economy, or leveling. RSS/Atom, GitHub, Hive, CI, deploys, and
webhook ingestion live in the optional [`sources/`](../sources/) companion, so
the bot can run without feeds and the bridge can run without a Discord token
(ADR-014).

## Requirements

- [Bun](https://bun.sh) 1.4+
- A Discord application and bot token
- A server where you can install the bot

## 1. Create the Discord application

For the full human walkthrough, including the Developer Portal login, token,
invite URL, server ID, Community, and role hierarchy, see
[`docs/GETTING-STARTED.md`](../docs/GETTING-STARTED.md).

1. Create an application at <https://discord.com/developers/applications>.
2. Add a bot and copy the token.
3. Enable **Server Members Intent** only if you set `JOIN_ALERTS_ENABLED=true`
   or the preset has `onboarding.welcomeDm: true`.
4. Do **not** enable Message Content or Presence.
5. Invite the bot with the `bot` and `applications.commands` scopes, and these
   permissions:
   - View Channels
   - Send Messages
   - Send Messages in Threads
   - Create Public Threads
   - Manage Threads
   - Embed Links
   - Attach Files
   - Read Message History
   - Manage Messages
   - Manage Roles
   - Manage Channels
   - Manage Server
   - Moderate Members
   - Pin Messages
   - View Audit Log (recommended)
   - Mention Everyone (used only to deny @everyone mentions in managed channels)

   Do not grant Administrator.

The bot's role must sit **above** every role it assigns or moderates, and below
your human admin role.

## 2. Configure

```bash
cd reference
bun install
cp .env.example .env
```

Fill in at least:

```dotenv
DISCORD_TOKEN=
DISCORD_GUILD_ID=
PRESET_PATH=../presets/oss-project/preset.json
```

Fill the token and guild ID from the Discord developer portal and your server
settings. Keep them out of version control.

To adopt existing channels or roles, set `CHANNEL_<KEY>` or `ROLE_<KEY>`, for
example `CHANNEL_MODLOG=123...` or `ROLE_MODERATOR=123...`. These are Discord
IDs and must never be committed.

## 3. Audit and install

```bash
bun run doctor     # read-only checks
bun run setup      # reconcile the preset
bun run doctor     # verify again
```

`bun run setup` is safe to repeat. It reuses by stored ID, then by name and
compatible type, and reports what it created, reused, and skipped.

Community is required for forums and announcement channels, and only the server
owner can enable it. Without Community, the bot creates text channels and warns.

## 4. Run

```bash
bun run start
```

Commands are registered in the configured guild on startup
(`REGISTER_COMMANDS=true`). Set it to `false` if you register commands yourself.

## Commands

| Command | Who | Purpose |
| --- | --- | --- |
| `/setup` | Manage Server | Reconcile the preset |
| `/status` | Manage Server | Preset, uptime, counts, lockdown state |
| `/roles` | Manage Server | Repost and pin the role menus |
| `/announce` | Manage Server | Post an announcement, release, event, or digest now; optional image URL |
| `/help` | Everyone | Where to read, ask, and report |
| `/rules` | Everyone | Show the rules copy |
| `/suggest` | Everyone | Open a modal and post a structured suggestion |
| `/faq` | Everyone | Browse short answers from `copy/faq.md` |
| `/lookup` | Everyone | Look up an entry in the preset’s reference dataset |
| `/report` | Everyone | Private report with claim/resolve buttons |
| `/appeal` | Everyone | Request a moderation review |
| `/solved` | Thread owner / staff | Close a help thread |
| `/suggestion` | Manage Threads | Move a suggestion through statuses; shipped posts to announcements |
| `/issue` | Manage Threads | Open a GitHub issue from a thread (allow-listed repos) |
| `/warn` | Moderate Members | Log a warning and DM the member |
| `/warnings` | Moderate Members | Show warning history |
| `/timeout` | Moderate Members | Time out a member |
| `/purge` | Manage Messages | Delete recent messages, preserving pins |
| `/slowmode` | Moderate Members | Set channel slowmode |
| `/lockdown` / `/unlock` | Moderate Members | Pause or restore posting |
| `/stats` | Everyone | Last 7 days of activity |
| `/digest` | Manage Guild | Preview or post the digest via the sources bridge |
| `/sync` | Manage Guild | Poll sources now via the sources bridge |
| `/queue` | Manage Guild | Inspect or flush the sources queue |
| `/about` | Everyone | Preset and source information |

Lockdown, unlock, and slowmode are authorised with **Moderate Members** but
applied with the bot's **Manage Channels** permission. Moderators do not need
channel administration to stop a raid.

## Reference lookups

A preset can ship a static reference dataset — a game wiki, a product catalogue,
a glossary, an FAQ index — and the bot exposes it as `/lookup` with
autocomplete. `/lookup` is only registered when the dataset exists.

```json
{
  "reference": "reference.json"
}
```

```json
{
  "schemaVersion": 1,
  "name": "Example reference",
  "homeUrl": "https://example.com/wiki/",
  "entries": [
    {
      "id": "bakery",
      "title": "Bakery",
      "category": "Building",
      "group": "Processing",
      "summary": "Bakes bread from flour.",
      "facts": [{ "label": "Cost", "value": "150 denarii" }],
      "url": "https://example.com/wiki/bakery/",
      "image": "https://example.com/wiki/bakery.png",
      "aliases": ["bakeries"]
    }
  ]
}
```

The path is preset-relative and may not escape the preset folder. Matching
prefers an exact id, then an exact title, then an alias, then a prefix, then a
category name. A confident single hit returns a card with facts, link, and
image; a broad or ambiguous term returns a short list. The dataset is loaded
once at startup, so update it with a deploy rather than at runtime.

See [the preset reference](../docs/PRESET-REFERENCE.md#reference-dataset) for
the full field list and [`templates/reference.example.json`](../templates/reference.example.json)
for a copyable starting point.

## HTTP API

Set `HTTP_ENABLED=true` (default) and optionally `ANNOUNCE_TOKEN`.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/health` | none | Liveness, preset, uptime, counts |
| `GET` | `/pulse` | Bearer | Aggregate 7-day community activity |
| `GET` | `/suggestions` | Bearer | Read suggestion threads for an external growth loop |
| `POST` | `/suggestions/:threadId/comment` | Bearer | Post a lifecycle update into a suggestion thread |
| `GET` | `/suggestions/:threadId/approval` | Bearer | Read the owner approval state |
| `POST` | `/suggestions/:threadId/approval` | Bearer | Post or reuse the owner approval prompt |
| `POST` | `/suggestions/:threadId/approval/status` | Bearer | Sync a dashboard approval decision |
| `POST` | `/announce` | Bearer | Post an announcement embed |

```bash
curl -X POST http://127.0.0.1:8790/announce \
  -H "Authorization: Bearer $ANNOUNCE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title":"Release 1.2","summary":"What changed and where to read more.","url":"https://example.com/release","channelKey":"announcements","kind":"release","thread":true,"source":"deploys","externalId":"release-1.2"}'
```

Optional fields:

| Field | Purpose |
| --- | --- |
| `kind` | `announcement`, `release`, `event`, or `digest` (embed color) |
| `image` | Absolute image URL |
| `thread` | Open a discussion thread on a text channel |
| `roleKey` | Ping a preset role, for example `releases` |
| `source` + `externalId` | Dedupe retries in the bot database |

`channelKey` defaults to `announcements`. Announcement channels are crossposted
automatically. Delivery is idempotent when `source` and `externalId` are set.
Bind to loopback unless a reverse proxy terminates TLS.

### Suggestion integration API

The same `ANNOUNCE_TOKEN` authorises a small read/write API for growth loops and
other external tools. It returns the suggestion threads the bot already tracks,
including the starter body, status and Discord URL:

```bash
curl "http://127.0.0.1:8790/suggestions?days=30&limit=50" \
  -H "Authorization: Bearer $ANNOUNCE_TOKEN"
```

Post a lifecycle update back into a thread with a plain message or a validated
Discord embed:

```bash
curl -X POST http://127.0.0.1:8790/suggestions/THREAD_ID/comment \
  -H "Authorization: Bearer $ANNOUNCE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"status":"shipped","embed":{"title":"Faster search — update","description":"This is live in production.","color":5886874,"fields":[{"name":"Status","value":"Live in production","inline":true}]}}'
```

The embed validator accepts `title`, `description`, `color`, up to 10 `fields`,
`footer.text` and an ISO `timestamp`. It never accepts arbitrary Discord API
payloads. An optional `status` (`idea`, `planned`, `shipped`, `declined`) moves
the stored suggestion and its forum tag; `shipped` also posts the normal
announcement once. This is the integration the Banksia Growth OS uses as
`GUILDMOOT_ANNOUNCE_TOKEN`.

### Owner approvals

When a plan is ready, an external loop can post an approval prompt into the
suggestion thread:

```bash
curl -X POST http://127.0.0.1:8790/suggestions/THREAD_ID/approval \
  -H "Authorization: Bearer $ANNOUNCE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"decisionId":"2026-12-10-faster-search.md","summary":"A small index is the smallest useful test.","score":"57.5/65 · now","rationale":"Strong signal with a small test."}'
```

The bot posts an embed with an approval button and **Decline**. The approval
button reads **Approve build** for `Kind: code`, **Approve step** for
`Kind: operator`, and **Acknowledge** for `Kind: park`. Only the configured
project owner can use them: set `OWNER_DISCORD_IDS` to a
comma-separated allow-list, or leave it unset to fall back to the guild owner.
A member with Manage Server does not inherit approval. The result is
stored and returned by `GET /suggestions/:threadId/approval`, so Growth OS can
poll it every couple of minutes. A dashboard decision can be synced with
`POST /suggestions/:threadId/approval/status`.

The [`sources/`](../sources/) service uses the announce endpoint for RSS/Atom,
GitHub, and authenticated webhooks.

## Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `DISCORD_TOKEN` | — | Required |
| `DISCORD_GUILD_ID` | — | Required |
| `DISCORD_CLIENT_ID` | — | Optional, for tooling |
| `PRESET_PATH` | `../presets/oss-project/preset.json` | Preset to reconcile |
| `DATABASE_PATH` | `./data/guildmoot.sqlite` | SQLite state |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |
| `REGISTER_COMMANDS` | `true` | Register guild commands on ready |
| `MODERATION_ENABLED` | `true` | Provision AutoMod and safety settings |
| `SETUP_PRESERVE_LAYOUT` | `false` | Keep existing roles, channel permissions and ordering; still create missing entities |
| `HONEYPOT_TIMEOUT_MINUTES` | `60` | Honeypot timeout |
| `JOIN_ALERTS_ENABLED` | `false` | Requires Server Members intent |
| `JOIN_BURST_THRESHOLD` | `5` | Joins inside the window |
| `JOIN_BURST_WINDOW_SECONDS` | `60` | Join-burst window |
| `HELP_NUDGE_ENABLED` | `true` | Nudge unanswered help threads |
| `HELP_NUDGE_HOURS` | `24` | Hours before the nudge |
| `SOURCES_URL` | — | Optional sources control API; enables `/digest`, `/sync`, `/queue`, `/issue` |
| `SOURCES_ADMIN_TOKEN` | — | Bearer token for that API; required with `SOURCES_URL` |
| `ISSUE_DEFAULT_REPO` | — | Fallback repo for `/issue` when the preset lists none |
| `ISSUE_REDACT_PATTERNS` | — | Extra regexes for transcript redaction |
| `OWNER_DISCORD_IDS` | — | Project-owner Discord IDs allowed to approve a build; defaults to the guild owner |
| `HTTP_ENABLED` | `true` | Health, pulse, suggestions, and announce API |
| `HTTP_HOST` / `HTTP_PORT` | `127.0.0.1` / `8790` | Bind address |
| `ANNOUNCE_TOKEN` | — | Bearer token for announce and suggestions; at least 24 characters |
| `SOURCE_URL` | — | Optional source link shown by `/about` |

## Architecture

```text
src/
  index.ts          client, events, shutdown
  config.ts         environment parsing
  preset.ts         preset loading and minimal validation
  permissions.ts    access profiles, overwrite generation
  setup.ts          setup ordering, preflight, and result
  setup/            role, channel, onboarding, AutoMod, menu and content reconcilers
  announce.ts       embeds, dedupe, crosspost, discussion threads
  commands.ts       slash command definitions
  interactions.ts   interaction router and permission checks
  handlers/         command, menu, button, and modal handlers by domain
  moderation.ts     moderation facade
  moderation/       warnings, lockdown, protections, and report embeds
  community.ts      community facade
  community/        help threads, suggestions, and forum tags
  faq.ts            markdown FAQ parser for /faq
  issues.ts         thread transcript, redaction, and issue drafts for /issue
  sources-client.ts control-API client for /digest, /sync, /queue, /issue
  store.ts          SQLite state and workflow records
  http.ts           health, pulse, and announcement API
  cli/setup.ts      setup/audit entry point
  cli/backup.ts     backup entry point
  doctor.ts         read-only checks
```

The service classes take Discord objects as arguments, so the pure parts
(permission profiles, AutoMod rule building, lockdown scopes, storage,
duration parsing) are unit-tested without a live guild.

## Tests

```bash
bun run check
```

This runs `tsc --noEmit` and the Bun test suite. The live Discord path is
exercised by `bun run doctor` and `bun run setup` against a test server.

## Docker

From the repository root:

```bash
docker build -f reference/Dockerfile -t guildmoot .
docker run --env-file reference/.env -v "$PWD/reference/data:/app/data" guildmoot
```

Or:

```bash
cd reference
docker compose up -d --build
```

The compose file mounts `../presets` read-only and stores SQLite in
`reference/data`.

### systemd

A hardened unit and install/backup steps live in
[`deploy/`](deploy/).

## Backups

The SQLite database is the source of truth for managed IDs, queue state,
warnings, reports, appeals, help threads, suggestions, and announcements.

```bash
bun run backup
# or:
bun run backup --source=/var/lib/guildmoot/guildmoot.sqlite --out=/var/backups/guildmoot --keep=14
```

The command uses SQLite's serializer to take a consistent copy while the bot is
running, writes `guildmoot-<timestamp>.sqlite`, and prunes older copies. Test a
restore into a scratch directory before you need it.

## Security notes

- The bot does not request Message Content or Presence.
- Do not grant Administrator.
- Tokens stay in the environment or a secret manager.
- The HTTP announce endpoint is disabled until `ANNOUNCE_TOKEN` is set.
- Setup never deletes a channel, role, or rule.
- The honeypot ignores staff and users with Manage Messages.
- Report and appeal contents stay in the staff mod-log.

## Known limits

- Single guild only.
- No feed ingestion in this process; run the optional [`sources/`](../sources/)
  bridge when you need dynamic content.
- No member verification flow beyond Discord's verification level and role gates.
- No automatic ban on join bursts; staff decide.
- No multi-language framework; copy is whatever the preset provides.
- SQLite is enough for one community; use a different store for a fleet.

If you need any of these, add them as a separate service rather than growing
this reference bot.

## License

MIT. See [`../LICENSE`](../LICENSE).
