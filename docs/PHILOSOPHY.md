# Design philosophy

Guildwright exists because the hard part of a Discord server is not creating
channels. It is deciding what each room is for, who can do what, and what
happens when someone abuses it. This page states the opinions behind the
presets. Change them deliberately, not by accident.

## 1. A server is a product surface

Every channel is a promise. `#help` promises an answer. `#announcements`
promises signal, not noise. `#general` promises low-stakes conversation. If a
channel cannot keep its promise, it should not exist.

This has a practical consequence: **fewer channels are usually better.** A
server with five active rooms feels alive. A server with twenty empty rooms
feels abandoned on arrival.

## 2. Permissions are the design

Categories and names are visible. Permissions are what actually shape behaviour:

- Who can open a thread?
- Who can ping everyone?
- Who can see staff discussion?
- Can a new member post a link on day zero?
- Can a compromised account spam every room at once?

The presets use three public access levels plus a staff level:

| Access | Intent |
| --- | --- |
| `read-only` | Broadcast surfaces: announcements, rules, changelogs |
| `open` | Conversation and support: general, help, showcase |
| `staff` | Private operations: moderation log, incidents, planning |
| `member` | Opt-in rooms that require a role (events, beta, private group) |

Everything else is a deliberate exception. See
[`SERVER-MODEL.md`](SERVER-MODEL.md) for the exact permission matrix.

## 3. Default deny for staff, default allow-but-limited for public

Public channels should be easy to join and hard to abuse. The default public
profile denies:

- `@everyone` / `@here` mentions
- private thread creation
- embedding links (in high-risk presets)
- attaching files (in high-risk presets)

and allows:

- reading history
- reacting
- public threads
- normal messages

Staff channels deny `@everyone` completely and grant only the staff role. A
staff channel that everyone can read is not a staff channel.

## 4. Block only what you are confident about

Anti-spam has two failure modes: letting abuse through, and punishing normal
people. The second is harder to recover from. A community about security,
wallets, health, or law must be able to say the words that scammers also use.

The rule is:

- **Block** high-confidence abuse: invite spam, "free nitro", wallet-validation
  scams, repeated mentions, known phishing patterns.
- **Timeout** the same high-confidence abuse when it is clearly automated.
- **Alert only** on ambiguous vocabulary: "seed phrase", "private key",
  "investment opportunity", "account recovery". A human reads the context.
- **Never** automate judgement calls about intent, identity, or politics.

See [`ANTI-SPAM.md`](ANTI-SPAM.md).

## 5. Setup must be idempotent and diffable

A setup command that duplicates roles on the second run is a trap. The reference
algorithm:

1. Read the desired state from the preset.
2. Read the actual state from the guild.
3. Compute a diff.
4. Create or repair only what is missing or drifted.
5. Reuse channels by ID where possible, then by name and compatible type.
6. Report `created`, `reused`, and `warnings` — never silently skip.
7. Re-run safely after fixing permissions.

Destructive actions (delete, rename, move, purge) are separate, explicit, and
confirmed. Setup does not "clean up" things it did not create.

## 6. Moderation is a workflow

A warning command is not moderation. The minimum viable process is:

- a private report path,
- a claim/resolve loop so reports do not rot,
- warning history attached to a member,
- an appeal path,
- an audit channel with actor, target, reason, and timestamp,
- a documented escalation ladder.

The bot's job is to make the process cheap. The staff's job is to make the
judgement.

## 7. Onboarding is one decision, not a tour

New members do not read. They pick a role, glance at one pinned post, and decide
whether to speak.

Therefore:

- one welcome screen with a clear next action,
- one role menu with meaningful choices (not twelve cosmetic roles),
- one rules post short enough to scan,
- one place to ask a question,
- no mandatory quiz unless the community genuinely needs gatekeeping.

## 8. Retention beats acquisition

Discord is a terrible discovery channel and an excellent retention channel. A
server with 30 people who return is healthier than 500 who never speak. The
playbook therefore optimises for:

- a reason to come back (cadence, releases, events),
- a fast first answer in support,
- visible human activity in the rooms newcomers land in,
- tracked invites so you know which source actually works.

## 9. Copy is infrastructure

Channel topics, pinned starter posts, rules, and AutoMod custom messages are
part of the product. They should be:

- short enough to scan,
- specific about what belongs where,
- consistent in voice,
- safe to update without a code deploy.

Presets keep copy next to configuration for this reason.

## 10. Automate the rhythm, not the personality

Bots should:

- route announcements,
- post digests and reminders,
- tag and nudge support threads,
- enforce high-confidence safety rules,
- log actions.

Bots should not:

- fake conversation,
- generate engagement bait,
- greet every message,
- make moderation decisions without a human,
- read message content it does not need.

## Trade-offs we accept

- **Presets are opinionated.** They will not fit every community. Editing one is
  cheaper than designing from zero.
- **We favour safety over reach.** Verification and link limits slow growth
  slightly and prevent the worst first week.
- **We favour fewer features.** A small bot with a clear process is easier to
  trust than a suite with eleven dashboards.
- **We favour alert-only rules.** Staff will see some noise. That is the price
  of not blocking legitimate security conversation.
