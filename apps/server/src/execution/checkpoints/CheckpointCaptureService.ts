import { CheckpointScopeId, CommandId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  ExecutionCheckpoint,
  ExecutionCheckpointScope,
  ExecutionDomainEvent,
  ExecutionNode,
  ExecutionProviderThread,
  ExecutionRun,
  ExecutionTurnItem,
} from "@exodus/contracts/execution";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as WorkspaceFolders from "../../workspace/files/fs/WorkspaceFolders.ts";
import * as GitTurnCheckpointService from "../../workspace/source-control/git/GitTurnCheckpointService.ts";
import {
  checkpointIdForScopeOrdinal,
  makeCheckpointRecord,
  repositoryScopes as loadRepositoryScopes,
} from "../../workspace/source-control/git/checkpoint/CheckpointScopes.ts";
import * as EventSink from "../commit/EventSink.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as ProjectionStore from "../projection/ProjectionStore.ts";
import * as ThreadCommandExecutor from "../kernel/ThreadCommandExecutor.ts";

// Git processes are already capped server-wide; this keeps one thread from taking every slot.
const REPOSITORY_CAPTURE_CONCURRENCY = 6;

export class CheckpointCaptureExecutionError extends Schema.TaggedError<CheckpointCaptureExecutionError>()(
  "CheckpointCaptureExecutionError",
  {
    threadId: ThreadId,
    runId: RunId,
    scopeId: CheckpointScopeId,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isCheckpointCaptureExecutionError = Schema.is(CheckpointCaptureExecutionError);

export interface CheckpointCaptureServiceV2Shape {
  readonly execute: (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly scopeId: CheckpointScopeId;
  }) => Effect.Effect<void, CheckpointCaptureExecutionError>;
}

export class CheckpointCaptureServiceV2 extends Context.Service<
  CheckpointCaptureServiceV2,
  CheckpointCaptureServiceV2Shape
>()("@exodus/server/execution/checkpoints/CheckpointCaptureService/CheckpointCaptureServiceV2") {}

const materializeScopeBaselineWith = Effect.fn("CheckpointCaptureService.materializeScopeBaseline")(
  function* (
    deps: {
      readonly checkpoints: GitTurnCheckpointService.GitTurnCheckpointService["Service"];
      readonly ids: IdAllocator.IdAllocatorV2["Service"];
    },
    context: {
      readonly threadId: ThreadId;
      readonly projectId: Parameters<
        GitTurnCheckpointService.GitTurnCheckpointService["Service"]["materializeBaselineStatus"]
      >[0]["projectId"];
      readonly run: ExecutionRun;
      readonly rootNode: ExecutionNode;
      readonly scope: ExecutionCheckpointScope;
      readonly sideChat: boolean;
    },
    ordinalWithinScope: number,
  ) {
    const id = yield* checkpointIdForScopeOrdinal(deps.ids, {
      scopeId: context.scope.id,
      ordinalWithinScope,
    });
    const { ref, status } = yield* deps.checkpoints.materializeBaselineStatus({
      scopeId: context.scope.id,
      cwd: context.scope.cwd,
      ordinalWithinScope,
      forceMissing: context.sideChat,
      ...(context.projectId === undefined ? {} : { projectId: context.projectId }),
      threadId: context.threadId,
    });
    return makeCheckpointRecord({
      id,
      scope: context.scope,
      runId: null,
      nodeId: context.rootNode.id,
      parentCheckpointId: null,
      ordinalWithinScope,
      appRunOrdinal: null,
      ref,
      status,
      files: [],
      capturedAt: context.run.requestedAt,
    });
  },
);

const captureRepositoryScopeWith = Effect.fnUntraced(function* (
  deps: {
    readonly checkpoints: GitTurnCheckpointService.GitTurnCheckpointService["Service"];
    readonly ids: IdAllocator.IdAllocatorV2["Service"];
  },
  context: {
    readonly threadId: ThreadId;
    readonly projectId: Parameters<
      GitTurnCheckpointService.GitTurnCheckpointService["Service"]["captureRepositoryTurn"]
    >[0]["projectId"];
    readonly run: ExecutionRun;
    readonly rootNode: ExecutionNode;
    readonly capturedAt: DateTime.Utc;
    readonly recordedScopes: ReadonlyMap<CheckpointScopeId, ExecutionCheckpointScope>;
    readonly repositoryScopesWithBaseline: ReadonlyArray<CheckpointScopeId>;
    readonly nested: ReadonlyMap<CheckpointScopeId, ReadonlyArray<string>> | undefined;
  },
  prepared: ExecutionCheckpointScope,
) {
  const recorded = context.recordedScopes.get(prepared.id);
  // A recorded scope keeps the run that first used it; only a renamed folder rewrites it.
  const changed =
    recorded === undefined || recorded.cwd !== prepared.cwd || recorded.label !== prepared.label;
  const target =
    recorded === undefined
      ? prepared
      : changed
        ? {
            ...prepared,
            runId: recorded.runId,
            nodeId: recorded.nodeId,
            createdAt: recorded.createdAt,
          }
        : recorded;
  const excludePaths = context.nested?.get(target.id);
  const captured = yield* deps.checkpoints.captureRepositoryTurn({
    scopeId: target.id,
    cwd: target.cwd,
    ordinalWithinScope: context.run.ordinal,
    ...(context.projectId === undefined ? {} : { projectId: context.projectId }),
    threadId: context.threadId,
    ...(excludePaths === undefined ? {} : { excludePaths }),
  });
  // Only a repository with something to show is recorded, so the rest cost no events,
  // rows or bytes on the wire.
  if (Option.isNone(captured)) return [];
  const baselineRecorded = context.repositoryScopesWithBaseline.includes(target.id);
  const baselineOrdinal = context.run.ordinal - 1;
  const baseline = baselineRecorded
    ? null
    : makeCheckpointRecord({
        id: yield* checkpointIdForScopeOrdinal(deps.ids, {
          scopeId: target.id,
          ordinalWithinScope: baselineOrdinal,
        }),
        scope: target,
        runId: null,
        nodeId: context.rootNode.id,
        parentCheckpointId: null,
        ordinalWithinScope: baselineOrdinal,
        appRunOrdinal: null,
        ref: captured.value.baselineRef,
        status: captured.value.baselineStatus,
        files: [],
        capturedAt: context.run.requestedAt,
      });
  const checkpoint = makeCheckpointRecord({
    id: yield* checkpointIdForScopeOrdinal(deps.ids, {
      scopeId: target.id,
      ordinalWithinScope: context.run.ordinal,
    }),
    scope: target,
    runId: context.run.id,
    nodeId: context.rootNode.id,
    parentCheckpointId:
      context.run.ordinal > 0
        ? yield* checkpointIdForScopeOrdinal(deps.ids, {
            scopeId: target.id,
            ordinalWithinScope: context.run.ordinal - 1,
          })
        : null,
    ordinalWithinScope: context.run.ordinal,
    appRunOrdinal: null,
    ref: captured.value.capture.ref,
    status: captured.value.capture.status,
    files: captured.value.capture.files,
    capturedAt: context.capturedAt,
  });
  return [{ scope: changed ? target : null, baseline, checkpoint }];
});

function makeCheckpointCapturedEvent(
  ids: IdAllocator.IdAllocatorV2["Service"],
  input: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly providerThread: ExecutionProviderThread;
    readonly providerInstanceId: ExecutionRun["providerInstanceId"];
    readonly capturedAt: DateTime.Utc;
  },
  payload: ExecutionCheckpoint,
): Effect.Effect<ExecutionDomainEvent, IdAllocator.IdAllocatorV2AllocationError> {
  return Effect.map(
    ids.allocate.event({ threadId: input.threadId, commandId: input.commandId }),
    (id): ExecutionDomainEvent =>
      payload.runId === null
        ? {
            id,
            type: "checkpoint.captured",
            threadId: input.threadId,
            nodeId: payload.nodeId,
            driver: input.providerThread.driver,
            providerInstanceId: input.providerInstanceId,
            occurredAt: input.capturedAt,
            payload,
          }
        : {
            id,
            type: "checkpoint.captured",
            threadId: input.threadId,
            runId: payload.runId,
            nodeId: payload.nodeId,
            driver: input.providerThread.driver,
            providerInstanceId: input.providerInstanceId,
            occurredAt: input.capturedAt,
            payload,
          },
  );
}

