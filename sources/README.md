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
| `pollSeconds` | Feed/GitHub poll interval, 30–86400 |
| `drainSeconds` | Queue delivery interval, 5–300 |
| `minGapSeconds` | Minimum gap between posts |
| `maxPerRun` | Maximum deliveries per drain |
| `maxAttempts` | Retry attempts before an item is dead |
| `baselineOnFirstRun` | Skip existing feed items on the first poll (default true) |
| `sources` | Array of sources |
| `digests` | Optional scheduled summaries of recently sent items |

Environment overrides: `GUILDMOOT_URL`, `ANNOUNCE_TOKEN`, `GITHUB_TOKEN`,
`SOURCES_CONFIG`, `SOURCES_DATABASE`, `LOG_LEVEL`.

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
  "channelKey": "github",
  "kind": "announcement",
  "limit": 10
}
```

- `events` is any combination of `release`, `commit`, `issue`, and `pull`.
- `labels` filters issues and pulls by label.
- Public repositories work without a token at a lower rate limit. Set
  `GITHUB_TOKEN` for normal use.
- The first poll will enqueue the current items. Use a test channel first or
  start the bot with a fresh database if that is too noisy.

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

A digest groups recently sent items into one post:

```json
{
  "digests": [
    {
      "id": "weekly",
      "title": "Weekly update",
      "channelKey": "announcements",
      "kind": "digest",
      "intervalHours": 168,
      "windowHours": 168,
      "maxItems": 8,
      "sources": ["project-blog", "repository"]
    }
  ]
}
```

- The first run is immediate; later runs wait `intervalHours`.
- It reads items sent in the last `windowHours`.
- `sources` limits the digest to specific source IDs.
- An empty window records the run and posts nothing.
- The digest is queued like any other announcement, so it respects the minimum
  gap and retry policy.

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
- Posts are spaced by `minGapSeconds`.
- Failed delivery retries after 1, 5, 15, and 60 minutes.
- After `maxAttempts`, the item is marked dead and is not retried automatically.
- Delivery retries on network errors, `408`, `429`, and `5xx`. Other `4xx`
  responses are treated as permanent and marked dead.
- A duplicate enqueue returns `200`; a new enqueue returns `202`.

## Channel keys

`channelKey` must match a channel key in the bot's preset. For example:

| Preset | Useful keys |
| --- | --- |
| `oss-project` | `announcements`, `releases`, `devlog`, `tours`, `github`, `devchat` |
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
writes `sources-<timestamp>.sqlite`, and prunes older `sources-*` copies. It
defaults to `SOURCES_DATABASE`, `./backups`, and 14 copies. Bot backups
(`guildmoot-*`) in the same directory are left alone.

Restore:

1. Stop the service.
2. Copy the chosen backup over `SOURCES_DATABASE` (for Docker,
   `sources/data/sources.sqlite`).
3. Remove any `sources.sqlite-wal` and `sources.sqlite-shm` files left from the
   old database.
4. Start the service and check `/health` for queue counts.

Test a restore into a scratch directory before you need it.

## Security

- No Discord token in this service.
- The bot's announce token is a bearer secret; keep it in `.env`.
- Webhooks require a per-source bearer token.
- Bind the HTTP server to loopback unless a reverse proxy terminates TLS.
- Do not commit `sources.json` if it contains private feeds or IDs; it is
  gitignored by default.
- The service only sends to the bot. It cannot moderate, delete, or read.

## Tests

```bash
bun run check
```

This covers RSS/Atom parsing, GitHub formatting and filters, config validation,
queue spacing/dedupe/backoff, and delivery classification.

## Known limits

- GitHub is polled, not consumed as a webhook.
- RSS is parsed, not scraped; paywalled or JS-only pages are out of scope.
- No per-source schedules yet; one poll interval applies to all.
- SQLite is enough for one deployment.
