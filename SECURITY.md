# Security policy

## Scope

This repository contains documentation, JSON presets, validation scripts, and a
reference Discord bot. Reports are welcome for:

- a preset that would create a dangerous permission state;
- an AutoMod recommendation that blocks legitimate safety conversation;
- a validator or privacy-check bypass;
- a prompt that could lead an agent to destructive or privileged action;
- a vulnerability in the reference bot (authentication, permission checks,
  injection, data exposure, or a unsafe default).

## Reporting

Do not open a public issue for a vulnerability. Use the repository host's private
security advisory feature, or contact a maintainer directly through the channel
listed on the repository profile.

Include:

- the file and version or commit;
- what the problem allows;
- the smallest reproduction;
- any suggested fix.

Do not include real tokens, server IDs, member data, or live invite links in the
report. Use redacted examples.

## Expectations

- Acknowledgement within a reasonable time.
- A fix or a documented decision.
- Credit if you want it.

## Safe testing

- Only test against a server you own or have explicit permission to change.
- Do not attempt to bypass Discord's rate limits, permissions, or terms.
- Do not use real member data.
- Do not test destructive commands on a live community.

## Design guarantees

The kit is built to avoid the worst failure modes:

- No Administrator permission.
- No Message Content or Presence intent.
- No destructive setup action.
- No blocking of security vocabulary.
- No committed secrets or IDs, enforced by `scripts/privacy-check.mjs`.
- HTTP announce requests require a bearer token compared in constant time.
- The reference bot stays single-guild by design.
- Write credentials live only in the optional sources bridge. The bot holds no
  GitHub Issues token, webhook secret, or deploy credential.
- GitHub webhooks are verified with HMAC-SHA256 in constant time before any
  payload is read; delivery IDs dedupe retries.
- `/issue` transcripts are redacted (private keys, WIF, 64-character hex) before
  they leave Discord, and only allow-listed repositories can receive them.

A contribution that weakens any of these needs a strong justification and a
maintainer review.
