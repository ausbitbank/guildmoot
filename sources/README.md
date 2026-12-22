# Guildmoot sources

Dynamic content bridge for Guildmoot. It polls RSS/Atom feeds and GitHub,
accepts authenticated webhooks, deduplicates items, queues them, and posts to the
reference bot's `POST /announce` endpoint.

It is deliberately a separate service:

- It never holds a Discord token or connects to the gateway.
- It cannot read messages or permissions.
- The bot stays focused on setup, moderation, and community workflows.
- You can run it only when you need feeds.

```text
RSS / Atom ─┐
GitHub ─────┼─> sources ─> dedupe + queue ─> POST /announce ─> bot ─> Discord
Webhook ────┘
```

## Requirements

- The reference bot running with `HTTP_ENABLED=true` and `ANNOUNCE_TOKEN` set.
- Bun 1.4+.
- The channel keys your preset creates (`announcements`, `github`, `devchat`, and
  so on).

## Quick start

```bash
cd sources
bun install
cp .env.example .env
cp sources.example.json sources.json
```

Edit `.env`:

```dotenv
GUILDMOOT_URL=http://127.0.0.1:8790
ANNOUNCE_TOKEN=
WEBHOOK_TOKEN=
GITHUB_TOKEN=
```

`ANNOUNCE_TOKEN` must be the same value the bot uses. `WEBHOOK_TOKEN` is any
long random string for the example webhook. `GITHUB_TOKEN` is optional but
recommended.

Edit `sources.json` for your feeds and channel keys, then:

```bash
bun run start
```

Check:

```bash
curl http://127.0.0.1:8791/health
```

The bot must be running. Sources will retry if it is down, but it will not start
Discord for you.

## Configuration

| Field | Notes |
| --- | --- |
| `schemaVersion` | `1` |
| `bot.url` | Reference bot base URL, default `http://127.0.0.1:8790` |
| `bot.token` | Bot `ANNOUNCE_TOKEN`; use `${ANNOUNCE_TOKEN}` |
| `bot.defaultChannelKey` | Default channel key, usually `announcements` |
| `bot.defaultKind` | `announcement`, `release`, `event`, or `digest` |
| `http.enabled` | Webhook and health server |
| `http.host` / `http.port` | Bind address, default `127.0.0.1:8791` |
| `databasePath` | SQLite queue, default `./data/sources.sqlite` |
| `pollSeconds` | Default feed/GitHub poll interval, 30–86400 |
| `drainSeconds` | Queue delivery interval, 5–300 |
| `minGapSeconds` | Minimum gap between posts in one channel |
| `maxPerRun` | Maximum deliveries per drain |
| `maxAttempts` | Retry attempts before an item is dead |
| `baselineOnFirstRun` | Skip existing feed items on the first poll (default true) |
| `sources` | Array of sources |
| `digests` | Optional scheduled summaries of recently sent items |
| `alerts` | Optional failure alert channel, thresholds, and cooldown |
| `http.adminToken` | Bearer token for control endpoints (or `ADMIN_TOKEN`) |

Every source also accepts optional `pollSeconds` (30–86400, overriding the
global cadence) and `ttlSeconds` (1–31536000, dropping queued items after that
age; default off). Due times and poll status are persisted per source, and a
manual `/sync` bypasses the due timer.

Environment overrides: `GUILDMOOT_URL`, `ANNOUNCE_TOKEN`, `GITHUB_TOKEN`,
`SOURCES_CONFIG`, `SOURCES_DATABASE`, `LOG_LEVEL`, `LOG_FORMAT` (`text` or `json`;
JSON lines redact secret fields and include `x-request-id` on HTTP responses).

## Source types

### RSS / Atom

```json
{
  "id": "project-blog",
  "type": "rss",
  "url": "https://example.com/feed.xml",
  "channelKey": "announcements",
  "kind": "announcement",
  "thread": true,
  "limit": 10,
  "include": "release|devlog",
  "exclude": "sponsored",
  "native": true
}
```

- `native: true` posts the item URL bare so Discord builds its own
  link preview. This is required for playable YouTube videos and X cards,
  because a custom rich embed suppresses Discord's native player.
