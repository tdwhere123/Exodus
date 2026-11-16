# Exodus v1 worklog

One-line factual execution records only. Architecture rules belong in `AGENTS.md` and
`../specs/`; UI/UX and visual contracts belong in `../ui-ux/`; active constraints,
ownership, and card status belong in [`../plans/README.md`](../plans/README.md).

- `2026-11-16`: Verified Alaya source-package/toolchain/license metadata at `469e1908d`; independently traced pinned DSH per-Step model selection and recorded the unresolved E01 whole-Turn extension gap without modifying upstream or blocking E00.
- `2026-11-16`: User authorized autonomous local E00–E04 implementation with E05–E08 paused; started E00 native baseline in isolated `feat/native-baseline` from `7477973`, resolved DSH HEAD `39163dd30f703a79079e2d2446545cff3c453738` and clean Alaya HEAD `469e1908d1a9c6e8df101765d457c1a0dcc3a549` as candidate pins, and verified host `bwrap`/`unshare` network namespace support (both exit 0; runtime acceptance pending).
- `2026-11-16`: Synced all 6 converged Notion Exodus specifications verbatim into `.do-it/specs/` and `.do-it/ui-ux/`, established streamlined `AGENTS.md` (no Notion-only dead-ends or UI reference bloat), and decomposed startup plan into `.do-it/plans/README.md` + executable cards `E00`–`E08` on clean `main` (`320b0f8`).
