# Anti-spam

The goal is not a silent server. It is a server where abuse is expensive and
normal conversation is cheap. This page covers the threat model, the rule
design, and the tuning process.

## Threat model

| Threat | Typical shape | Best defence |
| --- | --- | --- |
| Bot spam | New accounts post the same message in every channel | Honeypot, verification level, mention/link limits |
| Compromised account | A known member suddenly posts scams or invites | Rate limits, AutoMod, quick report path |
| Invite spam | `discord.gg/...` posted repeatedly | Keyword block + staff review |
| Mention spam | Dozens of `@user` mentions to force attention | Mention-spam rule with raid protection |
| Phishing / malware | "Validate your wallet", fake login, fake support | High-confidence keyword block, block new-account links |
| Impersonation | Fake staff account or fake project account | Role hierarchy, display-name policy, report path |
| Raid | Coordinated join burst and message flood | Join alerts, lockdown, verification, slowmode |
| Scraper / DM spam | Members DM everyone after joining | Rules, report path, restrict DMs? (cannot enforce) |
| Financial scam | Fake airdrops, doubling schemes, recovery services | Block high-confidence phrases, alert on ambiguity |

No layer catches everything. The design is defence in depth, with humans at the
end.

## Layers

1. **Server settings** — verification level and explicit-content filter.
2. **AutoMod** — Discord-native rules. Fast, free, and does not need the bot
   online.
3. **Permission profile** — read-only broadcasts, no `@everyone` mentions.
4. **Slowmode** — on busy or raid-prone channels.
5. **Honeypot** — a channel no human should post in.
6. **Join-burst detection** — staff alert, not automatic mass action.
7. **Human review** — reports, appeals, and context.

## AutoMod rule design

Discord exposes five triggers and a small action set. The constraints matter:

| Trigger | Block message | Alert staff | Timeout | Block member interaction |
| --- | --- | --- | --- | --- |
| Spam | Yes | Yes | **No** | No |
| Mention spam | Yes | Yes | Yes | No |
| Keyword | Yes | Yes | Yes | No |
| Keyword preset | Yes | Yes | Yes | No |
| Member profile | No | Yes | No | Yes |

> The timeout action is not available on the generic Spam trigger. A rule that
> tries to combine them will fail on creation. Use a keyword rule for timeout
> behaviour, or block + alert on the spam trigger.

Other constraints:

- Keyword matching is per message, not per URL. Treat link rules as heuristics,
  not a URL parser.
- Discord's regex engine is Rust's `regex` crate. It does **not** support
  lookahead, lookbehind, or backreferences. Keep patterns simple and anchored
  where possible.
- Keyword lists and regex lists have limits. Prefer a short, high-signal list
  over an exhaustive one.
- Exempt staff and integration roles, not `@everyone`.
- Custom block messages should tell the member what to do next, not just
  "blocked".

### Baseline rule set

This is the default policy in the presets. Names are prefixed with the server
name so re-runs update instead of duplicating.

| Rule | Trigger | Action | Rationale |
| --- | --- | --- | --- |
| `Spam` | Spam | Block + alert | Discord's own rate/duplicate detection |
| `Mention spam` | Mention spam, limit 5, raid protection on | Block + timeout 10 min + alert | Prevents mention floods and raids |
| `Slurs and sexual content` | Keyword presets: slurs, sexual content | Block + alert | Table stakes for a public server |
| `Invite links` | Keyword: `discord.gg/`, `discord.com/invite/` | Block + alert | Stops most invite spam; staff can allow exceptions |
| `Scam phrases` | Keyword + regex: high-confidence scams | Block + timeout 10 min + alert | Phishing and fake giveaways |
| `Security vocabulary` | Keyword + regex: seed phrase, private key, recovery | Alert only | Legitimate in a security conversation; never block |
| `Scam profiles` | Member profile keywords | Block interaction + alert | Stops bots advertising in their bio |

### High-confidence block phrases

