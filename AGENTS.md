# AGENTS.md

Instructions for AI coding agents working in this repository. Read this first.
For a compact map, see [`llms.txt`](llms.txt). For a copy-paste task prompt, see
[`prompts/bootstrap-agent.md`](prompts/bootstrap-agent.md).

## Mission

Guildmoot is a **project-independent** kit for setting up a useful Discord
server: presets, permissions, moderation policy, anti-spam, starter copy, agent
prompts, a working reference bot, and an optional dynamic-content bridge.

Your job is usually one of these:

1. Help a human choose and customise a preset, then install it.
2. Improve the preset schema, validator, docs, or prompt library.
3. Work on the reference bot in `reference/`.

## Fast path for setting up a server

```bash
npm run init -- --preset oss-project --guild-id "$DISCORD_GUILD_ID"
# The human adds DISCORD_TOKEN to reference/.env; never ask for it in chat.
cd reference
bun install
bun run doctor            # read-only audit
bun run setup             # idempotent reconcile
bun run doctor            # verify
bun run start             # moderation and community bot
```

Do not ask the human to paste a token into chat. Ask them to put it in
`reference/.env` (or a secret manager) and keep it there.

If the human has never made a Discord bot, point them at
[`docs/GETTING-STARTED.md`](docs/GETTING-STARTED.md) for the Developer Portal,
token, invite permissions, server ID, Community, and role-hierarchy steps.

## Setup workflow

When a human asks you to set up a server, get these facts first, in one batch:

1. Project name and one-line description.
2. Audience and the one reason someone should join.
3. The one action a new member should take.
4. Risk level (`low`, `medium`, `high`) and why.
5. Guild name and ID, and whether the server already exists.
6. Channels or roles to keep.
7. Who moderates, their timezones, and the support response target.
8. Canonical site, docs, support, status, and source links.
9. Whether Community is enabled (forums and announcement channels need it).
10. Whether minors are likely present.
11. Whether the human wants the reference bot or only the preset and copy.

If a fact is unknown, use `[PLACEHOLDER]` and list it in the final report. Never
invent links, prices, dates, or policies.

Then:

1. Pick the closest preset from the table below and explain the choice.
2. Copy it to `presets/local-<slug>/` (gitignored) or outside the repository.
   Do not put private project copy into a shipped preset.
3. Replace copy placeholders and update `copy/topics.md` if names changed.
4. Run `node scripts/validate-presets.mjs` and
   `node scripts/privacy-check.mjs`.
5. Install with the reference bot: `bun run doctor`, `bun run setup`,
   `bun run doctor` (from `reference/`).
6. Verify with a non-staff account: read-only channels reject posts, staff
   channels are hidden, the role menu works, `/report` creates a claimable
   report, `/warn` logs and DMs, `/lockdown` and `/unlock` change the expected
   scope, the honeypot deletes and alerts, and AutoMod rules exist once each.
7. Start the bot and confirm `/status`.
8. Report created/reused counts, verification evidence, placeholders, warnings,
   and the first weekly action.

If setup reports missing permissions, a role-hierarchy warning, or a text
fallback because Community is off, stop and explain the exact fix. Do not grant
Administrator to work around it.

## Repository map

