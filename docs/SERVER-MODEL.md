# Server model

The presets share one structural model. This page is the reference for what the
categories, access levels, roles, and setup algorithm mean.

## Categories

Five categories cover most communities:

| Category | Purpose | Default access |
| --- | --- | --- |
| Updates | Broadcast: announcements, releases, changelog, content drops | read-only |
| Community | Belonging: welcome, rules, introductions, general, showcase | mixed |
| Support | Questions, bug reports, feature requests | open |
| Development | Build activity, contributor chat, bot commands (OSS presets) | mixed |
| Staff | Moderation, incidents, planning, audit | staff |

Delete or rename categories that do not apply. Do not keep an empty "Text
Channels" default; it signals that nobody finished setting up.

## Access levels

Each channel declares exactly one access level.

### `read-only`

For broadcast surfaces.

Allowed for `@everyone`:

- View Channel
- Read Message History
- Add Reactions

Denied for `@everyone`:

- Send Messages
- Send Messages in Threads
- Create Public Threads
- Create Private Threads
- Mention Everyone

The bot may post. Staff may post. Members cannot.

> Announcement channels are read-only in practice, but Discord still lets
> followers crosspost. Keep `Send Messages` denied for `@everyone`; the bot's
> own overwrite grants it.

### `open`

For conversation and support.

Allowed for `@everyone`:

- View Channel
- Read Message History
- Add Reactions
- Send Messages
- Send Messages in Threads
- Create Public Threads
- Embed Links
- Attach Files

Denied for `@everyone`:

- Mention Everyone
- Create Private Threads

High-risk presets (`gaming-community`, `token-community`) may additionally deny
`Embed Links`, `Attach Files`, or require a role for links. Document the
exception in the preset.

### `staff`

For staff-only operations.

Denied for `@everyone`:

- View Channel (and therefore everything downstream)

Allowed for the staff role:

- View Channel
- Read Message History
- Send Messages
- Send Messages in Threads
- Create Public Threads
- Embed Links
- Attach Files
- Add Reactions

### `member`

For opt-in rooms that require a role (events, beta, private group, VIP).

Denied for `@everyone`:

- View Channel

Allowed for the named role:

- The `open` profile

The preset must name the required role. This is not a substitute for channel
permissions; it is an explicit gate.

## Permission matrix

`✅` allow, `—` neutral, `⛔` deny. `Bot` means the bot's own member overwrite.

| Permission | read-only | open | staff | member |
| --- | --- | --- | --- | --- |
| View Channel | ✅ | ✅ | ⛔ `@everyone` / ✅ staff | ⛔ `@everyone` / ✅ role |
| Read Message History | ✅ | ✅ | ✅ staff | ✅ role |
| Send Messages | ⛔ | ✅ | ✅ staff | ✅ role |
| Send Messages in Threads | ⛔ | ✅ | ✅ staff | ✅ role |
| Create Public Threads | ⛔ | ✅ | ✅ staff | ✅ role |
| Create Private Threads | ⛔ | ⛔ | — | ⛔ |
| Add Reactions | ✅ | ✅ | ✅ staff | ✅ role |
| Embed Links | — | ✅ | ✅ staff | ✅ role |
| Attach Files | — | ✅ | ✅ staff | ✅ role |
| Mention Everyone | ⛔ | ⛔ | ⛔ | ⛔ |
| Manage Messages | — | — | — | — |
| Manage Threads | — | — | — | — |

The bot overwrite on every managed channel grants:

- View Channel
- Send Messages
- Send Messages in Threads
- Embed Links
- Attach Files
- Read Message History
- Manage Messages
- Create Public Threads
- Manage Threads

Pin Messages is granted at the role level when the bot needs to pin starter
content. Do not grant Administrator.

## Channel types

| Type | Use | Constraint |
| --- | --- | --- |
| `text` | Everything by default | Works on any server |
| `announcement` | Crosspostable updates | Requires Community; falls back to text |
| `forum` | Help and suggestions | Requires Community; falls back to text |
| `voice` | Events, LFG, co-working | Separate from text permissions |

