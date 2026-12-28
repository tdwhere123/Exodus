# Exodus docs

Architecture, conventions, and operational guides for Exodus. Product requirements live in
`.do-it/specs/`, agent rules in [`AGENTS.md`](../AGENTS.md), and pinned toolchain versions in
[`pins.json`](../pins.json).

## Architecture & Runtime

- [Architecture](./architecture.md) — system layout, 12+2 domain model, execution and isolation boundaries
- [Effect services](./effect-services.md) — Effect service, layer, lifecycle, cancellation, and error patterns
- [Web UI](./web-ui.md) — frontend layers, state ownership, view lifecycle, motion, and performance budgets
- [Translating the UI](./i18n.md) — `gt-react` APIs, string rules, and offline catalog regeneration
- [Workflows](./workflows.md) — durable workflow engine invariants, Worker admission boundaries, and traps
- [Document extensions](./document-extensions.md) — standalone SDK, operator sources, QuickJS sandbox, and limits

## Development & Delivery

- [Development](./development.md) — local setup, dev stack, and replay server workflow
- [Testing](./testing.md) — verification gates, test rules, performance budgets, and e2e scenarios
- [Release](./release.md) — packaging, desktop distribution, and release checklist
