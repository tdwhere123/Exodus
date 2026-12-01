import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@exodus/contracts/host";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2ThreadProjection } from "@exodus/contracts/execution";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSettings from "../../../../src/host/settings/serverSettings.ts";
import * as IdleCompactionService from "../../../../src/execution/engine/reactions/IdleCompactionService.ts";
import * as Orchestrator from "../../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as ProjectionStore from "../../../../src/execution/engine/projection/ProjectionStore.ts";
import * as ThreadCommandExecutor from "../../../../src/execution/engine/commit/ThreadCommandExecutor.ts";
import * as ProviderSessionManager from "../../../../src/execution/engine/sessions/ProviderSessionManager.ts";

import {
  idleCompactionNowMs,
  idleCompactionWindow,
  type IdleCompactionClockSample,
  type IdleCompactionRecords,
} from "../../../../src/execution/engine/policy/IdleCompaction.ts";

const NOW_MS = Date.parse("2026-10-19T12:00:00.000Z");
const MINUTE_MS = 60_000;
const at = (offset = 0) => DateTime.makeUnsafe(NOW_MS + offset);
const threadId = ThreadId.make("idle-thread");
const runId = RunId.make("run-1");
const instanceId = ProviderInstanceId.make("pi");
const providerThreadId = ProviderThreadId.make("provider-thread");
const modelSelection = { instanceId, model: "pi-default" };

const maintenanceSessions = (compact: (run: RunId) => void) =>
  Layer.merge(
    ThreadCommandExecutor.layer,
    Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
      compactIdleThread: ({ settledRunId }) =>
        Effect.sync(() => {
          compact(settledRunId);
          return { status: "skipped", reason: "No session in policy fixture." } as const;
        }),
    }),
  );

