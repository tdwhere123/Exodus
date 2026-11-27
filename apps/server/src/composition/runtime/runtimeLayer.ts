import { PiAdapterV2Driver } from "@exodus/provider-pi/server";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ContextHandoffPort } from "../../execution/engine/continuity/ContextHandoffPort.ts";
import { StrictForkCutProvider } from "../../execution/engine/continuity/StrictForkCutProvider.ts";
import { TurnStartContextParticipant, TurnStartSettlementParticipant } from "../../execution/engine/execution/turn-start/turnStartParticipants.ts";
import { OutboxEffectHandlers } from "../../execution/engine/effects/outboxEffectHandlers.ts";
import { OUTBOX_EFFECT_TIMEOUT } from "../../execution/engine/effects/EffectExecutor.ts";
import { SnapshotPersonaVersions } from "../../execution/binding/executionSnapshots.ts";
import { WorkerSnapshotAccess } from "../../execution/context/turnSession.ts";
import { RichContentSources } from "../../content/rich/richContentSources.ts";
import { makeNativeForkSettlement } from "../../conversation/fork/forkNativeSettlement.ts";
import { prepareSegmentHandoffDelivery } from "../../conversation/handoff/handoffService.ts";
import { reserveHandoffDelivery, settleHandoffDelivery } from "../../conversation/handoff/handoffEvidence.ts";
import { makeRoomDeliveryDispatcher } from "../../conversation/room/delivery/roomDeliveryControl.ts";
import { readToolExecutionCaller } from "../../source/reader/personaAccess.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import { verifyWorkerSnapshotAccessInTx } from "../../work/result/workResultPublication.ts";
import { readWorkAttemptByChildThreadInTx, readWorkItemInTx } from "../../work/item/workStore.ts";
import * as ServerSettings from "../../host/settings/serverSettings.ts";
import { makeClearDeletedProjectOverrides } from "../../execution/provider/installation/ProjectSettingsOverrideSweep.ts";
import { makeDeleteProjectThread } from "../../execution/engine/commands/thread/ThreadDeletion.ts";
import { WorkspaceThreadRecords, WorkspaceThreadCommands, ProjectCommandPersistence } from "../../workspace/project/store/workspaceThreadPorts.ts";
import * as HostResources from "../../host/perception/telemetry/HostResources.ts";
import * as PhysicalResourceAdmission from "../../host/admission/resourceAdmission.ts";
import * as PhysicalResourceProjection from "../../host/admission/PhysicalResourceProjection.ts";
import * as WorktreeBranchSync from "../../execution/engine/threads/WorktreeBranchSync.ts";
import * as CommandAdmission from "../../execution/binding/CommandAdmission.ts";
import * as AccessHostPorts from "./accessHostPorts.ts";
import * as CommandDispatch from "./CommandDispatch.ts";
import * as WorkerReconciler from "../../work/attempt/workReconciler.ts";
import * as WorkerService from "../../work/item/workService.ts";
import * as SourceAuthorization from "../../access/disclosure/SourceAuthorization.ts";
import { fenceScheduledTaskTools } from "../../access/session/McpAccess.ts";
import { associateExecutionRun } from "../../execution/binding/executionSnapshots.ts";
import { invalidatePromotedScratchBindings } from "../../access/project-grants/scratchBindingPromotion.ts";
import { updateMainUserMessageSource } from "../../source/reader/mainMessageSources.ts";
import * as BotService from "../../bot/identity/BotService.ts";
import * as FormalSourceCatalog from "../../source/catalog/FormalSourceCatalog.ts";
import * as ChapterService from "../../conversation/chapter/chapterService.ts";
import { RichContentService } from "../../content/rich/richContentService.ts";
import * as ContextAssembler from "../../execution/context/ContextAssembler.ts";
import * as PersonaLoader from "../../bot/persona/service/personaLoader.ts";
import * as ForkService from "../../conversation/fork/forkService.ts";
import * as MainService from "../../conversation/main/MainService.ts";
import * as LifecycleService from "../../bot/lifecycle/lifecycleService.ts";
import * as MilestoneDeepLink from "../../observation/awareness/milestoneDeepLink.ts";
import { awaitStartupRecovery } from "../../execution/recovery/startupBarriers.ts";
import { ObservationExecutionAdmission } from "../../automation/delivery/observationExecution.ts";
import { layerAutomationGrants } from "../../automation/grant/automationGrants.ts";
import * as ObservationFactSinkLive from "../../observation/fact-sink/ObservationFactSinkLive.ts";
import * as ObservationFeedLive from "../../observation/feed/ObservationFeedLive.ts";
import { ScheduleDueHint } from "../../observation/subscription/ScheduleDueHint.ts";
import * as IssueTrackerBindings from "../../workspace/source-control/issue/IssueTrackerBindings.ts";
import * as RepositoryIdentityResolver from "../../workspace/project/store/RepositoryIdentityResolver.ts";
import * as WorkflowMilestoneFacts from "../../observation/fact-sink/workflowMilestoneFacts.ts";
import { Workflows } from "../../workflow/run/Workflows.ts";
import { layerObservationCrud } from "../../automation/rule/observationCrudService.ts";
import * as ObservationQuery from "../../observation/awareness/observationQuery.ts";
import * as PersonaDocuments from "../../bot/persona/storage/PersonaDocuments.ts";
import * as UsageAttribution from "../../execution/usage/UsageAttribution.ts";
import * as ExodusRuntimeAdapter from "../../conversation/main/ExodusRuntimeAdapter.ts";
import { RoomContextProvider } from "../../conversation/room/context/roomContextProvider.ts";
import * as RoomCrudService from "../../conversation/room/crud/roomCrudService.ts";
import * as RoomRecoveryService from "../../conversation/room/recovery/roomRecoveryService.ts";
import * as RoomEventObserver from "../../conversation/room/runtime/roomEventObserver.ts";
import * as CompactionSink from "../../conversation/segment/compactionSink.ts";
import * as TimelineQuery from "../../conversation/timeline/timelineQuery.ts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as UsageLimitRecoveryWorker from "../../execution/engine/reactions/UsageLimitRecoveryWorker.ts";
import * as Scheduler from "../../platform/clock/Scheduler.ts";
import * as DueHint from "../../platform/clock/DueHint.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as GitVcsDriver from "../../workspace/source-control/git/driver/GitVcsDriver.ts";
import * as McpSessionRegistry from "../../transport/mcp/server/McpSessionRegistry.ts";
import * as OrchestrationCommandReceipts from "../../platform/sqlite/OrchestrationCommandReceipts.ts";
import * as OrchestrationEventStore from "../../platform/sqlite/OrchestrationEventStore.ts";
import * as PreviewAgentActivity from "../../workspace/preview/session/PreviewAgentActivity.ts";
import * as TextGeneration from "../../execution/provider/text-generation/TextGeneration.ts";
import * as ProviderAuthService from "../../execution/provider/credentials/ProviderAuthService.ts";
import * as ProviderInstallationGate from "../../execution/provider/installation/ProviderInstallationGate.ts";
import * as ProjectService from "../../workspace/project/store/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../../workspace/project/worktrees/ProjectSetupScriptRunner.ts";
import * as PullRequestSharedObservation from "../../workspace/source-control/pull-request/observation/PullRequestSharedObservation.ts";
import * as ManagedProjectFolders from "../../workspace/project/store/ManagedProjectFolders.ts";
import * as CheckpointCaptureService from "../../execution/engine/checkpoints/CheckpointCaptureService.ts";
import * as CheckpointService from "../../execution/engine/checkpoints/CheckpointService.ts";
import * as CheckpointRollbackService from "../../execution/engine/checkpoints/CheckpointRollbackService.ts";
import * as CommandPolicy from "../../execution/engine/policy/CommandPolicy.ts";
import * as CommandReceiptStore from "../../execution/engine/journal/CommandReceiptStore.ts";
import * as ContextHandoffService from "../../execution/engine/continuity/ContextHandoffService.ts";
import * as EffectOutbox from "../../execution/engine/journal/EffectOutbox.ts";
import * as EffectWorker from "../../execution/engine/effects/EffectWorker.ts";
import * as EventSink from "../../execution/engine/commit/EventSink.ts";
import { EventSinkTransactionParticipants } from "../../execution/engine/commit/EventSinkParticipants.ts";
import * as ThreadViewers from "../../execution/engine/live/ThreadViewers.ts";
import * as EventStore from "../../execution/engine/journal/EventStore.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as Orchestrator from "../../execution/engine/commands/router/Orchestrator.ts";
import * as ProjectionStore from "../../execution/engine/projection/ProjectionStore.ts";
import * as ProjectionMaintenance from "../../execution/engine/projection/ProjectionMaintenance.ts";
import * as ProjectStore from "../../workspace/project/store/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../../execution/engine/sessions/ProviderAdapterRegistry.ts";
import * as ProviderContinuationRequests from "@exodus/provider-core/server/ProviderContinuationRequests";
import * as ProviderContinuationService from "../../execution/engine/reactions/ProviderContinuationService.ts";
import * as ThreadTitleRegenerationService from "../../execution/engine/reactions/ThreadTitleRegenerationService.ts";
import * as ProviderEventIngestor from "../../execution/engine/commit/ProviderEventIngestor.ts";
import * as ThreadCommandExecutor from "../../execution/engine/commit/ThreadCommandExecutor.ts";
import * as ProviderSessionManager from "../../execution/engine/sessions/ProviderSessionManager.ts";
import * as CommandOutputHub from "../../execution/engine/sessions/CommandOutputHub.ts";
import * as ProviderRuntimeRecoveryService from "../../execution/engine/reactions/ProviderRuntimeRecoveryService.ts";
import * as ProviderSwitchService from "../../execution/engine/sessions/ProviderSwitchService.ts";
import * as ProviderTurnControlService from "../../execution/engine/execution/ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "../../execution/engine/execution/ProviderTurnStartService.ts";
import { layerThreadWorktreeRestore } from "../../workspace/files/leases/restoreMissingWorktree.ts";
import * as RunExecutionService from "../../execution/engine/execution/RunExecutionService.ts";
import * as RunFinalizationService from "../../execution/engine/execution/RunFinalizationService.ts";
import * as RuntimePolicy from "../../execution/engine/projects/RuntimePolicy.ts";
import * as RuntimeRequestService from "../../execution/engine/execution/RuntimeRequestService.ts";
import * as ThreadManagementService from "../../execution/engine/threads/ThreadManagementService.ts";
import * as PeerLinks from "../../host/connection/peer/PeerLinks.ts";
import * as PeerMcpClient from "../../host/connection/peer/PeerMcpClient.ts";
import * as WorkflowRuntime from "../../workflow/run/WorkflowRuntime.ts";
import * as ThreadLaunchService from "../../execution/engine/threads/ThreadLaunchService.ts";
import * as ThreadForkService from "../../execution/engine/continuity/ThreadForkService.ts";
import * as TurnItemPositionStore from "../../execution/engine/journal/TurnItemPositionStore.ts";
import * as SecretRequests from "../../access/secrets/SecretRequests.ts";
import * as WorkspaceFolders from "../../workspace/files/fs/WorkspaceFolders.ts";
import { tryReserveOperationWorkspace } from "../../workspace/files/leases/workspaceLease.ts";
import * as TaskFolderStore from "../../workspace/files/fs/TaskFolderStore.ts";
import * as ServerOwnership from "../../host/connection/service/serverOwnership.ts";
import { layerSettingsDriverMetadata } from "../drivers/driverMetadata.ts";
import { layerProviderDrivers } from "../drivers/providerBuiltInDrivers.ts";
import { layerSecretProviderDrivers } from "../drivers/secretProviderDefinitions.ts";
import { layerObservationCollectors, layerObservationSources } from "../connectors/observationCollectors.ts";
import * as Migrations from "../startup/migrations/Migrations.ts";
import {
  layerBotLifecycleParticipants,
  layerWorkBotParticipant,
} from "./botLifecycleParticipants.ts";

