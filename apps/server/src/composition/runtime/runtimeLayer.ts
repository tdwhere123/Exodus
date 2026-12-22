import { WorkspaceThreadCommands } from "../../workspace/project/store/workspaceThreadPorts.ts";
import * as HostResources from "../../host/perception/telemetry/HostResources.ts";
import * as PhysicalResourceAdmission from "../../host/admission/resourceAdmission.ts";
import * as PhysicalResourceProjection from "../../host/admission/PhysicalResourceProjection.ts";
import { worktreeBranchPortLayer } from "../../execution/threads/sourceControlThreadPortLive.ts";
import * as WorktreeBranchSync from "../../workspace/source-control/git/worktrees/WorktreeBranchSync.ts";
import * as CommandAdmission from "../../execution/binding/CommandAdmission.ts";
import * as AccessHostPorts from "./accessHostPorts.ts";
import * as CommandDispatch from "./CommandDispatch.ts";
import * as WorkerReconciler from "../../work/attempt/workReconciler.ts";
import { WorkResultAutomationReportParticipant } from "../../work/result/workResultPublication.ts";
import * as WorkerService from "../../work/item/workService.ts";
import * as SourceAuthorization from "../../access/disclosure/SourceAuthorization.ts";
import { layerFormalSourceParticipants } from "./formalSourceRetention.ts";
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
import { deliverAutomationReportForCompletedWorkInTx } from "../../automation/delivery/automationReportDelivery.ts";
import {
  makeObservationExecution,
  ObservationExecutionAdmission,
} from "../../automation/delivery/observationExecution.ts";
import { makeScheduledObservation } from "../../automation/delivery/scheduledObservation.ts";
import { layerAutomationGrants } from "../../automation/grant/automationGrants.ts";
import * as ObservationFactSinkLive from "../../observation/fact-sink/ObservationFactSinkLive.ts";
import * as ObservationFeedLive from "../../observation/feed/ObservationFeedLive.ts";
import { layerObservationSchedulerHints } from "../../observation/subscription/ScheduleDueHint.ts";
import * as IssueTrackerBindings from "../../workspace/source-control/issue/IssueTrackerBindings.ts";
import * as RepositoryIdentityResolver from "../../workspace/project/store/RepositoryIdentityResolver.ts";
import * as BuiltInAppFacades from "./builtInApps/lazyFacades.ts";
import { layerObservationCrud } from "../../automation/rule/observationCrudService.ts";
import * as ObservationQuery from "../../observation/awareness/observationQuery.ts";
import * as PersonaDocuments from "../../bot/persona/storage/PersonaDocuments.ts";
import * as UsageAttribution from "../../execution/usage/UsageAttribution.ts";
import * as ExodusRuntimeAdapter from "../../conversation/main/ExodusRuntimeAdapter.ts";
import { RoomContextProvider } from "../../conversation/room/context/roomContextProvider.ts";
import * as RoomCrudService from "../../conversation/room/crud/roomCrudService.ts";
import * as RoomRecoveryService from "../../conversation/room/recovery/roomRecoveryService.ts";
import * as RoomEventObserver from "../../conversation/room/runtime/roomEventObserver.ts";
import * as ConversationReadCursorObserver from "../../conversation/read-cursor/readCursorObserver.ts";
import * as CompactionSink from "../../conversation/segment/compactionSink.ts";
import * as BotHistoryService from "../../conversation/history/BotHistoryService.ts";
import * as TimelineQuery from "../../conversation/timeline/timelineQuery.ts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ResourceCleanupService from "../../execution/reactions/ResourceCleanupService.ts";
import * as UsageLimitRecoveryWorker from "../../execution/reactions/UsageLimitRecoveryWorker.ts";
import * as Scheduler from "../../platform/clock/Scheduler.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSessionRegistry from "../../transport/mcp/server/McpSessionRegistry.ts";
import * as OrchestrationEventStore from "../../platform/sqlite/OrchestrationEventStore.ts";
import * as PreviewAgentActivity from "../../workspace/preview/session/PreviewAgentActivity.ts";
import * as TextGeneration from "../../execution/provider/text-generation/TextGeneration.ts";
import * as ProviderAuthService from "../../execution/provider/credentials/ProviderAuthService.ts";
import * as ProviderInstallationGate from "../../execution/provider/installation/ProviderInstallationGate.ts";
import * as ProjectService from "../../workspace/project/store/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../../workspace/project/worktrees/ProjectSetupScriptRunner.ts";
import * as PullRequestSharedObservation from "../../workspace/source-control/pull-request/observation/PullRequestSharedObservation.ts";
import * as ManagedProjectFolders from "../../workspace/project/store/ManagedProjectFolders.ts";
import * as CheckpointCaptureService from "../../execution/checkpoints/CheckpointCaptureService.ts";
import * as CheckpointRollbackService from "../../execution/checkpoints/CheckpointRollbackService.ts";
import * as GitTurnCheckpointService from "../../workspace/source-control/git/GitTurnCheckpointService.ts";
import * as CommandPolicy from "../../execution/policy/CommandPolicy.ts";
import * as CommandReceiptStore from "../../execution/kernel/CommandReceiptStore.ts";
import * as ContextHandoffService from "../../execution/continuity/ContextHandoffService.ts";
import * as EffectOutbox from "../../execution/outbox/EffectOutbox.ts";
import { makeRichContinuationDispatch } from "./continuation/richContinuationDispatch.ts";
import { RichContinuationPort } from "../../execution/effects/outboxEffectHandlers.ts";
import * as EffectWorker from "../../execution/effects/EffectWorker.ts";
import * as Stream from "effect/Stream";
import { forkParked } from "../../platform/lifecycle/serverActivation.ts";
import { makeThreadMilestonePublisher } from "../../workflow/observation/threadMilestones.ts";
import * as EventSink from "../../execution/commit/EventSink.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import { ThreadLinkWrites } from "../../execution/commands/thread/threadLinks.ts";
import * as Orchestrator from "../../execution/commands/router/commandLayer.ts";
import * as ProjectionStore from "../../execution/projection/ProjectionStore.ts";
import * as EventRetention from "../../platform/sqlite/EventRetention.ts";
import * as ProjectStore from "../../workspace/project/store/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../../execution/sessions/ProviderAdapterRegistry.ts";
import * as ProviderContinuationService from "../../execution/reactions/ProviderContinuationService.ts";
import * as ThreadTitleRegenerationService from "../../execution/reactions/ThreadTitleRegenerationService.ts";
import * as ProviderEventIngestor from "../../execution/commit/ProviderEventIngestor.ts";
import * as ThreadCommandExecutor from "../../execution/kernel/ThreadCommandExecutor.ts";
import * as ProviderSessionManager from "../../execution/sessions/ProviderSessionManager.ts";
import * as CommandOutputHub from "../../execution/sessions/CommandOutputHub.ts";
import * as ProviderRuntimeRecoveryService from "../../execution/reactions/ProviderRuntimeRecoveryService.ts";
import * as ProviderSwitchService from "../../execution/sessions/ProviderSwitchService.ts";
import * as ProviderTurnControlService from "../../execution/runs/ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "../../execution/runs/ProviderTurnStartService.ts";
import { layerThreadWorktreeRestore } from "../../workspace/files/leases/restoreMissingWorktree.ts";
import * as RunExecutionService from "../../execution/runs/RunExecutionService.ts";
import * as RunFinalizationService from "../../execution/runs/RunFinalizationService.ts";
import * as RuntimePolicy from "../../execution/binding/executionStart.ts";
import * as RuntimeRequestService from "../../execution/runs/RuntimeRequestService.ts";
import * as ThreadManagementService from "../../execution/threads/ThreadManagementService.ts";
import * as WorkflowThreadPort from "../../execution/threads/WorkflowThreadPort.ts";
import * as PeerLinks from "../../host/connection/peer/PeerLinks.ts";
import * as BotHostGrants from "../../access/project-grants/BotHostGrants.ts";
import { layerRemoteWorkerRevocation } from "../../work/remote/remoteLeaseRevocation.ts";
import { layerProductionRemoteWorker } from "../../work/remote/remotePiExecutor.ts";
import * as PeerMcpClient from "../../host/connection/peer/PeerMcpClient.ts";
import * as ThreadLaunchService from "../../execution/threads/ThreadLaunchService.ts";
import * as ThreadForkService from "../../execution/continuity/ThreadForkService.ts";
import * as TurnItemPositionStore from "../../execution/kernel/TurnItemPositionStore.ts";
import * as SecretRequests from "../../access/secrets/SecretRequests.ts";
import * as WorkspaceFolders from "../../workspace/files/fs/WorkspaceFolders.ts";
import { tryReserveOperationWorkspace } from "../../workspace/files/leases/workspaceLease.ts";
import * as TaskFolderStore from "../../workspace/files/fs/TaskFolderStore.ts";
import * as ServerOwnership from "../../host/connection/service/serverOwnership.ts";
import { layerSettingsDriverMetadata } from "../drivers/driverMetadata.ts";
import {
  layerProviderDrivers,
  layerStrictForkCutProvider,
} from "../drivers/providerBuiltInDrivers.ts";
import { layerSecretProviderDrivers } from "../drivers/secretProviderDefinitions.ts";
import {
  layerObservationCollectors,
  layerObservationSources,
} from "../connectors/observationCollectors.ts";
import { DocumentExecutor, layerDocumentExecutor } from "../../observation/documentExtensions.ts";
import { layerWebhookObservationConnector } from "../connectors/webhookObservationConnector.ts";
import * as Migrations from "../startup/migrations/Migrations.ts";
import {
  layerBotLifecycleParticipants,
  layerWorkBotParticipant,
} from "./botLifecycleParticipants.ts";
import * as RuntimePorts from "./runtimePorts.ts";

