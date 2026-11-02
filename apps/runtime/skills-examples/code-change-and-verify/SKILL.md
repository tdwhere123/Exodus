---
name: code-change-and-verify
description: Modify code in the owned causal scope, then verify with focused probes independent of the implementation.
resources:
  - checklist.md
---
# Code change and verify

1. Locate the causal owner of the behavior before editing.
2. Prefer a direct durable change; avoid speculative structure.
3. Add or update a contract probe whose expectation does not mirror the implementation.
4. Run the focused check; report what the command actually established.
5. Do not claim host or production acceptance from local unit green alone.

Tools remain subject to the agent tool policy — this skill grants no extra tools.