const layerRuntimeDefaults = Layer.mergeAll(
  Migrations.layerSqliteMigrator,
  ServerOwnership.layerDatabaseOwnershipLock,
  layerSettingsDriverMetadata,
  layerProviderDrivers,
  layerSecretProviderDrivers,
);

export const layerEventInfrastructure = Layer.mergeAll(
  OrchestrationEventStore.layer,
  OrchestrationCommandReceipts.layer,
);

const layerWorkspaceFoldersProvided = WorkspaceFolders.layer.pipe(
  Layer.provide(Layer.merge(ProjectStore.layer, TaskFolderStore.layer)),
);

const layerRuntimePolicyProvided = RuntimePolicy.layerFromProjectStore.pipe(
  Layer.provide(layerWorkspaceFoldersProvided),
  Layer.provide(ProjectStore.layer),
);

const layerEventStoreProvided = EventStore.layerFromOrchestrationEventStore.pipe(
  Layer.provide(layerEventInfrastructure),
);
const layerCommandReceiptStoreProvided = CommandReceiptStore.layerFromApplicationReceipts.pipe(
  Layer.provide(layerEventInfrastructure),
);

const layerStores = Layer.mergeAll(
  layerEventInfrastructure,
  layerEventStoreProvided,
  ProjectionStore.layer,
  ProjectStore.layer,
  layerCommandReceiptStoreProvided,
  EffectOutbox.layer,
  TurnItemPositionStore.layer,
);

