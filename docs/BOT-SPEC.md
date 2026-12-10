# Reference bot specification

This is the capability contract for a bot that can install, maintain, and
moderate a Guildmoot server. It is intentionally implementation-neutral: any
language or Discord library can satisfy it.

A working reference implementation lives in
[`reference/`](../reference/) (Bun, TypeScript, discord.js). This document remains
the capability contract: use it to review that implementation, port the design to
another stack, or extend the bot without inventing product decisions.

## Scope

The bot has four jobs:

1. **Provision** a preset into a guild, idempotently.
2. **Route** announcements, digests, and ops alerts to the right channels.
3. **Run the moderation workflow** (warnings, reports, appeals, raids).
4. **Maintain community workflows** (help threads, suggestions, role menus).

It is single-guild by default. Multi-guild support is a separate design because
per-guild configuration, sharding, and rate limits change the architecture.

## Non-goals

- Message content analysis or sentiment.
- Tickets, music, economy, leveling, or engagement farming.
- Publishing to external social networks.
- Storing member data beyond what moderation requires.
- Acting as a general-purpose AutoMod replacement.

## Intents

Request the minimum:

| Intent | Required | Why |
| --- | --- | --- |
| `Guilds` | Yes | Channels, roles, slash commands |
| `GuildModeration` | Yes | AutoMod actions and audit events |
| `GuildMessages` | Conditional | Honeypot metadata and message-driven workflows |
| `GuildMembers` | Optional | Welcome messages and join-burst detection |
| `MessageContent` | **No** | Not needed for commands or AutoMod |
| `GuildPresences` | **No** | Never |

Slash commands arrive through interactions and do not require an intent.
`GuildMessages` is only needed when the bot watches message metadata (for
example, the honeypot). It is not privileged, but do not request it without a
reason either.

`GuildMembers` is privileged. Only request it when welcome or join alerts are
enabled, and explain why during setup.

## Permissions

Grant the bot:

| Permission | Why |
| --- | --- |
| View Channels | Read managed channels |
| Send Messages | Post starter content, announcements, alerts |
| Send Messages in Threads | Reply in help and suggestion threads |
| Create Public Threads | Open discussion threads |
| Manage Threads | Tag, rename, and close threads |
| Embed Links | Embeds for announcements and reports |
| Attach Files | Screenshots and exports where needed |
| Read Message History | Resolve reports and context |
| Manage Messages | Purge and remove abuse |
| Manage Roles | Assign self-serve roles |
| Manage Channels | Create and repair the layout |
| Manage Guild | AutoMod rules, verification level, explicit-content filter |
| Moderate Members | Timeouts |
| View Audit Log | Investigate actions (optional but recommended) |
| Pin Messages | Pin starter content |
| Mention Everyone | Deny @everyone mentions in managed channels |

Do **not** grant Administrator. If a feature needs it, the design is wrong.

The bot's role must sit above every role it assigns or acts on, and below the
human admin role. Setup must verify this and warn.

## Configuration

Configuration has three layers:

1. **Environment** — secrets and host settings (token, guild ID, database path).
2. **Preset** — the desired server shape (channels, roles, AutoMod, copy).
3. **State** — IDs and workflow records in the database.

Environment example:

```dotenv
DISCORD_TOKEN=
DISCORD_GUILD_ID=
DISCORD_CLIENT_ID=
DATABASE_PATH=./data/guildmoot.sqlite
LOG_LEVEL=info

# Optional channel/role pins, one per managed key
CHANNEL_MODLOG=
ROLE_MODERATOR=

# Feature flags
MODERATION_ENABLED=true
WELCOME_ENABLED=false
JOIN_ALERTS_ENABLED=false
HELP_NUDGE_ENABLED=true
HTTP_ENABLED=true
ANNOUNCE_TOKEN=
WEBHOOK_SECRET=
```

## Data model

Use a transactional store (SQLite is enough for one guild).

```text
settings(key, value)

guilds(id, name, preset_id, created_at)

managed_entities(
  guild_id, kind, key, discord_id, created_at, updated_at
)  -- kind: category | channel | role | message | automod_rule

warnings(
  id, guild_id, target_id, moderator_id, reason, created_at
)

reports(
  id, guild_id, reporter_id, target_id, reason, message_link,
  status, claimed_by, created_at, resolved_at
)

appeals(
  id, guild_id, member_id, action, reason, status, reviewer_id,
  created_at, resolved_at
)

help_threads(
  thread_id, guild_id, channel_id, author_id, title, created_at,
  solved_at, nudged_at
)

suggestions(
  thread_id, guild_id, channel_id, author_id, title, status,
  created_at, updated_at
)

announcements(
  id, guild_id, source, external_id, kind, title, url,
  channel_id, message_id, created_at
)

join_events(id, guild_id, member_id, joined_at)

issue_links(
  thread_id, guild_id, repo, issue_number, issue_url, title, created_at
)
```