const layerRuntimeDefaults = Layer.mergeAll(
  Migrations.layerSqliteMigrator,
  ServerOwnership.layerDatabaseOwnershipLock,
  layerSettingsDriverMetadata,
  layerProviderDrivers,
  layerSecretProviderDrivers,
  layerWebhookObservationConnector,
);

export const layerEventInfrastructure = OrchestrationEventStore.layer;

const layerWorkspaceFoldersProvided = WorkspaceFolders.layer.pipe(
  Layer.provide(Layer.merge(ProjectStore.layer, TaskFolderStore.layer)),
);
const layerRuntimePolicyProvided = RuntimePolicy.layer.pipe(
  Layer.provide(layerWorkspaceFoldersProvided),
  Layer.provide(ProjectStore.layer),
);
const layerStores = Layer.mergeAll(
  layerEventInfrastructure,
  ProjectionStore.layer,
  ProjectStore.layer,
  CommandReceiptStore.layer,
  EffectOutbox.layer,
  TurnItemPositionStore.layer,
);

// The server provides this same layer to thread subscriptions; memoized, they share one registry.
export const layerEventSink = EventSink.layerFromStores.pipe(
  Layer.provide(Layer.mergeAll(layerStores, layerFormalSourceParticipants)),
);
export const layerThreadMilestones = Layer.effectDiscard(
  Effect.gen(function* () {
    const events = EventSink.liveDomainEvents(yield* EventSink.EventSinkV2);
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const publish = yield* makeThreadMilestonePublisher(projections.getThread);
    yield* Stream.runForEach(events, publish).pipe(
      Effect.catchCause((cause) => Effect.logWarning("milestone stream failed", { cause })),
      forkParked,
    );
  }),
).pipe(Layer.provide(ProjectionStore.layer));
const layerEventRetentionProvided = EventRetention.layer.pipe(Layer.provide(layerStores));
export const layerProjectService = ProjectService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      ProjectStore.layer,
      RuntimePorts.layerWorkspaceThreadRecords,
      RuntimePorts.layerProjectCommandPersistence.pipe(
        Layer.provide(
          Layer.mergeAll(
            ProjectionStore.layer,
            layerEventSink,
            IdAllocator.layer,
            ThreadCommandExecutor.layer,
          ),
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
const layerCommandAdmission = CommandAdmission.layer.pipe(
  Layer.provide(layerStores),
  Layer.provide(
    RuntimePorts.layerSnapshotPersonaVersions.pipe(Layer.provide(layerPersonaDocuments)),
  ),
);
export const layerSourceAccessLookupPortProvided = AccessHostPorts.layerSourceAccessLookupPort.pipe(
  Layer.provide(Layer.merge(layerCommandAdmission, layerManagedProjectFoldersProvided)),
);

export const layerSourceAuthorization = SourceAuthorization.layer.pipe(
  Layer.provide(layerSourceAccessLookupPortProvided),
);

export const layerContextAssembler = ContextAssembler.layer.pipe(
  Layer.provide(PersonaLoader.layer),
  Layer.provide(SecureRandom.layerWebCrypto),
  Layer.provide(layerPersonaDocuments),
  Layer.provide(layerSourceAuthorization),
);

const layerProviderEventIngestorProvided = ProviderEventIngestor.layer.pipe(
  Layer.provide(Layer.mergeAll(layerEventSink, IdAllocator.layer, ProjectionStore.layer)),
);

const layerGitTurnCheckpointServiceProvided = GitTurnCheckpointService.layer.pipe(
  Layer.provide(GitTurnCheckpointService.layerCheckpointPortFromVcsRegistry),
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
      layerGitTurnCheckpointServiceProvided,
      layerWorkspaceFoldersProvided,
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
      RuntimePorts.layerTurnStartSettlement.pipe(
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
      layerGitTurnCheckpointServiceProvided,
      layerWorkspaceFoldersProvided,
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
      layerGitTurnCheckpointServiceProvided,
      layerWorkspaceFoldersProvided,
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

const layerCompactionSink = CompactionSink.layer.pipe(Layer.provide(ChapterService.layer));
const layerOrchestratorProvided = Orchestrator.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerCompactionSink,
      CommandPolicy.layer,
      layerStores,
      layerEventSink,
      CommandReceiptStore.layer,
      layerContextHandoffServiceProvided,
      IdAllocator.layer,
      ProjectStore.layer,
      TaskFolderStore.layer,
      ProviderAdapterRegistry.layerFromProviderInstanceRegistry,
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
      CommandReceiptStore.layer,
      EffectOutbox.layer,
      ProjectionStore.layer,
      layerEventSink,
      layerThreadWorktreeRestore,
    ),
  ),
);
const layerWorkspaceThreadCommands = Layer.effect(
  WorkspaceThreadCommands,
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const writeThreadLink = yield* ThreadLinkWrites;
    return {
      getThreadShell: threads.getThreadShell,
      getShellSnapshot: threads.getShellSnapshot,
      linkCreatedPullRequest: Effect.fn("WorkspaceThreadCommands.linkCreatedPullRequest")(
        (command) => writeThreadLink(command).pipe(Effect.asVoid),
      ),
    };
  }),
).pipe(Layer.provide(Layer.merge(layerThreadManagementProvided, layerOrchestratorProvided)));