// The server provides this same layer to thread subscriptions; memoized, they share one registry.
export const layerEventSink = EventSink.layerFromStores.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerStores,
      ThreadViewers.layer,
      Layer.succeed(EventSinkTransactionParticipants, {
        onEventApplied: updateMainUserMessageSource,
        onCommandExecutionAssociate: Effect.fn(
          "EventSinkTransactionParticipants.onCommandExecutionAssociate",
        )((sql, execution) =>
          associateExecutionRun(execution).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
        ),
        onProjectPromoted: Effect.fn("EventSinkTransactionParticipants.onProjectPromoted")(
          (sql, threadId, commandId, acceptedAt) =>
            invalidatePromotedScratchBindings(threadId, commandId, acceptedAt).pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
            ),
        ),
      }),
    ),
  ),
);
const layerProjectionMaintenanceProvided = ProjectionMaintenance.layer.pipe(
  Layer.provide(layerStores),
);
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

export const layerProjectService = ProjectService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      ProjectStore.layer,
      layerWorkspaceThreadRecords,
      layerProjectCommandPersistence.pipe(
        Layer.provide(
          Layer.mergeAll(ProjectionStore.layer, layerEventSink, IdAllocator.layer, ThreadCommandExecutor.layer),
        ),
      ),
      IdAllocator.layer,
    ),
  ),
);
export const layerManagedProjectFoldersProvided = ManagedProjectFolders.layer.pipe(
  Layer.provide(layerProjectService),
);
export const layerPersonaDocuments = PersonaDocuments.initializedLayer;