The queue and feed baselines live in the separate sources bridge, not in the bot
database (ADR-014).

Constraints:

- `managed_entities` is unique on `(guild_id, kind, key)`.
- `announcements` is unique on `(guild_id, source, external_id)` where the
  source is external.
- All timestamps are UTC ISO 8601.
- Deleting a guild cascades workflow rows. Do not cascade audit rows silently.

## External suggestion API

A growth loop or another tool must be able to read suggestions, post lifecycle
updates, and ask the project owner to approve a build without a Discord token.
The reference bot exposes these authenticated endpoints using the same bearer
token as announcements:

| Method | Path | Returns |
| --- | --- | --- |
| `GET` | `/suggestions?days=30&limit=50` | Suggestion threads with starter body, status, author, Discord URL and approval state |
| `POST` | `/suggestions/:threadId/comment` | Posts a plain message or a validated embed into the thread |
| `GET` | `/suggestions/:threadId/approval` | Current owner approval state |
| `POST` | `/suggestions/:threadId/approval` | Posts or reuses the owner approval prompt |
| `POST` | `/suggestions/:threadId/approval/status` | Syncs a dashboard approval decision |

The read endpoint must only return threads whose parent is the managed
`suggestions` channel. The write endpoints must re-check that parent before
posting. Accept a small embed subset (`title`, `description`, `color`, up to 10
`fields`, `footer.text`, ISO `timestamp`); never proxy an arbitrary Discord
payload. An optional `status` moves the stored suggestion and its forum tag;
`shipped` also posts the normal announcement once. Approval prompts use **Approve build**, **Approve step** or **Acknowledge**
according to the decision's `Kind`, and are restricted to the configured project owner (`OWNER_DISCORD_IDS`), falling back
to the guild owner when the list is empty. Manage Server is not enough. This is the
contract the Banksia Growth OS uses, with the token stored as
`GUILDMOOT_ANNOUNCE_TOKEN`.

## Setup algorithm

```text
setup(guild, preset):
  assert guild.id == configured guild
  assert bot can Manage Channels, Manage Roles, Manage Guild

  created = []
  reused = []
  warnings = []

  # 1. Roles first, because channels reference them.
  for role in preset.roles:
    existing = by_env_id(role)
            or by_stored_id(role)
            or by_name(role)
    if existing:
      update permissions only if role is managed and drift is confirmed
      store_id(role, existing)
      reused.append(role)
    else:
      create role with permissions the bot actually has
      store_id(role, created)
      created.append(role)

  arrange_staff_role_above_ping_roles()

  # 2. Categories.
  for category in preset.categories:
    existing = by_stored_id or by_name_or_alias
    create if missing
    if category.staff_only: apply staff overwrites
    store_id(category, existing)

  # 3. Channels.
  for channel in preset.channels:
    category = category_id(channel.category)
    existing = by_env_id
            or by_stored_id
            or by_name_and_compatible_type(channel)

    if existing:
      move to category if needed
      reapply managed overwrites
      update topic
      if requested type is unavailable: warn
    else:
      create with fallback type if Community is unavailable
      store_id(channel, created)

  # 4. Starter content.
  for post in preset.starter:
    stored = get_message_id(post.key)
    if stored and still exists:
      edit + pin (or repin)
    else:
      send + pin + store id

  # 5. AutoMod.
  if moderation enabled and bot has Manage Guild:
    for rule in preset.automod:
      upsert by stored rule ID, exact name, then rule-name suffix
    set verification level and explicit-content filter
  else:
    warn("AutoMod skipped: Manage Server missing")

  # 6. Menus.
  delete previous menu message by stored id
  post and pin role menu
  post and pin interest menu (if enabled)

  return { created, reused, warnings, counts }
```

### Idempotency requirements

- Re-running with no changes must create nothing and delete nothing.
- Re-running after a partial failure must finish the missing work.
- A channel with the right name but an incompatible type is not silently
  treated as correct; record a warning.
