# Prompt: bootstrap a Discord server

Set up a Discord server for **[PROJECT]** using this repository.

Start at the repository root and follow [`AGENTS.md`](../AGENTS.md). It explains
how to choose a preset, keep private copy out of the shipped presets, install
with the reference bot, verify the result, and what not to do.

Ask the human for the project facts before changing anything. Never ask for a
token in chat: the human should put it in `reference/.env`. Never commit `.env`,
real IDs, or private project copy. Ask before any destructive action.

When you are done, report what was created, what was verified, what remains
manual, and the first weekly action.
