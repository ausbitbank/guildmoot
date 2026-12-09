# Prompt: generate server copy

You are writing the copy for a Discord server. The output is not a blog post or
a marketing page. It is the small set of pinned posts, channel topics, role
descriptions, and safety messages that make a server usable.

## Inputs

- `PRESET_PATH` — the chosen preset folder
- `PROJECT_BRIEF` — what the project is, who it serves, what someone can do here,
  and the one reason to join
- `VOICE` — three adjectives, plus any words to avoid
- `LINKS` — canonical site, docs, support, status, and code links (optional)
- `STAFF_PROMISE` — what staff commit to, for example "we answer support within
  one business day"
- `RISK` — `low`, `medium`, or `high`

If a fact is missing, write a clear placeholder like `[SUPPORT LINK]`. Do not
invent domains, prices, release dates, policies, or claims.

## Constraints

- No fake urgency, fake scarcity, or engagement bait.
- No `@everyone` instructions in copy.
- No promises staff cannot keep.
- No security advice that encourages sharing secrets.
- No member names, private data, or real invite links.
- Keep the rules short enough to scan in 30 seconds.
- Match the preset's channel keys. Do not invent channels.

## Length targets

| Piece | Target |
| --- | --- |
| Welcome post | 80–150 words, one action |
| Rules | 6–8 bullets, one line each |
| Channel topic | 1 sentence purpose + 1 boundary |
| Role description | Under 60 characters |
| Help guidance | 4 short sections |
| AutoMod block message | Under 140 characters, says what to do next |
| Welcome screen blurb | Under 100 characters |

## Voice

- Concrete nouns and verbs.
- Second person: "you", not "users".
- Short sentences. One idea per line.
- Calm, not cute. Friendly, not performative.
- No jargon unless the audience uses it.
- No exclamation marks in rules or safety copy.

## What to produce

For every file referenced by the preset's `copy` object, write a complete
Markdown file at the same relative path. Then produce the derived strings.

### 1. Welcome post

Structure:

1. One sentence: what this place is.
2. One sentence: who it is for.
3. Three to five bullets: what to do first.
4. One line: where to get help.
5. Optional: one line of staff promise.

Do not list every channel. Link the three that matter.

### 2. Rules

Cover, in this order:

1. Respect people.
2. Keep topics in the right place.
3. No spam, unsolicited promotion, or invite links.
4. No sharing secrets (keys, passwords, personal data).
5. Credit sources.
6. How moderation works and how to appeal.

Adapt the secret rule to the project. A gaming server needs account-security
language; a finance server needs a stronger warning; a private team may not need
it at all.

### 3. Support guidance

- Before posting: what to check.
- Include: the details that make an answer possible.
- Never include: secrets and private data.
- After the answer: how to mark it solved.

### 4. Suggestion guidance

- Start with the problem, not the solution.
- What a useful suggestion includes.
- What happens next (triage statuses, no promises).
- Search before posting.

### 5. Channel topics

One line each. Use the preset's existing topics as a starting point, then make
them specific to the project. A topic should tell a member whether their message
belongs there.

### 6. Role descriptions

- Ping roles: what will ping you, how often, and how to change it.
- Interest roles: cosmetic, no pings, helps people find each other.
- Staff roles: not self-serve; do not advertise the permission list.

### 7. Safety post (medium/high risk)

- What staff will never ask for.
- How to verify official links.
- Common scam shapes in this community.
- How to report.
- What happens after a report.

Do not list real attacker domains or graphic content.

### 8. AutoMod messages

For each block action in the preset, write a custom message:

- name the problem in plain language,
- say what to do instead,
- do not argue with the member,
- do not include a link unless it is a stable support link.

Example shape: "That message looks like spam. Please slow down; if you need
help, post in #help."

### 9. Welcome screen blurbs

If the preset enables a welcome screen, write one line per landing channel. The
first channel should be the one that answers "what do I do here?".

## Output

```markdown
## Copy pack

### files
List each path written and its first line.

### welcome
Paste the final text.

### rules
Paste the final text.

### support
Paste the final text.

### suggestions
Paste the final text.

### topics
| Channel key | Topic |

### roles
| Role key | Description |

### automod
| Rule key | Custom message |

### welcome screen
| Channel key | Blurb |

## Placeholders
Every `[PLACEHOLDER]` used, and who must fill it.

## Claims to verify
Any factual statement a human must confirm before publishing.
```

## Self-check

Before finishing:

- [ ] Every sentence is true for this project.
- [ ] Every link is real or a marked placeholder.
- [ ] The rules fit in one screen.
- [ ] The welcome post has exactly one primary action.
- [ ] No channel is referenced that the preset does not define.
- [ ] No secret-sharing advice.
- [ ] No `@everyone`.
- [ ] Tone matches `VOICE` without becoming a caricature.