export const layerSnapshotPersonaVersions = Layer.effect(
  SnapshotPersonaVersions,
  PersonaDocuments.PersonaDocuments,
);

const layerCommandAdmission = CommandAdmission.layer.pipe(
  Layer.provide(layerStores),
  Layer.provide(layerSnapshotPersonaVersions.pipe(Layer.provide(layerPersonaDocuments))),
);

export const layerSourceAccessLookupPortProvided =
  AccessHostPorts.layerSourceAccessLookupPort.pipe(
    Layer.provide(Layer.merge(layerCommandAdmission, layerManagedProjectFoldersProvided)),
  );

export const layerSourceAuthorization = Layer.effect(
  SourceAuthorization.SourceAuthorization,
  Effect.gen(function* () {
    const service = yield* SourceAuthorization.SourceAuthorization;
    return SourceAuthorization.SourceAuthorization.of({
      ...service,
      readAuthorizedToolIds: Effect.fn("SourceAuthorization.readAuthorizedToolIds")((credential) =>
        fenceScheduledTaskTools(service, credential),
      ),
    });
  }),
).pipe(
  Layer.provide(
    SourceAuthorization.layer.pipe(Layer.provide(layerSourceAccessLookupPortProvided)),
  ),
);

export const layerRichContentSources = Layer.succeed(RichContentSources, {
  readToolExecutionCaller,
  lookupFormalSource,
  readWorkAttemptByChildThread: readWorkAttemptByChildThreadInTx,
});

export const layerWorkerSnapshotAccess = Layer.succeed(WorkerSnapshotAccess, {
  verify: Effect.fn("WorkerSnapshotAccess.verify")(
    function* (sql, threadId, now) {
      const attempt = yield* readWorkAttemptByChildThreadInTx(threadId);
      if (attempt === undefined) return false;
      const workItem = yield* readWorkItemInTx(attempt.workItemId);
      if (workItem === undefined) return false;
      return yield* verifyWorkerSnapshotAccessInTx({ workItem, attempt, now });
    },
    (effect, sql) => effect.pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.orElseSucceed(() => false),
    ),
  ),
});

export const layerContextAssembler = ContextAssembler.layer.pipe(
  Layer.provide(PersonaLoader.layer),
  Layer.provide(SecureRandom.layerWebCrypto),
  Layer.provide(layerPersonaDocuments),
  Layer.provide(layerSourceAuthorization),
);

const layerProviderEventIngestorProvided = ProviderEventIngestor.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerEventSink,
      IdAllocator.layer,
      ProjectionStore.layer,
      ThreadCommandExecutor.layer,
      GitVcsDriver.layer,
    ),
  ),
);

const layerCheckpointServiceProvided = CheckpointService.layer.pipe(
  Layer.provide(Layer.merge(IdAllocator.layer, layerWorkspaceFoldersProvided)),
);
const layerContextHandoffServiceProvided = ContextHandoffService.layer.pipe(
  Layer.provide(IdAllocator.layer),
);

const layerProviderSwitchServiceProvided = ProviderSwitchService.layer.pipe(
  Layer.provide(ProviderAdapterRegistry.layerFromProviderInstanceRegistry),
);

const layerCommandOutputHubProvided = CommandOutputHub.layer.pipe(
  Layer.provide(Layer.merge(layerEventSink, ProjectionStore.layer)),
);