const makeRepositoryCaptureCommitEvents = Effect.fnUntraced(function* (
  ids: IdAllocator.IdAllocatorV2["Service"],
  input: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly currentRun: ExecutionRun;
    readonly rootNode: ExecutionNode;
    readonly providerThread: ExecutionProviderThread;
    readonly capturedAt: DateTime.Utc;
    readonly repositoryCaptures: ReadonlyArray<
      ReadonlyArray<{
        readonly scope: ExecutionCheckpointScope | null;
        readonly baseline: ExecutionCheckpoint | null;
        readonly checkpoint: ExecutionCheckpoint;
      }>
    >;
  },
): Effect.fn.Return<ReadonlyArray<ExecutionDomainEvent>, IdAllocator.IdAllocatorV2AllocationError> {
  const eventMeta = {
    commandId: input.commandId,
    threadId: input.threadId,
    providerThread: input.providerThread,
    providerInstanceId: input.currentRun.providerInstanceId,
    capturedAt: input.capturedAt,
  };
  const nested = yield* Effect.forEach(input.repositoryCaptures.flat(), (capture) => {
    const scopePayload = capture.scope;
    return Effect.all([
      ...(scopePayload === null
        ? []
        : [
            Effect.map(
              ids.allocate.event({ threadId: input.threadId, commandId: input.commandId }),
              (id): ExecutionDomainEvent => ({
                id,
                type: "checkpoint-scope.created",
                threadId: input.threadId,
                runId: input.currentRun.id,
                nodeId: input.rootNode.id,
                providerInstanceId: input.currentRun.providerInstanceId,
                occurredAt: input.capturedAt,
                payload: scopePayload,
              }),
            ),
          ]),
      ...(capture.baseline === null
        ? []
        : [makeCheckpointCapturedEvent(ids, eventMeta, capture.baseline)]),
      makeCheckpointCapturedEvent(ids, eventMeta, capture.checkpoint),
    ]);
  });
  return nested.flat();
});

