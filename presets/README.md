# Presets

A preset is a self-contained description of a server: categories, channels,
access rules, roles, AutoMod policy, onboarding, commands, cadence, and starter
copy.

```
presets/<id>/
├── preset.json     # the machine-readable model
└── copy/           # Markdown starter content referenced by preset.json
```

## Choosing one

| If the community is… | Start with | Why |
| --- | --- | --- |
| A public app, library, or developer tool | `oss-project` | Releases, support forum, contributor chat |
| Built around a writer, streamer, or artist | `creator-community` | New-content pings, showcase, low-friction chat |
| A game server, clan, or modding group | `gaming-community` | LFG, voice, raid resistance |
| A token, protocol, or on-chain project | `token-community` | Scam defence and security education |
| A private product team | `small-team` | Lightweight, internal, incident surface |

When two fit, choose the one with the **lower** risk posture and add controls.
A quiet server with heavy verification feels hostile; a public finance server
with light verification gets farmed.

## Private project copy

Do not edit a shipped preset for a private community. Copy the folder to
`presets/local-<slug>/` (gitignored) or outside the repository, set `id` to
match the folder, and point `PRESET_PATH` at it. Keep the shipped presets
generic.

## Customising

Change in this order:

1. **Project facts** — `name`, `description`, `useWhen`, `avoidWhen`.
2. **Copy** — welcome, rules, support guidance. This is the highest-leverage
   edit.
3. **Channel names and topics** — keep the keys; rename the display names.
4. **Roles** — remove roles you will not use. An unused ping role is noise.
5. **AutoMod** — start with the preset policy, then tune from real alerts after
   a week.
6. **Cadence** — reduce it until you can keep it for eight weeks.

Do not change in the first pass:

- the access levels (`read-only`, `open`, `staff`, `member`);
- the staff/mod-log split;
- the security-vocabulary rule from alert-only to block;
- the requirement that the bot role sits above managed roles.

## Adding a preset

1. Create `presets/<id>/preset.json` with `id` matching the folder name.
2. Add at least `copy/welcome.md` and `copy/rules.md`.
3. Reference every copy file from the top-level `copy` object.
4. Put starter posts on channels with the `starters` array.
5. Run:

```bash
node scripts/validate-presets.mjs
node scripts/privacy-check.mjs
node --test
```

The validator checks cross-references, Discord AutoMod constraints, and the
safety rules. The privacy check rejects real snowflakes, invite links, webhooks,
tokens, and secret files.

## Copy rules

- Use `[PLACEHOLDER]` for facts you do not have. Never invent a domain, price,
  date, or policy.
- Keep the welcome post to one primary action.
- Keep rules to one screen.
- Never encourage sharing secrets.
- No real invite links, member names, or server IDs.
- Write for someone with 20 seconds.

## Placeholders used across presets

| Placeholder | Meaning |
| --- | --- |
| `[PROJECT]` | Project or product name |
| `[SERVER]` | Server name |
| `[CREATOR]` | Creator or host name |
| `[GAME / GROUP]` | Game, clan, or group |
| `[DOCS LINK]` | Canonical documentation URL |
| `[SITE LINK]` | Canonical website URL |
| `[STATUS LINK]` | Status page URL |
| `[CODE LINK]` | Source repository URL |
| `[SUPPORT LINK]` | Support or help URL |
| `[RESPONSE TARGET]` | Support response commitment |
| `[TIMEZONE]` | Community timezone |
| `[PLACEHOLDER]` | Unknown fact to replace before publishing |

Replace every placeholder before publishing. The copy generator prompt can do a
first pass from a project brief.
