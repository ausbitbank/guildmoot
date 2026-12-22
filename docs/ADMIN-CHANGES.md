# Changing a live server

What an operator may safely change in Discord by hand, what `/setup` will put
back, and what will break. Read this before editing a server that Guildmoot
already manages.

The short version: **the preset is the source of truth for managed entities.**
If you want a permanent change, change the preset and re-run setup. If you edit
the live server instead, the next `/setup` will usually revert it.

## Two kinds of entity

| Kind | Examples | Who owns it |
| --- | --- | --- |
| Managed | Categories, channels, roles, AutoMod rules, starter posts, role menus, welcome screen, onboarding, verification level | The preset. `/setup` creates and reconciles them. |
| Unmanaged | Your own channels and roles, member posts, threads, invites, integrations, emoji, stickers, audit log | You. Setup never deletes or edits them. |

Setup matches managed entities by configured `CHANNEL_<KEY>` / `ROLE_<KEY>`
override, then the ID stored in the bot database, then name and compatible type.
It records every ID it creates or adopts.

## Preserving an existing layout

Set `SETUP_PRESERVE_LAYOUT=true` when the preset is a snapshot of a server you
do not want setup to reshape. Existing categories, channels and roles are reused
through `CHANNEL_<KEY>` / `ROLE_<KEY>` overrides:

- names, permissions and ordering are left alone;
- category membership, topics and slowmode are still reconciled;
- missing entities are still created;
- onboarding, starter posts and role menus are skipped;
- AutoMod rules, verification and the explicit-content filter still apply.

This is the safe mode for an adopted server. It does not drop or recreate
anything that already exists.

## Safe to change by hand

- Anything the preset does not declare: extra channels, extra categories, extra
  roles, voice rooms, events, forum tags you add yourself.
- Posts, threads, reactions, and pins inside managed channels. Setup only edits
  its own starter posts and role menus.
- Assigning staff, ping, and interest roles to members. Setup creates roles; it
  does not assign them, except through the onboarding options you configure.
- Invites, webhooks, integrations, emoji, stickers, soundboard, server icon and
  banner.
- Moderation actions taken through `/warn`, `/timeout`, `/report`, `/lockdown`,
  `/unlock`, and Discord's own tools.
- Deleting *unmanaged* channels and roles you created yourself.

## What `/setup` overwrites or reverts

| Change you made | What the next `/setup` does |
| --- | --- |
| Renamed a managed channel | Renames it back to the preset name. Pin it with `CHANNEL_<KEY>` if you want your name. |
| Edited a managed channel topic | Replaces the topic with preset copy when the preset defines one. |
| Added or removed permission overwrites on a managed channel | Replaces the overwrite set. Extra human grants are removed. |
| Moved a managed channel to another category | Moves it back to the preset category. |
| Reordered categories or channels | Reorders managed categories and channels back to preset order. Unmanaged channels are not moved, but may shift around them. |
| Changed slowmode on a managed channel | Re-applies `slowmodeSeconds` when the preset sets it. |
| Changed colour, hoist, or mentionable on a managed role | Resets them to the preset values. |
| Changed permissions on a role with `updatePermissions` | Resets the permission set to the preset. |
| Changed permissions on a role without `updatePermissions` | Left alone. The preset only sets them when the role is first created. |
| Renamed a managed role | Keeps your name. Setup matches by stored ID, so a role rename survives. New roles still use the preset name. |
| Moved a staff role below ping roles | Moves it back above them when the bot has permission. |
| Reordered managed roles, or a Discord update left every role tied at one position | Rewrites absolute positions: the bot on top, preset roles directly below it in preset order, unmanaged roles below those in their existing order. |
| Granted Pin Messages or Bypass Slowmode to `@everyone` | Removes both. The preset model treats pinning as staff work and expects slowmode to apply. Set `MODERATION_ENABLED=false` if you want to keep them. |
| Edited a starter post | Replaces the text with the current preset copy and re-pins it. Add a new message instead of editing the starter. |
| Deleted a starter post or role menu | Recreates and re-pins it. Role menus are deleted and re-posted on every setup, so their message IDs change. |
| Changed the server description, verification level, or explicit-content filter | Re-applies the preset values. |
| Edited the welcome screen or native onboarding | Re-applies the preset welcome screen and onboarding options. |
| Renamed an AutoMod rule | Finds it by stored ID and renames it back. |
| Renamed the guild | Updates managed AutoMod rule names in place instead of creating duplicates. |
| Deleted a managed channel, role, or AutoMod rule | Recreates it on the next `/setup`. Channel and role IDs change. |

Setup **does not delete** a managed entity you renamed, moved, or changed type.
It creates a compatible replacement when needed and warns. You remove the old
one. A text channel that was created because Community was off is never upgraded
in place: `doctor` reports it once Community is enabled, and you delete it so
setup can create the real forum or announcement channel.

