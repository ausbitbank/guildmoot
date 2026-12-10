# Field notes

Lessons from running Guildmoot against a real Discord community. Each note is
a constraint that cost time once; check it before changing the matching area.

## Discord previews

- A bot message with a custom rich embed **suppresses Discord's native link
  preview**. Sending a YouTube URL as embed `url` gives a clickable title and a
  thumbnail, but no player. Setting `embed.video` is stripped by the API.
- To get a playable YouTube video or an X/Twitter card, post the URL as message
  content with no custom embed. Discord builds the preview asynchronously, so an
  immediate API read may show no embed for a few seconds.
- The sources service exposes this as `"native": true` on a source. Use it for
  video feeds, YouTube channels, and X/Twitter. Keep the default embed mode for
  blogs, releases, and webhooks where the custom text matters.
- A native YouTube preview uses a `maxresdefault.jpg` thumbnail and the full
  video description. A custom embed cannot match that quality.

## Feeds and adapters

- YouTube's RSS feed nests `media:thumbnail`, `media:description`, and
  `media:content` inside `media:group`. Read the nested group before falling
  back to top-level fields.
- `media:content` can point at a Flash/video URL. Only accept candidates with an
  `image/*` type, and prefer `media:thumbnail`.
- Many feeds repeat the title in the description. Drop a summary that matches
  the title instead of echoing it in the embed.
- `yt:videoId` gives a reliable thumbnail fallback:
  `https://i.ytimg.com/vi/<id>/hqdefault.jpg`.
- Public X bridges are fragile. FxTwitter's profile JSON needs no key, but it can
  return a transient 404. Retry 404/429/5xx with backoff before declaring the
  poll failed. Prefer an official API or a self-hosted bridge for a large or
  long-lived deployment.
- Baseline a feed on its first poll. A new source should not dump years of
  backlog into a channel. Use `bun run backfill -- --source=<id>` when the
  backlog is wanted, and keep `--gap` generous enough for threads and pings.

## Moderation and setup

- Community Onboarding gives every member a **personalised channel list**.
  Access is not the same as visibility: a channel with `ViewChannel` allowed is
  still absent from the sidebar unless it is a default channel or assigned by an
  onboarding answer. Members find unassigned channels only through **Channels &
  Roles → Browse Channels**, which most never open.
- Check the role-menu channel first. A role menu that is not in onboarding is
  invisible to every new member, and the failure looks like "the role menu does
  not work" rather than "the channel is not shown".
- Bots ignore onboarding, so a honeypot channel stays reachable to bots while it
  is invisible to members. That is useful, but verify the trap with a direct
  channel link rather than expecting it in the sidebar.
- Changing default channels does not push them to existing members; they have to
  use Browse Channels or reset their onboarding answers.

- Applying an `@everyone` deny needs the bot's **Mention Everyone** permission.
- Discord allows only one Member Profile AutoMod rule per guild. Reuse it rather
  than adding a second one; keep rule names prefixed so reruns update in place.
- A forum allows at most 20 tags. Setup adds missing tags on an existing forum
  and warns about any that do not fit; it never removes a tag an operator added.
- Pinning setup messages creates "pinned a message" system notices. Delete only
  messages of type `ChannelPinnedMessage` authored by the bot; that removes the
  notice without unpinning the message. Fetch channels before sweeping so the
  cache is complete.
- `Guild.channels.cache` may be cold on startup. Await `guild.channels.fetch()`
  before a cleanup pass.
- Native onboarding requires at least seven default channels. A welcome screen
  accepts one to five channels and a 140-character description.
- Rerunning `/setup` must be safe. Add or update by name/id, and only create the
  things that are missing.

## Integrations and webhooks

- GitHub's unauthenticated Search API is 10 requests a minute; authenticated it
  is 30. A merged-PR digest should fail soft and log, never post twice as a
  retry. The digest records `digest.<id>.lastAt` before it retries.
- GitHub webhooks are HMAC-SHA256 over the raw body. Verify before parsing and
  compare in constant time. `X-GitHub-Delivery` is the dedupe key; a replay is
  not an error.
- GitHub App and bot accounts end in `[bot]`. Filter them from a feed unless the
  feed is specifically about automation.
- A custom embed suppresses Discord's native link preview, so a Hive or YouTube
  post that should be playable needs `native: true` instead of an embed.
- Hive post links depend on the frontend. The default is `https://banksia.io`;
  set `frontend` per source if the account is read through a different frontend.
- Deploy notifications only learn the "previous" commit after one successful
  notify. The first run records a baseline and deliberately posts no compare
  link.
- `/issue` moves thread content off Discord. Redact key-shaped strings, cap the
  transcript, and only allow repos the preset lists.
- The suggestion integration API reads the stored suggestion rows, then fetches
  the thread starter for the body. A deleted thread must not fail the whole
  read; return the stored row with an empty body.
- The same `ANNOUNCE_TOKEN` authorises announcements and suggestion updates. Keep
  the API on loopback and let a reverse proxy add TLS if it leaves the host.

## Operations

- Ports are cheap to collide. Check the host before choosing bot, sources, and
  API ports; a loopback bind does not prevent conflicts with another service.
- Keep bot and sources databases on persistent volumes. They hold channel/role
  ids, announcement dedupe, feed baselines, and retry state.
- Checkpoint SQLite before copying a live data directory, or use the built-in
  online backup command.
- After moving a bot, verify the health endpoint, a live announcement, pins, and
  AutoMod before stopping the old process. Two bots on one token will fight over
  the gateway.