const layerProviderSessionManagerProvided = ProviderSessionManager.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerCommandOutputHubProvided,
      ProviderAdapterRegistry.layerFromProviderInstanceRegistry,
      layerEventSink,
      IdAllocator.layer,
      McpSessionRegistry.layerProviderMcpCredentialPort,
      layerProviderEventIngestorProvided,
      ProjectionStore.layer,
      ProviderInstallationGate.layer,
    ),
  ),
);

const layerProviderAuthServiceProvided = ProviderAuthService.layer.pipe(
  Layer.provide(Layer.merge(ProjectionStore.layer, layerProviderSessionManagerProvided)),
);

const layerRunExecutionServiceProvided = RunExecutionService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      PreviewAgentActivity.layer,
      layerCheckpointServiceProvided,
      layerEventSink,
      IdAllocator.layer,
      McpSessionRegistry.layerProviderMcpCredentialPort,
      layerProviderEventIngestorProvided,
      TurnItemPositionStore.layer,
      ThreadCommandExecutor.layer,
    ),
  ),
);

const layerRoomContextProvider = RoomContextProvider.layer.pipe(
  Layer.provide(layerSourceAuthorization),
);

export const layerContextHandoffPort = Layer.effect(
  ContextHandoffPort,
  Effect.gen(function* () {
    const authorization = yield* SourceAuthorization.SourceAuthorization;
    const sql = yield* SqlClient.SqlClient;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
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
        }).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(SourceAuthorization.SourceAuthorization, authorization),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        );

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

export const layerStrictForkCutProvider = Layer.succeed(StrictForkCutProvider, {
  proveStrictForkCut: PiAdapterV2Driver.proveStrictForkCut,
});

const layerProviderTurnStartServiceProvided = ProviderTurnStartService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerContextHandoffServiceProvided,
      layerTurnStartSettlement.pipe(
        Layer.provide(Layer.merge(layerEventSink, layerEventInfrastructure)),
      ),
      layerEventSink,
      IdAllocator.layer,
      ProjectionStore.layer,
      layerProviderSessionManagerProvided,
      layerProviderAuthServiceProvided,
      layerRunExecutionServiceProvided,
      layerRuntimePolicyProvided,
      TurnItemPositionStore.layer,
    ),
  ),
);

const layerProviderTurnControlServiceProvided = ProviderTurnControlService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(layerEventSink, ProjectionStore.layer, layerProviderSessionManagerProvided),
  ),
);
const layerRuntimeRequestServiceProvided = RuntimeRequestService.layer.pipe(
  Layer.provide(Layer.merge(ProjectionStore.layer, layerProviderSessionManagerProvided)),
);
const layerCheckpointRollbackServiceProvided = CheckpointRollbackService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      ProjectStore.layer,
      layerCheckpointServiceProvided,
      layerEventSink,
      IdAllocator.layer,
      ProjectionStore.layer,
      layerProviderSessionManagerProvided,
      ThreadCommandExecutor.layer,
      layerRuntimePolicyProvided,
    ),
  ),
);
const layerCheckpointCaptureServiceProvided = CheckpointCaptureService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerCheckpointServiceProvided,
      layerEventSink,
      IdAllocator.layer,
      ProjectionStore.layer,
      ThreadCommandExecutor.layer,
    ),
  ),
);
const layerRunFinalizationServiceProvided = RunFinalizationService.layer.pipe(
  Layer.provide(Layer.merge(layerCheckpointCaptureServiceProvided, ProjectionStore.layer)),
);

const layerOrchestratorProvided = Orchestrator.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerCheckpointServiceProvided,
      CommandPolicy.layer,
      layerStores,
      layerEventSink,
      layerCommandReceiptStoreProvided,
      layerContextHandoffServiceProvided,
      IdAllocator.layer,
      ProjectStore.layer,
      TaskFolderStore.layer,
      ProviderAdapterRegistry.layerFromProviderInstanceRegistry,
      // Reuse the continuation worker's layer reference so memoization shares one request queue.
      ProviderContinuationRequests.layer,
      layerProviderEventIngestorProvided,
      layerRuntimePolicyProvided,
      layerProviderSessionManagerProvided,
      layerProviderSwitchServiceProvided,
      layerRunExecutionServiceProvided,
      ThreadForkService.layer.pipe(Layer.provide(layerStrictForkCutProvider)),
    ),
  ),
);

