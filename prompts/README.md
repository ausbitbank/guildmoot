# Prompts

Copy-paste prompts for agents. Use one at a time and keep the approval gate.

| Prompt | Use it for | Changes the server? |
| --- | --- | --- |
| [`bootstrap-agent.md`](bootstrap-agent.md) | End-to-end: interview, choose, customise, install, verify | Yes, with approval |
| [`install-server.md`](install-server.md) | Reconcile a preset into a guild | Yes, after approval |
| [`audit-server.md`](audit-server.md) | Read-only health and safety review | No |
| [`generate-copy.md`](generate-copy.md) | Welcome, rules, topics, roles, safety copy | No |
| [`review-automod.md`](review-automod.md) | Tune rules and reduce false positives | No |
| [`moderate-incident.md`](moderate-incident.md) | Run a raid, spam, or scam incident | Yes, per runbook |
| [`plan-launch.md`](plan-launch.md) | Launch and 30/60/90 plan | No |

## The shortest useful prompt

```text
Read AGENTS.md, llms.txt, and prompts/bootstrap-agent.md. Set up a Discord
server for [PROJECT]. Interview me for the missing facts, choose the closest
preset, customise the copy, then install and verify it with the reference bot.
Never print my token, never commit .env, and ask before any destructive change.
```

## If the agent has Discord tools but no shell

Use `install-server.md`. It requires an audit and a diff before any write. If the
agent only has read access, ask for a manual checklist instead of a fake install.

## If the agent only has shell access

Use `bootstrap-agent.md` and the reference bot in `../reference/`. The human
still fills in `reference/.env`; the agent never handles the token in chat.

## See also

- [`../docs/AGENT-PROMPTS.md`](../docs/AGENT-PROMPTS.md) — guardrails, tool
  assumptions, output contracts, and chaining.
- [`../AGENTS.md`](../AGENTS.md) — repository rules for coding agents.