const buildCheckpointCaptureCommitEvents = Effect.fnUntraced(function* (
  ids: IdAllocator.IdAllocatorV2["Service"],
  input: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly currentRun: ExecutionRun;
    readonly rootNode: ExecutionNode;
    readonly scope: ExecutionCheckpointScope;
    readonly providerThread: ExecutionProviderThread;
    readonly capturedAt: DateTime.Utc;
    readonly stoppedNow: boolean;
    readonly threadStartCheckpoint: ExecutionCheckpoint | null;
    readonly baselineCheckpoint: ExecutionCheckpoint | null;
    readonly checkpoint: ExecutionCheckpoint;
    readonly repositoryCaptures: ReadonlyArray<
      ReadonlyArray<{
        readonly scope: ExecutionCheckpointScope | null;
        readonly baseline: ExecutionCheckpoint | null;
        readonly checkpoint: ExecutionCheckpoint;
      }>
    >;
  },
): Effect.fn.Return<ReadonlyArray<ExecutionDomainEvent>, IdAllocator.IdAllocatorV2AllocationError> {
  const eventMeta = {
    commandId: input.commandId,
    threadId: input.threadId,
    providerThread: input.providerThread,
    providerInstanceId: input.currentRun.providerInstanceId,
    capturedAt: input.capturedAt,
  };
  const checkpointEvent = (payload: ExecutionCheckpoint) =>
    makeCheckpointCapturedEvent(ids, eventMeta, payload);
  const allocateEventId = () =>
    ids.allocate.event({ threadId: input.threadId, commandId: input.commandId });
  const repositoryEvents = yield* makeRepositoryCaptureCommitEvents(ids, input);
  // Omit delegatedCompletion to preserve cohort writes made after capture loaded the run.
  const { delegatedCompletion: _delegatedCompletion, ...runWithoutDelegatedCompletion } =
    input.currentRun;
  return [
    // Root records come last: a client that takes the latest ordinal-0 baseline gets the thread's.
    ...repositoryEvents,
    ...(input.threadStartCheckpoint === null
      ? []
      : [yield* checkpointEvent(input.threadStartCheckpoint)]),
    ...(input.baselineCheckpoint === null
      ? []
      : [yield* checkpointEvent(input.baselineCheckpoint)]),
    yield* checkpointEvent(input.checkpoint),
    {
      id: yield* allocateEventId(),
      type: "turn-item.updated" as const,
      threadId: input.threadId,
      runId: input.currentRun.id,
      nodeId: input.rootNode.id,
      driver: input.providerThread.driver,
      providerInstanceId: input.currentRun.providerInstanceId,
      occurredAt: input.capturedAt,
      payload: makeCheckpointTurnItem({
        idAllocator: ids,
        run: input.currentRun,
        rootNode: input.rootNode,
        providerThread: input.providerThread,
        checkpoint: input.checkpoint,
        completedAt: input.capturedAt,
      }),
    },
    {
      id: yield* allocateEventId(),
      type: "run.updated" as const,
      threadId: input.threadId,
      runId: input.currentRun.id,
      nodeId: input.rootNode.id,
      providerInstanceId: input.currentRun.providerInstanceId,
      occurredAt: input.capturedAt,
      payload: input.stoppedNow
        ? { ...runWithoutDelegatedCompletion, checkpointId: input.checkpoint.id }
        : {
            ...runWithoutDelegatedCompletion,
            status: "completed" as const,
            completedAt: input.capturedAt,
            checkpointId: input.checkpoint.id,
          },
    },
    ...(input.stoppedNow
      ? []
      : [
          {
            id: yield* allocateEventId(),
            type: "node.updated" as const,
            threadId: input.threadId,
            runId: input.currentRun.id,
            nodeId: input.rootNode.id,
            providerInstanceId: input.currentRun.providerInstanceId,
            occurredAt: input.capturedAt,
            payload: {
              ...input.rootNode,
              status: "completed" as const,
              completedAt: input.capturedAt,
              checkpointScopeId: input.scope.id,
            },
          },
        ]),
  ];
});

