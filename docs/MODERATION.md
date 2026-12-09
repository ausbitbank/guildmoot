# Moderation

Moderation is a repeatable process, not a collection of commands. This page
defines the baseline policy that ships with Guildwright presets. Adapt the
wording and thresholds; keep the process.

## Principles

1. **Least action that solves the problem.** A reply, then a warning, then a
   timeout, then a ban. Do not skip steps because you are annoyed.
2. **Public rules, private enforcement.** Everyone can read the rules. Specific
   actions are handled in staff channels or DMs, not performed as theatre.
3. **Consistency beats severity.** Two moderators applying the same rule the
   same way is more credible than harsh one-off punishments.
4. **Write down the reason.** Every action has an actor, target, reason, and
   timestamp. "Because" is not a reason.
5. **No moderation by ambush.** Do not change rules silently to punish a member
   for something that was allowed yesterday.
6. **Protect the reporter.** Report contents and reporter identity stay in
   staff channels. Do not quote a reporter into public chat.

## Escalation ladder

| Step | Action | Typical trigger | Who |
| --- | --- | --- | --- |
| 0 | Assume good faith | Ambiguous tone, first-time mistake | Anyone |
| 1 | Public or DM reminder | Off-topic, mild rudeness | Moderator |
| 2 | Warning (logged) | Repeated minor issue after a reminder | Moderator |
| 3 | Timeout (10 min – 24 h) | Spam, heated argument, repeated warnings | Moderator |
| 4 | Kick | Sustained disruption, ban evasion risk | Senior moderator |
| 5 | Ban | Harassment, doxxing, scams, illegal content, raids | Senior moderator |

Notes:

- A warning is a record, not a punishment. It should explain the rule and how to
  avoid the next one.
- Timeouts are reversible and visible. Prefer them to bans for first offences.
- Kick and ban are for safety, not for winning an argument.
- Severe cases (doxxing, credible threats, CSAM, fraud) skip the ladder. Follow
  the incident runbook and preserve evidence.

## Command surface

Every moderation command must be permission-gated and logged. A reference set:

| Command | Permission | Purpose |
| --- | --- | --- |
| `/warn` | Moderate Members | Log a warning and DM the member |
| `/warnings` | Moderate Members | Show warning history |
| `/timeout` | Moderate Members | Apply a temporary timeout |
| `/purge` | Manage Messages | Delete recent messages, optionally by member |
| `/slowmode` | Moderate Members | Reduce message rate in a channel |
| `/lockdown` | Moderate Members | Pause posting in a scope during a raid |
| `/unlock` | Moderate Members | Restore posting |
| `/report` | Everyone | Private report to staff |
| `/appeal` | Everyone | Request review of an action |
| `/solved` | Thread owner / staff | Close a support thread |
| `/suggestion` | Manage Threads | Move a suggestion through statuses |

Lockdown, unlock, and slowmode are authorised with **Moderate Members** and
applied with the bot's **Manage Channels** permission, so moderators can act
during a raid without holding channel administration.

Commands a bot should **not** expose by default:

- `/ban` with no confirmation step.
- `/delete-all` or bulk channel deletion.
- `/role` assignment for staff roles.
- Anything that DMs every member.

## Reports

A report needs a durable object, not just a message in a channel.

```text
Report
  id
  guild_id
  reporter_id
  target_id
  reason
  message_link
  status: open | claimed | resolved
  claimed_by
  created_at
  resolved_at
```

Workflow:

1. Member runs `/report` (or opens a private ticket, if the community uses one).
2. Bot creates a report and posts it to the staff channel with Claim and Resolve
   buttons.
3. A moderator claims it so two people do not duplicate work.
4. The moderator investigates, acts, and resolves with a short note.
5. The reporter receives an acknowledgement. Never promise an outcome you cannot
   share.

Do not allow reports to be edited into a different target after submission. If
the target was wrong, open a new report and link it.

## Appeals

Every enforcement action should have a review path.

- `/appeal` opens a private request referencing the action.
- A moderator who did not apply the action reviews it when possible.
- The review considers context, history, and whether the rule was clear.
- Outcomes: uphold, reduce, or reverse. Record the decision.

Appeals are not a debate club. One review, one answer, then close. Repeated
bad-faith appeals can be rate-limited.

## Warnings and history

- Warnings are per guild and per member.
- `/warnings` shows date, reason, and moderator.
- Warnings expire from **consideration** after a documented period (for example
  90 days), but the audit record remains.
- Never expose another member's warning history publicly.

## Raids and join bursts

A raid is a sudden inflow of accounts trying to disrupt the server. Detect it,
slow it down, then decide.

### Detection

- More than N joins in a short window (for example 5 in 60 seconds).
- A burst of identical messages or links.
- New accounts posting invite links or scam phrases.
- A honeypot channel receiving traffic from multiple new accounts.

### Immediate response

1. Raise verification level to the highest level members can tolerate.
2. Enable slowmode in the busiest public channels.
3. Lock down community and support scopes (`/lockdown`).
4. Restrict link and attachment permissions for new accounts if the server uses
   a verified role.
5. Alert staff with the join count and a link to the member list.

### Investigation

- Identify the common source, naming pattern, or message template.
- Remove the offending messages and accounts.
- Do not mass-ban by username alone; verify each case or use Discord's raid
  tooling.
- Preserve a sample of messages and links for reporting.

### Recovery

1. Unlock channels in the reverse order they were locked.
2. Lower verification only after joins return to normal.
3. Post a short factual note if the community noticed.
4. Write a five-line incident summary in the staff channel.

## Honeypot channel

A channel that no human should ever post in. It catches bots that post to every
channel.

- Visible to `@everyone` (so bots can see it) but with a topic that says
  "do not post here".
- Any human message triggers delete + timeout + staff alert.
- Keep it out of the welcome screen and onboarding.
- Review false positives: a confused new member is not a bot. Consider a
  warning before a long timeout for accounts older than a day.

## Logging and evidence

Log to a staff-only channel:

- actor, target, action, reason, timestamp;
- message link or content excerpt where appropriate;
- report and appeal IDs.

Retention:

- Moderation actions: keep for the life of the server or the period required by
  your policy.
- Message content: keep the minimum needed to resolve the case. Do not build a
  searchable archive of everything members say.
- Reports: retain until resolved plus a short review window, then delete or
  anonymise.

The bot should not request the Message Content intent. It can act on messages it
receives through mentions, commands, AutoMod events, and channels it manages
without reading everything.

## Staff conduct

- Staff follow the same rules. Visible staff channels do not exempt them.
- Do not moderate while angry. Hand off.
- Do not share screenshots of staff channels.
- Do not use moderation powers to win personal arguments.
- Recuse yourself from cases involving friends, employers, or personal disputes.
- Two-person review for bans when practical.

## What not to automate

- Intent, sarcasm, and "is this person arguing in good faith".
- Political or religious viewpoint enforcement.
- Identity verification.
- Bans based on a single keyword or a report with no context.
- Automated DMs to everyone who joins a public channel.

Automation is for volume, repetition, and speed. Judgement stays human.

## Metrics that matter

- Time to first staff response on a report.
- Percentage of reports claimed within a day.
- Percentage of support threads marked solved.
- Repeat offenders vs. one-off warnings.
- False-positive rate of AutoMod rules (staff alerts that turn out benign).

Review these monthly. A rule that generates more false positives than real
catches should be narrowed or made alert-only.
