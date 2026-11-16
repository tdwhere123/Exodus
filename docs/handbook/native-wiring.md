# Native wiring

Runtime DSH/Cordis packages are built together from unmodified source commit
`39163dd30f703a79079e2d2446545cff3c453738`, not mixed with registry DSH packages.
See [source-build.md](source-build.md) for acquisition and hash verification.
Registry `0.2.2-rc.3` equivalence to this source remains **NOT_VERIFIED** and is
not relied on.

## Proven by confined tests

Only the external LLM adapter is replaced, using
`ctx.llm.registerAdapter(['exodus-fake'], FakeLlmAdapter)`.

`packages/native-chain/tests/chain.spec.ts` covers:

- Real Cordis Loader and Typert Loader, Session store, Agent Loop (the upstream
  testkit mounts production services), JSONL persistence, storage-json/domain,
  workspace registry, SQLite session-query (`openAt: 'never'`, no SQLite open),
  attachments, local fs/credentials, commands, default-model, Gateway, Session
  Controller and Remote Access.
- `session.create` / `session.prompt` through native `TypertGatewayService.invoke`.
  Native Connection peers are always disposed; no fabricated peer fallback.
- Non-owner denial with `remote-access/denied`, no Session creation or Provider call.
- Exact completed reply, request ID and model provenance, plus equality with
  flushed JSONL events read through the real persistence plugin.
- Actual Turns while the Exodus observer is unloaded; the old listener remains
  silent and a remounted observer sees each later native event exactly once.
  The card permits unload/reload **or** Client reconnect; reconnect is not claimed.

`packages/native-chain/tests/browser.spec.ts` additionally covers:

- Native WebServer, token authentication, frontend-static, client-modules and
  api-remotes Host plugins, through the real Cordis Loader.
- The normal built web shell's `AppWebEntry`: static React/ReactDOM/Cordis/Zod/
  client-store/Slots seeds, native ModuleLoader factories and native boot audit.
- Native Connection HTTP and Gateway WebSocket `/api/remote.mux`, generated Remote
  contributions, Session Controller's retained reference / `ready` / binding /
  projection store, and ui-session's Session scope and `useProjection` hook.
- `exodusTranscript`, registered through the native Host projection registry,
  derives messages from committed native events. Native control-stream updates
  reach an actual React-rendered Session Slot; the DOM's message ID/event seq
  equals the original native event. No manual `host.events → string` bridge,
  SlotCore invocation, test Client runtime or allow-all Remote proxy is involved.
- Anonymous HTTP Session creation returns 401 with zero Session/Provider effects.
- Live, empty `mock_unwired`, and error/unwired adapters use the same
  `ExodusDataPort` and `TranscriptPanel` consumer. Native source references remain
  on the Live view, rather than inside fake Provider reply text.

The minimal roster deliberately omits ui-layout/ui-chat. Its Exodus contribution
owns the otherwise-empty native `root` Slot and declares one Session-scoped child;
it does not shadow the shipped AppFrame or implement product Bot/Room screens.
The sample is not a complete conversation presentation or business DTO framework.

Chromium's OS network sensor reports offline in a loopback-only namespace. The
fixture uses CDP `Network.overrideNetworkState` to report online without replacing
any IO carrier; actual HTTP/WS sockets still run under the outer isolation guard.

## Entry points and evidence

- Host composition: `packages/native-chain/src/host-boot.ts`
- Native browser roster: `packages/native-chain/src/browser-host.ts`
- Derived projection: `packages/native-chain/src/transcript-projection.ts`
- Client contribution: `packages/native-client/src/client/index.tsx`
- Port consumer: `packages/native-client/src/client/transcript-panel.tsx`
- Commands and retained DOM/screenshot evidence: [source-build.md](source-build.md)

## NOT_VERIFIED / outside this baseline

- Whole-Turn frozen model selection, business SQLite and delivery recovery (E01)
- Native Client reconnect (the required alternative Host lifecycle test passes)
- Full DSH product roster/CLI/desktop and other platform/native-addon targets
- Alaya runtime (candidate metadata only), product Bot/Room UI (paused)