- `include` / `exclude` are case-insensitive regular expressions matched against
  the title, summary, feed category, and absolute item URL. Filtering on the URL
  is the reliable way to split one mixed feed: `"include": "/devblog/"` keeps the
  blog posts and `"exclude": "/devblog/"` keeps everything else, in any language.
- The item id is `guid`, Atom `id`, or the link.
- HTML is stripped for the summary.
- Media thumbnails and image enclosures become the embed image when present.
- By default the first poll baselines existing items instead of posting the
  backlog. Set `baselineOnFirstRun: false` in the config, or `baseline: false`
  on a source, to post the current items.

RSS covers many sources without a dedicated adapter: blogs, YouTube channel
feeds, podcasts, Substack, Ghost, and most CMS feeds.

### GitHub

```json
{
  "id": "repository",
  "type": "github",
  "repo": "owner/name",
  "events": ["release", "commit", "issue", "pull"],
  "branch": "main",
  "labels": ["release"],
  "ignoredActors": ["ci-bot"],
  "channelKey": "github",
  "kind": "announcement",
  "limit": 10
}
```

- `events` is any combination of `release`, `commit`, `issue`, and `pull`.
- `labels` filters issues and pulls by label.
- `groupCommits` (default `true`) posts one message per branch per poll instead
  of one per commit. Set it to `false` for a per-commit feed.
- Bot accounts (logins ending in `[bot]`) are ignored. `ignoredActors` adds
  logins to skip, matched case-insensitively; useful for a human account that
  automation posts as.
- Public repositories work without a token at a lower rate limit. Set
  `GITHUB_TOKEN` for normal use.
- The first poll baselines existing items. Change `baselineOnFirstRun` or use
  `bun run backfill` to post the current items.
- `dedupeGroup` (shared with a GitHub webhook source) enables opt-in
  cross-source object dedupe. Releases, issues, and pull requests use stable
  `release:repo:id`, `issue:repo:number`, and `pull:repo:number` keys within the
  group; duplicates are ignored and logged. Without `dedupeGroup` behavior is
  unchanged.

### GitHub webhook

```json
{
  "id": "repository-events",
  "type": "github-webhook",
  "path": "/webhooks/github",
  "secretEnv": "GITHUB_WEBHOOK_SECRET",
  "repo": "owner/name",
  "events": ["commit", "pull", "issue", "release"],
  "channelKey": "github",
  "kind": "announcement"
}
```

- Verifies `X-Hub-Signature-256` over the raw body before parsing.
- Deduplicates by `X-GitHub-Delivery`, so a retry is not a second post.
- When `repo` is set, payloads whose `repository.full_name` does not match it
  (case-insensitively) are ignored with 204 and counted in `/health`.
- Bot senders are ignored. `ignoredActors` adds logins to skip, matched
  case-insensitively. Unknown events return 204.
- `dedupeGroup` shares canonical object dedupe with polling GitHub sources in
  the same group.
- Use it instead of, or alongside, polling.

### GitHub Actions (CI)

```json
{
  "id": "ci",
  "type": "github-ci",
  "repo": "owner/name",
  "branch": "main",
  "channelKey": "devchat",
  "kind": "announcement"
}
```

- Alerts on completed runs with `failure`, `timed_out`, `action_required`, or
  `startup_failure`.
- Dedupes by run ID. The first poll baselines existing failures.
- Set `notifyRecovery: true` to queue one recovery notice after a notified
  failure is followed by a success for the same workflow and branch. The
  pending failure is persisted in SQLite and cleared after the notice. The
  default is off, and baseline polls do not seed recovery state.
- Needs a read token (`GITHUB_TOKEN`) for private repositories.

### Hive

```json
{
  "id": "hive-devlog",
  "type": "hive",
  "account": "example-io",
  "types": ["devlog"],
  "channelKey": "devlog",
  "kind": "announcement",
  "thread": true,
  "limit": 10
}
```

- Reads `bridge.get_account_posts` from the public Hive API; no key is needed
  and nothing is signed.
- Classifies posts by tag: `devlog-*`, `tour-*`/`feature-tour`, and
  `launch-*`/`release`, with a title fallback for feature tours.
- `types` defaults to `devlog`, `tour`, and `release`.
- Post links default to `https://banksia.io/@author/permlink`; set `frontend`
  per source to point somewhere else.
