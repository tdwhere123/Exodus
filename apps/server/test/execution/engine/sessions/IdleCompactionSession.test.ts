import { describe, expect, it } from "@effect/vitest";
import {
  BindingId,
  EventId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2ProviderThread } from "@exodus/contracts/execution";
import type {
  MaintenanceCompactionOutcome,
  ProviderAdapterV2SessionRuntime,
} from "@exodus/provider-core/server/ProviderAdapter";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import {
  makeIdleCompactionSession,
  sessionKey,
} from "../../../../src/execution/engine/sessions/IdleCompactionSession.ts";

const NOW_MS = Date.parse("2026-10-19T12:00:00.000Z");
const MINUTE_MS = 60_000;
const at = (offset = 0) => DateTime.makeUnsafe(NOW_MS + offset);
const threadId = ThreadId.make("idle-session-thread");
const runId = RunId.make("idle-session-run");
const providerSessionId = ProviderSessionId.make("idle-session");
const instanceId = ProviderInstanceId.make("pi");

const providerThread: OrchestrationV2ProviderThread = {
  id: ProviderThreadId.make("idle-session-provider-thread"),
  driver: ProviderDriverKind.make("pi"),
  providerInstanceId: instanceId,
  providerSessionId,
  appThreadId: threadId,
  ownerNodeId: NodeId.make("idle-session-node"),
  nativeThreadRef: null,
  nativeConversationHeadRef: null,
  status: "idle",
  firstRunOrdinal: 1,
  lastRunOrdinal: 1,
  handoffIds: [],
  forkedFrom: null,
  pendingBackgroundTasks: [],
  createdAt: at(-MINUTE_MS),
  updatedAt: at(),
};

const completed: Extract<MaintenanceCompactionOutcome, { status: "completed" }> = {
  status: "completed",
  sessionFile: "/tmp/pi-session.jsonl",
  entryId: "entry-1",
  firstKeptEntryId: null,
  summaryText: "compacted",
  beforeTokenCount: 100,
  afterTokenCount: 50,
  coveredUserEntryIds: [],
  completedAt: DateTime.makeUnsafe(0),
};

const compactThroughSession = Effect.fnUntraced(function* (input: {
  readonly nowMs: number;
  readonly cacheExpiresAtMs: number;
  readonly wallMs: number;
}) {
  yield* TestClock.setTime(input.wallMs);
  const piCalls: Array<{ readonly cacheExpiresAtMs: number; readonly operationId: string }> = [];
  const sessionOpen = yield* KeyedLock.make<ProviderSessionId>();
  const compact = yield* makeIdleCompactionSession({
    registry: { get: () => Effect.die("IdleCompactionSession live path must not resume") } as never,
    mcpSessionRegistry: {
      issue: () => Effect.die("IdleCompactionSession live path must not issue MCP"),
      armMaintenance: () => Effect.succeed(true),
      revokeMaintenance: () => Effect.void,
    },
    mcpSessions: {} as never,
    clearMcpSession: () => Effect.void,
    idAllocator: {
      allocate: {
        event: () => Effect.succeed(EventId.make("idle-session-op")),
      },
    } as never,
    installationGate: {} as never,
    sessionOpen,
    configureMcp: false,
    liveSessions: Effect.succeed(
      new Map([
        [
          sessionKey(providerSessionId),
          {
            runtime: {
              compactIdle: (candidate) =>
                Effect.sync(() => {
                  piCalls.push({
                    cacheExpiresAtMs: candidate.cacheExpiresAtMs,
                    operationId: candidate.operationId,
                  });
                  return completed;
                }),
            } as ProviderAdapterV2SessionRuntime,
            execution: {
              runId,
              bindingId: BindingId.make("idle-session-binding"),
              bindingGeneration: 1,
            },
            mcpCredentialIdByThread: new Map([[threadId, "idle-session-credential"]]),
            busyTurns: { size: 0 },
          },
        ],
      ]),
    ),
    touch: () => Effect.void,
  });
  const outcome = yield* compact({
    providerThread,
    settledRunId: runId,
    cacheExpiresAtMs: input.cacheExpiresAtMs,
    readNowMs: Effect.succeed(input.nowMs),
  });
  return { outcome, piCalls, wallMs: DateTime.toEpochMillis(yield* DateTime.now) };
});

