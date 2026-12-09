# Field notes

Lessons from running Guildwright against a real Discord community. Each note is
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

- Applying an `@everyone` deny needs the bot's **Mention Everyone** permission.
- Discord allows only one Member Profile AutoMod rule per guild. Reuse it rather
  than adding a second one; keep rule names prefixed so reruns update in place.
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