- Use two sources with different `types` and `channelKey` values to split
  devlogs and tours into separate channels.

### X / Twitter

```json
{
  "id": "tweets",
  "type": "x",
  "screenName": "examplegame",
  "channelKey": "devlog",
  "kind": "announcement",
  "thread": true,
  "limit": 10,
  "replies": false,
  "native": true
}
```

- Reads the public profile timeline through FxTwitter's JSON view, so no X API
  key is required.
- `native: true` posts the status URL bare so Discord renders the X card,
  including its playable video player. Without it, the bot posts a custom embed
  with the post text, media thumbnail, and link.
- The first line of the post becomes the embed title; the rest becomes the
  description.
- Photos and video thumbnails become the embed image.
- Replies are skipped unless `replies` is true.
- `url` can override the endpoint. Keep the `{screenName}` placeholder if you
  point it at a self-hosted bridge.

### Webhook

```json
{
  "id": "deploys",
  "type": "webhook",
  "path": "/hooks/deploys",
  "tokenEnv": "WEBHOOK_TOKEN",
  "channelKey": "devchat",
  "kind": "announcement",
  "thread": true
}
```

Webhooks require a bearer token from `tokenEnv`. Send JSON:

```bash
curl -X POST http://127.0.0.1:8791/hooks/deploys \
  -H "Authorization: Bearer $WEBHOOK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title":"Deploy finished","summary":"main is live.","url":"https://example.com/status","externalId":"deploy-2026-12-09"}'
```

Fields: `title`, `summary`, required; `url`, `image`, `kind`, `channelKey`,
`thread`, `roleKey`, `native`, `externalId`, optional. If `externalId` is omitted, the
`Idempotency-Key` header or a hash of the body is used.

Set `native: true` on the source (or per request) to post the URL bare so
Discord builds its own link preview, for example when the sender already
produces an Open Graph card. A request may override the source default.

This is the escape hatch for CI, deploy pipelines, RSS bridges, Discord
webhooks, and anything that can send a POST.

## Digests

A digest groups recent activity into one post. There are two modes.

`recent` summarises items the bridge already delivered:

```json
{
  "digests": [
    {
      "id": "weekly",
      "title": "Weekly update",
      "channelKey": "announcements",
      "kind": "digest",
      "cron": "0 9 * * 1",
      "timezone": "Europe/Berlin",
      "windowHours": 168,
      "maxItems": 8,
      "sources": ["project-blog", "repository"]
    }
  ]
}
```

`merged-pulls` queries GitHub for merged pull requests and groups them by label:

```json
{
  "id": "weekly",
  "title": "Weekly update",
  "channelKey": "announcements",
  "kind": "digest",
  "intervalHours": 168,
  "windowHours": 168,
  "mode": "merged-pulls",
  "repo": "owner/name",
  "includeCommunityPulse": true,
  "maxPerSection": 8,
  "sections": [
    { "name": "Features", "labels": ["feature", "enhancement"] },
    { "name": "Fixes", "labels": ["bug", "fix"] }
  ]
}
```

- The first run is immediate; later runs wait `intervalHours`.
- `catchUpMinutes` (default `60`, `0` disables) runs the latest missed cron or
  interval slot once after a restart or outage. The last slot key, last
  attempt, last success, failure streak, and error are durable in SQLite.
  Cron slot keys use wall-clock time in the digest timezone, so the repeated
  DST fall-back hour cannot fire twice.
- `cron` replaces the interval with a five-field schedule (minute, hour,
  day-of-month, month, day-of-week) in the given `timezone` (IANA name, default
  `UTC`). Names, `L`, and `W` are not supported. When `cron` is set,
  `intervalHours` is ignored.
- `ignoredActors` drops those pull-request authors from a `merged-pulls` digest,
  in addition to `[bot]` accounts.
- `sources` limits a `recent` digest to specific source IDs.
- `merged-pulls` lists contributors (up to 20) and puts unmatched PRs in
  "Other".
- `includeCommunityPulse` fetches `GET /pulse` from the bot and appends joins,
  help, suggestions, reports, and warnings. It is aggregate only.