const captureRootScopeWith = Effect.fnUntraced(function* (
  deps: {
    readonly checkpoints: GitTurnCheckpointService.GitTurnCheckpointService["Service"];
    readonly ids: IdAllocator.IdAllocatorV2["Service"];
  },
  context: {
    readonly threadId: ThreadId;
    readonly projectId: Parameters<
      GitTurnCheckpointService.GitTurnCheckpointService["Service"]["materializeBaselineStatus"]
    >[0]["projectId"];
    readonly run: ExecutionRun;
    readonly rootNode: ExecutionNode;
    readonly scope: ExecutionCheckpointScope;
    readonly sideChat: boolean;
    readonly preservedCheckpointOrdinals: ReadonlyArray<number>;
    readonly capturedAt: DateTime.Utc;
    readonly excludePaths: ReadonlyArray<string> | undefined;
  },
) {
  const { checkpoints, ids } = deps;
  const { run, rootNode, scope, sideChat, capturedAt, excludePaths } = context;
  const baselineOrdinalWithinScope = Math.max(0, run.ordinal - 1);
  const isPreserved = (ordinalWithinScope: number) =>
    context.preservedCheckpointOrdinals.includes(ordinalWithinScope);
  const materializeBaseline = (ordinalWithinScope: number) =>
    materializeScopeBaselineWith({ checkpoints, ids }, context, ordinalWithinScope);

  // Materializing a baseline waits on the folder's lock before the capture does.
  const capturesBeforeLock = yield* checkpoints.capturesSoFar(scope.cwd);
  const threadStartCheckpoint =
    baselineOrdinalWithinScope === 0 || isPreserved(0) ? null : yield* materializeBaseline(0);
  const baselineCheckpoint = isPreserved(baselineOrdinalWithinScope)
    ? null
    : yield* materializeBaseline(baselineOrdinalWithinScope);
  const id = yield* checkpointIdForScopeOrdinal(ids, {
    scopeId: scope.id,
    ordinalWithinScope: run.ordinal,
  });
  const parentCheckpointId =
    run.ordinal > 0
      ? yield* checkpointIdForScopeOrdinal(ids, {
          scopeId: scope.id,
          ordinalWithinScope: run.ordinal - 1,
        })
      : null;
  const snapshot = yield* checkpoints.captureTurnSnapshot({
    scopeId: scope.id,
    cwd: scope.cwd,
    ordinalWithinScope: run.ordinal,
    forceMissing: sideChat,
    capturesBeforeLock,
    projectId: context.projectId,
    threadId: context.threadId,
    ...(excludePaths === undefined ? {} : { excludePaths }),
  });
  const checkpoint = makeCheckpointRecord({
    id,
    scope,
    runId: run.id,
    nodeId: rootNode.id,
    parentCheckpointId,
    ordinalWithinScope: run.ordinal,
    appRunOrdinal: run.ordinal,
    ref: snapshot.ref,
    status: snapshot.status,
    files: snapshot.files,
    capturedAt,
  });
  return { threadStartCheckpoint, baselineCheckpoint, checkpoint };
});