### Community dependency

Forums and announcement channels require the server to be a **Community
server**. Only the **server owner** can enable Community; a bot cannot, even
with Manage Server. The setup process must:

1. Detect `COMMUNITY` in guild features.
2. Create forums and announcement channels only when available.
3. Otherwise create text channels with the same name and a warning.
4. Never silently pretend a text channel is a forum.

If Community is enabled later, either convert the channel type in the UI or
delete and re-run setup. Document which choice the operator made.

### Forum tags

Forums work best with a small, stable tag set:

- Support: `question`, `solved`, `bug`, `how-to`
- Suggestions: `idea`, `planned`, `shipped`, `declined`
- Content: `draft`, `published`, `needs-feedback`

The bot should apply the initial tag on thread creation and move status tags
without duplicating them.

## Role classes

| Class | Examples | Properties |
| --- | --- | --- |
| `staff` | Moderator, Admin | Staff channel access, AutoMod exemption, moderation commands |
| `ping` | Updates, Releases, Events | Self-serve, mentionable, used for announcements |
| `interest` | Developer, Creator, Player | Self-serve, cosmetic, never pings |
| `member` | Verified, Event access, Beta | Gate for `member` channels |
| `bot` | Integration roles | Managed by Discord or the bot itself |

### Hierarchy

Discord resolves permissions by role position. The required order, from top:

1. Server owner
2. Human admin role
3. **Bot role** (must sit above every role it assigns or moderates)
4. Moderator / staff role
5. Ping and interest roles
6. `@everyone`

If the bot role sits below a self-serve role, the menu will appear to work but
the role change will fail. Setup should verify the bot's highest role position
and emit a warning rather than failing silently.

## Onboarding

The minimum viable onboarding:

1. A `#welcome` post with one action: pick roles.
2. A role menu in `#bot` or `#welcome` with **ping** roles only.
3. Interest roles in a second menu, clearly labelled as cosmetic.
4. A short rules post, pinned, with a link to the full policy.
5. A first-question path: `#help` forum or a support channel.

Rules screening and verification levels are optional. Use them when the
community is public and high-risk. Do not require a quiz for a small private
server.

## Setup algorithm

The setup command is a state reconciler, not a one-shot script.

```text
read preset
read guild state
for each role:        ensure by env ID → name → create
arrange staff role above ping roles
for each category:    ensure by env ID → name/alias → create
for each channel:     ensure by env ID → name + compatible type → create/move
                      reapply managed overwrites
for each starter:     fetch stored message ID → edit/pin → or create
configure AutoMod:    upsert by rule name
configure guild:      verification level, explicit-content filter
post role menus:      replace previous messages by stored ID
report created / reused / warnings
```

Rules:

- Match by ID first. Environment variables can pin existing channels and roles.
- A compatible type means text may stand in for announcement/forum when
  Community is unavailable. Record the warning.
- Reuse by name is case-insensitive.
- Never delete a channel or role during setup.
- Reapplying overwrites replaces custom edits on **managed** channels. Say so
  in the docs.
- Store every created ID so later runs do not depend on names.

## Naming conventions

- Categories: emoji + short noun (`📣 Updates`, `🛟 Support`).
- Channels: lowercase, hyphenated, purpose-first (`feature-requests`, not
  `chat-2`).
- Roles: title case, no emoji in permission-bearing roles; emoji is fine for
  cosmetic interest roles.
- Channel topics: one sentence on purpose plus one on boundaries.
- AutoMod rule names: `<Server> · <Rule>` so reruns update instead of
  duplicating. Match by stored rule ID, then exact name, then the rule-name
  suffix.

## Drift

Drift is any difference between the preset and the live server: renamed
channels, changed permissions, deleted roles, extra AutoMod rules. Treat drift as
information, not failure:

- Detect and report it.
- Repair only managed entities.
- Never overwrite a deliberate human change without confirmation.
- Keep a `staff` audit channel where changes are announced.