- An empty window records the run and posts nothing.
- Preview or post by hand with `/digest` in Discord or
  `bun run digest -- --id=weekly --preview`.
- Search is rate-limited. A failed slot is retried on later ticks within the
  catch-up window without clearing the failure streak. Digest failure alerts
  use the `alerts` channel and thresholds, with scope `digest`.
- `/health` exposes digest status under `digestHealth`.

## Backfilling an existing feed

The first poll baselines existing items. To post that backlog deliberately:

```bash
# stop the service first
bun run backfill -- --source=project-blog --gap=5
bun run start
```

- `--gap` is seconds between queued posts; `0` posts as fast as the queue can.
- The command clears that source's baseline rows and re-enqueues the current
  feed, oldest first.
- Already-delivered items are still deduplicated by source and external ID.

## Queue behaviour

- Items are deduplicated by `(source id, external id)`.
- Posts are spaced by `minGapSeconds` per channel: each `channelKey` has its own
  gap, so a busy feed does not delay the other channels.
- Failed delivery retries after 1, 5, 15, and 60 minutes.
- After `maxAttempts`, the item is marked dead and is not retried automatically.
  Dead items can be inspected, retried with reset attempts, or discarded via
  the control API; discard records `discarded_at` without deleting dedupe keys.
- `ttlSeconds` on a source or webhook payload marks rows with `expires_at`.
  Expired rows are excluded from delivery and counted in `/health`; TTL is off
  by default.
- Delivery retries on network errors, `408`, `429`, and `5xx`. Other `4xx`
  responses are treated as permanent and marked dead.
- A duplicate enqueue returns `200`; a new enqueue returns `202`.

## Channel keys

`channelKey` must match a channel key in the bot's preset. For example:

| Preset | Useful keys |
| --- | --- |
| `oss-project` | `announcements`, `releases`, `github`, `devchat`, `showcase`, `bot` |
| `creator-community` | `announcements`, `newcontent`, `schedule`, `clips` |
| `gaming-community` | `announcements`, `events`, `clips`, `lfg` |
| `token-community` | `announcements`, `changelog`, `events`, `security` |
| `small-team` | `releases`, `alerts`, `incidents`, `general` |

The bot returns an error if the key does not exist. Run the bot's `/setup` first.

## Deployment

```bash
docker build -f sources/Dockerfile -t guildmoot-sources .
```

Or, from `sources/`:

```bash
docker compose up -d --build
```

The compose file mounts `sources.json` read-only and stores SQLite in
`sources/data`.

## Backups

The database holds feed baselines, the queue, dead letters, and dedupe keys. If
you lose it, already-announced items can be posted a second time. Back it up on
the same schedule as the bot database.

```bash
bun run backup
# or:
bun run backup --source=/var/lib/guildmoot/sources.sqlite --out=/var/backups/guildmoot --keep=14
```

The command takes a consistent SQLite snapshot while the service is running,
writes `sources-<timestamp>.sqlite`, verifies it, and writes a
`sources-<timestamp>.sqlite.sha256` manifest. It prunes older `sources-*`
copies and their manifests. It defaults to `SOURCES_DATABASE`, `./backups`, and
14 copies. Bot backups (`guildmoot-*`) in the same directory are left alone.

```bash
bun run backup -- --verify=/var/backups/guildmoot/sources-2026-12-09T10-00-00-000Z.sqlite
bun run backup -- --restore-check --out=/var/backups/guildmoot
```

`--verify` checks SQLite integrity and the stored manifest. `--restore-check`
copies the latest backup (or `--file=...`) into a temporary directory, checks
it there, and removes the temporary copy.

Restore:

1. Stop the service.
2. Copy the chosen backup over `SOURCES_DATABASE` (for Docker,
   `sources/data/sources.sqlite`).
3. Remove any `sources.sqlite-wal` and `sources.sqlite-shm` files left from the
   old database.
4. Start the service and check `/health` for queue counts.

Test a restore into a scratch directory before you need it.

## Control API

