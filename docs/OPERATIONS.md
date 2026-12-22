# Operations

Day-2 care for a Guildmoot server. Setup is a moment; operations is the rest.

## Ownership

Name the roles, not just the people:

| Responsibility | Owner | Backup |
| --- | --- | --- |
| Server settings and permissions | | |
| Bot hosting and tokens | | |
| Moderation policy and appeals | | |
| Content cadence and invites | | |
| Backups and restore drills | | |

If a row has no name, it will not happen.

## Weekly checks

- [ ] Review AutoMod alerts and note false positives.
- [ ] Check unanswered support threads.
- [ ] Review reports that are still open.
- [ ] Check invite uses by source.
- [ ] Confirm the bot is online and the last scheduled post ran.
- [ ] Read the staff channel for anything that needs a decision.

## Monthly checks

- [ ] Review roles and permissions for drift.
- [ ] Review channels with no posts in 30 days.
- [ ] Test a restore from backup.
- [ ] Rotate logs and confirm disk usage.
- [ ] Review moderation decisions for consistency.
- [ ] Update the rules if behaviour changed.
- [ ] Confirm the bot's role is still above managed roles.

## Drift detection

Drift is a difference between the intended preset and the live server.

Run `cd reference && bun run doctor` for the full drift audit (topics, overwrites,
role permissions, AutoMod fields, role menus, onboarding, starter posts); add
`-- --json` for a machine-readable report or `-- --local` for offline preset
and env checks. Preview a repair with `bun run setup -- --dry-run` before
applying it.

Common drift:

- A human renamed a managed channel.
- A role was deleted or reordered.
- Custom permission overwrites were added to a managed channel.
- Another bot created an AutoMod rule with a conflicting name.
- The bot's role moved below a role it assigns.

Detection:

1. Fetch the guild state.
2. Compare against the preset keys and stored IDs.
3. Report differences without changing anything.
4. Repair only after confirmation.

Rules:

- The bot routes by stored ID, not name, so renames should not break delivery.
- Re-running setup replaces custom overwrites on managed channels. Warn before
  doing so.
- Never delete a channel, role, or rule that the bot did not create.
- If an entity is missing, recreate it and store the new ID.

## Backups

Back up anything the bot would be painful to reconstruct:

- SQLite databases: bot settings, managed IDs, warnings, reports, appeals, and
  announcements; sources queue, feed baselines, dead letters, and dedupe keys.
- The active preset and any local overrides.
- Environment file (separately, encrypted, never in git).
- A short note on which host runs the bot and how to redeploy.

Use the database's online backup mechanism, not a copy of a live file. Both
services have the same command:

```bash
cd reference && bun run backup
cd sources   && bun run backup
# or, with explicit paths:
bun run backup --source=/var/lib/guildmoot/guildmoot.sqlite --out=/var/backups/guildmoot --keep=14
bun run backup --source=/var/lib/guildmoot/sources.sqlite --out=/var/backups/guildmoot --keep=14
```

Each run writes a timestamped copy (`guildmoot-<timestamp>.sqlite` or
`sources-<timestamp>.sqlite`), a `.sha256` manifest, and prunes older copies of
its own prefix. The two prefixes are separate, so both services can share one
backup directory. Both default to 14 copies and work while the service is
running. Verify and restore-test without touching the live database:

```bash
bun run backup -- --verify=/var/backups/guildmoot/guildmoot-<timestamp>.sqlite
bun run backup -- --restore-check --out=/var/backups/guildmoot
```

Retain at least 14 daily copies and store them off the host. Test a restore
quarterly into a scratch directory.

Restore a sources copy:

1. Stop the service.
2. Copy the chosen backup over `SOURCES_DATABASE` (for Docker,
   `sources/data/sources.sqlite`).
3. Remove any `sources.sqlite-wal` and `sources.sqlite-shm` files left from the
   old database.
4. Start the service and check `/health` for queue counts.

Restoring the bot database is the same pattern with `DATABASE_PATH` and
`guildmoot.sqlite*`.

A restore drill:

1. Stop the bot.
2. Restore the database to a scratch path.
3. Point a staging bot at it.
4. Verify channel/role IDs resolve and the queue is sane.
5. Start the staging bot and run a status command.

## Secrets

