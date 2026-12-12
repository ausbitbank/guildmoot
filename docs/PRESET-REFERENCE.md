# Preset reference

A field-by-field guide to `preset.json`. The authoritative shape is
[`schema/preset.schema.json`](../schema/preset.schema.json); this page explains
intent.

## Top level

| Field | Type | Notes |
| --- | --- | --- |
| `$schema` | string | Relative path to the schema |
| `schemaVersion` | `1` | Bump only for a breaking change |
| `id` | kebab-case | Must match the folder name |
| `name` | string | Human label |
| `description` | string | One or two sentences |
| `risk` | `low` / `medium` / `high` | Drives safety expectations, not permissions |
| `useWhen` | string[] | Help people choose |
| `avoidWhen` | string[] | Honest limits |
| `server` | object | Verification, explicit filter, Community hint |
| `categories` | array | At least one |
| `roles` | array | At least one |
| `channels` | array | At least one |
| `onboarding` | object | Welcome, rules, role menu channels |
| `automod` | object | Policy and rules |
| `commands` | array | Expected bot surface |
| `cadence` | array | Weekly rhythm |
| `copy` | object | Key → `copy/*.md` path |
| `reference` | string | Optional `reference.json` dataset for `/lookup` |
| `integrations` | object | Optional GitHub repositories and labels for `/issue` |
| `notes` | string[] | Install-time guidance |

## Category

| Field | Notes |
| --- | --- |
| `key` | Stable reference used by channels |
| `name` | Display name, emoji optional |
| `purpose` | Why the category exists |
| `staffOnly` | Apply the staff overwrite to the category |
| `aliases` | Existing names to reuse during setup |

## Role

| Field | Notes |
| --- | --- |
| `key` | Stable reference |
| `name` | Display name |
| `kind` | `staff`, `ping`, `interest`, `member`, `bot` |
| `color` | `#rrggbb`; convert to an integer for the Discord API |
| `description` | Short line for the role menu |
| `permissions` | Discord permission names, camelCase |
| `mentionable` | True for ping roles |
| `hoist` | Usually false |
| `staff` | True for staff roles |
| `updatePermissions` | Reapply role permissions on setup |
| `selfServe` | `menu: ping` or `interest`, plus `emoji` and `description` |

Role position is not encoded. The installer must place staff above ping and
interest roles, and the bot above everything it manages.

## Channel

| Field | Notes |
| --- | --- |
| `key` | Stable reference |
| `name` | Lowercase, hyphenated; an optional leading emoji renders in the channel list (`🎵-music`), no boosts required |
| `type` | `text`, `announcement`, `forum`, `voice` |
| `category` | Category key |
| `access` | `read-only`, `open`, `staff`, `member` |
| `memberRole` | Required for `member` access; must be a `member` role |
| `topic` | One sentence purpose + one boundary |
| `icon` | Optional channel icon: a Unicode emoji, or a custom guild emoji as `name:id` (custom icons need server boosts) |
| `slowmodeSeconds` | 0–21600 |
| `forumTags` | Forum only; stable tag names |
| `starters` | Copy keys to post and pin here |
| `aliases` | Existing names to reuse |

Announcement and forum channels require a Community server. The installer falls
back to text and reports a warning when Community is unavailable.

## Onboarding

| Field | Notes |
| --- | --- |
| `welcomeChannel` | Read-only start-here channel |
| `rulesChannel` | Read-only rules channel |
| `roleMenuChannel` | Where the select menus are pinned |
| `pingMenu` | Post the ping-role menu |
| `interestMenu` | Post the interest-role menu |
| `welcomeDm` | Requires the Server Members intent |
| `welcomeMessage` | Post a short public welcome on join; also requires the Server Members intent |
| `rulesScreening` | Requires Community |
| `welcomeScreen` | Optional welcome screen description and 1–5 channels |
| `nativeOnboarding` | Optional prompt, options, roles, channels, and default channels |

### Welcome screen

```json
{
  "description": "One sentence shown at the top of the welcome screen.",
  "channels": [
    { "channel": "welcome", "description": "Start here", "emoji": "👋" }
  ]
}
```

- Description: 1–140 characters.
- 1–5 channels.
- Channel description: 1–50 characters.
- Requires Community.

### Native onboarding

```json
{
  "enabled": true,
  "promptTitle": "What brings you here?",
  "required": false,
  "defaultChannels": ["welcome", "rules", "general", "help", "showcase", "introductions", "suggestions"],
  "options": [
    {
      "title": "Builder",
      "description": "Layouts and logistics",
      "emoji": "🏗️",
      "roles": ["builder"],
      "channels": ["strategy"]
    }
  ]
}
```

- Discord requires at least 7 default channels when onboarding is enabled.
- Options can grant roles and reveal channels.
- Requires Community and Manage Server.

## AutoMod

