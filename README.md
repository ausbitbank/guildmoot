# Guildmoot

<img src="docs/assets/guildmoot-card.png" alt="The Guildmoot mark: an iridescent glass GM monogram on a nebula field" width="640">

**Opinionated, portable presets for launching a Discord server that is actually
usable — and a matching moderation and anti-spam playbook.**

Guildmoot is not a bot you install and forget. It is a design system for
community servers: a channel and permission model, a set of ready-to-use
archetypes, moderation policy, starter copy, and agent prompts that can install
or audit a server through the Discord API.

The kit is deliberately tool-agnostic. Use it with an AI agent that has Discord
tools, with your own setup bot, or as a manual checklist in the Discord UI.

> **New to Discord bots?** Follow the
> [step-by-step getting started guide](docs/GETTING-STARTED.md). It covers
> creating the server, logging into the Developer Portal, creating the bot,
> copying the Application ID and token, inviting it with the right permissions,
> finding the server ID, enabling Community, and the first run.

## A live example, and where to ask

The [Guildmoot Discord](https://discord.gg/QZtjCyJwaf) is the live reference
implementation, not a demo screenshot: its categories, access levels, roles,
AutoMod rules, and pinned starter copy are built from these presets. Open it to
see how the model behaves with real people in it.

Use its support forum for questions about presets, the reference bot, the
sources bridge, and installs that went sideways. Bug reports still belong in
[issues](https://github.com/ausbitbank/guildmoot/issues).

## Point your agent at it

[`AGENTS.md`](AGENTS.md) is the agent entry point. [`llms.txt`](llms.txt) is a
compact index. Copy this prompt into your agent:

```text
Read the repository at https://github.com/ausbitbank/guildmoot and follow its
agent instructions. Set up a Discord server for [PROJECT]. Interview me for the
missing facts, then install and verify it. Never print my token, never commit
.env, and ask before any destructive change.
```

The agent should ask for your project facts, show its plan, install the preset,
run the verification checks, and leave you a list of placeholders and manual
steps. If it only has Discord tools and no shell, it will use
[`prompts/install-server.md`](prompts/install-server.md) instead.

---

## The problem

Most new Discord servers fail the same way:

- A wall of empty channels with no stated purpose.
- `@everyone` can post everywhere, or everything is locked down and dead.
- Rules are a 2,000-word essay nobody reads.
- Moderation is one person with Administrator and no process.
- Anti-spam is either absent or blocks legitimate conversation.
- Announcements, support, and chat are mixed into one room.
- The bot asks for every privileged intent because it was easier.

Guildmoot packages the decisions that take a server from "created" to
"coherent" — and the operating habits that keep it alive.

## What is in the box

| Path | What it gives you |
| --- | --- |
| [`docs/GETTING-STARTED.md`](docs/GETTING-STARTED.md) | Fresh Discord account → developer app → invited bot → running server |
| [`AGENTS.md`](AGENTS.md) / [`llms.txt`](llms.txt) | Agent entry point and compact repository index |
| [`presets/`](presets/) | Five server archetypes as machine-readable JSON, each with starter copy |
| [`schema/preset.schema.json`](schema/preset.schema.json) | The preset contract, so tools and agents agree on the shape |
| [`docs/PHILOSOPHY.md`](docs/PHILOSOPHY.md) | The design principles behind every preset |
| [`docs/SERVER-MODEL.md`](docs/SERVER-MODEL.md) | Categories, access levels, permission matrix, role classes |
| [`docs/MODERATION.md`](docs/MODERATION.md) | Escalation, reports, appeals, raids, logging |
| [`docs/ANTI-SPAM.md`](docs/ANTI-SPAM.md) | AutoMod design, keyword safety, honeypots, false positives |
| [`docs/PLAYBOOK.md`](docs/PLAYBOOK.md) | Launch and weekly rhythm, invites, metrics |
| [`docs/LANGUAGES.md`](docs/LANGUAGES.md) | Localized channels without duplicates |
| [`docs/OPERATIONS.md`](docs/OPERATIONS.md) | Day-2 runbook, drift, backups, incidents |
| [`docs/ADMIN-CHANGES.md`](docs/ADMIN-CHANGES.md) | What admins can change by hand, what `/setup` reverts, and what breaks |
| [`docs/BOT-SPEC.md`](docs/BOT-SPEC.md) | Capability spec for a setup + moderation bot |
| [`docs/DECISIONS.md`](docs/DECISIONS.md) | Architecture decisions and their trade-offs |
| [`docs/FIELD-NOTES.md`](docs/FIELD-NOTES.md) | Constraints learned from a live deployment |
| [`reference/`](reference/) | Working Bun + discord.js bot: setup, role menus, moderation, honeypot, reports, help/suggestions/FAQ, `/suggest`, `/issue`, shipped announcements, and an authenticated suggestion integration API |
| [`sources/`](sources/) | Optional integrations bridge: RSS/Atom, X/Twitter, GitHub (poll + webhook), Hive, CI, deploys, digests, dedupe and queue |
| [`fleet/`](fleet/) | Run several servers from one image and a private configuration directory |
| [`prompts/`](prompts/) | Agent prompts for install, audit, copywriting, and incident response |
| [`templates/`](templates/) | Fill-in server briefs, moderation policy, and incident note |
| [`scripts/`](scripts/) | Preset validator/schema parity, privacy check, init wizard, language rooms, reference builder, preset upgrade, placeholder check, release check |

## Presets

| Preset | Best for | Emphasis |
| --- | --- | --- |
| [`oss-project`](presets/oss-project/) | Open-source apps, developer tools, protocols | Releases, devlog, support forum, contributor roles |
| [`creator-community`](presets/creator-community/) | Writers, streamers, artists, podcasters | New-content pings, showcase, clips, low-friction chat |
| [`gaming-community`](presets/gaming-community/) | Game servers, clans, modding groups | LFG, voice, clips, raid resistance, join gating |
| [`token-community`](presets/token-community/) | Crypto/DeFi/token projects | Scam defence, security education, alert-only vocabulary |
| [`small-team`](presets/small-team/) | Private product or company teams | Internal channels, incident surface, minimal public area |

Each preset defines categories, channels, access levels, roles, AutoMod policy,
onboarding, commands, and a weekly cadence. Copy lives next to the preset so a
single folder is self-contained.

## Quick start

First time? Do the [getting started guide](docs/GETTING-STARTED.md) first; it
creates the Discord application and invites the bot. The steps below assume you
already have the repository and a bot token.

### 1. Validate the kit

```bash
npm run check
```

The checker has no dependencies and no build step; Node 22+ is enough. The
prompts and presets are plain files. The reference bot is separate and uses Bun
plus `discord.js`.

### 2. Choose a preset

Read the two or three that might fit. Pick one, then edit `id`, channel names,
role names, and copy. Do not fork the whole model on day one; start from a
preset and make the smallest useful changes.

### 3. Install it

Use the install prompt with an agent that has Discord tools:

```text
Read prompts/install-server.md and presets/oss-project/preset.json.
Audit the existing server first. Show me the planned diff and wait for approval
before creating, moving, renaming, or deleting anything.
```

Or follow [`docs/SERVER-MODEL.md`](docs/SERVER-MODEL.md) manually and use the
preset JSON as your checklist. For a local copy of a preset, keep provenance
with `npm run upgrade -- --check|--apply` and validate placeholders with
`npm run check-placeholders`; see [`AGENTS.md`](AGENTS.md).

### 4. Or run the reference bot

If you would rather not drive setup through an agent, the reference
implementation does it from the preset:

```bash
cd reference
bun install
cp .env.example .env      # set DISCORD_TOKEN and DISCORD_GUILD_ID
bun run doctor            # read-only audit
bun run setup             # idempotent reconcile
bun run start             # moderation and community bot
```

See [`reference/README.md`](reference/README.md) for the Discord application
permissions, commands, HTTP API, Docker deployment, and security notes.

### 5. Add dynamic content (optional)

The bot is the moderation and community layer. The optional
[`sources/`](sources/) service adds RSS/Atom, X/Twitter, GitHub polling and
webhooks, Hive, CI failure alerts, deploy notices, and authenticated webhook
posts, with dedupe, queueing, digests, and failure alerts. It also holds the
write credentials for `/issue`, so the bot never does (ADR-014):

```bash
cd sources
bun install
cp .env.example .env
cp sources.example.json sources.json
# edit both files, then:
bun run start
```

It posts to the bot's `POST /announce` endpoint and never holds a Discord token.
Set `SOURCES_URL` and `SOURCES_ADMIN_TOKEN` in `reference/.env` to enable the
bot's `/digest`, `/sync`, `/queue`, and `/issue` commands. See
[`sources/README.md`](sources/README.md) for adapters, channel keys, the control
API, webhook auth, and deployment.

### 6. Or run the whole stack in Docker

Create the two env files and the source config first:

```bash
cp reference/.env.example reference/.env
cp sources/.env.example sources/.env
cp sources/sources.example.json sources/sources.json
# edit the three files, then:
docker compose run --rm bot bun run setup
docker compose up -d --build
```

The `bot` service exposes its API on loopback `:8790`; the `sources` service
exposes webhooks and health on loopback `:8791`. Both data directories are bind
mounted.

### 7. Run the rhythm

Setup is a one-time event. [`docs/PLAYBOOK.md`](docs/PLAYBOOK.md) and
[`docs/MODERATION.md`](docs/MODERATION.md) are what you use every week.

### 7. Or run several servers from one build

The [`fleet/`](fleet/) CLI builds one bot image and one sources image, then runs
a single-guild container per server from a configuration directory:

```bash
node fleet/cli.mjs --root ../guildmoot-fleet new acme --preset oss-project --name "Acme" --repo acme/acme
node fleet/cli.mjs --root ../guildmoot-fleet validate all
node fleet/cli.mjs --root ../guildmoot-fleet build
node fleet/cli.mjs --root ../guildmoot-fleet setup acme
node fleet/cli.mjs --root ../guildmoot-fleet apply all
```

The fleet directory holds presets, source configs, secrets, and databases — not
code. See [`fleet/README.md`](fleet/README.md) for the layout, the environment
contract, and backups.

## Design principles

1. **A server is a product surface.** Every channel should answer "why would
   someone post here?" If it does not, delete it.
2. **Permissions are the design.** Channel names and categories are cosmetic;
   access rules decide whether the room works.
3. **Block only what you are confident about.** Alert on ambiguity. A false
   positive in a security conversation is worse than a missed keyword.
4. **Setup must be idempotent.** Re-running should repair, not duplicate. Every
   run reports created, reused, and warnings.
5. **Moderation is a workflow.** Report → claim → resolve, warning history,
   appeals, and an audit trail. Commands alone are not a process.
6. **Least privilege by default.** No Message Content intent. No Administrator
   for the bot. Staff roles sit above managed roles and below the bot.
7. **Fewer, clearer rooms.** Five categories is usually enough. Empty channels
   make a server look abandoned.
8. **Retention beats acquisition.** Discord is a support and belonging surface,
   not a discovery channel. Design for the second visit.
9. **Copy is part of the system.** Pinned posts, topics, and rules are
   infrastructure, not decoration.
10. **Automate the rhythm, not the personality.** The bot should handle
    reminders, routing, and safety — humans should do the talking.

## What Guildmoot deliberately does not do

- No tickets, music, economy, leveling, or engagement-farming features.
- No raids on privacy: the design does not read message content.
- No one-click "delete everything" path. Destructive actions require explicit
  confirmation and a dry run.
- No vendor lock-in. Presets are JSON; prompts are Markdown; nothing imports a
  specific bot framework.
- No claim that a preset replaces a moderator. Tools buy time; people make
  judgement calls.

## Privacy

This repository is project-independent. It contains no real server IDs, invite
links, tokens, customer data, or private project copy. The single exception is
the public support invite above, allowlisted by code in `scripts/privacy-check.mjs`.
That check fails on Discord snowflakes, every other invite URL, and a configurable
denylist so that case-specific material cannot be committed by accident.

## Status

A design kit, a working reference bot, and an optional dynamic-content bridge.
The presets and validator are usable today. The bot in [`reference/`](reference/)
and the feeds in [`sources/`](sources/) are typechecked and unit-tested; verify
them against a test server before using them on a community you care about. See
[`CONTRIBUTING.md`](CONTRIBUTING.md) if you want to add a preset or improve the
implementation.

## License

MIT. See [`LICENSE`](LICENSE).