export const layerThreadManagementProvided = ThreadManagementService.layerWithWorktreeRestore.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerOrchestratorProvided,
      layerCommandReceiptStoreProvided,
      layerProviderSessionManagerProvided,
      layerThreadWorktreeRestore,
    ),
  ),
);
const layerWorkspaceThreadCommands = Layer.effect(
  WorkspaceThreadCommands,
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const engine = yield* Orchestrator.OrchestratorV2;
    return {
      getThreadShell: threads.getThreadShell,
      getShellSnapshot: threads.getShellSnapshot,
      linkCreatedPullRequest: Effect.fn("WorkspaceThreadCommands.linkCreatedPullRequest")(
        (command) => engine.dispatch(command).pipe(Effect.asVoid),
      ),
    };
  }),
).pipe(Layer.provide(Layer.merge(layerThreadManagementProvided, layerOrchestratorProvided)));

const layerPhysicalAdmission = PhysicalResourceAdmission.layer.pipe(
  Layer.provide(
    Layer.merge(
      HostResources.layer,
      Layer.succeed(
        PhysicalResourceAdmission.OperationWorkspaceReservation,
        tryReserveOperationWorkspace,
      ),
    ),
  ),
);
const layerPhysicalResourceProjection = PhysicalResourceProjection.layer.pipe(
  Layer.provide(Layer.merge(layerPhysicalAdmission, HostResources.layer)),
);
export const layerProjectSetupScriptRunner = ProjectSetupScriptRunner.layer.pipe(
  Layer.provide(layerPhysicalAdmission),
  Layer.provide(layerProjectService),
  // Whether a thread came from a linked environment, which skips setup.
  Layer.provide(layerWorkspaceThreadRecords),
);
export const layerThreadLaunchProvided = ThreadLaunchService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerProjectSetupScriptRunner,
      layerManagedProjectFoldersProvided,
      layerThreadManagementProvided,
      layerCommandReceiptStoreProvided,
      layerEventSink,
      IdAllocator.layer,
    ).pipe(Layer.provideMerge(layerProjectService)),
  ),
);
export const layerSecretRequestsProvided = SecretRequests.layer.pipe(
  Layer.provide(
    AccessHostPorts.layerSecretRequestThreadPort.pipe(
      Layer.provide(layerThreadManagementProvided),
    ),
  ),
);
const layerProviderContinuationWorkerProvided = ProviderContinuationService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      ProviderContinuationRequests.layer,
      layerThreadManagementProvided,
      IdAllocator.layer,
    ),
  ),
);
const layerThreadTitleRegenerationProvided = ThreadTitleRegenerationService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerThreadManagementProvided,
      ProjectStore.layer,
      TextGeneration.layer.pipe(Layer.provide(ProviderInstallationGate.layer)),
    ),
  ),
);
const layerWorkerReconciler = WorkerReconciler.layer.pipe(
  Layer.provide(
    Layer.mergeAll(layerThreadManagementProvided, layerEventInfrastructure, layerWorkBotParticipant),
  ),
);
export const layerOutboxEffectHandlers = Layer.effect(
  OutboxEffectHandlers,
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const worker = Option.getOrUndefined(yield* Effect.serviceOption(WorkerReconciler.WorkReconciler));
    return {
      dispatchWorker: worker?.dispatch,
      dispatchRoom: yield* makeRoomDeliveryDispatcher(threads.dispatch, OUTBOX_EFFECT_TIMEOUT),
    };
  }),
);

const layerEffectExecutorProvided = EffectWorker.layerExecutor.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerOrchestratorProvided,
      layerRunFinalizationServiceProvided,
      layerCheckpointRollbackServiceProvided,
      layerProviderSessionManagerProvided,
      layerProviderTurnControlServiceProvided,
      layerProviderTurnStartServiceProvided,
      layerRuntimeRequestServiceProvided,
      layerThreadTitleRegenerationProvided,
      layerThreadManagementProvided,
      layerOutboxEffectHandlers.pipe(
        Layer.provide(
          Layer.mergeAll(layerThreadManagementProvided, layerWorkerReconciler, layerEventInfrastructure),
        ),
      ),
      ProjectionStore.layer,
    ),
  ),
);
const layerEffectWorkerProvided = EffectWorker.layer.pipe(
  Layer.provide(Layer.merge(layerStores, layerEffectExecutorProvided)),
);
const layerProviderRuntimeRecoveryProvided = ProviderRuntimeRecoveryService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerEffectWorkerProvided,
      layerStores,
      layerEventSink,
      IdAllocator.layer,
      ProjectionStore.layer,
    ),
  ),
);

export const layer = Layer.mergeAll(
  layerCommandOutputHubProvided,
  layerOrchestratorProvided,
  layerThreadManagementProvided,
  layerEffectWorkerProvided,
  layerProviderSessionManagerProvided,
  layerProviderAuthServiceProvided,
  layerProviderRuntimeRecoveryProvided,
  layerProjectionMaintenanceProvided,
);

