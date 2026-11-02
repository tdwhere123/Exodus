# Legacy G0 prototype (read-only reference)

Authoritative business store lives in `apps/runtime/src/biz/` (schema, migrate, Room/WorkItem/approvals, maps, outbox, view hub).

These `.mjs` files remain for historical G0 evidence (`evidence/g0/ex-004-biz-outbox`) and `pnpm test:biz-smoke` syntax checks. Do not extend them; new behavior goes to runtime `biz/`.