| Path | What it is |
| --- | --- |
| `presets/<id>/preset.json` | Server shape: categories, roles, channels, AutoMod, onboarding |
| `presets/<id>/copy/*.md` | Starter copy referenced by the preset |
| `schema/preset.schema.json` | Preset contract |
| `scripts/validate-presets.mjs` | Structural and policy validation |
| `scripts/privacy-check.mjs` | Rejects IDs, invites, tokens, keys, secret files |
| `scripts/add-languages.mjs` | Adds or reuses localized channels without duplicates |
| `docs/` | Philosophy, server model, moderation, anti-spam, playbook, ops, languages, bot spec, decisions |
| `prompts/` | Install, audit, copy, AutoMod review, incident, launch, bootstrap |
| `reference/` | Bun + TypeScript + discord.js implementation |
| `reference/src/setup.ts` | Setup ordering, preflight, and result |
| `reference/src/setup/` | Role, channel, onboarding, AutoMod, menu reconcilers |
| `reference/src/handlers/` | Command, menu, button, and modal handlers |
| `reference/src/moderation.ts` | Moderation facade |
| `reference/src/moderation/` | Warnings, lockdown, protections, reports |
| `reference/src/community.ts` | Community facade |
| `reference/src/community/` | Help threads, suggestions, forum tags |
| `reference/src/faq.ts` | Markdown FAQ parser behind `/faq` |
| `reference/src/issues.ts` | Thread transcript, redaction, and issue drafts for `/issue` |
| `reference/src/sources-client.ts` | Control-API client for `/digest`, `/sync`, `/queue`, `/issue` |
| `reference/src/store.ts` | SQLite state and workflow records |
| `reference/src/announce.ts` | Announcement embeds, dedupe, crosspost, discussion threads |
| `sources/` | Optional bridge: RSS/Atom, GitHub poll + webhook, Hive, CI, deploys, digests, queue |
| `fleet/` | Fleet CLI and compose: one image, one single-guild container per server |
| `sources/src/adapters/hive.ts` | Hive account feed classification |
| `sources/src/webhook-github.ts` | GitHub HMAC verification and event mapping |
| `sources/src/digest.ts` | Recent and merged-PR digests with community pulse |
| `templates/` | Fill-in briefs, moderation policy, incident note |

## Error handling

- User-visible writes (Discord edits, pins, tag changes) go through
  `bestEffort()` or log a warning with context. Silent `.catch(() => null)` is
  reserved for read probes and best-effort lookups.
- Never put an internal error message in a Discord reply. Expected problems
  throw `UserError`; unexpected ones are logged with a short reference id and
  answered generically.
- A corrupt stored row must be quarantined (dead + `last_error`), not allowed
  to crash a loop.

## Non-negotiable constraints

- **No private material.** Never add real Discord IDs, invite links, webhooks,
  tokens, private project copy, customer data, or personal information.
  `scripts/privacy-check.mjs` enforces this. The public support invite in
  `README.md` is the single allowlisted exception, by invite code, in that
  script.
- **No Administrator.** Never grant it to the bot or recommend it for a role.
  Request only the permissions listed in `reference/README.md`.
- **No Message Content or Presence intents.** Use slash commands, AutoMod,
  thread events, and message metadata only.
- **Security vocabulary stays alert-only.** Do not change `seed phrase`,
  `private key`, or similar rules to block or timeout. The community must be
  able to warn people.
- **Setup is non-destructive.** Never delete, rename, move, or purge in setup or
  in a repair path. Those actions need explicit human approval.
- **Single guild.** Do not add multi-tenant architecture to the reference bot.
  `fleet/` is deployment tooling: it runs one single-guild container per server
  from a private configuration directory. It is not multi-tenancy.
- **No feed ingestion in the core.** Use the separate `sources/` service for
  RSS/Atom, GitHub, Hive, CI, deploys, and webhooks. Do not add adapters to the
  moderation bot. Write credentials stay in `sources/` (ADR-014).
- **Do not weaken checks.** If a validator or privacy rule blocks you, fix the
  content, not the check. A check change needs a documented reason.
- **Keep copy real.** Use `[PLACEHOLDERS]` instead of inventing links, prices,
  dates, or policies. Never add fake engagement.

## Choosing a preset

| Situation | Preset |
| --- | --- |
| Public app, library, developer tool | `oss-project` |
| Writer, streamer, artist, podcaster | `creator-community` |
| Game server, clan, modding group | `gaming-community` |
| Token, protocol, on-chain project | `token-community` |
| Private product or company team | `small-team` |

When two fit, choose the lower-risk preset and add controls. Do not invent a
sixth preset unless it is genuinely different.

## Customising a preset

For a private project, copy the chosen preset to `presets/local-<slug>/`
(gitignored) or outside the repository. Do not put private project copy into a
shipped preset. Add a permanent `presets/<id>/` only when contributing a new
archetype.

Change in this order:

1. Project facts: `id` (match the folder), `name`, `description`, `useWhen`,
   `avoidWhen`, `risk`.
