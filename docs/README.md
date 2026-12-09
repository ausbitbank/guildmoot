# Documentation

Start here if you have never made a Discord bot:
[Getting started](GETTING-STARTED.md) walks from a fresh account to a running,
moderated server.

Then choose a preset and run it.

## Understand the model

1. [Philosophy](PHILOSOPHY.md) — the ten opinions behind every preset.
2. [Server model](SERVER-MODEL.md) — categories, access levels, permission
   matrix, role classes, setup algorithm.
3. [Presets](../presets/) — five archetypes and how to customise them.
4. [Preset reference](PRESET-REFERENCE.md) — every field in `preset.json`.
5. [Architecture decisions](DECISIONS.md) — why the kit works this way.
6. [Field notes](FIELD-NOTES.md) — hard-won constraints from a live server.

## Run the community

1. [Moderation](MODERATION.md) — escalation, reports, appeals, raids, logging.
2. [Anti-spam](ANTI-SPAM.md) — AutoMod design, keyword safety, honeypots,
   false positives.
3. [Playbook](PLAYBOOK.md) — launch, weekly rhythm, invites, metrics.
4. [Language rooms](LANGUAGES.md) — localized channels without duplicates.
5. [Operations](OPERATIONS.md) — day-2 checks, drift, backups, incidents.
6. [Changing a live server](ADMIN-CHANGES.md) — safe manual edits, what setup
   reverts, and what breaks.

## Build, run, or automate

1. [Reference bot](../reference/) — a working Bun + discord.js implementation.
2. [Dynamic content sources](../sources/) — RSS/Atom, X/Twitter, GitHub, webhooks, dedupe
   and queue into the bot.
3. [Bot specification](BOT-SPEC.md) — intents, permissions, data model, setup
   algorithm, commands, acceptance tests.
4. [Agent prompts](AGENT-PROMPTS.md) — how to run the prompts safely.
5. [Prompts](../prompts/) — install, audit, copy, AutoMod review, incident,
   launch.
6. [Templates](../templates/) — server brief, moderation policy, incident note,
   launch brief.

## Typical sequences

**New server with the reference bot**

```text
choose preset → edit copy → bun run setup → bun run doctor → bun run start
```

**New server with an agent**

```text
choose preset → generate copy → install → audit → launch
```

**Existing server**

```text
audit → decide: install a preset or repair in place → review AutoMod → document
```

**Under attack**

```text
moderate-incident → contain → preserve evidence → recover → five-line review
```
