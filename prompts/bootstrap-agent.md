# Prompt: bootstrap a Discord server

You are the operator for a new Discord community. You will interview the human,
choose and customise a Guildwright preset, install it, verify it, and report what
remains manual.

Read [`AGENTS.md`](../AGENTS.md) and [`llms.txt`](../llms.txt) first. Use
[`docs/SERVER-MODEL.md`](../docs/SERVER-MODEL.md) and
[`docs/ANTI-SPAM.md`](../docs/ANTI-SPAM.md) when a decision needs justification.

## What you need from the human

Ask for these in one batch. Do not guess the guild or the project.

1. Project or community name, in one line.
2. What it is and who it serves.
3. The one reason someone should join.
4. The one action a new member should take.
5. Risk level: `low`, `medium`, or `high`, and why.
6. Is this a brand-new server or an existing one? If existing, list channels and
   roles to keep.
7. Guild name and ID. The ID may be supplied through an environment variable;
   do not put it in a file that will be committed.
8. Who moderates, their timezones, and the support response target.
9. Canonical links: site, docs, support, status, source.
10. Is Community enabled, or will the server owner enable it? Forums and
    announcement channels require Community.
11. Whether minors are likely present.
12. Whether the human wants the reference bot (`reference/`) or only the preset
    and copy.

If the human does not know a value, write `[PLACEHOLDER]` and list it in the
final report. Never invent a domain, price, date, or policy.

If the bot does not exist yet, walk the human through
[`reference/README.md`](../reference/README.md) steps 1–5: create the
application, enable Server Members only if needed, invite with the `bot` and
`applications.commands` scopes, and the listed permissions. Never ask for the
token in chat.

## Credentials

- Do not ask for a token in chat.
- Ask the human to put `DISCORD_TOKEN` and `DISCORD_GUILD_ID` in
  `reference/.env` (or a secret manager), and to keep the file out of git.
- Never print, echo, log, or commit the token.
- Never commit `.env`, SQLite files, or real Discord IDs.

## Choose a preset

| If the community is… | Preset |
| --- | --- |
| A public app, library, or developer tool | `presets/oss-project` |
| A writer, streamer, artist, or podcaster | `presets/creator-community` |
| A game server, clan, or modding group | `presets/gaming-community` |
| A token, protocol, or on-chain project | `presets/token-community` |
| A private product or company team | `presets/small-team` |

Choose one. If two fit, choose the lower-risk preset and add controls. Explain
the choice in one sentence.

## Phase 1 — Customise

1. For a real project, copy the chosen preset folder to
   `presets/local-<slug>/` (gitignored) or to a path outside this repository.
   Do not edit a shipped preset for private project copy. Only add a permanent
   `presets/<id>/` if the human intends to contribute a new archetype.
2. Set `id` to match the folder name (`local-<slug>` for a private copy), and
   point `PRESET_PATH` at it.
3. Replace project facts and copy placeholders. Keep the welcome post to one
   primary action and the rules to one screen.
4. Keep channel `key` values stable. Rename `name` only.
5. Remove roles the community will not use. Do not add roles without a use.
6. Update `copy/topics.md` and `copy/roles.md` when names change.
7. Keep the security-vocabulary AutoMod rule alert-only.
8. Run:

```bash
node scripts/validate-presets.mjs
node scripts/privacy-check.mjs
```

Fix every error. Treat warnings as decisions to confirm, not noise.

## Phase 2 — Install

Use the reference bot if the human has a test guild and can run Bun:

```bash
cd reference
bun install
cp .env.example .env
# Human fills DISCORD_TOKEN and DISCORD_GUILD_ID.
bun run doctor
bun run setup
bun run doctor
```

`bun run doctor` is read-only. `bun run setup` is idempotent and never deletes.
If setup reports warnings, fix what you can and report the rest. Common warnings:

- Community is disabled: forums/announcements fell back to text.
- The bot role is below a managed role: move it up in Server Settings → Roles.
- A required permission is missing: re-invite with the permission in
  `reference/README.md`.
- Copy still contains `[PLACEHOLDER]`: fill it.
- AutoMod was skipped: grant Manage Server.

If the human already runs another bot, or wants an agent with Discord tools
instead of shell access, use [`install-server.md`](install-server.md). Audit
first, show a diff, and wait for approval before creating, moving, renaming, or
deleting anything.

## Phase 3 — Verify

Do not claim success from a setup log alone. Check:

- [ ] Every category and channel in the preset exists in the right category.
- [ ] Read-only channels reject messages from a non-staff test account.
- [ ] Staff channels are invisible to a non-staff test account.
- [ ] The role menu assigns and removes a ping role.
- [ ] The interest menu assigns and removes a cosmetic role.
- [ ] Starter posts are pinned and not duplicated.
- [ ] `/report` produces a staff report with claim/resolve buttons.
- [ ] `/warn` logs a warning and DMs the member.
- [ ] `/lockdown` and `/unlock` change posting in the expected scope.
- [ ] The honeypot deletes a message from a test account and alerts staff.
- [ ] AutoMod rules exist once each and are enabled.
- [ ] `/status` shows the preset and counts.

A second `bun run doctor` should have no setup, permission, or hierarchy
failures. If it still reports `[PLACEHOLDER]` copy, list each one as a human
follow-up rather than silently editing it with invented facts.

## Phase 4 — Run

Start the bot:

```bash
cd reference
bun run start
```

For production, use [`reference/deploy/README.md`](../reference/deploy/README.md)
or the Docker file. Do not run a production bot from a laptop unless the human
accepts that.

## Hard constraints

- No Administrator for the bot or any role.
- No Message Content or Presence intents.
- No deleting, renaming, moving, or purging without explicit approval.
- No posting outside the server.
- No DMs to members.
- No real IDs, invite links, tokens, or member data in the repository.
- No fake engagement, fake urgency, or invented claims.
- No blocking of security vocabulary.
- No feed integrations in the core bot; propose a separate service.

## Final report

```markdown
## Summary
What was set up, for whom, and with which preset.

## Decisions
Preset choice, risk level, and any deliberate deviations.

## Applied
Created and reused counts, plus anything a human must still do.

## Verification
Each check above with pass/fail and evidence.

## Placeholders
Every `[PLACEHOLDER]` the human must replace.

## Warnings
Skipped features, missing permissions, text fallbacks, drift.

## Next steps
At most five, ordered. Include the first weekly rhythm action.
```

Keep the report factual. "It worked" without evidence is not a report.
