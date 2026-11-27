import * as HostResources from "../../resourceTelemetry/HostResources.ts";
import * as PhysicalResourceAdmission from "../process/resourceAdmission.ts";
import * as PhysicalResourceProjection from "../process/PhysicalResourceProjection.ts";
import * as WorktreeBranchSync from "../../orchestration-v2/threads/WorktreeBranchSync.ts";
import * as CommandAdmission from "../../exodus/admission/CommandAdmission.ts";
import * as CommandDispatch from "../../exodus/admission/CommandDispatch.ts";
import * as WorkerReconciler from "../../exodus/work/workReconciler.ts";
import * as WorkerService from "../../exodus/work/workService.ts";
import * as SourceAuthorization from "../../exodus/authorization/SourceAuthorization.ts";
import { fenceScheduledTaskTools } from "../../exodus/authorization/McpAccess.ts";
import { associateExecutionRun } from "../../exodus/runtime/executionSnapshots.ts";
import { invalidatePromotedScratchBindings } from "../../exodus/authorization/scratchBindingPromotion.ts";
import { updateMainUserMessageSource } from "../../exodus/sources/mainMessageSources.ts";
import * as BotService from "../../exodus/bots/BotService.ts";
import * as FormalSourceCatalog from "../../exodus/experience/FormalSourceCatalog.ts";
import * as ChapterService from "../../exodus/chapters/chapterService.ts";
import { RichContentService } from "../../exodus/rich-content/richContentService.ts";
import * as ContextAssembler from "../../exodus/context/ContextAssembler.ts";
import * as PersonaLoader from "../../exodus/context/personaLoader.ts";
import * as ForkService from "../../exodus/fork/forkService.ts";
import * as MainService from "../../exodus/main/MainService.ts";
import * as LifecycleService from "../../exodus/lifecycle/lifecycleService.ts";
import * as MilestoneDeepLink from "../../exodus/notifications/milestoneDeepLink.ts";
import { awaitStartupRecovery } from "../../exodus/recovery/startupBarriers.ts";
import { ObservationExecutionAdmission } from "../../exodus/observation/observationExecution.ts";
import { layerAutomationGrants } from "../../exodus/observation/automationGrants.ts";
import * as ObservationFactSinkLive from "../../exodus/observation/core/ObservationFactSinkLive.ts";
import * as ObservationFeedLive from "../../exodus/observation/core/ObservationFeedLive.ts";
import { ScheduleDueHint } from "../../exodus/observation/core/ScheduleDueHint.ts";
import * as IssueTrackerBindings from "../../persistence/IssueTrackerBindings.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import * as WorkflowMilestoneFacts from "../../exodus/observation/core/workflowMilestoneFacts.ts";
import { Workflows } from "../../workflows/Workflows.ts";
import { layerObservationCrud } from "../../exodus/observation/crud/observationCrudService.ts";
import * as ObservationQuery from "../../exodus/observation/observationQuery.ts";
import * as PersonaDocuments from "../../exodus/persona/PersonaDocuments.ts";
import * as UsageAttribution from "../../exodus/usage/UsageAttribution.ts";
import * as ExodusRuntimeAdapter from "../../exodus/runtime/ExodusRuntimeAdapter.ts";
import { RoomContextProvider } from "../../exodus/rooms/context/roomContextProvider.ts";
import * as RoomCrudService from "../../exodus/rooms/crud/roomCrudService.ts";
import * as RoomRecoveryService from "../../exodus/rooms/recovery/roomRecoveryService.ts";
import * as RoomEventObserver from "../../exodus/rooms/runtime/roomEventObserver.ts";
import * as CompactionSink from "../../exodus/segments/compactionSink.ts";
import * as TimelineQuery from "../../exodus/timeline/timelineQuery.ts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as UsageLimitRecoveryWorker from "../../orchestration-v2/reactions/UsageLimitRecoveryWorker.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import * as DueHint from "../../scheduling/DueHint.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as McpSessionRegistry from "../../mcp/McpSessionRegistry.ts";
import * as OrchestrationCommandReceipts from "../../persistence/OrchestrationCommandReceipts.ts";
import * as OrchestrationEventStore from "../../persistence/OrchestrationEventStore.ts";
import * as PreviewAgentActivity from "../../preview/PreviewAgentActivity.ts";
import * as TextGeneration from "../../textGeneration/TextGeneration.ts";
import * as ProviderAuthService from "../../provider/credentials/ProviderAuthService.ts";
import * as ProviderInstallationGate from "../../provider/installation/ProviderInstallationGate.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../../project/ProjectSetupScriptRunner.ts";
import * as PullRequestSharedObservation from "../../pullRequest/observation/PullRequestSharedObservation.ts";
import { writePullRequestWatchFactsInTx } from "../../pullRequest/observation/pullRequestWatchDelivery.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ScratchThreadPromotion from "../../project/ScratchThreadPromotion.ts";
import * as CheckpointCaptureService from "../../orchestration-v2/checkpoints/CheckpointCaptureService.ts";
import * as CheckpointService from "../../orchestration-v2/checkpoints/CheckpointService.ts";
import * as CheckpointRollbackService from "../../orchestration-v2/checkpoints/CheckpointRollbackService.ts";
import * as CommandPolicy from "../../orchestration-v2/policy/CommandPolicy.ts";
import * as CommandReceiptStore from "../../orchestration-v2/journal/CommandReceiptStore.ts";
import * as ContextHandoffService from "../../orchestration-v2/continuity/ContextHandoffService.ts";
import * as EffectOutbox from "../../orchestration-v2/journal/EffectOutbox.ts";
import * as EffectWorker from "../../orchestration-v2/effects/EffectWorker.ts";
import * as EventSink from "../../orchestration-v2/commit/EventSink.ts";
import { EventSinkTransactionParticipants } from "../../orchestration-v2/commit/EventSinkParticipants.ts";
import * as ThreadViewers from "../../orchestration-v2/live/ThreadViewers.ts";
import * as EventStore from "../../orchestration-v2/journal/EventStore.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as Orchestrator from "../../orchestration-v2/commands/Orchestrator.ts";
import {
  PullRequestWatchFactCommitError,
  PullRequestWatchFactCommitParticipant,
} from "../../orchestration-v2/commands/pullRequestWatchFacts.ts";
import * as ProjectionStore from "../../orchestration-v2/projection/ProjectionStore.ts";
import * as ProjectionMaintenance from "../../orchestration-v2/projection/ProjectionMaintenance.ts";
import * as ProjectStore from "../../orchestration-v2/projects/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/sessions/ProviderAdapterRegistry.ts";
import * as ProviderContinuationRequests from "@exodus/provider-core/server/ProviderContinuationRequests";
import * as ProviderContinuationService from "../../orchestration-v2/reactions/ProviderContinuationService.ts";
import * as ThreadTitleRegenerationService from "../../orchestration-v2/reactions/ThreadTitleRegenerationService.ts";
import * as ProviderEventIngestor from "../../orchestration-v2/commit/ProviderEventIngestor.ts";
import * as ThreadCommandExecutor from "../../orchestration-v2/commit/ThreadCommandExecutor.ts";
import * as ProviderSessionManager from "../../orchestration-v2/sessions/ProviderSessionManager.ts";
import * as CommandOutputHub from "../../orchestration-v2/sessions/CommandOutputHub.ts";
import * as ProviderRuntimeRecoveryService from "../../orchestration-v2/reactions/ProviderRuntimeRecoveryService.ts";
import * as ProviderSwitchService from "../../orchestration-v2/sessions/ProviderSwitchService.ts";
import * as ProviderTurnControlService from "../../orchestration-v2/execution/ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "../../orchestration-v2/execution/ProviderTurnStartService.ts";
import { layerThreadWorktreeRestore } from "../../workspace/restoreMissingWorktree.ts";
import * as RunExecutionService from "../../orchestration-v2/execution/RunExecutionService.ts";
import * as RunFinalizationService from "../../orchestration-v2/execution/RunFinalizationService.ts";
import * as ResourceCleanupService from "../../orchestration-v2/reactions/ResourceCleanupService.ts";
import * as RuntimePolicy from "../../orchestration-v2/projects/RuntimePolicy.ts";
import * as RuntimeRequestService from "../../orchestration-v2/execution/RuntimeRequestService.ts";
import * as ThreadManagementService from "../../orchestration-v2/threads/ThreadManagementService.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";
import * as PeerMcpClient from "../../peer/PeerMcpClient.ts";
import * as WorkflowRuntime from "../../workflows/WorkflowRuntime.ts";
import * as ThreadLaunchService from "../../orchestration-v2/threads/ThreadLaunchService.ts";
import * as ThreadForkService from "../../orchestration-v2/continuity/ThreadForkService.ts";
import * as TurnItemPositionStore from "../../orchestration-v2/journal/TurnItemPositionStore.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../../secrets/SecretRequests.ts";
import * as WorkspaceFolders from "../../workspace/WorkspaceFolders.ts";
import * as TaskFolderStore from "../../workspace/TaskFolderStore.ts";
import { layerObservationCollectors, layerObservationSources } from "./observationCollectors.ts";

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
export const layerProjectService = ProjectService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(ProjectStore.layer, ProjectionStore.layer, layerEventSink, IdAllocator.layer),
  ),
);
const layerManagedProjectFoldersProvided = ManagedProjectFolders.layer.pipe(
  Layer.provide(layerProjectService),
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
).pipe(Layer.provide(SourceAuthorization.layer), Layer.provide(layerManagedProjectFoldersProvided));

