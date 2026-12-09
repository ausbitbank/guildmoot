# Documentation

Start with the idea, then pick a preset, then run it.

## Understand the model

1. [Philosophy](PHILOSOPHY.md) — the ten opinions behind every preset.
2. [Server model](SERVER-MODEL.md) — categories, access levels, permission
   matrix, role classes, setup algorithm.
3. [Presets](../presets/) — five archetypes and how to customise them.
4. [Preset reference](PRESET-REFERENCE.md) — every field in `preset.json`.

## Run the community

1. [Moderation](MODERATION.md) — escalation, reports, appeals, raids, logging.
2. [Anti-spam](ANTI-SPAM.md) — AutoMod design, keyword safety, honeypots,
   false positives.
3. [Playbook](PLAYBOOK.md) — launch, weekly rhythm, invites, metrics.
4. [Operations](OPERATIONS.md) — day-2 checks, drift, backups, incidents.

## Build or automate

1. [Bot specification](BOT-SPEC.md) — intents, permissions, data model, setup
   algorithm, commands, acceptance tests.
2. [Agent prompts](AGENT-PROMPTS.md) — how to run the prompts safely.
3. [Prompts](../prompts/) — install, audit, copy, AutoMod review, incident,
   launch.
4. [Templates](../templates/) — server brief, moderation policy, incident note,
   launch brief.

## Typical sequences

**New server**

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