const commitCapturedCheckpointsWith = Effect.fnUntraced(function* (
  deps: {
    readonly ids: IdAllocator.IdAllocatorV2["Service"];
    readonly projections: ProjectionStore.ProjectionStoreV2["Service"];
    readonly eventSink: EventSink.EventSinkV2["Service"];
    readonly threadCommands: ThreadCommandExecutor.ThreadCommandExecutor["Service"];
  },
  input: {
    readonly threadId: ThreadId;
    readonly run: ExecutionRun;
    readonly rootNode: ExecutionNode;
    readonly scope: ExecutionCheckpointScope;
    readonly providerThread: ExecutionProviderThread;
    readonly capturedAt: DateTime.Utc;
    readonly threadStartCheckpoint: ExecutionCheckpoint | null;
    readonly baselineCheckpoint: ExecutionCheckpoint | null;
    readonly checkpoint: ExecutionCheckpoint;
    readonly repositoryCaptures: ReadonlyArray<
      ReadonlyArray<{
        readonly scope: ExecutionCheckpointScope | null;
        readonly baseline: ExecutionCheckpoint | null;
        readonly checkpoint: ExecutionCheckpoint;
      }>
    >;
  },
) {
  const commandId = CommandId.make(`command:effect:checkpoint.capture:${input.run.id}`);
  // Stop and deletion may commit while Git captures; reread under their lock before finalizing.
  yield* deps.threadCommands.withLock(
    input.threadId,
    Effect.gen(function* () {
      const { runs } = yield* deps.projections.getThreadRecords(input.threadId, ["runs"], {
        runIds: [input.run.id],
      });
      const currentRun = runs[0];
      if (currentRun === undefined || currentRun.activeAttemptId !== input.run.activeAttemptId) {
        return;
      }
      const stoppedNow = currentRun.status === "interrupted" || currentRun.status === "cancelled";
      if (currentRun.status !== "waiting" && !stoppedNow) {
        return;
      }
      const events = yield* buildCheckpointCaptureCommitEvents(deps.ids, {
        commandId,
        threadId: input.threadId,
        currentRun,
        rootNode: input.rootNode,
        scope: input.scope,
        providerThread: input.providerThread,
        capturedAt: input.capturedAt,
        stoppedNow,
        threadStartCheckpoint: input.threadStartCheckpoint,
        baselineCheckpoint: input.baselineCheckpoint,
        checkpoint: input.checkpoint,
        repositoryCaptures: input.repositoryCaptures,
      });
      yield* deps.eventSink.commitCommand({
        commandId,
        threadId: input.threadId,
        commandType: "checkpoint.capture",
        acceptedAt: input.capturedAt,
        effects: [],
        events,
      });
    }),
  );
});

export const layer: Layer.Layer<
  CheckpointCaptureServiceV2,
  never,
  | GitTurnCheckpointService.GitTurnCheckpointService
  | EventSink.EventSinkV2
  | IdAllocator.IdAllocatorV2
  | ProjectionStore.ProjectionStoreV2
  | ThreadCommandExecutor.ThreadCommandExecutor
