# Fleet deployment

Run several Guildmoot servers from **one codebase and one image**, with a
configuration directory per server. The kit owns the code and this tooling; a
private fleet repository owns only presets, source configs, and secrets.

This is not multi-tenant software. The reference bot is still single-guild, so
each server gets its own bot container, database, and Discord application. What
is shared is the build and the deploy command.

## Layout

```text
guildmoot/                      this repository (code + fleet CLI)
guildmoot-fleet/                private, configuration only
  fleet.json                    server list, ports, pinned build
  servers/<name>/
    preset/                     preset.json + copy/ (+ reference.json)
    sources.json
    bot.env                     secrets, gitignored
    sources.env                 secrets, gitignored
  data/<name>/{bot,sources}     SQLite, created on first apply
  backups/<name>
```

`guildmootRef` in `fleet.json` pins the commit the images are built from.
`imageTag` names the images; bump it per release so a rollback is a tag change.

## Create a server

Scaffold a server directory from a preset instead of copying one by hand. The
command copies the preset, renames it, writes `sources.json` (a GitHub source and
weekly digest when `--repo` is set), generates the paired local API tokens, adds
the next free port pair to `fleet.json`, and creates the data and backup
directories. It never generates or prints the Discord bot token.

```bash
node fleet/cli.mjs --root ~/guildmoot-fleet new acme \
  --preset oss-project \
  --name "Acme" \
  --repo acme/acme \
  --guild-id <guild-id> \
  --owner-id <owner-id>
```

| Option                  | Meaning                                                              |
| ----------------------- | -------------------------------------------------------------------- |
| `--preset <id\|path>`   | Preset to copy. Defaults to `oss-project`.                           |
| `--name <text>`         | Display name written to `preset.name`; replaces `[PROJECT]` in copy. |
| `--description <text>`  | Override the preset description.                                     |
| `--repo <owner/name>`   | Add a GitHub source and weekly merged-PR digest.                     |
| `--guild-id <id>`       | Write `DISCORD_GUILD_ID` now, or leave it blank and fill it later.   |
| `--client-id <id>`      | Write `DISCORD_CLIENT_ID`.                                           |
| `--owner-id <id>`       | Write `OWNER_DISCORD_IDS` for the bot's owner-only commands.         |
| `--source-url <url>`    | Public project URL shown by `/about`. Defaults to the repo URL.      |
| `--ports <bot,sources>` | Override the automatic next-free 88xx pair.                          |
| `--force`               | Replace the preset and fleet entry; existing secret files are kept.  |
| `--force-config`        | Replace `sources.json` as well.                                      |

The generated `bot.env` has blank `DISCORD_TOKEN` and `DISCORD_CLIENT_ID`. Create
the Discord application, put the bot token in that file, and either put the
server id in `DISCORD_GUILD_ID` or create the guild and invite the bot first.
Then run `validate <name>`, `build`, `setup <name>`, and `apply <name>`.

