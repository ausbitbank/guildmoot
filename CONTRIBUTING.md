# Contributing

Guildwright is a design kit, not a framework. Contributions should make a server
easier to run, safer by default, or clearer to explain.

## What we want

- A new archetype that is genuinely different from the existing five.
- A correction to a Discord API constraint or permission.
- A moderation or anti-spam playbook that survived contact with real abuse.
- A validator check that catches a costly mistake.
- Copy edits that make a rule shorter or clearer.
- A reference bot improvement that follows `docs/BOT-SPEC.md`.

## What we do not want

- A preset that is a cosmetic fork of an existing one.
- Features that require Message Content, Presence, or Administrator.
- Engagement mechanics: levels, points, streaks, daily check-ins.
- Vendor-specific setup that only works with one bot.
- Real server IDs, invite links, member data, or project-specific copy.
- A rule that blocks ambiguous security vocabulary.

## Adding or editing a preset

1. Keep the folder name and `preset.json` `id` identical.
2. Every copy file must be referenced from `preset.json`'s `copy` object.
3. Every channel `starter` must reference a copy key.
4. Member-only channels must name a `member` role.
5. AutoMod rules must respect Discord's constraints:
   - no timeout action on the Spam trigger;
   - no block action on the Member Profile trigger;
   - no lookahead, lookbehind, or backreferences in regex;
   - alert actions need a staff mod-log.
6. `security-vocabulary` rules stay alert-only.
7. Run the full check:

```bash
npm test
node scripts/validate-presets.mjs
node scripts/privacy-check.mjs
```

If you changed the reference bot, also run:

```bash
cd reference
bun install --frozen-lockfile
bun run check
```

8. Add the preset to the table in `README.md` and `presets/README.md`.

## Editing docs or prompts

- Prefer a concrete rule over a principle with no action.
- Keep the prompt guardrails: no Administrator, no Message Content, no
  destructive action without approval.
- Date time-sensitive claims, or remove them.
- Link to the canonical page instead of duplicating a table in three places.

## Privacy

Before committing, run:

```bash
node scripts/privacy-check.mjs
# Optional project-specific terms:
node scripts/privacy-check.mjs --deny=term-one,term-two
```

The check rejects:

- Discord snowflakes (17–20 digit IDs)
- invite links and webhooks
- bot tokens and private keys
- populated secret assignments
- committed `.env`, `.pem`, and `.key` files

Do not add a denylist of private names to the repository. Pass it on the command
line or through `PRIVACY_DENYLIST` so the list itself does not leak.

## Commits

Small, focused commits with an imperative subject:

```text
feat(presets): add a research-community preset
fix(validator): reject timeout actions on spam
docs(moderation): clarify appeal ownership
```

## Pull request checklist

- [ ] `npm test` passes.
- [ ] `node scripts/validate-presets.mjs` passes.
- [ ] `node scripts/privacy-check.mjs` passes.
- [ ] `cd reference && bun run check` passes when the bot changed.
- [ ] New preset is in both preset tables.
- [ ] Copy has no invented facts or real links.
- [ ] No secrets, IDs, or project-specific material.
- [ ] The change follows the principles in `docs/PHILOSOPHY.md`.

## Code style

- Plain Node ESM, no dependencies unless there is no reasonable alternative.
- Two spaces, single quotes, no semicolons.
- Prefer small pure functions in `scripts/lib/` so they are testable.
- Errors should name the file and field.