function records(
  usage: {
    readonly usedTokens?: number | null;
    readonly maxTokens?: number | null;
    readonly promptCacheTtlMs?: number | null;
    readonly cacheExpiresInMs?: number;
  } = {},
): { -readonly [Key in keyof IdleCompactionRecords]: IdleCompactionRecords[Key] } {
  const messageId = MessageId.make("message-1");
  const nodeId = NodeId.make("root-node");
  const resolvedUsedTokens = usage.usedTokens === undefined ? 190_000 : usage.usedTokens;
  const resolvedMaxTokens = usage.maxTokens === undefined ? 200_000 : usage.maxTokens;
  const resolvedTtlMs =
    usage.promptCacheTtlMs === undefined ? 60 * MINUTE_MS : usage.promptCacheTtlMs;
  return {
    thread: {
      id: threadId,
      projectId: ProjectId.make("project"),
      title: "Idle thread",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: providerThreadId,
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdAt: at(-MINUTE_MS),
      updatedAt: at(),
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: at(),
      deletedAt: null,
    },
    runs: [
      {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection,
        providerThreadId,
        userMessageId: messageId,
        rootNodeId: nodeId,
        activeAttemptId: null,
        status: "completed",
        requestedAt: at(-MINUTE_MS),
        startedAt: at(-MINUTE_MS),
        completedAt: at(),
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
    messages: [
      {
        id: messageId,
        threadId,
        runId,
        nodeId,
        role: "user",
        text: "Explain this code",
        attachments: [],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: at(-MINUTE_MS),
        updatedAt: at(-MINUTE_MS),
      },
    ],
    providerThreads: [
      {
        id: providerThreadId,
        driver: ProviderDriverKind.make("pi"),
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: nodeId,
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
      },
    ],
    providerTurns:
      resolvedUsedTokens === null
        ? []
        : [
            {
              id: ProviderTurnId.make("provider-turn-1"),
              providerThreadId,
              nodeId,
              runAttemptId: null,
              nativeTurnRef: null,
              ordinal: 1,
              status: "completed",
              startedAt: at(-MINUTE_MS),
              completedAt: at(),
              tokenUsage: {
                usedTokens: resolvedUsedTokens,
                ...(resolvedMaxTokens === null ? {} : { maxTokens: resolvedMaxTokens }),
                ...(resolvedTtlMs === null ? {} : { promptCacheTtlMs: resolvedTtlMs }),
                ...(usage.cacheExpiresInMs === undefined
                  ? {}
                  : { promptCacheExpiresAt: DateTime.formatIso(at(usage.cacheExpiresInMs)) }),
                updatedAt: DateTime.formatIso(at()),
              },
            },
          ],
    runtimeRequests: [],
    turnItems: [],
    contextTransfers: [],
  };
}

describe("idleCompactionWindow", () => {
  it("computes the pre-expiry window from model contextWindow and clamps short TTL lead", () => {
    expect(
      idleCompactionWindow(
        records({ usedTokens: 16_000, maxTokens: 32_000, cacheExpiresInMs: 10 * MINUTE_MS }),
        NOW_MS,
      ),
    ).toEqual({
      runId,
      startMs: NOW_MS + 8 * MINUTE_MS,
      endMs: NOW_MS + 10 * MINUTE_MS,
    });

    expect(
      idleCompactionWindow(
        records({
          usedTokens: 190_000,
          maxTokens: 200_000,
          promptCacheTtlMs: MINUTE_MS,
          cacheExpiresInMs: MINUTE_MS,
        }),
        NOW_MS,
      ),
    ).toEqual({
      runId,
      startMs: NOW_MS + 30_000,
      endMs: NOW_MS + MINUTE_MS,
    });
  });

  it("skips small contexts, missing window/usage/TTL, expired caches, other providers, switched threads, compactions, and side chats", () => {
    const cache = { cacheExpiresInMs: 60 * MINUTE_MS };
    expect(
      idleCompactionWindow(records({ ...cache, usedTokens: 180_000, maxTokens: 200_000 }), NOW_MS),
    ).toBeNull();
    expect(idleCompactionWindow(records({ ...cache, maxTokens: null }), NOW_MS)).toBeNull();
    expect(idleCompactionWindow(records({ ...cache, usedTokens: null }), NOW_MS)).toBeNull();
    expect(idleCompactionWindow(records({ ...cache, promptCacheTtlMs: null }), NOW_MS)).toBeNull();
    expect(idleCompactionWindow(records({ ...cache, promptCacheTtlMs: 0 }), NOW_MS)).toBeNull();
    expect(
      idleCompactionWindow(records(cache), NOW_MS, { promptCacheTtlMs: undefined }),
    ).toBeNull();
    expect(idleCompactionWindow(records(), NOW_MS)).toBeNull();
    expect(idleCompactionWindow(records({ cacheExpiresInMs: 0 }), NOW_MS)).toBeNull();
    const codex = records(cache);
    codex.providerThreads = [
      { ...codex.providerThreads[0]!, driver: ProviderDriverKind.make("codex") },
    ];
    expect(idleCompactionWindow(codex, NOW_MS)).toBeNull();
    const switched = records(cache);
    switched.thread = { ...switched.thread, providerInstanceId: ProviderInstanceId.make("codex") };
    expect(idleCompactionWindow(switched, NOW_MS)).toBeNull();
    const compacted = records(cache);
    compacted.messages = [{ ...compacted.messages[0]!, text: "/compact" }];
    expect(idleCompactionWindow(compacted, NOW_MS)).toBeNull();
    const steered = records(cache);
    steered.runs = [
      ...steered.runs,
      {
        ...steered.runs[0]!,
        id: RunId.make("run-2"),
        ordinal: 2,
        userMessageId: MessageId.make("message-2"),
        status: "cancelled",
        startedAt: null,
      },
    ];
    expect(idleCompactionWindow(steered, NOW_MS)?.runId).toBe(runId);
    // A cancelled run that already started stays the latest.
    steered.runs = steered.runs.map((run) => ({ ...run, startedAt: at(-MINUTE_MS) }));
    expect(idleCompactionWindow(steered, NOW_MS)).toBeNull();
    const archived = records(cache);
    archived.thread = { ...archived.thread, archivedAt: at() };
    expect(idleCompactionWindow(archived, NOW_MS)).toBeNull();
    const sideChat = records(cache);
    expect(idleCompactionWindow(sideChat, NOW_MS)).not.toBeNull();
    sideChat.thread = {
      ...sideChat.thread,
      lineage: { ...sideChat.thread.lineage, relationshipToParent: "fork", sideChat: true },
    };
    expect(idleCompactionWindow(sideChat, NOW_MS)).toBeNull();
    const stopped = records(cache);
    stopped.thread = {
      ...stopped.thread,
      queuePause: {
        version: 1,
        hold: {
          reason: "user_stop",
          runId,
          interruptCommandId: CommandId.make("stop-1"),
          steerClear: { status: "reconciled", messageIds: [] },
        },
      },
    };
    expect(idleCompactionWindow(stopped, NOW_MS)).toBeNull();
    const active = records(cache);
    active.runs = [{ ...active.runs[0]!, status: "running", completedAt: null }];
    expect(idleCompactionWindow(active, NOW_MS)).toBeNull();
  });

  it("still compacts while a delegated child thread runs on its own", () => {
    const delegating = records({ cacheExpiresInMs: 60 * MINUTE_MS });
    delegating.turnItems = [
      {
        id: TurnItemId.make("delegate-item"),
        threadId,
        runId,
        nodeId: NodeId.make("delegate-node"),
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "running",
        title: "Implement the feature",
        startedAt: at(-MINUTE_MS),
        completedAt: null,
        updatedAt: at(-MINUTE_MS),
        type: "subagent",
        subagentId: NodeId.make("delegate-node"),
        origin: "app_owned",
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        childThreadId: ThreadId.make("delegate-child"),
        prompt: "Implement the feature",
        result: null,
      },
    ];
    expect(idleCompactionWindow(delegating, NOW_MS)?.runId).toBe(runId);
  });
});

describe("idleCompactionNowMs", () => {
  const origin: IdleCompactionClockSample = { wallMs: NOW_MS, monotonicMs: 1_000 };
  const shortTtl = records({
    promptCacheTtlMs: MINUTE_MS,
    cacheExpiresInMs: MINUTE_MS,
  });

  it("uses civil wall time on first observation and across restart", () => {
    const jumped = { wallMs: NOW_MS + 3_600_000, monotonicMs: origin.monotonicMs };
    expect(idleCompactionNowMs(jumped)).toBe(jumped.wallMs);
    expect(idleCompactionWindow(shortTtl, idleCompactionNowMs(jumped))).toBeNull();
  });

  it("consumes the pinned wait on monotonic elapsed and ignores later wall jumps", () => {
    const elapsed = {
      wallMs: NOW_MS + 3_600_000,
      monotonicMs: origin.monotonicMs + 10_000,
    };
    expect(idleCompactionNowMs(elapsed, origin)).toBe(NOW_MS + 10_000);
    expect(idleCompactionWindow(shortTtl, idleCompactionNowMs(elapsed, origin))).toEqual({
      runId,
      startMs: NOW_MS + 30_000,
      endMs: NOW_MS + MINUTE_MS,
    });
    expect(
      idleCompactionNowMs(
        { wallMs: NOW_MS - 3_600_000, monotonicMs: origin.monotonicMs + 10_000 },
        origin,
      ),
    ).toBe(NOW_MS + 10_000);
  });
});

describe("IdleCompactionService", () => {
  it.effect.each([
    { mode: "onReturn", reads: 0 },
    { mode: "off", reads: 0 },
    { mode: "beforeCacheExpires", reads: 1 },
    { mode: "beforeCacheExpires", override: "off", reads: 0 },
    { mode: "onReturn", override: "beforeCacheExpires", reads: 1 },
    { mode: "beforeCacheExpires", projectDisabled: true, reads: 0 },
    { mode: "beforeCacheExpires", enabled: false, reads: 0 },
    { mode: "beforeCacheExpires", driver: "codex", instance: "codex", reads: 0 },
    { mode: "beforeCacheExpires", driver: "codex", instance: "custom-codex", reads: 0 },
    { mode: "beforeCacheExpires", driver: "pi", instance: "custom-pi", reads: 1 },
    { mode: "beforeCacheExpires", unconfigured: true, reads: 1 },
  ] as const)(
    "loads history only for eligible idle compaction: $mode/$override/$enabled/$projectDisabled/$instance/$unconfigured",
    (scenario) => {
      const test = {
        override: "default",
        enabled: true,
        projectDisabled: false,
        ...scenario,
      } as const;
      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const selectedInstance = ProviderInstanceId.make("instance" in test ? test.instance : "pi");
        const driver = ProviderDriverKind.make("driver" in test ? test.driver : "pi");
        const base = records({ cacheExpiresInMs: 2 * MINUTE_MS });
        const data: OrchestrationV2ThreadProjection = {
          ...base,
          thread: {
            ...base.thread,
            providerInstanceId: selectedInstance,
            modelSelection: { ...base.thread.modelSelection, instanceId: selectedInstance },
          },
          runs: base.runs.map((run) => ({
            ...run,
            providerInstanceId: selectedInstance,
            modelSelection: { ...run.modelSelection, instanceId: selectedInstance },
          })),
          providerThreads: base.providerThreads.map((thread) => ({
            ...thread,
            driver,
            providerInstanceId: selectedInstance,
          })),
          attempts: [],
          nodes: [],
          subagents: [],
          providerSessions: [],
          plans: [],
          checkpointScopes: [],
          checkpoints: [],
          contextHandoffs: [],
          visibleTurnItems: [],
          updatedAt: at(),
        };
        let historyReads = 0;
        let dispatches = 0;
        const done = yield* Deferred.make<void>();
        const tracer = Tracer.make({
          span(options) {
            const span = new Tracer.NativeSpan(options);
            const end = span.end.bind(span);
            span.end = (...args) => {
              end(...args);
              if (span.name === "IdleCompactionService.compactWhenDue")
                Deferred.doneUnsafe(done, Effect.void);
            };
            return span;
          },
        });
        const dependencies = Layer.mergeAll(
          maintenanceSessions(() => dispatches++),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.make({
              id: EventId.make("idle-completed"),
              type: "run.updated",
              threadId,
              runId,
              occurredAt: at(),
              payload: data.runs[0]!,
            }),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThread: () => Effect.succeed(data.thread),
            getThreadRecords: () =>
              Effect.sync(() => {
                historyReads++;
                return data;
              }),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              ...DEFAULT_SERVER_SETTINGS,
              idleCompaction: test.mode,
              providerInstances:
                "unconfigured" in test
                  ? {}
                  : {
                      [selectedInstance]: {
                        driver,
                        enabled: test.enabled,
                        config: { idleCompaction: test.override },
                      },
                    },
              projectSettingsOverrides: test.projectDisabled
                ? {
                    [data.thread.projectId]: {
                      providerInstances: { [selectedInstance]: { enabled: false } },
                    },
                  }
                : {},
            }),
          }),
        );
        yield* Effect.gen(function* () {
          const service = yield* IdleCompactionService.make;
          yield* service.start();
          yield* Deferred.await(done);
        }).pipe(Effect.provide(dependencies), Effect.withTracer(tracer));
        expect(historyReads).toBe(test.reads * 2);
        expect(dispatches).toBe(test.reads);
      });
    },
  );

  it.effect(
    "skips dispatching when promptCacheTtlMs is missing even when service reads history",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const base = records({ promptCacheTtlMs: null, cacheExpiresInMs: 2 * MINUTE_MS });
        const data: OrchestrationV2ThreadProjection = {
          ...base,
          attempts: [],
          nodes: [],
          subagents: [],
          providerSessions: [],
          plans: [],
          checkpointScopes: [],
          checkpoints: [],
          contextHandoffs: [],
          visibleTurnItems: [],
          updatedAt: at(),
        };
        let historyReads = 0;
        let dispatches = 0;
        const done = yield* Deferred.make<void>();
        const tracer = Tracer.make({
          span(options) {
            const span = new Tracer.NativeSpan(options);
            const end = span.end.bind(span);
            span.end = (...args) => {
              end(...args);
              if (span.name === "IdleCompactionService.compactWhenDue")
                Deferred.doneUnsafe(done, Effect.void);
            };
            return span;
          },
        });
        const dependencies = Layer.mergeAll(
          maintenanceSessions(() => dispatches++),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.make({
              id: EventId.make("idle-completed"),
              type: "run.updated",
              threadId,
              runId,
              occurredAt: at(),
              payload: data.runs[0]!,
            }),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThread: () => Effect.succeed(data.thread),
            getThreadRecords: () =>
              Effect.sync(() => {
                historyReads++;
                return data;
              }),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              ...DEFAULT_SERVER_SETTINGS,
              idleCompaction: "beforeCacheExpires",
            }),
          }),
        );
        yield* Effect.gen(function* () {
          const service = yield* IdleCompactionService.make;
          yield* service.start();
          yield* Deferred.await(done);
        }).pipe(Effect.provide(dependencies), Effect.withTracer(tracer));
        expect(historyReads).toBe(1);
        expect(dispatches).toBe(0);
      }),
  );

  it.effect("keeps the latest run's compaction when an earlier run reports completed again", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const base = records({ cacheExpiresInMs: 10 * MINUTE_MS });
      const laterRunId = RunId.make("run-2");
      const laterMessageId = MessageId.make("message-2");
      const earlierRun = base.runs[0]!;
      const laterRun = {
        ...earlierRun,
        id: laterRunId,
        ordinal: 2,
        userMessageId: laterMessageId,
      };
      const cancelledRun = {
        ...earlierRun,
        id: RunId.make("run-3"),
        ordinal: 3,
        userMessageId: MessageId.make("message-3"),
        status: "cancelled" as const,
        startedAt: null,
      };
      const data: OrchestrationV2ThreadProjection = {
        ...base,
        runs: [earlierRun, laterRun, cancelledRun],
        messages: [
          ...base.messages,
          { ...base.messages[0]!, id: laterMessageId, runId: laterRunId, text: "Keep going" },
        ],
        providerThreads: [{ ...base.providerThreads[0]!, lastRunOrdinal: 2 }],
        attempts: [],
        nodes: [],
        subagents: [],
        providerSessions: [],
        plans: [],
        checkpointScopes: [],
        checkpoints: [],
        contextHandoffs: [],
        visibleTurnItems: [],
        updatedAt: at(),
      };
      const completed = (run: typeof earlierRun) => ({
        id: EventId.make(`completed-${run.id}`),
        type: "run.updated" as const,
        threadId,
        runId: run.id,
        occurredAt: at(),
        payload: run,
      });
      const dispatched: Array<string> = [];
      const streamDone = yield* Deferred.make<void>();
      const dependencies = Layer.mergeAll(
        maintenanceSessions((run) => dispatched.push(run)),
        Layer.mock(Orchestrator.OrchestratorV2)({
          // A delegated completion on the earlier run lands after the later run completed.
          streamDomainEvents: Stream.make(
            completed(laterRun),
            completed(laterRun),
            completed(earlierRun),
          ).pipe(Stream.ensuring(Deferred.succeed(streamDone, undefined))),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThread: () => Effect.succeed(data.thread),
          getThreadRecords: (_threadId, _keys, options) =>
            Effect.succeed({
              ...data,
              messages: data.messages.filter(
                (message) =>
                  options?.messageRunIds === undefined ||
                  (message.runId !== null && options.messageRunIds.includes(message.runId)),
              ),
            }),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            idleCompaction: "beforeCacheExpires",
          }),
        }),
      );
      yield* Effect.gen(function* () {
        const service = yield* IdleCompactionService.make;
        yield* service.start();
        yield* Deferred.await(streamDone);
        yield* TestClock.adjust(9 * MINUTE_MS);
      }).pipe(Effect.provide(dependencies));
      expect(dispatched).toEqual([laterRunId]);
    }),
  );

  const HOUR_MS = 3_600_000;
  const shortIdle = () =>
    ({
      ...records({ promptCacheTtlMs: MINUTE_MS, cacheExpiresInMs: MINUTE_MS }),
      attempts: [],
      nodes: [],
      subagents: [],
      providerSessions: [],
      plans: [],
      checkpointScopes: [],
      checkpoints: [],
      contextHandoffs: [],
      visibleTurnItems: [],
      updatedAt: at(),
    }) as OrchestrationV2ThreadProjection;

  const splitWallClock = (baseClock: Clock.Clock, wallOffsetMs: { current: number }) =>
    Clock.Clock.of({
      currentTimeMillisUnsafe: () => baseClock.currentTimeMillisUnsafe() + wallOffsetMs.current,
      currentTimeNanosUnsafe: () =>
        baseClock.currentTimeNanosUnsafe() + BigInt(wallOffsetMs.current) * 1_000_000n,
      monotonicTimeNanosUnsafe: () => baseClock.monotonicTimeNanosUnsafe(),
      currentTimeMillis: Effect.sync(
        () => baseClock.currentTimeMillisUnsafe() + wallOffsetMs.current,
      ),
      currentTimeNanos: Effect.sync(
        () => baseClock.currentTimeNanosUnsafe() + BigInt(wallOffsetMs.current) * 1_000_000n,
      ),
      monotonicTimeNanos: baseClock.monotonicTimeNanos,
      sleep: (duration) => baseClock.sleep(duration),
    });

  const compactOnDue = (
    box: { current: OrchestrationV2ThreadProjection },
    compact: (run: RunId) => void,
    wallOffsetMs: { current: number },
  ) =>
    Effect.gen(function* () {
      const baseClock = yield* Clock.Clock;
      yield* Effect.gen(function* () {
        const service = yield* IdleCompactionService.make;
        yield* service.compactWhenDue(threadId, runId);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            maintenanceSessions(compact),
            Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.empty }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThread: () => Effect.sync(() => box.current.thread),
              getThreadRecords: () => Effect.sync(() => box.current),
            }),
            Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed({
                ...DEFAULT_SERVER_SETTINGS,
                idleCompaction: "beforeCacheExpires",
              }),
            }),
          ),
        ),
        Effect.provideService(Clock.Clock, splitWallClock(baseClock, wallOffsetMs)),
      );
    });

  const armWait = (program: Effect.Effect<void>) =>
    Effect.gen(function* () {
      const baseClock = yield* Clock.Clock;
      const fiber = yield* Effect.forkChild(program);
      for (let i = 0; i < 8; i += 1) yield* Effect.yieldNow;
      return { baseClock, fiber };
    });

  it.effect("compacts after the short TTL lead on the monotonic clock", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const box = { current: shortIdle() };
      const dispatched: Array<RunId> = [];
      const wallOffsetMs = { current: 0 };
      const { baseClock, fiber } = yield* armWait(
        compactOnDue(box, (run) => dispatched.push(run), wallOffsetMs),
      );
      yield* TestClock.adjust(29_000).pipe(Effect.provideService(Clock.Clock, baseClock));
      expect(dispatched).toEqual([]);
      yield* TestClock.adjust(1_000).pipe(Effect.provideService(Clock.Clock, baseClock));
      yield* Fiber.join(fiber);
      expect(dispatched).toEqual([runId]);
    }),
  );

  it.effect("does not false-trigger or skip a short TTL when wall time jumps forward", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const box = { current: shortIdle() };
      const dispatched: Array<RunId> = [];
      const wallOffsetMs = { current: 0 };
      const { baseClock, fiber } = yield* armWait(
        compactOnDue(box, (run) => dispatched.push(run), wallOffsetMs),
      );
      wallOffsetMs.current = HOUR_MS;
      expect(dispatched).toEqual([]);
      yield* TestClock.adjust(29_000).pipe(Effect.provideService(Clock.Clock, baseClock));
      expect(dispatched).toEqual([]);
      yield* TestClock.adjust(1_000).pipe(Effect.provideService(Clock.Clock, baseClock));
      yield* Fiber.join(fiber);
      expect(dispatched).toEqual([runId]);
    }),
  );

  it.effect("does not stretch the remaining wait when wall time jumps backward", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const box = { current: shortIdle() };
      const dispatched: Array<RunId> = [];
      const wallOffsetMs = { current: 0 };
      const { baseClock, fiber } = yield* armWait(
        compactOnDue(box, (run) => dispatched.push(run), wallOffsetMs),
      );
      wallOffsetMs.current = -HOUR_MS;
      yield* TestClock.adjust(30_000).pipe(Effect.provideService(Clock.Clock, baseClock));
      yield* Fiber.join(fiber);
      expect(dispatched).toEqual([runId]);
    }),
  );

  it.effect("abandons idle compaction when an active turn starts during the wait", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const box = { current: shortIdle() };
      const dispatched: Array<RunId> = [];
      const wallOffsetMs = { current: 0 };
      const { baseClock, fiber } = yield* armWait(
        compactOnDue(box, (run) => dispatched.push(run), wallOffsetMs),
      );
      box.current = {
        ...box.current,
        runs: [{ ...box.current.runs[0]!, status: "running", completedAt: null }],
      };
      yield* TestClock.adjust(30_000).pipe(Effect.provideService(Clock.Clock, baseClock));
      yield* Fiber.join(fiber);
      expect(dispatched).toEqual([]);
    }),
  );

  it.effect("does not compact while queuePause.hold Stop excludes the binding", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const box = { current: shortIdle() };
      const dispatched: Array<RunId> = [];
      const wallOffsetMs = { current: 0 };
      const { baseClock, fiber } = yield* armWait(
        compactOnDue(box, (run) => dispatched.push(run), wallOffsetMs),
      );
      box.current = {
        ...box.current,
        thread: {
          ...box.current.thread,
          queuePause: {
            version: 1,
            hold: {
              reason: "user_stop",
              runId,
              interruptCommandId: CommandId.make("stop-idle"),
              steerClear: { status: "reconciled", messageIds: [] },
            },
          },
        },
      };
      yield* TestClock.adjust(30_000).pipe(Effect.provideService(Clock.Clock, baseClock));
      yield* Fiber.join(fiber);
      expect(dispatched).toEqual([]);
    }),
  );

  it.effect("reconciles civil expiry across restart and skips an already-expired cache", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const box = { current: shortIdle() };
      const dispatched: Array<RunId> = [];
      const wallOffsetMs = { current: 0 };
      const first = yield* armWait(compactOnDue(box, (run) => dispatched.push(run), wallOffsetMs));
      yield* Fiber.interrupt(first.fiber);
      wallOffsetMs.current = HOUR_MS;
      const restarted = yield* Effect.forkChild(
        compactOnDue(box, (run) => dispatched.push(run), wallOffsetMs),
      );
      yield* TestClock.adjust(MINUTE_MS).pipe(Effect.provideService(Clock.Clock, first.baseClock));
      yield* Fiber.join(restarted);
      expect(dispatched).toEqual([]);
    }),
  );

  it.effect("starts a new monotonic wait from remaining wall time after restart", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const box = { current: shortIdle() };
      const dispatched: Array<RunId> = [];
      const wallOffsetMs = { current: 0 };
      const first = yield* armWait(compactOnDue(box, (run) => dispatched.push(run), wallOffsetMs));
      yield* TestClock.adjust(10_000).pipe(Effect.provideService(Clock.Clock, first.baseClock));
      yield* Fiber.interrupt(first.fiber);
      expect(dispatched).toEqual([]);
      const restarted = yield* armWait(
        compactOnDue(box, (run) => dispatched.push(run), wallOffsetMs),
      );
      // Restart re-samples civil time: 10s of wall already elapsed, 20s remain to start.
      yield* TestClock.adjust(19_000).pipe(Effect.provideService(Clock.Clock, restarted.baseClock));
      expect(dispatched).toEqual([]);
      yield* TestClock.adjust(1_000).pipe(Effect.provideService(Clock.Clock, restarted.baseClock));
      yield* Fiber.join(restarted.fiber);
      expect(dispatched).toEqual([runId]);
    }),
  );
});