describe("IdleCompactionSession.compact", () => {
  it.effect(
    "still calls Pi after a forward wall jump when the monotonic deadline has not expired",
    () =>
      Effect.gen(function* () {
        const cacheExpiresAtMs = NOW_MS + MINUTE_MS;
        const result = yield* compactThroughSession({
          nowMs: cacheExpiresAtMs - 1,
          cacheExpiresAtMs,
          wallMs: cacheExpiresAtMs + MINUTE_MS,
        });
        expect(result.wallMs).toBe(cacheExpiresAtMs + MINUTE_MS);
        expect(result.outcome).toEqual(completed);
        expect(result.piCalls).toEqual([{ cacheExpiresAtMs, operationId: "idle-session-op" }]);
      }),
  );

  it.effect(
    "skips Pi when the monotonic deadline has expired even if wall time has not jumped",
    () =>
      Effect.gen(function* () {
        const cacheExpiresAtMs = NOW_MS + MINUTE_MS;
        const result = yield* compactThroughSession({
          nowMs: cacheExpiresAtMs,
          cacheExpiresAtMs,
          wallMs: NOW_MS,
        });
        expect(result.wallMs).toBe(NOW_MS);
        expect(result.outcome).toEqual({
          status: "skipped",
          reason: "This settled Run has no unclaimed cache window.",
        });
        expect(result.piCalls).toEqual([]);
      }),
  );

  it.effect("skips Pi when the session lock is held across expiry", () =>
    Effect.gen(function* () {
      const cacheExpiresAtMs = NOW_MS + 1_000;
      const nowMs = yield* Ref.make(cacheExpiresAtMs - 1_000);
      const lockHeld = yield* Deferred.make<void>();
      const releaseLock = yield* Deferred.make<void>();
      const allocated = yield* Deferred.make<void>();
      const proceedToLock = yield* Deferred.make<void>();
      const compactEnteringLock = yield* Deferred.make<void>();
      const piCalls: Array<string> = [];
      const innerLock = yield* KeyedLock.make<ProviderSessionId>();
      let lockCalls = 0;
      const sessionOpen: typeof innerLock = {
        withLock: (key, effect) => {
          lockCalls += 1;
          const signal =
            lockCalls === 2 ? Deferred.succeed(compactEnteringLock, undefined) : Effect.void;
          return signal.pipe(Effect.andThen(innerLock.withLock(key, effect)));
        },
        activeKeys: innerLock.activeKeys,
      };
      const compact = yield* makeIdleCompactionSession({
        registry: {
          get: () => Effect.die("IdleCompactionSession live path must not resume"),
        } as never,
        mcpSessionRegistry: {
          issue: () => Effect.die("IdleCompactionSession live path must not issue MCP"),
          armMaintenance: () => Effect.succeed(true),
          revokeMaintenance: () => Effect.void,
        },
        mcpSessions: {} as never,
        clearMcpSession: () => Effect.void,
        idAllocator: {
          allocate: {
            event: () =>
              Effect.gen(function* () {
                yield* Deferred.succeed(allocated, undefined);
                yield* Deferred.await(proceedToLock);
                return EventId.make("idle-session-op");
              }),
          },
        } as never,
        installationGate: {} as never,
        sessionOpen,
        configureMcp: false,
        liveSessions: Effect.succeed(
          new Map([
            [
              sessionKey(providerSessionId),
              {
                runtime: {
                  compactIdle: () =>
                    Effect.sync(() => {
                      piCalls.push("compactIdle");
                      return completed;
                    }),
                } as ProviderAdapterV2SessionRuntime,
                execution: {
                  runId,
                  bindingId: BindingId.make("idle-session-binding"),
                  bindingGeneration: 1,
                },
                mcpCredentialIdByThread: new Map([[threadId, "idle-session-credential"]]),
                busyTurns: { size: 0 },
              },
            ],
          ]),
        ),
        touch: () => Effect.void,
      });
      const holder = yield* sessionOpen
        .withLock(
          providerSessionId,
          Effect.gen(function* () {
            yield* Deferred.succeed(lockHeld, undefined);
            yield* Deferred.await(releaseLock);
          }),
        )
        .pipe(Effect.forkScoped);
      yield* Deferred.await(lockHeld);
      const compactFiber = yield* compact({
        providerThread,
        settledRunId: runId,
        cacheExpiresAtMs,
        readNowMs: Ref.get(nowMs),
      }).pipe(Effect.forkScoped);
      yield* Deferred.await(allocated);
      yield* Deferred.succeed(proceedToLock, undefined);
      yield* Deferred.await(compactEnteringLock);
      yield* Ref.set(nowMs, cacheExpiresAtMs + 1_000);
      yield* Deferred.succeed(releaseLock, undefined);
      const outcome = yield* Fiber.join(compactFiber);
      yield* Fiber.join(holder);
      expect(outcome).toEqual({
        status: "skipped",
        reason: "This settled Run has no unclaimed cache window.",
      });
      expect(piCalls).toEqual([]);
    }),
  );
});