- Bot token, webhook secret, API tokens: environment variables or a secret
  manager. Never in git.
- One token per environment. Do not share production tokens with a laptop.
- Rotate on staff departure, suspected leak, or annually.
- After rotation, restart the bot and verify login and scheduled jobs.
- Store a recovery note somewhere a second person can reach in an emergency.

## Change management

Before editing managed channels, roles, or AutoMod rules by hand, read
[ADMIN-CHANGES.md](ADMIN-CHANGES.md): setup reverts most manual edits, and a few
mistakes (deleting a managed channel, demoting the bot role) break delivery.

For anything that affects members:

1. Write the change in one sentence.
2. Note who is affected and how to reverse it.
3. Announce it in the staff channel.
4. Apply during a low-traffic window.
5. Verify with a non-staff account.
6. Record the outcome.

For permission changes, always test with a normal member account. Staff accounts
lie because they have roles that bypass overwrites.

## Incident runbook

### Bot offline

1. Check the process manager and logs.
2. Confirm the host has network and disk space.
3. Restart. If it crashes on start, read the first error, not the last.
4. Verify login, slash commands, and the next scheduled job.
5. Post a short note in staff chat if members noticed.

### Runaway spam or raid

Follow [`MODERATION.md`](MODERATION.md#raids-and-join-bursts): alert, verify,
slowmode, lock, remove, unlock, summarise.

### Leaked token

1. Reset the token in the Discord developer portal immediately.
2. Restart with the new token.
3. Review audit logs for unexpected actions.
4. Rotate any other secret stored alongside it.
5. Record what happened and how it was detected.

### Broken announcement delivery

1. Check the stored channel ID still exists and the bot can view it.
2. Check the queue and last-sent timestamp with `/queue`.
3. Check the source (feed, webhook, manual post).
4. Re-run the sync (`/sync` or `bun run sync`) or flush the queue (`/queue action:flush`).
5. If the channel was deleted, re-run setup or set the channel ID explicitly.

The queue lives in the sources bridge, not the bot. If the bot is up but nothing
posts, check `curl http://127.0.0.1:8791/health` for `queue.pending` and
`lastError`.

### CI or deploy alert is missing

1. CI alerts require a `github-ci` source and a read token.
2. Deploy notices are `POST /deploy`; confirm the caller sends `repo` and
   `commit`.
3. The first successful deploy only records a baseline; the next one links a
   compare view.
4. Run `bun run notify:deploy -- --commit=<sha>` from `sources/` to test.
5. Check the delivery queue: alerts are ordinary announcements.

### GitHub webhook is not arriving

1. The path must be in `sources.json` as a `github-webhook` source.
2. `GITHUB_WEBHOOK_SECRET` must match GitHub's secret; a mismatch returns 401.
3. Delivery IDs dedupe, so a replayed delivery returns 204 or 200, not 202.
4. Bot senders (logins ending in `[bot]`) are ignored on purpose.
5. Check the recent deliveries tab in the repository webhook settings.

### Accidental mass action

1. Stop the bot or disable the command.
2. Identify the scope from the audit log.
3. Restore permissions and re-post removed content where possible.
4. Tell affected members what happened and what you are doing.
5. Add a confirmation step before re-enabling.

## Observability

Log at least:

- start and shutdown,
- login success/failure,
- scheduled job start/end and duration,
- delivery failures with channel and reason,
- moderation actions with actor and target,
- AutoMod alerts (if the bot receives them),
- queue depth and last successful poll,
- poll and delivery failures per source, with the last error,
- digest runs: window, item count, and whether the post was skipped as empty.

Alert a human on:

- repeated delivery failures,
- bot offline for more than a few minutes,
- disk or database errors,
- a join burst above threshold,
- an unexpected permission error on a managed channel.

Do not log message content by default.

## Documentation debt

Keep these up to date or they become lies:

- the active preset and any overrides,
- the host and deploy command,
- the moderation ladder and appeal policy,
- the list of staff and their timezones,
- the invite list and which channel each lands in.

## Quarterly review

- Is every channel still used?
- Is every role still meaningful?
- Are the rules still accurate?
- Are the AutoMod rules catching abuse without punishing members?
- Does a new member know what to do in under a minute?
- Can a second person operate the server without asking you?