| Field | Notes |
| --- | --- |
| `enabled` | Master switch |
| `modlogChannel` | Required when enabled; must be `staff` access |
| `honeypotChannel` | Optional trap channel; must be `open` so bots can post |
| `rules` | Array of rule objects |

### Rule

| Field | Notes |
| --- | --- |
| `key` | Stable reference |
| `name` | Stable name; prefix with the server name at install time |
| `trigger` | `spam`, `mention-spam`, `keyword-preset`, `keyword`, `member-profile` |
| `actions` | `block`, `timeout`, `alert`, `block-member-interaction` |
| `keywords` | For keyword triggers |
| `regexes` | Rust-compatible; no lookaround or backreferences |
| `presets` | `profanity`, `sexual-content`, `slurs` |
| `mentionLimit` | Required for mention-spam |
| `raidProtection` | Enable Discord's mention raid protection |
| `timeoutSeconds` | Required for timeout; 60–2419200 |
| `customMessage` | Tell the member what to do next |
| `exemptRoles` | Role keys; staff and integrations are also exempt |
| `exemptChannels` | Channel keys this rule ignores, for example `["showcase"]` |
| `enabled` | Defaults to true |
| `rationale` | Why the rule exists |
| `falsePositiveRisk` | `low`, `medium`, `high` |

Constraints enforced by the validator:

- No timeout on the `spam` trigger.
- No block message on `member-profile`; use `block-member-interaction`.
- No lookahead, lookbehind, or backreferences.
- `security-vocabulary` must be alert-only.

## Commands

| Field | Notes |
| --- | --- |
| `name` | Slash command name |
| `audience` | `everyone`, `thread-owner`, `staff` |
| `permission` | Required for staff commands |
| `description` | Under 100 characters |

## Cadence

| Field | Notes |
| --- | --- |
| `when` | Day or trigger |
| `action` | One concrete action |
| `owner` | Optional role or person |

## Copy

Keys are referenced by channel `starters` and by the onboarding prompts. At
minimum, provide `welcome` and `rules`. Paths must be `copy/<name>.md` relative
to the preset folder.

`topics.md` and `roles.md` are reference documents: they are not posted
automatically, but they keep the channel topics and role descriptions in one
place.

`faq.md` is optional. When a preset includes `"faq": "copy/faq.md"`, the bot
registers `/faq` with a select menu. Each `## Question` heading becomes one
entry, and the text until the next heading is the answer.

## Integrations

Optional, off by default. They let the bot escalate a help thread to GitHub
without holding a write token itself.

```json
{
  "integrations": {
    "github": {
      "issueRepos": [{ "name": "App", "value": "owner/app" }],
      "issueLabels": ["triage"]
    }
  }
}
```

| Field | Notes |
| --- | --- |
| `issueRepos` | Repositories `/issue` may target; the first is the default |
| `issueLabels` | Extra labels for created issues; they must already exist |

`/issue` is only registered when `issueRepos` is non-empty. Suggestion threads
always add `enhancement`. Thread transcripts are redacted and sent through the
optional `sources/` bridge, which holds `GITHUB_ISSUE_TOKEN`. Keep real
repository names in a private local preset, not a shipped one.

## Reference dataset

`reference` points at a JSON file beside `preset.json`, for example
`"reference": "reference.json"`. When it is present the bot registers `/lookup`
with autocomplete; without it, `/lookup` does not exist. The file is loaded once
at startup and may not escape the preset folder.

```json
{
  "schemaVersion": 1,
  "name": "Example reference",
  "homeUrl": "https://example.com/wiki/",
  "entries": []
}
```

The authoritative shape is
[`schema/reference.schema.json`](../schema/reference.schema.json); add
`"$schema": "../../schema/reference.schema.json"` to the dataset for editor
completion.

| Field | Notes |
| --- | --- |
| `name` | Shown in the embed footer and in miss messages |
| `homeUrl` | Optional absolute link used by list and miss replies |
| `entries` | At least one entry |

Each entry:

| Field | Notes |
| --- | --- |
| `id` | Unique, kebab-case; also the autocomplete value |
| `title` | Display name |
| `category` | Grouping such as `Building`, `Good`, `Rule` |
| `group` | Optional second-level group, shown after the category |
| `summary` | One or two sentences |
| `facts` | Optional `{ label, value }` pairs, shown as inline fields (max 8) |
| `url` | Optional canonical link |
| `image` | Optional thumbnail |
| `aliases` | Optional alternative names people actually type |

Matching order: exact `id`, exact `title`, exact alias, title prefix, id prefix,
alias prefix, title substring, category name, summary substring. A single
confident hit returns a card; several hits at the same strength, or a weak hit,
returns a list of up to eight entries.

Keep the dataset close to the source of truth. A wiki export or a generator
script committed alongside the preset is easier to refresh than hand edits.
Start from [`templates/reference.example.json`](../templates/reference.example.json).