> = Layer.effect(
  CheckpointCaptureServiceV2,
  Effect.gen(function* () {
    const checkpoints = yield* GitTurnCheckpointService.GitTurnCheckpointService;
    const workspaceFoldersOpt = yield* Effect.serviceOption(WorkspaceFolders.WorkspaceFolders);
    const eventSink = yield* EventSink.EventSinkV2;
    const ids = yield* IdAllocator.IdAllocatorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;

    const execute = Effect.fn("orchestrationV2.checkpointCapture.execute")(function* (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly scopeId: CheckpointScopeId;
    }) {
      const context = yield* projections.getCheckpointCaptureContext(input.threadId, input);
      const { run, rootNode, scope, providerThread, preservedCheckpointOrdinals, sideChat } =
        context;
      // Stopped runs remain terminal; their checkpoint is the next message's rollback point.
      const stopped = run?.status === "interrupted" || run?.status === "cancelled";

      // A checkpoint on a settled run proves this at-least-once effect already committed.
      if (
        run !== undefined &&
        run.checkpointId !== null &&
        (run.status === "completed" || stopped)
      ) {
        return;
      }
      // Rollback uses the same lane and can precede a capture retry; preserve the restored workspace and discarded run.
      if (run?.status === "rolled_back") {
        return;
      }

      if (
        run === undefined ||
        (run.status !== "waiting" && !stopped) ||
        rootNode === undefined ||
        scope === undefined ||
        rootNode.checkpointScopeId !== scope.id ||
        providerThread === undefined
      ) {
        return yield* new CheckpointCaptureExecutionError({
          threadId: input.threadId,
          runId: input.runId,
          scopeId: input.scopeId,
          cause: "The persisted checkpoint capture target is incomplete or no longer waiting.",
        });
      }

      const capturedAt = yield* DateTime.now;
      const projectId = context.thread?.projectId ?? null;
      // The tracked Git folders the thread reaches now. One added since the turn began has no
      // baseline, so its first checkpoint lists no files; one removed is simply not captured.
      const repositoryScopes =
        sideChat ||
        context.thread === undefined ||
        context.thread.projectId === null ||
        Option.isNone(workspaceFoldersOpt)
          ? []
          : yield* loadRepositoryScopes({
              workspaceFolders: workspaceFoldersOpt.value,
              idAllocator: ids,
              rootScope: scope,
              ...context.thread,
              projectId: context.thread.projectId,
            });
      const nested =
        repositoryScopes.length === 0
          ? undefined
          : yield* checkpoints.nestedScopePaths([scope, ...repositoryScopes]);
      const recordedScopes = new Map(
        context.repositoryScopes.map((recorded) => [recorded.id, recorded]),
      );
      const [rootCapture, repositoryCaptures] = yield* Effect.all(
        [
          captureRootScopeWith(
            { checkpoints, ids },
            {
              threadId: input.threadId,
              projectId,
              run,
              rootNode,
              scope,
              sideChat,
              preservedCheckpointOrdinals,
              capturedAt,
              excludePaths: nested?.get(scope.id),
            },
          ),
          Effect.forEach(
            repositoryScopes,
            (prepared) =>
              captureRepositoryScopeWith(
                { checkpoints, ids },
                {
                  threadId: input.threadId,
                  projectId,
                  run,
                  rootNode,
                  capturedAt,
                  recordedScopes,
                  repositoryScopesWithBaseline: context.repositoryScopesWithBaseline,
                  nested,
                },
                prepared,
              ),
            { concurrency: REPOSITORY_CAPTURE_CONCURRENCY },
          ),
        ],
        { concurrency: 2 },
      );
      yield* commitCapturedCheckpointsWith(
        { ids, projections, eventSink, threadCommands },
        {
          threadId: input.threadId,
          run,
          rootNode,
          scope,
          providerThread,
          capturedAt,
          ...rootCapture,
          repositoryCaptures,
        },
      );
    });

    return CheckpointCaptureServiceV2.of({
      execute: Effect.fn("CheckpointCaptureServiceV2.execute")(function (input) {
        return execute(input).pipe(
          Effect.mapError((cause) =>
            isCheckpointCaptureExecutionError(cause)
              ? cause
              : new CheckpointCaptureExecutionError({ ...input, cause }),
          ),
        );
      }),
    });
  }),
);

function makeCheckpointTurnItem(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly run: ExecutionRun;
  readonly rootNode: ExecutionNode;
  readonly providerThread: ExecutionProviderThread;
  readonly checkpoint: ExecutionCheckpoint;
  readonly completedAt: DateTime.Utc;
}): ExecutionTurnItem {
  return {
    id: input.idAllocator.derive.turnItemFromProviderItem({
      driver: input.providerThread.driver,
      nativeItemId: `checkpoint:${input.checkpoint.id}`,
    }),
    threadId: input.run.threadId,
    runId: input.run.id,
    nodeId: input.rootNode.id,
    providerThreadId: input.providerThread.id,
    providerTurnId: input.rootNode.providerTurnId,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: input.run.ordinal * 100 + 99,
    status: "completed",
    title: null,
    startedAt: input.completedAt,
    completedAt: input.completedAt,
    updatedAt: input.completedAt,
    type: "checkpoint",
    checkpointId: input.checkpoint.id,
    scopeId: input.checkpoint.scopeId,
    files: input.checkpoint.files,
  };
}