2. Copy: `copy/welcome.md`, `copy/rules.md`, support and suggestion guidance.
3. Channel names and topics. Keep `key` stable; rename `name`.
4. Roles. Remove unused roles rather than leaving noise.
5. AutoMod. Start with the preset policy; tune from real alerts.
6. Cadence. Reduce it until the team can keep it for eight weeks.

Do not change `access` levels, the staff/mod-log split, or the
security-vocabulary policy without a design reason.

## Validation

Run the kit checks:

```bash
npm run check
```

This runs:

- root unit tests (`node --test tests/*.test.mjs`)
- preset validation (`node scripts/validate-presets.mjs`)
- privacy scan (`node scripts/privacy-check.mjs`)
- link check (`node scripts/check-links.mjs`)

If you changed the reference bot:

```bash
cd reference
bun install --frozen-lockfile
bun run check
```

If you changed the sources bridge:

```bash
cd sources
bun install --frozen-lockfile
bun run check
```

If you changed Docker files:

```bash
docker build -f reference/Dockerfile -t guildmoot .
```

## Working on the reference bot

- The bot reads a preset at startup and on `/setup`.
- Keep pure logic testable: permission profiles, AutoMod rule building, lockdown
  scopes, duration parsing, storage.
- `reference/src/setup.ts` must stay idempotent. Match by configured ID, stored
  ID, then name and compatible type. Report created, reused, and warnings.
- AutoMod rules use `<Guild> · <Rule>` names and are matched by stored rule ID,
  then exact name, then the ` · <Rule>` suffix so a guild rename updates instead
  of duplicating. See `reference/src/automod.ts`.
- `/lockdown`, `/unlock`, and `/slowmode` are authorised with Moderate Members
  but applied with the bot's Manage Channels permission.
- Run `bun run check` after every change. Add a test for behaviour, not
  framework metadata.
- Do not live-test against a community you do not own. Use a test guild.

## If you have Discord tools

Do not improvise permissions or destructive changes. Use
[`prompts/install-server.md`](prompts/install-server.md) or
[`prompts/bootstrap-agent.md`](prompts/bootstrap-agent.md):

1. Audit the guild.
2. Show a diff table: entity, current state, desired state, action, risk.
3. Wait for approval.
4. Apply only approved actions.
5. Verify with a non-staff account where possible.
6. Report created, reused, warnings, and anything skipped.

If you only have read access, produce a manual checklist instead of pretending
to apply changes.

## Common tasks

| Task | Files |
| --- | --- |
| Add a channel | `preset.json` channels + `copy/topics.md`; run validator |
| Add a role | `preset.json` roles; set `selfServe` for ping/interest |
| Add a forum tag | channel `forumTags`; use a stable lowercase name |
| Add an AutoMod rule | `preset.json` automod; respect Discord trigger/action limits |
| Change rules copy | `copy/rules.md`; keep it under one screen |
| Add a starter post | add copy file, reference it in `copy`, add to channel `starters` |
| Add a command | `reference/src/commands.ts` + `interactions.ts` + README table |
| Add a source adapter | `sources/src/adapters/` + config + tests + fixture |
| Change announcement fields | `reference/src/announce.ts`, `http.ts`, `commands.ts`, sources `types.ts` |
| Add a table/column | `reference/src/store.ts` schema + additive migration |
| Add a prompt | `prompts/` + `docs/AGENT-PROMPTS.md` table + README |
| Add a preset | new folder, `preset.json`, copy, both preset tables |
| Change a live server by hand | `docs/ADMIN-CHANGES.md`; prefer the preset and `/setup` |
| Create a fleet server | `node fleet/cli.mjs --root <fleet> new <name> --preset <id> --name "<display>"`; then fill `bot.env`, `validate`, `build`, `setup`, `apply` |

## Definition of done

- [ ] `npm run check` passes.
- [ ] `cd reference && bun run check` passes when the bot changed.
- [ ] `cd sources && bun run check` passes when the sources bridge changed.
- [ ] No real IDs, invite links, tokens, or private copy.
- [ ] Preset tables and docs match the code.
- [ ] Setup remains idempotent and non-destructive.
- [ ] Security-vocabulary rules remain alert-only.
- [ ] New behaviour has a test or a documented reason it cannot be tested.
- [ ] The final report states what changed, what was verified, and what is still
  unknown.
