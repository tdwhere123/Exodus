# Completed Exodus v1 cards

This directory holds completed implementation slices and closed technical investigations for
Exodus v1. Moving a card here records verified delivery of that card's bounded scope;
[the active plan](../README.md) continues to own overall v1 constraints, authorization, and
end-to-end closeout criteria.

- [E00 — pinned native baseline and shared contracts](E00-baseline-and-shared-contracts.md)
  — accepted on `2026-11-16`; real native browser/Slot, Host lifecycle and
  confined source-build recovery verified. This is not whole-product acceptance.
- [E01 — Host, Bot identity, Session binding and queue control](E01-host-bot-session-and-queue.md)
  — accepted on `2026-11-16`; main-checkout build/check and 80 provider-free tests
  verify native execution, recovery, authorization and private lifecycle boundaries.
  E02 and all later cards remain paused; this authorized implementation round is complete.
- [E00/E01 — scoped review and repair acceptance](native-baseline-review.md)
  — accepted on `2026-11-16`; confirmed isolation, authority, recovery, lifecycle and
  projection findings repaired; independently rebuilt native artifacts and combined
  main checks pass 213 provider-free tests. Explicit unverified seams remain recorded.
- [E02 — background work, Worker/Fork isolation, ActionRequired, recovery & routines](E02-background-work-worker-fork-and-recovery.md)
  — accepted on `2026-11-20`; pinned DSH `0.2.2-rc.3` (148 exact-source artifacts, zero
  new DSH core patches), WorkItem/Attempt CAS & lineage retry budget, reciprocal
  workspace write leases, ephemeral Worker Preset & same-identity Fork provenance,
  unified ActionRequired, abrupt-exit crash recovery, controlled Routines (Migration 7),
  and complete permanent-delete privacy scrubbing verified across 35 files / 305
  provider-free confined tests.
