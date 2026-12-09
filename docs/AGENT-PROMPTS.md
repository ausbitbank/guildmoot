# Using the agent prompts

Guildwright ships prompts, not an agent runtime. They are written to work with
any assistant that can read files and call Discord tools (or produce a manual
checklist when it cannot).

## The prompts

Start with [`bootstrap-agent.md`](../prompts/bootstrap-agent.md) for a new
server. It is deliberately short: it points the agent at `AGENTS.md`, which
contains the interview, preset selection, install, verification, and reporting
workflow.

| Prompt | Use it for | Changes the server? |
| --- | --- | --- |
| [`bootstrap-agent.md`](../prompts/bootstrap-agent.md) | Short entry prompt; workflow lives in `AGENTS.md` | Yes, with approval |
| [`install-server.md`](../prompts/install-server.md) | Reconcile a preset into a guild | Yes, after approval |
| [`audit-server.md`](../prompts/audit-server.md) | Read-only health and safety review | No |
| [`generate-copy.md`](../prompts/generate-copy.md) | Write welcome, rules, topics, role copy | No |
| [`review-automod.md`](../prompts/review-automod.md) | Tune rules and reduce false positives | No |
| [`moderate-incident.md`](../prompts/moderate-incident.md) | Run a raid or spam incident | Yes, per runbook |
| [`plan-launch.md`](../prompts/plan-launch.md) | Launch and 30/60/90 plan | No |

## How to run one

1. **Give the agent the files.** At minimum: the chosen `preset.json`, the copy
   files in that preset folder, and the relevant docs.
2. **Give it the context it cannot infer.** Project name, audience, the one
   reason to join, staff roles, risk level, and any existing channels to keep.
3. **State the approval gate.** "Audit only", "show the diff and wait", or
   "apply the approved plan".
4. **Ask for the output contract.** Findings, plan, actions, verification, and
   warnings — not a narrative.
5. **Verify with a non-staff account.** Staff accounts bypass overwrites and
   hide onboarding problems.

## Guardrails to keep in every run

Copy this block into any custom prompt:

```text
Constraints:
- Do not grant Administrator to any bot or human role.
- Do not request the Message Content or Presence intents.
- Do not enable Community; only the server owner can, and only deliberately.
- Do not delete, rename, move, or purge anything without explicit approval.
- Do not post outside the server. Do not DM members.
- Do not store tokens, IDs, or member data in the repository.
- Do not invent project claims, links, prices, or policies.
- Prefer reuse over creation; report drift instead of silently fixing it.
- If a permission or API call fails, stop and report; do not escalate privileges.
```

## Tool assumptions

The install prompt assumes the agent can:

- read channels, roles, and guild settings;
- create and edit categories, channels, roles, and overwrites;
- create and edit AutoMod rules;
- send, edit, and pin messages;
- read audit logs (optional).

If the agent only has read access, it should produce a manual checklist with
exact values instead of pretending to apply changes.

## Approval gates

Use explicit phases so a mistake is cheap:

| Phase | Agent may | Agent must not |
| --- | --- | --- |
| Audit | Read everything | Write anything |
| Plan | Produce a diff | Apply it |
| Apply | Create and repair approved entities | Delete or escalate |
| Verify | Read back and test | Change the plan silently |

A destructive change (delete, rename, move, purge, mass role change) needs a
separate confirmation naming the exact entities.

## Output contract

Ask for this shape:

```markdown
## Summary
One paragraph: what was requested and what happened.

## Findings / plan
A table: entity, current state, desired state, action, risk.

## Applied
What actually changed, with counts.

## Verification
What was read back or tested, and the result.

## Warnings
Anything skipped, blocked, or needing a human decision.

## Next steps
At most five, ordered.
```

This makes runs comparable and prevents "it worked" with no evidence.

## Chaining prompts

A safe sequence for a new server:

```text
1. generate-copy      → review and edit the copy
2. install-server     → audit, plan, approve, apply
3. audit-server       → independent read-only verification
4. review-automod     → tune after one week of alerts
5. plan-launch        → launch week and metrics
```

For an existing server, start with `audit-server`, then decide whether to
install a preset or repair in place.

## Prompt hygiene

- Keep prompts in version control.
- Put project-specific facts in a separate brief, not inside the generic
  prompt.
- Date the brief and note who approved it.
- Remove secrets before pasting context into any model.
- Re-read the diff. An agent that can create channels can also create a mess.