- Text fallback for forums/announcements is allowed only when Community is off.
- AutoMod rules are matched by name and updated in place.
- Starter messages are matched by stored ID, not by content.

### Safety requirements

- No destructive action in `setup`.
- `--dry-run` prints the diff and exits.
- `--force-permissions` is explicit and logged.
- Every created entity is recorded before the next network call.
- A failure in one channel does not abort the whole run; collect warnings and
  continue where safe.

## Command surface

### Everyone

| Command | Behaviour |
| --- | --- |
| `/help` | Links to rules, support, docs, and the role menu |
| `/rules` | Short rules summary with a link to the full policy |
| `/faq` | Short answers from a local content file |
| `/lookup` | Reference lookup with autocomplete, when the preset ships a dataset |
| `/suggest` | Modal (problem, change, audience) → suggestion post tagged `idea` |
| `/report` | Private report to staff, with a per-user cooldown |
| `/appeal` | Review request, with a per-user cooldown |
| `/stats` | Public weekly activity summary |
| `/about` | What the bot does and where the source lives |

### Thread participants

| Command | Behaviour |
| --- | --- |
| `/solved` | Mark a help thread solved, apply tag, post confirmation |

### Staff

| Command | Permission | Behaviour |
| --- | --- | --- |
| `/setup` | Manage Guild | Reconcile the preset |
| `/status` | Manage Guild | Uptime, last jobs, queue depth, warnings |
| `/roles` | Manage Guild | Repost and pin the role menu |
| `/warn` | Moderate Members | Log and DM a warning |
| `/warnings` | Moderate Members | Show warning history |
| `/timeout` | Moderate Members | Apply a timeout and log |
| `/purge` | Manage Messages | Delete recent messages, preserving pins |
| `/slowmode` | Moderate Members | Set channel slowmode |
| `/lockdown` | Moderate Members | Pause posting in a scope |
| `/unlock` | Moderate Members | Restore posting |
| `/suggestion` | Manage Threads | Move status `idea → planned → shipped → declined`; shipped posts to announcements |
| `/issue` | Manage Threads | Open a GitHub issue from a thread, when a repository is allow-listed |
| `/announce` | Manage Guild | Post a typed announcement now |
| `/digest` | Manage Guild | Preview or post the digest through the sources bridge |
| `/sync` | Manage Guild | Force a source poll through the sources bridge |
| `/queue` | Manage Guild | Inspect or flush the announcement queue |

Commands should use Discord's `default_member_permissions` and re-check
permissions server-side. Never trust the client-side gate.

`/lockdown`, `/unlock`, and `/slowmode` are authorised with **Moderate Members**
but performed with the bot's **Manage Channels** permission. This lets
moderators respond to a raid without granting them channel administration.

## Event handling

| Event | Handler |
| --- | --- |
| `guildMemberAdd` | Welcome (if enabled), record join, evaluate join burst |
| `threadCreate` | Register help/suggestion thread, apply initial tag |
| `messageCreate` | Honeypot check; command fallback if not using slash-only |
| `autoModerationActionExecution` | Log action to the staff channel |
| `guildMemberUpdate` | Detect staff role changes for audit (optional) |
| `interactionCreate` | Route slash commands, buttons, select menus, modals |
| `error` / `shardError` | Log and alert staff if persistent |
| `rateLimit` | Log at debug; never retry blindly |

Do not handle `messageCreate` for content analysis. The only reasons to receive
it are the honeypot and legacy prefix commands; if neither applies, leave
`GuildMessages` off and rely on interactions and AutoMod.

## Honeypot

```text
on message in honeypot channel:
  if author is a bot or staff: ignore
  delete message
  timeout author for configured duration
  post alert to staff channel with author, channel, and timestamp
```

Start with a short duration. Review every hit for a week before increasing it.
Never place the honeypot in onboarding.

## Help and suggestion workflows

### Help

- On thread create in the help forum: register, apply `question`.
- `/solved`: allowed for the thread owner or staff; apply `solved`, remove
  `question`, rename with a check mark on text fallback, reply.
- Nudge: after N hours with no reply, post one reminder and record `nudged_at`.
  Nudge once, not forever.

### Suggestions

- On thread create in the suggestions forum: register, apply `idea`.
- `/suggestion status`: replace status tag, keep non-status tags, optionally post
  a public note.
- Shipped suggestions can be announced in the updates channel if configured.

## Announcements

A typed announcement has:

```text
kind: announcement | release | event | digest
title
summary
url?
image?
role_key?        # ping role
thread?          # open a discussion thread
source + external_id  # for dedupe
```

Delivery:

1. Resolve the target channel by stored ID.
2. Send the embed with allowed mentions limited to the ping role.
3. Crosspost if the channel is an announcement channel.
4. Open a thread if requested.
5. Record the message ID and external ID atomically.

If the source is external, dedupe on `(source, external_id)` before sending.
Backfill mode may bypass dedupe for historical items, but must be explicit.

## Queue

Use a queue for:

- staggered announcements,
- retries after Discord rate limits,
- scheduled digests.

Properties: `due_at`, `attempts`, `last_error`. Exponential backoff with a cap.
Drop after N attempts and alert staff. Do not retry permission errors forever.
Flush manually through a protected command or HTTP endpoint.

## HTTP API (optional)

Bind to loopback by default.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/announce` | Bearer token | Post a typed announcement |
| `GET` | `/pulse` | Bearer token | Aggregate community activity for digests |
| `GET` | `/health` | None (loopback) | Liveness and last job times |

The sources bridge owns inbound feeds and write credentials (ADR-014). Its own
HTTP surface is:

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/sync` | Admin bearer | Force a source poll |
| `POST` | `/queue/flush` | Admin bearer | Deliver pending items now |
| `POST` | `/digest` | Admin bearer | Preview or post a digest |
| `POST` | `/issue` | Admin bearer | Create an allow-listed GitHub issue |
| `POST` | `/deploy` | Admin bearer | Announce a deploy against a baseline |
| `POST` | `/webhooks/github` | HMAC | Instant GitHub events |
| `GET` | `/health` | None (loopback) | Liveness, queue, last poll |

Requirements:

- Constant-time token comparison.
- HMAC verification over the raw body, before parsing.
- Request size limit.
- No secrets in logs.
- Bind to `127.0.0.1` unless a reverse proxy terminates TLS.

## Scheduler

- Digest: weekly cron in a configured timezone, owned by the sources bridge.
- Nudges: every 15–30 minutes.
- Join-burst evaluation: on join, with a short window.
- Queue: every 30 seconds in sources; the bot has no queue of its own.
- Feed polls: only in the sources bridge; minimum 60 seconds.
- Repeated-failure alerts: one per cooldown after N consecutive failures.

Record `last_run_at` and `last_error` for each job and expose them in `/status`.

## Logging

Structured logs with level, timestamp, guild ID, and event. Never log tokens,
message content, or full member objects.

Levels:

- `debug`: rate-limit details, cache hits.
- `info`: startup, delivery, moderation actions, job completion.
- `warn`: recoverable failures, skipped features, drift.
- `error`: failed delivery, database errors, repeated job failures.

## Security checklist

- [ ] Token only from the environment.
- [ ] No Administrator permission.
- [ ] No Message Content intent.
- [ ] Slash commands re-check permissions.
- [ ] HTTP tokens compared in constant time.
- [ ] Webhook HMAC verified over raw bytes.
- [ ] SQL uses parameters.
- [ ] User-supplied text is truncated and escaped before embedding.
- [ ] No secrets or message content in logs.
- [ ] Database file permissions restricted.
- [ ] Destructive commands require confirmation.
- [ ] Setup supports dry-run.

## Acceptance tests

A reference implementation is not done until these pass:

1. Fresh guild: setup creates every category, channel, role, starter post, and
   AutoMod rule; a second run creates nothing.
2. Existing guild with matching channel names: setup reuses and moves them, and
   reports `reused`.
3. Community disabled: forums and announcements fall back to text with warnings.
4. Bot missing Manage Guild: setup creates the layout, skips AutoMod, and warns.
5. Bot role below a ping role: setup warns and does not claim success.
6. Role menu assigns and removes a ping role.
7. Interest menu assigns and removes a cosmetic role.
8. Report creates a staff message with working claim/resolve buttons.
9. Warning DMs the member and appears in `/warnings`.
10. Timeout logs the action and handles an unmoderatable member gracefully.
11. Lockdown blocks posting in scope and unlock restores it.
12. Help thread auto-tags, nudges once, and `/solved` closes it.
13. Suggestion status replaces the tag without duplicating it.
14. Honeypot deletes the message, times out the author, and alerts staff.
15. Announcement dedupes on source + external ID across restarts.
16. AutoMod rules update by name instead of duplicating.
17. `/status` reports queue depth and last job times.
18. Dry-run makes no changes.
