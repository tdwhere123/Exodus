import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import { PiProviderCapabilitiesV2 } from "../../../testkit/execution/testProviderCapabilities.ts";
import * as DateTime from "effect/DateTime";
import { assert, it } from "@effect/vitest";
import type { ExecutionAppThread, ExecutionThreadProjection } from "@exodus/contracts/execution";
import {
  CommandId,
  RunId,
  ProjectId,
  ThreadId,
  ProviderThreadId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import {
  makeProviderStart,
  prepareDispatchSession,
  reserveProviderSession,
} from "../../../../src/execution/kernel/queue/providerStart.ts";

const previous = ProviderInstanceId.make("pi-previous");
const target = ProviderInstanceId.make("pi-target");
const sessionId = ProviderSessionId.make("session:previous");

function harness(transition = "restart_and_resume", busy = true) {
  const now = DateTime.makeUnsafe("2026-12-20T00:00:00Z");
  const threadId = ThreadId.make("thread:start");
  const driver = ProviderDriverKind.make("pi");
  const activeProviderThread = {
    id: ProviderThreadId.make("provider:previous"),
    driver,
    providerInstanceId: previous,
    providerSessionId: sessionId,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: { driver, nativeId: "previous", strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    contextUsage: null,
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
  } as const;
  const thread: ExecutionAppThread = {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId: ProjectId.make("project:start"),
    title: "Provider switch",
    providerInstanceId: target,
    modelSelection: { instanceId: target, model: "fixture" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: activeProviderThread.id,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
  const projection: ExecutionThreadProjection = {
    thread,
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],

    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    turnItems: [],
    visibleTurnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    updatedAt: now,
    providerSessions: [
      {
        id: sessionId,
        status: "running",
        driver: ProviderDriverKind.make("pi"),
        providerInstanceId: previous,
        cwd: "/test",
        model: "fixture",
        capabilities: PiProviderCapabilitiesV2,
        createdAt: now,
        updatedAt: now,
        lastError: null,
      },
    ],
    providerThreads: [activeProviderThread],
  } as const;
  const plannedFrom: Array<ProviderInstanceId> = [];
  const plan = makeProviderStart({
    plan: (input) => {
      plannedFrom.push(input.projection.thread.modelSelection.instanceId);
      return Effect.succeed({
        instanceChanged: true,
        transition: { type: transition },
        releaseProviderSessionIds: [sessionId],
      });
    },
    sessionHasBackgroundWork: () => Effect.succeed(busy),
  });
  const input = {
    commandId: CommandId.make("command:start"),
    projection,
    modelSelection: { instanceId: target, model: "fixture" },
    activeProviderThread,
    freshContext: false,
    delivery: "direct" as "direct" | "queued",
    followsCurrent: true,
  };
  return { plan, input, plannedFrom };
}

it.effect("classifies both sends against the native owner after the picker changed", () =>
  Effect.gen(function* () {
    const h = harness("restart_and_resume", false);
    for (const delivery of ["direct", "queued"] as const) {
      const result = yield* h.plan({ ...h.input, delivery });
      assert.equal(result.canResumeAcrossInstances, true);
      assert.equal(result.blocked, false);
      assert.deepEqual(
        result.sessionsToDetach.map((session) => session.id),
        [sessionId],
      );
    }
    assert.deepEqual(h.plannedFrom, [previous, previous]);
  }),
);

it.effect(
  "a fresh start releases the active session once even when the switch also releases it",
  () =>
    Effect.gen(function* () {
      const h = harness("restart_and_resume", false);
      for (const instanceId of [previous, target]) {
        const result = yield* h.plan({
          ...h.input,
          modelSelection: { ...h.input.modelSelection, instanceId },
          freshContext: true,
        });
        assert.equal(result.canResumeAcrossInstances, false);
        assert.deepEqual(
          result.sessionsToDetach.map((session) => session.id),
          [sessionId],
        );
      }
      assert.deepEqual(h.plannedFrom, [previous]);
    }),
);

it.effect("refuses an interactive switch while native history is still busy", () =>
  Effect.gen(function* () {
    const h = harness();
    const result = yield* h.plan(h.input).pipe(Effect.flip);
    assert.equal(result._tag, "OrchestratorDispatchError");
  }),
);

it.effect("holds a queued native resume without detaching the busy session", () =>
  Effect.gen(function* () {
    const h = harness();
    const result = yield* h.plan({ ...h.input, delivery: "queued" });
    assert.equal(result.blocked, true);
    assert.deepEqual(result.sessionsToDetach, []);
  }),
);

it.effect("starts an unattended handoff while preserving the busy source session", () =>
  Effect.gen(function* () {
    const h = harness("create_with_handoff");
    const result = yield* h.plan({ ...h.input, delivery: "queued" });
    assert.equal(result.blocked, false);
    assert.equal(result.canResumeAcrossInstances, false);
    assert.deepEqual(result.sessionsToDetach, []);
  }),
);

it.effect("queued fresh sends preserve busy sessions but interactive clear refuses", () =>
  Effect.gen(function* () {
    const h = harness();
    const input = { ...h.input, freshContext: true };
    assert.equal((yield* h.plan(input).pipe(Effect.flip))._tag, "OrchestratorDispatchError");
    const result = yield* h.plan({ ...input, delivery: "queued" });
    assert.equal(result.blocked, false);
    assert.equal(result.canResumeAcrossInstances, false);
    assert.deepEqual(result.sessionsToDetach, []);
  }),
);

it.effect("a pinned queued conversation does not switch from the current native owner", () =>
  Effect.gen(function* () {
    const h = harness();
    const result = yield* h.plan({ ...h.input, delivery: "queued", followsCurrent: false });
    assert.equal(result.switchPlan, null);
    assert.equal(result.blocked, false);
    assert.deepEqual(h.plannedFrom, []);
  }),
);

it.effect("defers workspace lookup and checkpoint creation until the checkout is ready", () =>
  Effect.gen(function* () {
    const { input } = harness();
    const { projection, commandId, modelSelection, activeProviderThread } = input;
    const started = yield* prepareDispatchSession(
      {
        idAllocator: yield* IdAllocator.IdAllocatorV2,
        providerAdapters: { get: () => Effect.succeed({ driver: activeProviderThread.driver }) },
        runtimePolicy: { resolve: () => Effect.die("workspace is not prepared yet") },
      },
      {
        command: { commandId, threadId: projection.thread.id, type: "message.dispatch" },
        projection,
        modelSelection,
        now: yield* DateTime.now,
        ordinal: 1,
        runId: RunId.make("deferred"),
        target: undefined,
        mode: "deferred",
      },
    );
    assert.isNull(started.checkpointCwd);
    assert.equal(started.providerThread.providerSessionId, started.providerSessionId);
    assert.equal(started.providerThread.providerInstanceId, modelSelection.instanceId);
  }).pipe(Effect.provide(IdAllocator.layer)),
);

it.effect(
  "reuses only the session still owned by the selected account and outside the release plan",
  () =>
    Effect.gen(function* () {
      const { input } = harness();
      const allocator = yield* IdAllocator.IdAllocatorV2;
      const request = {
        threadId: input.projection.thread.id,
        target: input.activeProviderThread,
        providerInstanceId: previous,
      };
      assert.equal(yield* reserveProviderSession(allocator, request), sessionId);
      assert.notEqual(
        yield* reserveProviderSession(allocator, { ...request, releasing: [sessionId] }),
        sessionId,
      );
      assert.notEqual(
        yield* reserveProviderSession(allocator, { ...request, providerInstanceId: target }),
        sessionId,
      );
    }).pipe(Effect.provide(IdAllocator.layer)),
);