export const layerPersonaDocuments = PersonaDocuments.initializedLayer;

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

const layerProviderTurnStartServiceProvided = ProviderTurnStartService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerContextHandoffServiceProvided,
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

const layerPullRequestWatchFactCommit = Layer.effect(
  PullRequestWatchFactCommitParticipant,
  Effect.map(
    OrchestrationEventStore.OrchestrationEventStore,
    ({ notifyExodusCommitted }): typeof PullRequestWatchFactCommitParticipant.Service =>
      (events, batch) =>
        writePullRequestWatchFactsInTx(events, batch, notifyExodusCommitted).pipe(
          Effect.catchTags({
            ObservationWriteConflict: (error) =>
              Effect.fail(new PullRequestWatchFactCommitError({ message: error.message })),
          }),
        ),
  ),
).pipe(Layer.provide(layerEventInfrastructure));

const layerOrchestratorProvided = Orchestrator.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerCheckpointServiceProvided,
      CommandPolicy.layer,
      layerStores,
      layerEventSink,
      layerCommandReceiptStoreProvided,
      layerContextHandoffServiceProvided,
      layerPullRequestWatchFactCommit,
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
      ThreadForkService.layer,
    ),
  ),
);

const layerThreadManagementProvided = ThreadManagementService.layerWithWorktreeRestore.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerOrchestratorProvided,
      layerCommandReceiptStoreProvided,
      layerProviderSessionManagerProvided,
      layerThreadWorktreeRestore,
    ),
  ),
);
const layerPhysicalAdmission = PhysicalResourceAdmission.layer.pipe(
  Layer.provide(HostResources.layer),
);
const layerPhysicalResourceProjection = PhysicalResourceProjection.layer.pipe(
  Layer.provide(Layer.merge(layerPhysicalAdmission, HostResources.layer)),
);
export const layerProjectSetupScriptRunner = ProjectSetupScriptRunner.layer.pipe(
  Layer.provide(layerPhysicalAdmission),
  Layer.provide(layerProjectService),
  // Whether a thread came from a linked environment, which skips setup.
  Layer.provide(ProjectionStore.layer),
);
const layerThreadLaunchProvided = ThreadLaunchService.layer.pipe(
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
const layerSecretRequestsProvided = SecretRequests.layer.pipe(
  Layer.provide(layerThreadManagementProvided),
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
  Layer.provide(Layer.merge(layerThreadManagementProvided, layerEventInfrastructure)),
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
      layerWorkerReconciler,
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

const layerCommandAdmission = CommandAdmission.layer.pipe(
  Layer.provide(layerStores),
  Layer.provide(layerPersonaDocuments),
);
const layerCommandHandlers = CommandDispatch.layerCommandHandlers.pipe(
  Layer.provide(layerPersonaDocuments),
);
const layerWorkService = WorkerService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerCommandAdmission,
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
const layerExodusMain = MainService.layer.pipe(
  Layer.provideMerge(
    ExodusRuntimeAdapter.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          layerThreadManagementProvided,
          layerRuntimePolicyProvided,
          layerWorkspaceFoldersProvided,
          ProjectStore.layer,
        ),
      ),
    ),
  ),
  Layer.provide(
    Layer.mergeAll(
      layerCommandAdmission,
      layerCommandHandlers,
      layerWorkService,
      layerForkService,
      layerLifecycleService,
      layerRoomDeliveryDispatch,
      RichContentService.layer,
    ),
  ),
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
const layerScheduledTaskProvided = ScheduledTaskService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerThreadLaunchProvided,
      layerThreadManagementProvided,
      layerSecretRequestsProvided,
      layerObservationExecutionAdmission,
      layerEventInfrastructure,
    ),
  ),
  Layer.provide(layerSourceAuthorization),
  Layer.provide(layerManagedProjectFoldersProvided),
);
const layerScratchThreadPromotionProvided = ScratchThreadPromotion.layer.pipe(
  Layer.provide(
    Layer.merge(layerThreadManagementProvided, layerScheduledTaskProvided).pipe(
      Layer.provideMerge(layerProjectService),
    ),
  ),
  Layer.provide(layerManagedProjectFoldersProvided),
);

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
  layerExodusMain,
  BotService.layer.pipe(Layer.provide(layerPersonaDocuments)),
  RichContentService.layer,
  MilestoneDeepLink.layer,
  ObservationQuery.layer,
  FormalSourceCatalog.layer,
  layerObservationExecutionAdmission,
  Layer.merge(layerAutomationGrants, layerObservationCrud).pipe(
    Layer.provide(Layer.merge(layerCommandAdmission, layerEventInfrastructure)),
  ),
  WorktreeBranchSync.layer.pipe(
    Layer.provide(Layer.merge(layerThreadManagementProvided, ProjectionStore.layer)),
  ),
  layer,
  layerThreadLaunchProvided,
  layerScheduledTaskProvided,
  layerWorkflowsProvided,
  layerScratchThreadPromotionProvided,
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
).pipe(
  Layer.provide(ResourceCleanupService.layer.pipe(Layer.provide(layerScheduledTaskProvided))),
  // Cleanup constructs the scheduler and its orchestration dependencies in the same MemoMap.
  Layer.provideMerge(layerRoomContextProvider),
  Layer.provideMerge(layerSourceAuthorization),
  Layer.provideMerge(layerContextAssembler),
  Layer.provideMerge(layerManagedProjectFoldersProvided),
  Layer.provideMerge(layerProjectService),
  Layer.provideMerge(layerRuntimePolicyProvided),
  Layer.provideMerge(ProjectStore.layer),
  // External session imports share the live orchestration services, including its thread locks.
  Layer.provideMerge(
    Layer.mergeAll(
      layerEventSink,
      IdAllocator.layer,
      ProviderAdapterRegistry.layerFromProviderInstanceRegistry,
      ThreadCommandExecutor.layer,
    ),
  ),
  Layer.provide(layerStartupScheduler),
  Layer.provide(Layer.sync(ScheduleDueHint, DueHint.make)),
  Layer.provideMerge(Layer.merge(ObservationFactSinkLive.layer, ObservationFeedLive.layer)),
  Layer.provideMerge(layerObservationSources),
  Layer.provideMerge(layerEventInfrastructure),
);
