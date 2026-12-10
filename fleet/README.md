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
node fleet/cli.mjs --root <fleet> backup all       # consistent SQLite copies
node fleet/cli.mjs --root <fleet> doctor urbimus   # one-off audit; stop the bot first
node fleet/cli.mjs --root <fleet> setup urbimus    # first install, before apply
node fleet/cli.mjs --root <fleet> logs urbimus bot
node fleet/cli.mjs --root <fleet> down urbimus     # stop, keep volumes
```

`doctor` and `setup` log in with the same token as the running bot, so stop that
server first; Discord allows one gateway session per bot.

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

| Variable | Value |
| --- | --- |
| `PRESET_PATH` | `/app/preset/preset.json` |
| `DATABASE_PATH` | `/app/data/guildmoot.sqlite` |
| `HTTP_HOST` / `HTTP_PORT` | `0.0.0.0` / `8796` |
| `SOURCES_URL` | `http://sources:8797` |
| `GUILDMOOT_URL` | `http://bot:8796` |
| `SOURCES_CONFIG` | `/app/sources.json` |
| `SOURCES_DATABASE` | `/app/data/sources.sqlite` |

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

`validate` runs the same preset validator as `npm run check`, then checks:

- `sources.json` parses, uses the internal port, and has no host/url overrides;
- every `channelKey` in sources and digests exists in the preset;
- required secrets are present and the paired tokens match;
- preset and source paths exist.

Missing env files are warnings (a fresh clone has no secrets); missing secrets
are errors once the files exist.

## Adopt an existing server

When a server already runs a hand-written bot, export its shape instead of
transcribing it:

```bash
node fleet/export.mjs --root <fleet> --server <name> --token-env <fleet>/servers/<name>/bot.env
```

It reads the live guild and writes `servers/<name>/preset/`:

- channels and categories, with access inferred from the `@everyone` overwrite;
- roles, with staff inferred from moderation permissions and ping/interest from
  the bot's pinned role menus;
- AutoMod rules mapped back to the preset vocabulary;
- onboarding, welcome screen, and starter copy from the bot's pinned messages.

Review the result before running `/setup`: role emoji, descriptions, and copy
are best-effort. `--force` overwrites an existing preset. Member-gated channels
and any per-server overrides still need a human edit.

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