const layerCommandHandlers = CommandDispatch.layerCommandHandlers.pipe(
  Layer.provide(layerPersonaDocuments),
);
const layerWorkService = WorkerService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerCommandAdmission,
      layerWorkBotParticipant,
      layerThreadManagementProvided,
      layerRuntimePolicyProvided,
      ProjectStore.layer,
    ),
  ),
);
const layerForkService = ForkService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerCommandAdmission,
      layerOrchestratorProvided,
      layerThreadManagementProvided,
      layerSourceAuthorization,
      layerManagedProjectFoldersProvided,
      layerRuntimePolicyProvided,
    ),
  ),
);
const layerRoomDeliveryDispatch = CommandDispatch.layerRoomDeliveryDispatch.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerCommandAdmission,
      layerThreadManagementProvided,
      layerRuntimePolicyProvided,
      ProjectStore.layer,
    ),
  ),
);
const layerLifecycleService = LifecycleService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerCommandAdmission,
      layerPersonaDocuments,
      layerBotLifecycleParticipants,
      layerProviderSessionManagerProvided,
      layerThreadManagementProvided,
      layerEventSink,
      layerEventInfrastructure,
      ProjectionStore.layer,
      RichContentService.layer,
      IdAllocator.layer,
    ),
  ),
);
const layerExodusRuntimeAdapter = ExodusRuntimeAdapter.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerCommandAdmission,
      layerThreadManagementProvided,
      layerRuntimePolicyProvided,
      layerWorkspaceFoldersProvided,
      ProjectStore.layer,
    ),
  ),
);
const layerAutomationGrantsProvided = layerAutomationGrants.pipe(
  Layer.provide(Layer.merge(layerCommandAdmission, layerEventInfrastructure)),
);
const layerObservationCrudProvided = layerObservationCrud.pipe(
  Layer.provide(Layer.merge(layerCommandAdmission, layerEventInfrastructure)),
);
const layerCommandDispatcher = CommandDispatch.layerCommandDispatcher.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerCommandAdmission,
      layerCommandHandlers,
      layerBotLifecycleParticipants,
      layerExodusRuntimeAdapter,
      layerWorkService,
      layerForkService,
      layerLifecycleService,
      layerRoomDeliveryDispatch,
      RichContentService.layer,
      layerAutomationGrantsProvided,
      layerObservationCrudProvided,
    ),
  ),
);
const layerExodusMain = MainService.layer.pipe(
  Layer.provideMerge(layerExodusRuntimeAdapter),
  Layer.provide(layerCommandDispatcher),
);

const layerWorkflowsProvided = WorkflowRuntime.layer.pipe(
  Layer.provide(
    Layer.mergeAll(layerThreadManagementProvided, layerWorkService).pipe(
      Layer.provideMerge(layerProjectService),
    ),
  ),
  // Layers memoize by reference, so these are the links Settings and agents use.
  Layer.provide(PeerMcpClient.layer.pipe(Layer.provideMerge(PeerLinks.layer))),
  Layer.provide(WorkflowMilestoneFacts.layer),
  Layer.provide(layerEventInfrastructure),
);
export const layerObservationExecutionAdmission = Layer.effect(
  ObservationExecutionAdmission,
  Effect.gen(function* () {
    const work = yield* WorkerService.WorkService;
    const workflows = yield* Workflows;
    return { work: { startWorker: work.startWorker }, workflows: { start: workflows.start } };
  }),
).pipe(Layer.provide(Layer.merge(layerWorkflowsProvided, layerWorkService)));
const layerStartupScheduler = Layer.effect(
  Scheduler.Scheduler,
  Effect.gen(function* () {
    const admission = yield* PhysicalResourceAdmission.PhysicalResourceAdmission;
    yield* admission.reconcileStartup();
    const scheduler = yield* Scheduler.Scheduler;
    return Scheduler.Scheduler.of({
      register: Effect.fn("Scheduler.registerAfterRecovery")(
        <E, R>(name: string, runDueWork: Effect.Effect<void, E, R>) =>
          scheduler.register(name, awaitStartupRecovery.pipe(Effect.andThen(runDueWork))),
      ),
    });
  }),
).pipe(Layer.provide(Layer.merge(Scheduler.layer, layerPhysicalAdmission)));