export const layerPhysicalAdmission = PhysicalResourceAdmission.layer.pipe(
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
  Layer.provide(RuntimePorts.layerWorkspaceThreadRecords),
);
export const layerThreadLaunchProvided = ThreadLaunchService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerProjectSetupScriptRunner,
      ProjectionStore.layer,
      layerManagedProjectFoldersProvided,
      layerThreadManagementProvided,
      CommandReceiptStore.layer,
      layerEventSink,
      IdAllocator.layer,
    ).pipe(Layer.provideMerge(layerProjectService)),
  ),
);
export const layerSecretRequestsProvided = SecretRequests.layer.pipe(
  Layer.provide(
    AccessHostPorts.layerSecretRequestThreadPort.pipe(Layer.provide(layerThreadManagementProvided)),
  ),
);
const layerThreadTitleRegenerationProvided = ThreadTitleRegenerationService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerOrchestratorProvided,
      layerThreadManagementProvided,
      ProjectStore.layer,
      TextGeneration.layer.pipe(Layer.provide(ProviderInstallationGate.layer)),
    ),
  ),
);
const layerWorkResultAutomationReportParticipant = Layer.succeed(
  WorkResultAutomationReportParticipant,
  { deliverForAutomationWorkInTx: deliverAutomationReportForCompletedWorkInTx },
);
const layerWorkerReconciler = WorkerReconciler.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerOrchestratorProvided,
      layerThreadManagementProvided,
      layerEventInfrastructure,
      layerWorkBotParticipant,
      layerWorkResultAutomationReportParticipant,
      PeerMcpClient.layer.pipe(Layer.provideMerge(PeerLinks.layer)),
    ),
  ),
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
      RuntimePorts.layerOutboxEffectHandlers.pipe(
        Layer.provide(
          Layer.mergeAll(
            layerThreadManagementProvided,
            layerWorkerReconciler,
            layerEventInfrastructure,
          ),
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
  layerEventRetentionProvided,
);

const layerCommandHandlers = CommandDispatch.layerCommandHandlers.pipe(
  Layer.provide(layerPersonaDocuments),
);
const layerWorkService = WorkerService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerCommandAdmission,
      layerWorkBotParticipant,
      layerOrchestratorProvided,
      layerRuntimePolicyProvided,
      ProjectStore.layer,
      BotHostGrants.layer,
    ),
  ),
);
const layerForkService = ForkService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerCommandAdmission,
      layerOrchestratorProvided,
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
      layerOrchestratorProvided,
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
      layerOrchestratorProvided,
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
      layerOrchestratorProvided,
      layerRuntimePolicyProvided,
      layerWorkspaceFoldersProvided,
      ProjectStore.layer,
    ),
  ),
);
const layerRichContinuationDispatchProvided = Layer.effect(
  RichContinuationPort,
  makeRichContinuationDispatch,
).pipe(
  Layer.provide(
    Layer.mergeAll(layerExodusRuntimeAdapter, layerForkService, layerRoomDeliveryDispatch),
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
      EffectOutbox.layer,
      layerBotLifecycleParticipants,
      layerExodusRuntimeAdapter,
      layerWorkService,
      layerForkService,
      layerLifecycleService,
      layerRoomDeliveryDispatch,
      layerOrchestratorProvided,
      RichContentService.layer,
      layerAutomationGrantsProvided,
      layerObservationCrudProvided,
      layerProjectService,
    ),
  ),
);
const layerExodusMain = MainService.layer.pipe(
  Layer.provideMerge(layerExodusRuntimeAdapter),
  Layer.provide(layerCommandDispatcher),
);

