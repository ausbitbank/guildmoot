# Community playbook

Setup creates a server. The playbook creates a habit. This page covers launch,
the weekly loop, invites, and what to measure. It is deliberately project-
agnostic; substitute your own cadence and content.

## Before launch

Answer these before inviting anyone:

1. **What is the one reason to join?** "Hang out" is not a reason. "Vote on the
   next release", "get help with your build", "watch the Friday demo" are.
2. **Where do new members land?** `#welcome`, not `#general` and never a
   read-only activity feed.
3. **What is the first action?** Pick a role, read one pinned post, ask one
   question. One action, not five.
4. **Who answers support?** A named person and a response target (for example
   within 24 hours).
5. **What is the cadence?** A weekly release, digest, stream, or thread. If
   there is no rhythm, the server will look abandoned.

### Seed the room

An empty channel is a cold start for every visitor. Before launch, seed:

- one welcome post,
- one rules post,
- one introduction prompt,
- one help/suggestion guidance post,
- one or two real conversations (not fake ones),
- one piece of current work in `#showcase` or the project channel.

Do not seed fake enthusiasm. One honest "here is what we are building this week"
beats ten bot messages.

## Launch week

| Day | Action |
| --- | --- |
| −3 | Finalise channels and permissions; test with a non-staff account |
| −2 | Create tracked invites, one per source |
| −1 | Seed pinned content; pin the role menu; set the welcome screen |
| 0 | Publish the launch post with one clear call to action and one invite |
| +1 | Reply to every introduction and question |
| +2 | Post a concrete update or excerpt in `#showcase` |
| +3 | Ask one question in `#general` that people can answer in a sentence |
| +7 | Review joins by source and the first unanswered question |

## The weekly loop

| Day | Action |
| --- | --- |
| Monday | Post the digest or weekly update; ask one open question |
| Release day | Publish, cross-post one line with a link, open a discussion thread |
| +1 | Reply to every comment and introduction |
| Midweek | Share a work-in-progress or a community highlight |
| Friday | Prompt `#showcase`: "What did you ship or learn this week?" |
| Anytime | Answer every support post within the response target |

The loop is small on purpose. Consistency beats volume.

## Invites

Use **one permanent invite per source** so joins are attributable:

| Source | Lands in | Where to use it |
| --- | --- | --- |
| Website / canonical | `#welcome` | Footer, docs, README, release notes |
| Newsletter / blog | `#welcome` | Every post footer |
| Social | `#welcome` | Profile and launch posts |
| Partner / cross-promo | `#general` | One-off posts in relevant communities |

Rules:

- Permanent (`max_age = 0`), never expiring mid-campaign.
- UTM-style naming in the invite note so you can tell them apart.
- Review uses in **Server Settings → Invites** weekly.
- Retire invites that land in the wrong channel. A first screen of bot commits
  is worse than no invite.

## Cross-posting etiquette

- Post a link and one line of context, not a wall of text.
- Use the host community's `#showcase`, `#share`, or `#dev` channel — never
  general chat.
- Never post the same link to the same server more than once per release.
- Never DM strangers an invite.
- If a community has no self-promotion channel, do not invent one.

## Metrics

Track a small set weekly:

| Metric | Where | Healthy direction |
| --- | --- | --- |
| Invite uses per source | Server Settings → Invites | At least one source converting |
| New members | Members list | Steady, not spike-then-zero |
| Introductions | `#introductions` | A few per week |
| Support posts answered | `#help` | Within the response target |
| Support threads solved | `#help` tags | Most resolved |
| Weekly active posters | Manual sample | More than staff |
| Suggestions with a status | `#feature-suggestions` | Moving, not stuck |
| Reports / false positives | Mod log | Low and reviewed |

Do not optimise for member count alone. A server with 30 returning members and a
working support loop is healthier than 500 who never speak.

## 30 / 60 / 90

### First 30 days

- Keep the channel count fixed. Do not add rooms for every request.
- Answer every question. Ask every new member one follow-up.
- Run one small event (demo, AMA, build-along, game night).
- Review AutoMod alerts weekly and narrow noisy rules.

### Days 31–60

- Keep the weekly cadence without exception.
- Promote two regulars to helper or moderator.
- Add one opt-in role or channel only if members repeatedly ask.
- Publish a short "what we learned" post.

### Days 61–90

- Review invite sources; double down on the one that works.
- Retire channels with no posts in 30 days.
- Document the moderation decisions that came up more than once.
- Decide whether the server needs a second moderator timezone.

## Common failure modes

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| New members join and never speak | Landing channel is a feed, or no prompt | Land in `#welcome`; add one easy question |
| Support questions go unanswered | No owner, no response target | Name a responder; add a nudge |
| Only staff talk | No reason for members to contribute | Ask specific questions; highlight member work |
| Channels feel dead | Too many rooms | Merge or archive; reduce to five |
| Moderation feels arbitrary | No ladder, no log | Adopt the escalation table and log actions |
| Spam waves | No verification or honeypot | Raise verification, add honeypot and slowmode |
| Announcements get no reaction | They reach nobody | Fix the referral, not the embed |

## Content rules

- Lead with the outcome, not the feature name.
- One link, one action, one sentence of context.
- Write for a person who has 20 seconds.
- Do not use `@everyone` for routine activity.
- Do not manufacture urgency or fake scarcity.
- Credit people and sources.

## What to automate

- Weekly digest and reminders.
- Support thread tagging and nudging.
- Role menus and onboarding.
- High-confidence spam blocking.
- Join-burst and deploy/incident alerts.

What not to automate: greetings, replies, sentiment, and "engagement".