A human creates the guild. Discord currently rejects `POST /guilds` from a bot
token with `400 Bots cannot use this endpoint`; the bot joins through the OAuth2
install link in [the getting started guide](../docs/GETTING-STARTED.md#5-invite-the-bot).
Enable Community as the owner before `setup` so forums and announcement channels
are real, not text fallbacks.

## Deploy

On the host, with the kit checked out next to the fleet directory:

```bash
cd ~/guildmoot
node fleet/cli.mjs --root ~/guildmoot-fleet validate all
node fleet/cli.mjs --root ~/guildmoot-fleet build
node fleet/cli.mjs --root ~/guildmoot-fleet apply urbimus
node fleet/cli.mjs --root ~/guildmoot-fleet status all
```

`apply all` starts every server. Re-running it is safe: images are built once,
containers are recreated only when their image or config changes, and each
server keeps its own data.

Other commands:

```bash
node fleet/cli.mjs --root <fleet> plan [all|<name>]        # read-only pre-flight summary
node fleet/cli.mjs --root <fleet> backup all               # consistent SQLite copies
node fleet/cli.mjs --root <fleet> doctor urbimus           # one-off audit; stop the bot first
node fleet/cli.mjs --root <fleet> setup urbimus            # first install, before apply
node fleet/cli.mjs --root <fleet> upgrade [all|<name>]     # check/apply upstream preset changes
node fleet/cli.mjs --root <fleet> rotate-tokens urbimus    # rotate the paired local API tokens
node fleet/cli.mjs --root <fleet> rm urbimus --yes         # remove the fleet entry
node fleet/cli.mjs --root <fleet> logs urbimus bot
node fleet/cli.mjs --root <fleet> down urbimus             # stop, keep volumes
```

`plan` changes nothing. It reports the image tag, which preset/source/env files
exist (env secrets are shown only as set or missing, never printed), host port
availability, container status, and whether `apply` would recreate a container.
When Docker is unavailable it reports the container state as unknown. `plan --json`
emits the same summary for tooling.

`doctor` and `setup` log in with the same token as the running bot, so they
refuse to run while the bot container is running; pass `--force` to override
deliberately.

`rotate-tokens <name>` replaces `ANNOUNCE_TOKEN` / `SOURCES_ADMIN_TOKEN` in
`bot.env` and the matching `ANNOUNCE_TOKEN` / `ADMIN_TOKEN` in `sources.env`
together, preserving other keys and file permissions (`0600`). It prints only
masked values. Restart the server with `apply <name>` to pick up the new pair.

`rm <name>` requires `--yes` and removes only the entry from `fleet.json`.
`--purge` runs a final backup, archives the server's preset/config, data, and
backups into `archives/`, and removes those files while keeping `bot.env` and
`sources.env`. Add `--purge-secrets` (with `--purge`) to delete the env files
as well. The archive is written with `0600` permissions.

`upgrade <name>` compares a server preset created by `fleet new` with its
upstream preset. It sees merged local changes and reports conflicts or
validation errors without applying; `--apply` writes only when the merge is
clean. `--source <preset>` selects another upstream preset, and `--json` emits
the report as JSON.

`build` refuses to run when the checkout does not match `guildmootRef`; pass
`--force` to override deliberately.

## Ports

Inside every server's network the bot is `:8796` and sources is `:8797`. Only the
host ports differ, and they come from `fleet.json`:

```json
{ "botPort": 8794, "sourcesPort": 8795 }
```

Keep a port registry in `fleet.json`; the CLI rejects duplicate host ports.

## Environment contract

Compose sets these and they must not appear in the env files:

| Variable                  | Value                        |
| ------------------------- | ---------------------------- |
| `PRESET_PATH`             | `/app/preset/preset.json`    |
| `DATABASE_PATH`           | `/app/data/guildmoot.sqlite` |
| `HTTP_HOST` / `HTTP_PORT` | `0.0.0.0` / `8796`           |
| `SOURCES_URL`             | `http://sources:8797`        |
| `GUILDMOOT_URL`           | `http://bot:8796`            |
| `SOURCES_CONFIG`          | `/app/sources.json`          |
| `SOURCES_DATABASE`        | `/app/data/sources.sqlite`   |

`bot.env` must define `DISCORD_TOKEN`, `DISCORD_GUILD_ID`, `ANNOUNCE_TOKEN`,
`SOURCES_ADMIN_TOKEN`. `sources.env` must define `ANNOUNCE_TOKEN` and
`ADMIN_TOKEN`.

Two pairs must match, and the validator checks them without printing values:

- `ANNOUNCE_TOKEN` in both files;
- `SOURCES_ADMIN_TOKEN` (bot) = `ADMIN_TOKEN` (sources).

`sources.json` must leave out `bot.url` and `http.host` — the fleet supplies
them — and must set `http.port` to `8797`. Its `bot.token` stays
`${ANNOUNCE_TOKEN}`.

## Validation

`validate [all|<name>]` checks the selected servers only. It runs the same
preset validator as `npm run check`, then checks:

- `preset.json` parses and any referenced `reference.json` exists and is valid;
- `sources.json` parses and matches the sources service rules: schema version,
  source types and required fields, enum values, digest windows/cron/timezones,
  unique source and digest ids, and no reserved webhook paths;
- `sources.json` uses the internal port, has no host/url overrides, and every
  `channelKey` or `roleKey` exists in the preset;
- required secrets are present and the paired tokens match;
- preset and source paths exist.

Missing env files are warnings by default (a fresh clone has no secrets) and
errors under `--require-secrets` or `--strict`. Missing secrets are errors once
env files exist. `--json` emits `{ ok, totals, servers }` for scripts.
`apply` runs the same validation with secrets required first and aborts before
starting or recreating containers if there are errors.

## Adopt an existing server

When a server already runs a hand-written bot, adopt it straight into the
fleet. This exports the live guild into a temporary directory, validates the
result with the preset validator, adds the server to `fleet.json` with the next
free port pair, and writes `sources.json` and env templates only when absent:

```bash
node fleet/cli.mjs --root <fleet> adopt acme \
  --token-env ~/.secrets/acme-bot.env \
  --guild <guild-id> \
  --repo acme/acme
```

The token env file needs `DISCORD_TOKEN`; `--guild` falls back to its
`DISCORD_GUILD_ID`. Options:

| Option                | Meaning                                                                              |
| --------------------- | ------------------------------------------------------------------------------------ |
| `--token-env <file>`  | Required env file holding the Discord bot token and optional guild/client/owner ids. |
| `--guild <id>`        | Live guild to export.                                                                |
| `--preset <id\|path>` | Base preset for copy fallbacks and channel key hints. Defaults to `oss-project`.     |
| `--repo <owner/name>` | Add a GitHub source and weekly digest when `sources.json` is created.                |
| `--dry-run`           | Export, validate, and print the plan without writing anything.                       |
| `--force`             | Replace an existing server preset and fleet entry; existing env files are kept.      |

The export infers channels and categories with collision-safe keys, reads
access from the `@everyone` overwrite, maps staff roles from moderation
permissions, reads ping/interest menus from the bot's pinned messages, infers
member-gated channels when a single non-staff role can view them, and maps
AutoMod rules, onboarding, welcome screen, and starter copy. Onboarding and
role-menu references are rewritten to the exported channel and role keys. Token
values are never printed. `--dry-run` reports the same summary and writes no
files.

For just the preset export, `fleet/export.mjs` remains usable standalone:

```bash
node fleet/export.mjs --root <fleet> --server <name> --token-env <fleet>/servers/<name>/bot.env
```

Review the result before running `/setup`: role emoji, descriptions, and copy
are best-effort, and member-gated channels or per-server overrides may still
need a human edit.

## Recreate a server

1. Restore its `servers/<name>/` directory from the private repository.
2. Restore `bot.env` and `sources.env` from the secret store (never from git).
3. Restore the two SQLite files into `data/<name>/{bot,sources}` if you want the
   history; otherwise start empty and run setup.
4. `validate <name>`, then `apply <name>`.

Without a database, the bot starts, registers commands, and needs one
`/setup` to reconcile the preset into the guild.

## Backups

`backup` uses each service's online SQLite backup, writing
`guildmoot-<timestamp>.sqlite` and `sources-<timestamp>.sqlite` into
`backups/<name>/`, keeping 14 of each. Wire it to cron:

```cron
17 3 * * * cd /home/ausbitbank/guildmoot && node fleet/cli.mjs --root /home/ausbitbank/guildmoot-fleet backup all
```

Copy backups off the host.

## Why not one process for every guild

Discord applications are separate tokens, and this bot binds one preset, one
store, and one guild at startup. Multi-tenant would be a rewrite with a larger
blast radius for no operational gain — containers are already cheap. The fleet
removes the duplication that actually costs time: the code and the deploy path.