## What will break the bot

These need a manual decision; setup cannot repair them silently.

- **Deleting a managed channel.** Announcements resolve channels by stored ID.
  A deleted `announcements` channel makes the bot return an error, and the
  sources service treats that as permanent: queued items are marked dead, not
  retried. Re-run `/setup` immediately, then re-post the affected content.
- **Changing a managed channel's type.** For example text → voice or forum →
  stage makes the stored channel incompatible. Setup warns and creates a second
  channel with the preset name. Delete the old one yourself once its history is
  safe to lose.
- **Enabling Community after setup.** Forums and announcement channels created
  as text fallbacks stay text. Setup warns. To get the real type, create the new
  channel, delete the text fallback, and re-run setup — or pin the new channel
  with `CHANNEL_<KEY>` so setup adopts it.
- **Disabling Community.** Announcement and forum channels lose their community
  features, and new managed channels fall back to text.
- **Deleting or demoting the bot's role.** If the bot role sits below a managed
  role, it cannot set permissions or assign roles. Move it up in Server Settings
  → Roles. `bun run doctor` reports this.
- **Removing bot permissions.** Setup needs Manage Roles and Manage Channels;
  AutoMod and guild safety settings need Manage Server; pins need Pin Messages;
  denying `@everyone` needs Mention Everyone. Missing permissions produce
  warnings and skipped steps, not a half-created layout.
- **Renaming or deleting an AutoMod rule outside the bot.** Renames are reverted
  when the bot can still identify the rule (stored ID or name suffix); deletions
  are recreated. Two rules with the same managed name are reported by
  `bun run doctor`. Setup updates one and leaves the extra alone.
- **Deleting the bot or sources database.** Setup falls back to matching by name
  and may create duplicates. Sources forgets its queue and dedupe keys and
  re-baselines feeds on the next poll; with `baselineOnFirstRun: false` that can
  repost current items.
- **Changing `DISCORD_GUILD_ID`.** Setup refuses to run against a guild other
  than the configured one.
- **Switching to a different preset without cleanup.** Setup creates the new
  layout and leaves the old entities in place. Remove the old ones by hand.
- **Deleting an AutoMod mod-log or honeypot channel.** Alerts and honeypot
  timeouts stop. Re-run setup to recreate them.

## Making a permanent change

Change the source of truth, then reconcile:

1. Edit `presets/<preset>/preset.json` (and `copy/` for text).
2. Run `node scripts/validate-presets.mjs` and `node scripts/privacy-check.mjs`.
3. Run `bun run doctor` to capture the current state.
4. Run `bun run setup -- --dry-run` and review the planned diff.
5. Run `bun run setup`, then `bun run doctor` again.
6. Verify with a non-staff account.

Common permanent changes:

| Goal | Do this |
| --- | --- |
| Rename a channel or category | Change `name` in the preset, keep `key` stable. |
| Keep a human channel name or adopt an existing channel | Set `CHANNEL_<KEY>` to its ID; setup will not rename a pinned channel, but still applies the preset topic and overwrites. |
| Adopt an existing role | Set `ROLE_<KEY>` to its ID. |
| Add or remove a channel | Edit `preset.json` categories/channels, then run setup. Setup creates and orders; it will not delete the removed channel. |
| Change a role's permissions | Edit the role in the preset (`permissions`, `updatePermissions`) and run setup. |
| Change AutoMod policy | Edit `automod.rules`; keep the security vocabulary alert-only; run the validator. |
| Add a language room | `npm run languages` — see [LANGUAGES.md](LANGUAGES.md). |
| Change feed or channel routing | Edit `sources/sources.json`, then restart the sources service. Channel keys must exist in the preset. |
| Change moderation behaviour | Commands and thresholds come from the bot environment; see [../reference/README.md](../reference/README.md). |
| Change the server name | Rename it in Discord; managed AutoMod names update on the next `/setup`. |

Do not hand-edit the bot's `managed` table to point at a different channel or
role unless you are repairing a specific known breakage and have a backup.

## Before and after

Before a structural change:

- [ ] Back up both databases (`bun run backup` in `reference/` and `sources/`).
- [ ] Run `bun run doctor` and save the output.
- [ ] Announce the change in the staff channel.

After:

- [ ] Run `bun run setup`, then `bun run doctor`; expect zero failures.
- [ ] Check with a non-staff account: read-only channels reject posts, staff
      channels are hidden.
- [ ] Confirm the last feed post and the next scheduled post still deliver.
- [ ] Confirm AutoMod rules exist once each.

For backup and restore steps, see [OPERATIONS.md](OPERATIONS.md#backups).
