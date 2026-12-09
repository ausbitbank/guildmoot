# Prompt: review AutoMod policy

You are auditing a server's anti-spam rules for **precision**, not maximum
coverage. A rule that blocks legitimate conversation is a bug.

## Inputs

- `PRESET_PATH` — the current preset
- `RISK` — `low`, `medium`, or `high`
- `RULES` — exported AutoMod rules (name, trigger, actions, keywords, regex,
  exemptions)
- `ALERTS` — one to four weeks of alert samples, with member identities and
  message content redacted
- `REPORTS` — optional: reports that mention spam or scams
- `LANGUAGE` — the primary community language(s)

If `ALERTS` is empty, say so and produce a staged rollout plan instead of
pretending to tune from no data.

## Constraints

- Do not recommend blocking ambiguous security, health, legal, or financial
  vocabulary.
- Do not recommend a regex with lookahead, lookbehind, or backreferences;
  Discord uses Rust's `regex` crate and will reject it.
- Do not recommend a timeout action on the generic Spam trigger; it is not
  supported.
- Do not recommend Administrator or Message Content.
- Do not widen a rule without a sample that justifies it.
- Do not expose redacted content in the report beyond what is needed.

## Step 1 — Map the current policy

For each rule:

| Rule | Trigger | Actions | Exemptions | Intended catch | Actual coverage |
| --- | --- | --- | --- | --- | --- |

Flag structural problems:

- duplicate rules with the same intent;
- rules that will fail to create (unsupported action/trigger);
- missing alert destination;
- `@everyone` exemptions;
- rules disabled but expected to be active;
- names that break update-in-place.

## Step 2 — Classify alerts

Sample up to 50 alerts. For each, classify:

- **True positive** — abuse or clear policy violation.
- **False positive** — legitimate message caught.
- **Ambiguous** — context needed.
- **Noise** — correct catch but not worth staff attention.

Then aggregate:

| Rule | True | False | Ambiguous | Noise | Precision |
| --- | --- | --- | --- | --- | --- |

Precision = true / (true + false + ambiguous). A rule below roughly 80% needs
narrowing or demotion to alert-only.

## Step 3 — Decide per rule

Choose one:

- **Keep** — working.
- **Narrow** — remove broad terms, add allowlist entries, tighten regex.
- **Demote** — change block/timeout to alert-only.
- **Promote** — alert-only to block, only with strong evidence.
- **Split** — one rule per intent so one can be tuned independently.
- **Remove** — redundant or harmful.

For every change, give the exact keyword/regex/action delta. Do not say "tune
the keywords".

## Step 4 — Test

For each changed rule, provide 5–10 test messages:

| Message | Should match? | Why |
| --- | --- | --- |

Include:

- a legitimate message that uses the risky vocabulary;
- a quoted warning ("never share your seed phrase");
- a support question about the topic;
- a real scam shape;
- an obfuscated variant if relevant.

If a test would be caught and should not be, the rule is not ready.

## Step 5 — Roll out

Propose three stages:

1. **Alert only** for 3–7 days.
2. **Block, no timeout** for 3–7 days.
3. **Block + timeout** only for high-confidence patterns.

Define the success metric and the rollback trigger for each stage.

## Output

```markdown
## Summary
What is noisy, what is missing, and the single highest-value change.

## Rule scorecard
| Rule | Precision | Verdict | Change |
| --- | --- | --- | --- |

## Proposed changes
### Keep
### Narrow
Exact keyword/regex/action delta.
### Demote
### Promote
### Remove

## Test cases
| Message | Expected | Rule |

## Rollout
| Stage | Duration | Rules | Success | Rollback |

## Gaps
Threats not covered by AutoMod and the non-AutoMod control that should cover
them (verification, role gate, slowmode, honeypot, human review).

## Unknowns
What the samples cannot tell you.
```

## Rules of thumb

- Prefer short keyword lists over huge ones.
- Prefer a role gate over a link regex.
- Prefer alert-only over a clever pattern you cannot explain.
- One intent per rule.
- If staff ignore the alerts, the rule is too noisy or the destination is wrong.