export const layerWorkflowThreadPort = WorkflowThreadPort.layer.pipe(
  Layer.provide(layerThreadManagementProvided),
);

const layerWorkflowsProvided = BuiltInAppFacades.layerLazyWorkflows.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerWorkflowThreadPort,
      layerWorkService,
      layerCommandAdmission,
      layerEventInfrastructure,
      PeerMcpClient.layer.pipe(Layer.provideMerge(PeerLinks.layer)),
    ).pipe(Layer.provideMerge(layerProjectService)),
  ),
);
const layerObservationExecutionAdmission = Layer.effect(
  ObservationExecutionAdmission,
  Effect.all({
    work: WorkerService.WorkService,
    workflows: BuiltInAppFacades.WorkflowsTag,
    documents: DocumentExecutor,
  }),
).pipe(
  Layer.provide(Layer.mergeAll(layerWorkflowsProvided, layerWorkService, layerDocumentExecutor)),
);
const layerObservationAutomationScheduler = Layer.effectDiscard(
  Effect.gen(function* () {
    const scheduler = yield* Scheduler.Scheduler;
    const observationExecution = makeObservationExecution(yield* ObservationExecutionAdmission);
    const startupAt = DateTime.formatIso(
      DateTime.toUtc(yield* DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone)),
    );
    yield* makeScheduledObservation({ startupAt }).register;
    yield* scheduler.register("observation-execution", observationExecution.drain());
  }),
).pipe(Layer.provide(layerObservationExecutionAdmission));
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
  target
    .pipe(
      Layer.provideMerge(
        layerProductionRemoteWorker.pipe(
          Layer.provide(McpSessionRegistry.layerProviderMcpCredentialPort),
        ),
      ),
      // Thread commands memoize thread management, the orchestrator, and provider sessions.
      // Build them after source authorization and the turn ports are in context.
      Layer.provideMerge(layerWorkspaceThreadCommands),
      Layer.provideMerge(RuntimePorts.layerTurnStartContext),
      Layer.provideMerge(RuntimePorts.layerContextHandoffPort),
      Layer.provideMerge(layerRoomContextProvider),
      Layer.provideMerge(layerSourceAuthorization),
      Layer.provideMerge(layerSourceAccessLookupPortProvided),
      Layer.provideMerge(AccessHostPorts.layerMcpObservationRuleAuthorizer),
      Layer.provideMerge(layerContextAssembler),
      Layer.provideMerge(
        RuntimePorts.layerSnapshotPersonaVersions.pipe(Layer.provide(layerPersonaDocuments)),
      ),
      Layer.provideMerge(RuntimePorts.layerRichContentSources),
      Layer.provideMerge(RuntimePorts.layerWorkerSnapshotAccess),
      Layer.provideMerge(layerManagedProjectFoldersProvided),
      Layer.provideMerge(layerProjectService),
      Layer.provideMerge(layerRuntimePolicyProvided),
      Layer.provideMerge(ProjectStore.layer),
      // External session imports share the live orchestration services, including its thread locks.
      Layer.provideMerge(layerCoreRuntimeServices),
      Layer.provideMerge(layerStartupScheduler),
    )
    .pipe(
      Layer.provideMerge(layerObservationSchedulerHints),
      Layer.provideMerge(layerObservationStreamSinks),
      Layer.provideMerge(layerObservationSources),
      Layer.provideMerge(layerBotLifecycleParticipants),
      Layer.provideMerge(layerWorkBotParticipant),
      Layer.provideMerge(layerWorkResultAutomationReportParticipant),
      Layer.provideMerge(layerEventInfrastructure),
      Layer.provideMerge(layerRuntimeDefaults),
    );

