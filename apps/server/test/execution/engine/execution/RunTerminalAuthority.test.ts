import { InternalCommandWrites } from "../../../../src/execution/engine/commands/router/commandWrites.ts";
import { assert, it } from "@effect/vitest";
import type { OrchestrationV2DomainEvent } from "@exodus/contracts/execution";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderTurnId,
  RunAttemptId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { EventSinkV2 } from "../../../../src/execution/engine/commit/EventSink.ts";
import { makeRunTerminalEvents } from "../../../../src/execution/engine/execution/run/runTerminalEvents.ts";
import { ExecutionOutbox } from "../../../../src/execution/outbox/EffectOutbox.ts";
import { ProjectionStoreV2 } from "../../../../src/execution/engine/projection/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import * as TestProviderAdapterRegistry from "../../../testkit/provider/ProviderAdapterRegistry.testkit.ts";
import { GitTurnCheckpointService } from "../../../../src/workspace/source-control/git/GitTurnCheckpointService.ts";
import { PiProviderCapabilitiesV2 } from "../../../testkit/execution/testProviderCapabilities.ts";
import * as ProviderReplayHarness from "../../../testkit/provider/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("pi");
const driver = ProviderDriverKind.make("pi");
const adapter = {
  instanceId,
  driver,
  continuationKey: `test:instance:${instanceId}`,
  enabled: true,
  getCapabilities: () => Effect.succeed(PiProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () =>
    Effect.die("The pending outbox is observed without starting a provider process."),
} as ProviderAdapterRegistry.ProviderRuntimeEntry;

const layer = Layer.mergeAll(
  ProviderReplayHarness.layerWithRegistry(
    { name: "terminal-authority" },
    TestProviderAdapterRegistry.layerFromAdapters([adapter]),
    { runEffectWorker: false },
  ),
  IdAllocator.layer,
  Layer.mock(GitTurnCheckpointService)({}),
);

it.effect("settles only the persisted active attempt and enqueues its checkpoint atomically", () =>
  Effect.gen(function* () {
    const orchestrator = yield* InternalCommandWrites;
    const eventSink = yield* EventSinkV2;
    const projections = yield* ProjectionStoreV2;
    const outbox = yield* ExecutionOutbox;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const checkpointService = yield* GitTurnCheckpointService;
    const { writeFinalRunEvents } = makeRunTerminalEvents({
      idAllocator,
      checkpointService,
      eventSink,
      workspaceFolders: undefined,
    });
    const threadId = ThreadId.make("thread:terminal-authority");
    yield* orchestrator({
      type: "thread.create",
      commandId: CommandId.make("terminal-authority:create"),
      threadId,
      projectId: ProjectId.make("terminal-authority:project"),
      title: "Run terminal ownership",
      modelSelection: { instanceId, model: "fixture/pi" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator({
      type: "message.dispatch",
      commandId: CommandId.make("terminal-authority:send"),
      threadId,
      messageId: MessageId.make("terminal-authority:message"),
      text: "Check an ordinary reply.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });

    const projection = yield* projections.getThreadRecords(threadId, [
      "runs",
      "nodes",
      "attempts",
      "providerThreads",
      "checkpointScopes",
    ]);
    const initial = projection.runs[0];
    const attempt = projection.attempts.find((entry) => entry.id === initial?.activeAttemptId);
    const rootNode = projection.nodes.find((entry) => entry.id === initial?.rootNodeId);
    const providerThread = projection.providerThreads.find(
      (entry) => entry.id === initial?.providerThreadId,
    );
    const checkpointScope = projection.checkpointScopes.find(
      (entry) => entry.id === rootNode?.checkpointScopeId,
    );
    assert.ok(initial && attempt && rootNode && providerThread && checkpointScope);
    const now = yield* DateTime.now;
    const run = { ...initial, status: "running", startedAt: now } as const;
    const abandoned = { ...attempt, status: "running", startedAt: now } as const;
    const oldRoot = { ...rootNode, status: "running", startedAt: now } as const;
    const scope = { threadId, runId: run.id, providerInstanceId: instanceId, occurredAt: now };
    const firstStart = yield* eventSink.writeIfRunCurrent({
      threadId,
      runId: run.id,
      activeAttemptId: abandoned.id,
      expectedStatus: "starting",
      events: [
        { ...scope, id: EventId.make("authority:run"), type: "run.updated", payload: run },
        {
          ...scope,
          id: EventId.make("authority:attempt"),
          type: "run-attempt.updated",
          payload: abandoned,
        },
        { ...scope, id: EventId.make("authority:node"), type: "node.updated", payload: oldRoot },
      ],
    });
    assert.isTrue(firstStart.committed);

    const replacementRootId = NodeId.make("node:authority:replacement");
    const replacement = {
      ...abandoned,
      id: RunAttemptId.make("attempt:authority:replacement"),
      rootNodeId: replacementRootId,
      attemptOrdinal: 2,
      reason: "retry",
    } as const;
    const replacementRoot = { ...oldRoot, id: replacementRootId, rootNodeId: replacementRootId };
    const replacementRun = {
      ...run,
      activeAttemptId: replacement.id,
      rootNodeId: replacementRootId,
    };
    const replacementEvents = [
      {
        ...scope,
        id: EventId.make("authority:superseded"),
        type: "run-attempt.updated",
        payload: { ...abandoned, status: "superseded", completedAt: now },
      },
      {
        ...scope,
        id: EventId.make("authority:new-node"),
        type: "node.updated",
        payload: replacementRoot,
      },
      {
        ...scope,
        id: EventId.make("authority:new-attempt"),
        type: "run-attempt.updated",
        payload: replacement,
      },
      {
        ...scope,
        id: EventId.make("authority:new-run"),
        type: "run.updated",
        payload: replacementRun,
      },
    ] satisfies ReadonlyArray<OrchestrationV2DomainEvent>;
    const restart = yield* eventSink.writeIfRunCurrent({
      threadId,
      runId: run.id,
      activeAttemptId: abandoned.id,
      expectedStatus: "running",
      events: replacementEvents,
    });
    assert.isTrue(restart.committed);

    const terminalInput = {
      run,
      rootNode: oldRoot,
      attempt: abandoned,
      checkpointScope,
      providerThread,
      terminal: {
        type: "turn.settled",
        origin: "host" as const,
        driver,
        providerThreadId: providerThread.id,
        providerTurnId: ProviderTurnId.make("authority:turn"),
        runOrdinal: run.ordinal,
        threadDisposition: "reusable",
        outcome: "completed",
        failure: null,
      },
      failureItemPersisted: false,
      refreshAfterTurn: Effect.void,
    } as const;
    const captureId = `effect:checkpoint.capture:${run.id}`;
    const sequence = yield* eventSink.latestSequence({ threadId });
    assert.isFalse(yield* writeFinalRunEvents(terminalInput));
    assert.equal(yield* eventSink.latestSequence({ threadId }), sequence);
    assert.isTrue(Option.isNone(yield* outbox.get(captureId)));
    assert.deepEqual(yield* projections.getRun(threadId, run.id), replacementRun);

    assert.isTrue(
      yield* writeFinalRunEvents({
        ...terminalInput,
        run: replacementRun,
        attempt: replacement,
        rootNode: replacementRoot,
      }),
    );
    const settledRun = yield* projections.getRun(threadId, run.id);
    assert.equal(
      settledRun?.status,
      "waiting",
      "checkpoint completion still owns the final status",
    );
    assert.equal(settledRun?.activeAttemptId, replacement.id);
    assert.deepEqual(Option.getOrThrow(yield* outbox.get(captureId)).request, {
      type: "checkpoint.capture",
      runId: run.id,
      scopeId: checkpointScope.id,
    });
  }).pipe(Effect.provide(layer)),
);
