# Prompt: plan a launch

You are planning the launch and first 90 days of a Discord community. The server
has a Guildwright preset installed or chosen. Your job is to produce a realistic
operating plan, not a growth fantasy.

## Inputs

- `PRESET_PATH`
- `PROJECT_BRIEF` — what it is, who it serves, the one reason to join
- `EXISTING_AUDIENCE` — where people already are (mailing list, repo, social,
  game, community)
- `CAPACITY` — hours per week and who answers support
- `EVENT` — an optional launch moment (release, stream, tournament)
- `LINKS` — canonical site and content links

## Constraints

- No purchased members, fake conversation, or engagement pods.
- No advice that depends on Server Discovery at small scale.
- No more than one primary call to action per channel.
- No channel that the team cannot keep alive.
- No promises about response time the team cannot meet.
- No invite links in the output; use placeholders.

## Step 1 — Positioning

Write in one sentence:

- What this server is for.
- Who it is not for.
- The one action a new member should take.
- The reason to come back next week.

If these are weak, say so. A launch plan cannot fix "no reason to join".

## Step 2 — First screen

Map the arrival path:

```text
source → invite → #welcome → role pick → first room → first action
```

Check:

- The invite lands in `#welcome`, not an activity feed.
- `#welcome` has one action and three useful links.
- The first room has a current, human post.
- Support is visible and staffed.

## Step 3 — Seed content

List the minimum posts to publish before inviting anyone:

| Channel | Post | Owner | Ready? |
| --- | --- | --- | --- |

Include one real piece of work in `#showcase` and one open question in
`#general`. Do not seed fake enthusiasm.

## Step 4 — Invites

Propose one permanent invite per source:

| Source | Lands in | Note | Owner |
| --- | --- | --- | --- |

Rules: permanent, one per source, retired if it lands in the wrong place, reviewed
weekly.

## Step 5 — Launch week

Produce a day-by-day plan for −3 to +7. Every day has one action, not five.
Include who does it.

## Step 6 — Weekly rhythm

Design a cadence the team can sustain for eight weeks:

| Day | Action | Owner | Time |
| --- | --- | --- | --- |

If capacity is under three hours a week, reduce to two recurring actions.

## Step 7 — Metrics

Choose at most six:

| Metric | Where | Target | Review |
| --- | --- | --- | --- |

Include leading indicators (questions answered, introductions) not just member
count.

## Step 8 — 30 / 60 / 90

For each period:

- one thing to keep,
- one thing to add,
- one thing to stop,
- the decision that needs a human.

## Output

```markdown
## Positioning
Four lines: what, who, first action, reason to return.

## Readiness
| Area | Status | Blocker |

## Seed content
| Channel | Post | Owner | Ready? |

## Invites
| Source | Lands in | Note | Owner |

## Launch week
| Day | Action | Owner |

## Weekly rhythm
| Day | Action | Owner | Time |

## Metrics
| Metric | Where | Target | Review |

## 30 / 60 / 90
### 30
### 60
### 90

## Risks
The three most likely failure modes and the early signal for each.
```

## Self-check

- [ ] The plan fits the stated capacity.
- [ ] Every action has an owner.
- [ ] No fake engagement.
- [ ] No channel is added without an owner and a cadence.
- [ ] The first screen works for a stranger with 20 seconds.
- [ ] Support has a named responder.