export const layerProduction = Layer.merge(
  Layer.mergeAll(
    layerPhysicalAdmission,
    layerPhysicalResourceProjection,
    layerCommandAdmission,
    layerPersonaDocuments,
    layerCommandHandlers,
    layerLifecycleService,
    layerRoomDeliveryDispatch,
    RoomCrudService.layer.pipe(Layer.provide(layerOrchestratorProvided)),
    RoomRecoveryService.layer.pipe(
      Layer.provide(Layer.merge(EffectOutbox.layer, layerOrchestratorProvided)),
    ),
    RoomEventObserver.layer,
    ConversationReadCursorObserver.layer,
    ChapterService.layer,
    TimelineQuery.layer,
    BotHistoryService.layer,
    layerCompactionSink,
    layerWorkService,
    layerRemoteWorkerRevocation,
    layerWorkerReconciler,
    layerForkService,
    layerCommandDispatcher,
    layerExodusMain,
    BotService.layer.pipe(Layer.provide(layerPersonaDocuments)),
    RichContentService.layer,
    // Share the memoized activity owner with the lazy preview app and RunExecutionService.
    PreviewAgentActivity.layer,
  ),
  Layer.mergeAll(
    MilestoneDeepLink.layer,
    ObservationQuery.layer,
    FormalSourceCatalog.layer,
    layerObservationExecutionAdmission,
    layerObservationAutomationScheduler,
    layerAutomationGrantsProvided,
    layerObservationCrudProvided,
    WorktreeBranchSync.layer.pipe(
      Layer.provide(worktreeBranchPortLayer),
      Layer.provide(Layer.merge(layerOrchestratorProvided, ProjectionStore.layer)),
    ),
    // provideMerge injects into EffectExecutor; a mergeAll sibling leaves the Reference no-op.
    layer.pipe(
      Layer.provide(layerRichContinuationDispatchProvided),
      Layer.provideMerge(ResourceCleanupService.layer),
    ),
    layerThreadLaunchProvided,
    layerThreadManagementProvided,
    layerWorkflowThreadPort,
    layerWorkflowsProvided,
    layerSecretRequestsProvided,
    // Both PR reactors and the mutation coordinator receive this production context.
    PullRequestSharedObservation.layer,
    UsageAttribution.layer,
    BuiltInAppFacades.layerLazyTtsServiceWithHost,
    UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          ProjectionStore.layer,
          layerThreadManagementProvided,
          layerOrchestratorProvided,
        ),
      ),
    ),
    layerObservationCollectors.pipe(
      Layer.provide(
        Layer.mergeAll(
          layerPhysicalResourceProjection,
          IssueTrackerBindings.layer,
          RepositoryIdentityResolver.layer,
        ),
      ),
    ),
  ),
).pipe(
  withRuntimeInfrastructure,
  Layer.provide(
    ProviderContinuationService.layer.pipe(
      Layer.provide(Layer.merge(EffectOutbox.layer, ProjectionStore.layer)),
    ),
  ),
);