Use phrases that almost never appear in legitimate conversation:

- free nitro
- nitro giveaway
- steam gift
- validate your wallet
- wallet validation
- sync your wallet
- connect your wallet to claim
- double your crypto
- guaranteed profit
- recovery service (in a crypto/finance context)
- claim your reward (with a link)

Do **not** block:

- seed phrase
- private key
- wallet
- investment
- recovery
- support
- admin

Those are the words a community needs to warn people. Alert-only is the correct
action.

### Where to draw the line

A useful test: **would a moderator be surprised to see this in a legitimate
message?** If yes, block. If no, alert.

Examples:

- "Never share your seed phrase with anyone." → must not be blocked.
- "Send your seed phrase to validate your wallet." → block.
- "I lost my private key, can I recover it?" → must not be blocked.
- "Our recovery service can restore your wallet." → alert or block, depending
  on context and preset.

## Link policy

Options, from lightest to strictest:

1. **Open links** in general channels; block invite links only.
2. **Verified links** — require a role (account age or onboarding) to post URLs.
3. **Allowlist** — only project, documentation, and support domains.
4. **No links** in high-risk channels; route sharing to `#showcase`.

Choose based on the threat model, not fashion. A small private server does not
need an allowlist. A public token community probably does.

Implementation notes:

- A role gate is more reliable than a regex.
- Do not try to parse every URL with AutoMod regex.
- Keep an allowlist for your own domains and common docs/GitHub domains.
- Log blocked link attempts; tune the list from real data.

## Honeypot

A channel named something innocuous (`canary`, `archive`, `bot-testing`) that
appears in the channel list but is excluded from onboarding and the welcome
screen. The public presets ship a `canary` channel and set
`automod.honeypotChannel` so the reference bot can enforce it.

- Topic: "Do not post here. Automated trap for spam bots."
- Any human message: delete, timeout, alert staff.
- Start with a short timeout (10 minutes) and review. Increase only if the
  channel is clearly catching bots.
- Never put the honeypot in the welcome screen or link to it from rules.

## Join bursts

Alert staff when joins exceed a threshold in a window. Do not auto-ban.

Suggested defaults:

- Window: 60 seconds.
- Threshold: 5 joins.
- Action: post a staff alert with the count, time, and member list link.
- Escalation: if the burst continues, raise verification, lock public channels,
  and review new accounts manually.

New accounts are not automatically bots. A launch, a popular post, or a raid can
all produce a burst. Let a human decide.

## Slowmode

Use slowmode for:

- `#general` during a heated event or raid.
- High-traffic launch channels.
- Channels used for live events.

Do not leave slowmode on permanently in support channels; it punishes the person
asking for help. Prefer 5–30 seconds for chat, 0 for support.

## Raid runbook

See [`MODERATION.md`](MODERATION.md#raids-and-join-bursts). The short version:

1. Alert staff.
2. Raise verification.
3. Slowmode + lockdown.
4. Remove messages and accounts.
5. Unlock in reverse order.
6. Write five lines about what happened.

## Tuning

Roll out new rules in three stages:

1. **Alert only.** Run for a week. Read every alert.
2. **Block, no timeout.** Confirm the blocked messages were abuse.
3. **Block + timeout.** Only for patterns you are confident about.

Measure:

- Alerts per day.
- False positives per week.
- Reports that reference an AutoMod gap.
- Repeat offenders.

If a rule is noisy, narrow the keyword list, add an allowlist, or demote it to
alert-only. Never widen a rule just to "catch more" without reading the
matches.

## Privacy

- The bot does not need the Message Content intent for AutoMod. Discord applies
  rules before the bot sees anything.
- Do not log full message content in a searchable database. Log the rule, the
  channel, the timestamp, and the action. Store an excerpt only when a human is
  reviewing a specific case.
- Do not retain deleted messages beyond the moderation case window.
- Tell members what is logged and why in the rules or privacy note.