Set `ADMIN_TOKEN` to enable the endpoints used by the bot's staff commands and
the operator CLIs. The bot uses `SOURCES_ADMIN_TOKEN` with the same value.

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/sync` | Poll now: `{"source":"all","backfill":false}` |
| `POST` | `/queue/flush` | Deliver pending items: `{"limit":25}` |
| `GET` | `/queue/dead` | List dead letters (`source`, `limit` up to 200) |
| `POST` | `/queue/retry` | Retry dead letters: `{"ids":[],"source":"github","limit":50,"force":false}` |
| `POST` | `/queue/discard` | Discard dead letters: `{"ids":[1,2]}` |
| `POST` | `/digest` | `{"id":"weekly","preview":true,"days":7}` |
| `POST` | `/issue` | `{"repo":"owner/name","title":"…","body":"…","labels":[],"externalId":"…","forceNew":false}` |
| `POST` | `/deploy` | `{"repo":"owner/name","commit":"sha","previous":"sha"}` |

All require `Authorization: Bearer $ADMIN_TOKEN`. A missing token returns 503 so
this surface cannot be enabled by accident.

`/queue/retry` resets attempts and moves dead rows back to pending; `force`
also revives previously discarded rows with the same IDs. `/queue/discard`
records `discarded_at` so later webhook retries stay deduplicated. `/health`
includes per-source health (`sourceHealth`) with `lastStatus`, `lastError`,
`lastDurationMs`, and next due time, plus queue counts including `expired`,
`discarded`, and oldest pending age.

```bash
bun run sync -- --source=github
bun run digest -- --id=weekly --preview
bun run queue:flush -- --limit=10
bun run notify:deploy -- --commit="$GIT_SHA"
```

## Deploy notifications

`POST /deploy` posts a commit-linked notice. The first success for a repo
records a baseline; the next one links a GitHub compare view.

```json
{ "repo": "owner/name", "commit": "abc1234", "status": "success" }
```

Set `DEPLOY_REPO` to default the repository. Failed deploys are announced but do
not move the baseline. Deduplication is by `repo` and `commit`.

## Thread-to-issue

`POST /issue` creates a GitHub issue with `GITHUB_ISSUE_TOKEN` (Issues write
scope). The bot redacts the transcript before sending it; the bridge re-checks
the repository allow-list.

```json
{ "repo": "owner/name", "title": "Bug", "body": "…", "labels": ["enhancement"] }
```

Set `ISSUE_REPOS` to a comma-separated allow-list to reject anything else. Without
a token the endpoint explains the missing scope; the bot then offers a
prefilled `issues/new` link.

With `externalId`, requests are idempotent per `(repo, externalId)` in the
`issue_requests` ledger. A succeeded request replays its stored issue URL and
number without calling GitHub; a fresh pending request returns `409`; a stale
pending request (older than 5 minutes) also returns `409` and requires
`forceNew: true` to retry. Failed ledger rows can be retried normally.

## Failure alerts

```json
{
  "alerts": { "channelKey": "devchat", "afterFailures": 3, "cooldownSeconds": 3600 }
}
```

After the configured number of consecutive poll, delivery, or digest failures,
one alert is queued to the channel. Digest alerts use scope `digest` and clear
when all digests recover. Alerts are subject to the same dedupe and retry
policy as any announcement, and they check `/status` for the last error.

## Security

- No Discord token in this service.
- The bot's announce token is a bearer secret; keep it in `.env`.
- Webhooks require a per-source bearer token.
- GitHub webhooks are verified with HMAC-SHA256 over the raw body.
- Write credentials (`GITHUB_ISSUE_TOKEN`, deploy hooks) live only here.
- Bind the HTTP server to loopback unless a reverse proxy terminates TLS.
- Do not commit `sources.json` if it contains private feeds or IDs; it is
  gitignored by default.
- The service only sends to the bot. It cannot moderate, delete, or read.

## Tests

```bash
bun run check
```

This covers RSS/Atom parsing, GitHub formatting and filters, Hive classification,
CI failure detection, webhook signatures, deploy baselines, digest grouping,
config validation, queue spacing/dedupe/backoff, and delivery classification.

## Known limits

- GitHub polling can be replaced or supplemented by the webhook, but the two are
  separate sources with separate dedupe keys.
- RSS is parsed, not scraped; paywalled or JS-only pages are out of scope.
- No per-source schedules yet; one poll interval applies to all.
- SQLite is enough for one deployment.