const layerCoreRuntimeServices = Layer.mergeAll(
  layerEventSink,
  IdAllocator.layer,
  ProviderAdapterRegistry.layerFromProviderInstanceRegistry,
  ThreadCommandExecutor.layer,
);
const layerScheduleDueHint = Layer.sync(ScheduleDueHint, DueHint.make);
const layerObservationStreamSinks = Layer.merge(
  ObservationFactSinkLive.layer,
  ObservationFeedLive.layer,
);

/**
 * Shared runtime infrastructure required across core Exodus layers and optional
 * composition extensions. Exporting one transformer ensures Effect layer memoization
 * reuses singletons (scheduler, due hints, project service, event sink) everywhere.
 */
export const withRuntimeInfrastructure = <A, E, R>(target: Layer.Layer<A, E, R>) =>
  target.pipe(
    // Thread commands memoize thread management, the orchestrator, and provider sessions.
    // Build them after source authorization and the turn ports are in context.
    Layer.provideMerge(layerWorkspaceThreadCommands),
    Layer.provideMerge(layerTurnStartContext),
    Layer.provideMerge(layerContextHandoffPort),
    Layer.provideMerge(layerRoomContextProvider),
    Layer.provideMerge(layerSourceAuthorization),
    Layer.provideMerge(layerSourceAccessLookupPortProvided),
    Layer.provideMerge(AccessHostPorts.layerMcpObservationRuleAuthorizer),
    Layer.provideMerge(layerContextAssembler),
    Layer.provideMerge(layerSnapshotPersonaVersions.pipe(Layer.provide(layerPersonaDocuments))),
    Layer.provideMerge(layerRichContentSources),
    Layer.provideMerge(layerWorkerSnapshotAccess),
    Layer.provideMerge(layerManagedProjectFoldersProvided),
    Layer.provideMerge(layerProjectService),
    Layer.provideMerge(layerRuntimePolicyProvided),
    Layer.provideMerge(ProjectStore.layer),
    // External session imports share the live orchestration services, including its thread locks.
    Layer.provideMerge(layerCoreRuntimeServices),
    Layer.provideMerge(layerStartupScheduler),
  ).pipe(
    Layer.provide(layerScheduleDueHint),
    Layer.provideMerge(layerObservationStreamSinks),
    Layer.provideMerge(layerObservationSources),
    Layer.provideMerge(layerBotLifecycleParticipants),
    Layer.provideMerge(layerWorkBotParticipant),
    Layer.provideMerge(layerEventInfrastructure),
    Layer.provideMerge(layerRuntimeDefaults),
  );

export const layerProduction = Layer.mergeAll(
  layerPhysicalAdmission,
  layerPhysicalResourceProjection,
  layerCommandAdmission,
  layerPersonaDocuments,
  layerCommandHandlers,
  layerLifecycleService,
  layerRoomDeliveryDispatch,
  RoomCrudService.layer.pipe(Layer.provide(layerThreadManagementProvided)),
  RoomRecoveryService.layer.pipe(
    Layer.provide(Layer.merge(EffectOutbox.layer, layerThreadManagementProvided)),
  ),
  RoomEventObserver.layer,
  ChapterService.layer,
  TimelineQuery.layer,
  CompactionSink.layer.pipe(Layer.provide(ChapterService.layer)),
  layerWorkService,
  layerWorkerReconciler,
  layerForkService,
  layerCommandDispatcher,
  layerExodusMain,
  BotService.layer.pipe(Layer.provide(layerPersonaDocuments)),
  RichContentService.layer,
  MilestoneDeepLink.layer,
  ObservationQuery.layer,
  FormalSourceCatalog.layer,
  layerObservationExecutionAdmission,
  layerAutomationGrantsProvided,
  layerObservationCrudProvided,
  WorktreeBranchSync.layer.pipe(
    Layer.provide(Layer.merge(layerThreadManagementProvided, ProjectionStore.layer)),
  ),
  layer,
  layerThreadLaunchProvided,
  layerThreadManagementProvided,
  layerWorkflowsProvided,
  layerSecretRequestsProvided,
  // Both PR reactors and the mutation coordinator receive this production context.
  PullRequestSharedObservation.layer,
  UsageAttribution.layer,
  UsageLimitRecoveryWorker.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        ProjectionStore.layer,
        layerThreadManagementProvided,
        layerOrchestratorProvided,
      ),
    ),
  ),
  layerProviderContinuationWorkerProvided,
  layerObservationCollectors.pipe(
    Layer.provide(Layer.mergeAll(
      layerPhysicalResourceProjection,
      IssueTrackerBindings.layer,
      RepositoryIdentityResolver.layer,
    )),
  ),
  EffectOutbox.layerPruneWorker.pipe(Layer.provide(EffectOutbox.layer)),
).pipe(withRuntimeInfrastructure);
