import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as SourceAuthorization from "../../access/disclosure/SourceAuthorization.ts";
import * as PersonaDocuments from "../../bot/persona/storage/PersonaDocuments.ts";
import { RichContentSources } from "../../content/rich/richContentSources.ts";
import { makeNativeForkSettlement } from "../../conversation/fork/forkNativeSettlement.ts";
import {
  reserveHandoffDelivery,
  settleHandoffDelivery,
} from "../../conversation/handoff/handoffEvidence.ts";
import { prepareSegmentHandoffDelivery } from "../../conversation/handoff/handoffService.ts";
import { RoomContextProvider } from "../../conversation/room/context/roomContextProvider.ts";
import { makeRoomDeliveryDispatcher } from "../../conversation/room/delivery/roomDeliveryControl.ts";
import { SnapshotPersonaVersions } from "../../execution/binding/executionSnapshots.ts";
import { WorkerSnapshotAccess } from "../../execution/context/turnSession.ts";
import { makeDeleteProjectThread } from "../../execution/engine/commands/thread/ThreadDeletion.ts";
import * as EventSink from "../../execution/engine/commit/EventSink.ts";
import * as ThreadCommandExecutor from "../../execution/engine/commit/ThreadCommandExecutor.ts";
import { ContextHandoffPort } from "../../execution/engine/continuity/ContextHandoffPort.ts";
import { OUTBOX_EFFECT_TIMEOUT } from "../../execution/engine/effects/EffectExecutor.ts";
import {
  OutboxEffectHandlers,
  RichContinuationPort,
} from "../../execution/engine/effects/outboxEffectHandlers.ts";
import {
  TurnStartContextParticipant,
  TurnStartSettlementParticipant,
} from "../../execution/engine/execution/turn-start/turnStartParticipants.ts";
import * as ProjectionStore from "../../execution/engine/projection/ProjectionStore.ts";
import * as ThreadManagementService from "../../execution/engine/threads/ThreadManagementService.ts";
import { makeClearDeletedProjectOverrides } from "../../execution/provider/installation/ProjectSettingsOverrideSweep.ts";
import * as ServerSettings from "../../host/settings/serverSettings.ts";
import { readToolExecutionCaller } from "../../source/reader/personaAccess.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import * as WorkerReconciler from "../../work/attempt/workReconciler.ts";
import { readWorkAttemptByChildThreadInTx, readWorkItemInTx } from "../../work/item/workStore.ts";
import { verifyWorkerSnapshotAccessInTx } from "../../work/result/workResultPublication.ts";
import {
  ProjectCommandPersistence,
  WorkspaceThreadRecords,
} from "../../workspace/project/store/workspaceThreadPorts.ts";

export const layerWorkspaceThreadRecords = Layer.effect(
  WorkspaceThreadRecords,
  ProjectionStore.ProjectionStoreV2,
).pipe(Layer.provide(ProjectionStore.layer));

export const layerProjectCommandPersistence = Layer.effect(
  ProjectCommandPersistence,
  Effect.gen(function* () {
    const threadProjections = yield* ProjectionStore.ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    return {
      commitProjectCommand: eventSink.commitProjectCommand,
      commitRejectedProjectCommand: eventSink.commitRejectedProjectCommand,
      deleteChildThread: makeDeleteProjectThread({
        threadProjections,
        eventSink,
        idAllocator,
        threadCommands,
      }),
      clearProjectSettingsOverrides: makeClearDeletedProjectOverrides(serverSettings),
    } satisfies ProjectCommandPersistence["Service"];
  }),
);

export const layerSnapshotPersonaVersions = Layer.effect(
  SnapshotPersonaVersions,
  PersonaDocuments.PersonaDocuments,
);

export const layerRichContentSources = Layer.succeed(RichContentSources, {
  readToolExecutionCaller,
  lookupFormalSource,
  readWorkAttemptByChildThread: readWorkAttemptByChildThreadInTx,
});

export const layerWorkerSnapshotAccess = Layer.succeed(WorkerSnapshotAccess, {
  verify: Effect.fn("WorkerSnapshotAccess.verify")(
    function* (_sql, threadId, now) {
      const attempt = yield* readWorkAttemptByChildThreadInTx(threadId);
      if (attempt === undefined) return false;
      const workItem = yield* readWorkItemInTx(attempt.workItemId);
      if (workItem === undefined) return false;
      return yield* verifyWorkerSnapshotAccessInTx({ workItem, attempt, now });
    },
    (effect, sql) =>
      effect.pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.orElseSucceed(() => false),
      ),
  ),
});

export const layerContextHandoffPort = Layer.effect(
  ContextHandoffPort,
  Effect.gen(function* () {
    const authorization = yield* SourceAuthorization.SourceAuthorization;
    const sql = yield* SqlClient.SqlClient;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const services = Context.make(SqlClient.SqlClient, sql).pipe(
      Context.add(SourceAuthorization.SourceAuthorization, authorization),
      Context.add(FileSystem.FileSystem, fileSystem),
      Context.add(Path.Path, path),
    );
    return ContextHandoffPort.of({
      forTurn: ({ snapshot, threadId, runId }) => {
        type PreparedHandoff = Effect.Success<
          ReturnType<typeof prepareSegmentHandoffDelivery>
        >["handoffs"][number];
        let handoffs: ReadonlyArray<PreparedHandoff> = [];
        const prepareReferences = Effect.gen(function* () {
          const caller = yield* authorization.readLiveCallerByThread(threadId);
          if (
            caller?.bindingId !== snapshot.bindingId ||
            (caller.kind !== "bot_main" && caller.kind !== "bot_fork")
          ) {
            return [];
          }
          const prepared = yield* prepareSegmentHandoffDelivery(caller, runId, snapshot);
          handoffs = prepared.handoffs;
          return prepared.references;
        }).pipe(Effect.provideContext(services));

        return {
          prepareReferences,
          reserve: (assemblyId) =>
            Effect.suspend(() =>
              reserveHandoffDelivery(snapshot.bindingId, runId, assemblyId, handoffs),
            ).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
          settle: Effect.suspend(() => settleHandoffDelivery(runId, handoffs)).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
          ),
        };
      },
    });
  }),
);

export const layerTurnStartSettlement = Layer.effect(
  TurnStartSettlementParticipant,
  Effect.flatMap(EventSink.EventSinkV2, makeNativeForkSettlement),
);

export const layerTurnStartContext = Layer.effect(TurnStartContextParticipant, RoomContextProvider);

export const layerOutboxEffectHandlers = Layer.effect(
  OutboxEffectHandlers,
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const worker = Option.getOrUndefined(
      yield* Effect.serviceOption(WorkerReconciler.WorkReconciler),
    );
    return {
      dispatchWorker: worker?.dispatch,
      dispatchRichContinuation: yield* RichContinuationPort,
      dispatchRoom: yield* makeRoomDeliveryDispatcher(threads.dispatch, OUTBOX_EFFECT_TIMEOUT),
    };
  }),
);
