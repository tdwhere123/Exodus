import {
  type OrchestrationV2AppThread,
  PositiveInt,
  type ProjectId,
  type RunId,
  type RuntimeMode,
  type ServerProvider,
  ThreadId,
} from "@exodus/contracts";
import {
  BindingId,
  type Bot,
  type CommandEnvelope,
  type ConversationId,
  CreateBotsToolName,
  DEFAULT_NO_PROJECT_TOOL_IDS,
  type ExecutionSnapshot,
  ExecutionSnapshotId,
  ExplicitPiModelSelection,
  type MainSendPayload,
  personaSelfWriteCeilingId,
  type PiModelSelection,
  type SkillId,
  ToolId,
  UpdateSelfAgreementToolName,
  UpdateSelfHabitsToolName,
  type WorkspaceIdentity,
} from "@exodus/contracts/exodus";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import { hasUnsafeHandoffReplay } from "../handoff/handoffEvidence.ts";
import { StartWorkerToolName } from "../mcp/tools.ts";

import { isActiveRun } from "../../orchestration-v2/policy/CommandPolicy.ts";
import * as ProjectStore from "../../orchestration-v2/projects/ProjectStore.ts";
import * as RuntimePolicy from "../../orchestration-v2/projects/RuntimePolicy.ts";
import * as ThreadManagement from "../../orchestration-v2/threads/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../provider/registry/ProviderRegistry.ts";
import * as TaskFolderStore from "../../workspace/TaskFolderStore.ts";
import * as WorkspaceFoldersModule from "../../workspace/WorkspaceFolders.ts";
import type { CommandAdmission } from "../admission/CommandAdmission.ts";
import { evaluateBotModelReadiness } from "../bots/botModelReadiness.ts";
import { readBotSkillConfigs, resolveBotSkills } from "../bots/botSkills.ts";
import { readBotById } from "../bots/botStore.ts";
import {
  executionDispatchSelection,
  resolveExecutionWorkspace,
} from "../runtime/executionStart.ts";
import { readExecutionSnapshot } from "../runtime/executionSnapshots.ts";
import {
  type CatalogSkill,
  discoverExecutionSkills,
  mergeDiscoveredWithCatalog,
} from "../runtime/skillResolution.ts";
import { MainCommandError, mainError } from "./mainControl.ts";
import {
  hasActiveProjectGrantInTx,
  nextMainGenerationInTx,
  type MainBindingRow,
  readCurrentMainBindingInTx,
  readMainConversationInTx,
} from "./mainStore.ts";

type PositiveIntValue = typeof PositiveInt.Type;

const decodeExplicitSelection = Schema.decodeUnknownEffect(ExplicitPiModelSelection);
const isMainCommandError = Schema.is(MainCommandError);

const PROJECT_DEFAULT_TOOL_IDS: ReadonlyArray<ToolId> = [
  ToolId.make("read"),
  ToolId.make("write"),
  ToolId.make("edit"),
  ToolId.make("grep"),
  ToolId.make("find"),
  ToolId.make("ls"),
  ToolId.make("bash"),
];

export interface AmbientRuntimeServices {
  readonly sql: Option.Option<SqlClient.SqlClient>;
  readonly admission: CommandAdmission["Service"];
  readonly managedFolders: Option.Option<ManagedProjectFolders["Service"]>;
  readonly providerRegistry: Option.Option<ProviderRegistry["Service"]>;
  readonly providerInstances: Option.Option<ProviderInstanceRegistry["Service"]>;
  readonly runtimePolicy: Option.Option<RuntimePolicy.RuntimePolicyV2["Service"]>;
  readonly projectStore: Option.Option<ProjectStore.ProjectStoreV2["Service"]>;
  readonly workspaceFolders: Option.Option<WorkspaceFoldersModule.WorkspaceFolders["Service"]>;
  readonly threadManagement: Option.Option<ThreadManagement.ThreadManagementService["Service"]>;
  readonly fileSystem: Option.Option<FileSystem.FileSystem>;
  readonly path: Option.Option<Path.Path>;
  readonly skillCatalog: ReadonlyArray<CatalogSkill>;
}

export interface PreparedMainSend {
  readonly bot: Bot;
  readonly conversationId: ConversationId;
  readonly existingBinding: Effect.Success<ReturnType<typeof readCurrentMainBindingInTx>>;
  readonly replaceBinding: boolean;
  readonly targetBindingId: BindingId;
  readonly targetGeneration: PositiveIntValue;
  readonly targetProjectId: ProjectId | null;
  readonly targetThreadId: ThreadId;
  readonly targetCwd: string;
  readonly threadProjectId: ProjectId;
  readonly allocatedScratchDir: string | null;
  readonly modelSelection: ExplicitPiModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly workspaceIdentity: WorkspaceIdentity;
  readonly allowedSkillIds: ReadonlyArray<SkillId>;
  readonly steeredTargetSnapshot: ExecutionSnapshot | undefined;
  readonly heldQueueDisposition: MainSendPayload["heldQueueDisposition"];
}

export function resolveMainAllowedToolIds(
  projectId: ProjectId | null,
  isMainBot: boolean,
): ReadonlyArray<ToolId> {
  const baseTools: ReadonlyArray<ToolId> = [
    ...DEFAULT_NO_PROJECT_TOOL_IDS,
    ToolId.make("mcp__exodus__tool_search"),
    ToolId.make(personaSelfWriteCeilingId(UpdateSelfAgreementToolName)),
    ToolId.make(personaSelfWriteCeilingId(UpdateSelfHabitsToolName)),
    ToolId.make(StartWorkerToolName),
    ...(isMainBot ? [ToolId.make(CreateBotsToolName)] : []),
  ];
  return [...new Set(projectId === null ? baseTools : [...PROJECT_DEFAULT_TOOL_IDS, ...baseTools])];
}

function buildProspectiveMainThread(input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly cwd: string;
  readonly title: string;
  readonly modelSelection: ExplicitPiModelSelection;
  readonly now: DateTime.Utc;
}): OrchestrationV2AppThread {
  return {
    createdBy: "user",
    creationSource: "web",
    id: input.threadId,
    projectId: input.projectId,
    title: input.title,
    providerInstanceId: input.modelSelection.instanceId,
    modelSelection: executionDispatchSelection(input.modelSelection),
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: input.cwd,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: input.threadId },
    forkedFrom: null,
    createdAt: input.now,
    updatedAt: input.now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

function resolveRuntimePolicyLayer(services: AmbientRuntimeServices) {
  if (Option.isSome(services.runtimePolicy)) {
    return Layer.succeed(RuntimePolicy.RuntimePolicyV2, services.runtimePolicy.value);
  }
  if (Option.isNone(services.providerInstances)) return null;
  if (Option.isSome(services.projectStore) && Option.isSome(services.workspaceFolders)) {
    return RuntimePolicy.layerFromProjectStore.pipe(
      Layer.provide(Layer.succeed(ProjectStore.ProjectStoreV2, services.projectStore.value)),
      Layer.provide(Layer.succeed(ProviderInstanceRegistry, services.providerInstances.value)),
      Layer.provide(
        Layer.succeed(WorkspaceFoldersModule.WorkspaceFolders, services.workspaceFolders.value),
      ),
    );
  }
  if (
    Option.isSome(services.sql) &&
    Option.isSome(services.fileSystem) &&
    Option.isSome(services.path)
  ) {
    const sqlLayer = Layer.succeed(SqlClient.SqlClient, services.sql.value);
    const projectStoreLayer = Option.isSome(services.projectStore)
      ? Layer.succeed(ProjectStore.ProjectStoreV2, services.projectStore.value)
      : ProjectStore.layer.pipe(Layer.provide(sqlLayer));
    const taskFolderStoreLayer = TaskFolderStore.layer.pipe(Layer.provide(sqlLayer));
    const workspaceFoldersLayer = Option.isSome(services.workspaceFolders)
      ? Layer.succeed(WorkspaceFoldersModule.WorkspaceFolders, services.workspaceFolders.value)
      : WorkspaceFoldersModule.layer.pipe(
          Layer.provide(Layer.merge(projectStoreLayer, taskFolderStoreLayer)),
          Layer.provide(Layer.succeed(FileSystem.FileSystem, services.fileSystem.value)),
          Layer.provide(Layer.succeed(Path.Path, services.path.value)),
        );
    return RuntimePolicy.layerFromProjectStore.pipe(
      Layer.provide(projectStoreLayer),
      Layer.provide(Layer.succeed(ProviderInstanceRegistry, services.providerInstances.value)),
      Layer.provide(workspaceFoldersLayer),
    );
  }
  return null;
}

export const cleanupMainScratchFolder = (
  services: AmbientRuntimeServices,
  folderPath: string | null,
) =>
  folderPath === null || Option.isNone(services.fileSystem)
    ? Effect.void
    : services.fileSystem.value.remove(folderPath, { recursive: true }).pipe(Effect.ignore);

const readPreSendDbState = Effect.fn("ExodusMainPreflight.readDbState")(function* (
  sql: SqlClient.SqlClient,
  envelope: CommandEnvelope,
  payload: MainSendPayload,
) {
  return yield* Effect.gen(function* () {
    const bot = yield* readBotById(payload.botId);
    if (bot === undefined) return yield* mainError("bot_missing", { _tag: "target_invalidated" });
    if (bot.lifecycle !== "active") {
      return yield* mainError("bot_not_active", { _tag: "target_invalidated" });
    }
    const conversation = yield* readMainConversationInTx(bot.botId);
    if (conversation === undefined) {
      return yield* mainError("conversation_missing", { _tag: "target_invalidated" });
    }
    const existingBinding = yield* readCurrentMainBindingInTx(conversation.conversationId);
    if (existingBinding !== undefined) {
      if (
        existingBinding.projectId !== null &&
        !(yield* hasActiveProjectGrantInTx(bot.botId, existingBinding.projectId))
      ) {
        return yield* mainError("project_grant_required", { _tag: "permission_denied" });
      }
      if (
        envelope.expectedVersion !== null &&
        existingBinding.pointerVersion !== envelope.expectedVersion
      ) {
        return yield* mainError("version_conflict", {
          _tag: "version_conflict",
          expectedVersion: envelope.expectedVersion,
          actualVersion: existingBinding.pointerVersion as PositiveIntValue,
        });
      }
    } else if (envelope.expectedVersion !== null) {
      return yield* mainError("binding_missing", { _tag: "target_invalidated" });
    }
    const skillConfigs = yield* readBotSkillConfigs(bot.botId);
    const replaceBinding =
      existingBinding !== undefined &&
      (existingBinding.status === "invalidated" ||
        (yield* hasUnsafeHandoffReplay(existingBinding.bindingId)));
    const targetGeneration =
      existingBinding !== undefined && !replaceBinding
        ? existingBinding.generation
        : yield* nextMainGenerationInTx(conversation.conversationId);
    return { bot, conversation, existingBinding, skillConfigs, targetGeneration, replaceBinding };
  }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.mapError((error) =>
      isMainCommandError(error) ? error : mainError("internal_fault", { _tag: "internal_fault" }),
    ),
  );
});

const resolveSteerSnapshot = Effect.fn("ExodusMainPreflight.resolveSteerSnapshot")(function* (
  services: AmbientRuntimeServices,
  sql: SqlClient.SqlClient,
  binding: MainBindingRow,
  steerTargetRunId: RunId,
) {
  const threadManagement = yield* Effect.fromOption(services.threadManagement).pipe(
    Effect.mapError(() =>
      mainError("configuration_unavailable", { _tag: "configuration_unavailable" }),
    ),
  );
  const projectionResult = yield* Effect.result(
    threadManagement.getThreadProjection(binding.threadId),
  );
  const targetRun = Result.isSuccess(projectionResult)
    ? projectionResult.success.runs.find((candidate) => candidate.id === steerTargetRunId)
    : undefined;
  if (targetRun === undefined || !isActiveRun(targetRun)) {
    return yield* mainError("invalid_steer_target", { _tag: "target_invalidated" });
  }
  const snapshot = yield* readExecutionSnapshot({ runId: targetRun.id }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.mapError(() => mainError("internal_fault", { _tag: "internal_fault" })),
  );
  if (
    snapshot === undefined ||
    snapshot.bindingId !== binding.bindingId ||
    snapshot.bindingGeneration !== binding.generation ||
    snapshot.t3ThreadId !== binding.threadId ||
    snapshot.projectId !== binding.projectId
  ) {
    return yield* mainError("invalid_steer_target", { _tag: "target_invalidated" });
  }
  return snapshot;
});

const validatePauseAndSteer = Effect.fn("ExodusMainPreflight.validatePauseAndSteer")(function* (
  services: AmbientRuntimeServices,
  sql: SqlClient.SqlClient,
  existingBinding: MainBindingRow | undefined,
  payload: MainSendPayload,
) {
  if (existingBinding === undefined) {
    if (payload.steerTargetRunId !== undefined) {
      return yield* mainError("invalid_steer_target", { _tag: "target_invalidated" });
    }
    if (payload.heldQueueDisposition !== undefined) {
      return yield* mainError("held_queue_not_active", { _tag: "target_invalidated" });
    }
    return { existingThread: undefined, steeredTargetSnapshot: undefined };
  }
  const projectionResult = Option.isSome(services.threadManagement)
    ? yield* Effect.result(
        services.threadManagement.value.getThreadProjection(existingBinding.threadId),
      )
    : undefined;
  const projection =
    projectionResult !== undefined && Result.isSuccess(projectionResult)
      ? projectionResult.success
      : undefined;
  const hasHold = projection?.thread.queuePause?.hold != null;
  if (payload.steerTargetRunId !== undefined) {
    if (payload.heldQueueDisposition !== undefined) {
      return yield* mainError("held_queue_not_active", { _tag: "target_invalidated" });
    }
    return {
      existingThread: projection?.thread,
      steeredTargetSnapshot: yield* resolveSteerSnapshot(
        services,
        sql,
        existingBinding,
        payload.steerTargetRunId,
      ),
    };
  }
  if (hasHold && payload.heldQueueDisposition === undefined) {
    return yield* mainError("held_queue_disposition_required", {
      _tag: "configuration_unavailable",
    });
  }
  if (!hasHold && payload.heldQueueDisposition !== undefined) {
    return yield* mainError("held_queue_not_active", { _tag: "target_invalidated" });
  }
  return { existingThread: projection?.thread, steeredTargetSnapshot: undefined };
});

const allocateMainWorkspaceLocation = Effect.fn("ExodusMainPreflight.allocateWorkspace")(function* (
  services: AmbientRuntimeServices,
  existingBinding: MainBindingRow | undefined,
  projectScope: MainBindingRow | undefined,
  targetThreadId: ThreadId,
  text: string,
) {
  const businessProjectId = projectScope?.projectId ?? null;
  if (businessProjectId !== null) {
    return {
      businessProjectId,
      threadProjectId: businessProjectId,
      targetCwd: projectScope!.cwd,
      allocatedScratchDir: null,
    };
  }
  const managedFolders = yield* Effect.fromOption(services.managedFolders).pipe(
    Effect.mapError(() =>
      mainError("configuration_unavailable", { _tag: "configuration_unavailable" }),
    ),
  );
  const scratch = yield* managedFolders.ensureScratchProject.pipe(
    Effect.mapError((cause) =>
      mainError(
        "configuration_unavailable",
        { _tag: "configuration_unavailable" },
        {
          detail: cause.message,
        },
      ),
    ),
  );
  if (existingBinding !== undefined) {
    return {
      businessProjectId: null,
      threadProjectId: scratch.projectId,
      targetCwd: existingBinding.cwd,
      allocatedScratchDir: null,
    };
  }
  const folderOpt = yield* managedFolders
    .folderForThread({ projectId: scratch.projectId, threadId: targetThreadId, text })
    .pipe(
      Effect.mapError((cause) =>
        mainError(
          "configuration_unavailable",
          { _tag: "configuration_unavailable" },
          {
            detail: cause.message,
          },
        ),
      ),
    );
  const folderPath = yield* Effect.fromOption(folderOpt).pipe(
    Effect.mapError(() =>
      mainError("configuration_unavailable", { _tag: "configuration_unavailable" }),
    ),
  );
  return {
    businessProjectId: null,
    threadProjectId: scratch.projectId,
    targetCwd: folderPath,
    allocatedScratchDir: folderPath,
  };
});

const resolveWorkspaceDetails = Effect.fn("ExodusMainPreflight.resolveWorkspace")(function* (
  services: AmbientRuntimeServices,
  input: {
    readonly businessProjectId: ProjectId | null;
    readonly threadId: ThreadId;
    readonly threadProjectId: ProjectId;
    readonly cwd: string;
    readonly botName: string;
    readonly modelSelection: ExplicitPiModelSelection;
    readonly existingThread: OrchestrationV2AppThread | undefined;
  },
) {
  const providerInstances = yield* Effect.fromOption(services.providerInstances).pipe(
    Effect.mapError(() =>
      mainError("configuration_unavailable", { _tag: "configuration_unavailable" }),
    ),
  );
  const managedFolders = yield* Effect.fromOption(services.managedFolders).pipe(
    Effect.mapError(() =>
      mainError("configuration_unavailable", { _tag: "configuration_unavailable" }),
    ),
  );
  const fileSystem = yield* Effect.fromOption(services.fileSystem).pipe(
    Effect.mapError(() =>
      mainError("configuration_unavailable", { _tag: "configuration_unavailable" }),
    ),
  );
  const path = yield* Effect.fromOption(services.path).pipe(
    Effect.mapError(() =>
      mainError("configuration_unavailable", { _tag: "configuration_unavailable" }),
    ),
  );
  const policyLayer = resolveRuntimePolicyLayer(services);
  if (policyLayer === null) {
    return yield* mainError("configuration_unavailable", { _tag: "configuration_unavailable" });
  }
  const now = yield* DateTime.now;
  const thread =
    input.existingThread ??
    buildProspectiveMainThread({
      threadId: input.threadId,
      projectId: input.threadProjectId,
      cwd: input.cwd,
      title: input.botName,
      modelSelection: input.modelSelection,
      now,
    });
  return yield* resolveExecutionWorkspace(
    {
      snapshotId: ExecutionSnapshotId.make(uuidV4Unsafe()),
      projectId: input.businessProjectId,
      t3ThreadId: input.threadId,
      modelSelection: input.modelSelection,
    },
    thread,
    managedFolders.isScratchProject,
  ).pipe(
    Effect.provideService(ProviderInstanceRegistry, providerInstances),
    Effect.provideService(FileSystem.FileSystem, fileSystem),
    Effect.provideService(Path.Path, path),
    Effect.provide(policyLayer),
    Effect.scoped,
    Effect.mapError((failure) =>
      mainError(
        "configuration_unavailable",
        { _tag: "configuration_unavailable" },
        {
          detail: failure.reason,
        },
      ),
    ),
  );
});

const resolveSteerAndModelSelection = Effect.fn("ExodusMainPreflight.resolveSteerAndModel")(
  function* (input: {
    readonly services: AmbientRuntimeServices;
    readonly sql: SqlClient.SqlClient;
    readonly bot: Bot;
    readonly existingBinding: MainBindingRow | undefined;
    readonly payload: MainSendPayload;
    readonly providers: ReadonlyArray<ServerProvider>;
  }) {
    const { services, sql, bot, existingBinding, payload, providers } = input;
    const bindingCwd = existingBinding?.cwd ?? null;
    if (payload.steerTargetRunId !== undefined) {
      const { existingThread, steeredTargetSnapshot } = yield* validatePauseAndSteer(
        services,
        sql,
        existingBinding,
        payload,
      );
      if (steeredTargetSnapshot === undefined) {
        return yield* mainError("invalid_steer_target", { _tag: "target_invalidated" });
      }
      // Steering executes inside the active Run's frozen model rather than the Bot's future defaultModel.
      const readiness = evaluateBotModelReadiness(
        { botId: bot.botId, defaultModel: steeredTargetSnapshot.modelSelection },
        providers,
        bindingCwd,
      );
      if (readiness.status !== "ready") {
        return yield* mainError(
          "model_unready",
          { _tag: "configuration_unavailable" },
          { readiness },
        );
      }
      return {
        existingThread,
        steeredTargetSnapshot,
        modelSelection: steeredTargetSnapshot.modelSelection,
      };
    }

    const readiness = evaluateBotModelReadiness(bot, providers, bindingCwd);
    if (readiness.status !== "ready" || bot.defaultModel === null) {
      return yield* mainError(
        "model_unready",
        { _tag: "configuration_unavailable" },
        { readiness },
      );
    }
    const defaultModel: PiModelSelection = bot.defaultModel;
    const modelSelection = yield* decodeExplicitSelection({
      instanceId: defaultModel.instanceId,
      model: defaultModel.model,
      effort: defaultModel.effort ?? "medium",
    }).pipe(
      Effect.mapError(() =>
        mainError("model_unready", { _tag: "configuration_unavailable" }, { readiness }),
      ),
    );
    const { existingThread, steeredTargetSnapshot } = yield* validatePauseAndSteer(
      services,
      sql,
      existingBinding,
      payload,
    );
    return { existingThread, steeredTargetSnapshot, modelSelection };
  },
);

export const prepareMainSend = Effect.fn("ExodusMainPreflight.prepareSend")(function* (
  services: AmbientRuntimeServices,
  envelope: CommandEnvelope,
  payload: MainSendPayload,
): Effect.fn.Return<PreparedMainSend, MainCommandError> {
  const sql = yield* Effect.fromOption(services.sql).pipe(
    Effect.mapError(() =>
      mainError("configuration_unavailable", { _tag: "configuration_unavailable" }),
    ),
  );
  const providerRegistry = yield* Effect.fromOption(services.providerRegistry).pipe(
    Effect.mapError(() =>
      mainError("configuration_unavailable", { _tag: "configuration_unavailable" }),
    ),
  );
  if (payload.text.trim().length === 0 && (payload.attachments?.length ?? 0) === 0) {
    return yield* mainError("invalid_payload", { _tag: "target_invalidated" });
  }
  const preRead = yield* readPreSendDbState(sql, envelope, payload);
  const existingBinding = preRead.replaceBinding ? undefined : preRead.existingBinding;
  const providers: ReadonlyArray<ServerProvider> = yield* providerRegistry.getProviders;
  const { existingThread, steeredTargetSnapshot, modelSelection } =
    yield* resolveSteerAndModelSelection({
      services,
      sql,
      bot: preRead.bot,
      existingBinding,
      payload,
      providers,
    });
  const targetBindingId =
    existingBinding?.bindingId ?? BindingId.make(`bot-main-${uuidV4Unsafe()}`);
  const targetThreadId = existingBinding?.threadId ?? ThreadId.make(`thread-${uuidV4Unsafe()}`);
  const location = yield* allocateMainWorkspaceLocation(
    services,
    existingBinding,
    preRead.existingBinding,
    targetThreadId,
    payload.text,
  );
  const workspace = yield* resolveWorkspaceDetails(services, {
    businessProjectId: location.businessProjectId,
    threadId: targetThreadId,
    threadProjectId: location.threadProjectId,
    cwd: location.targetCwd,
    botName: preRead.bot.name,
    modelSelection,
    existingThread,
  }).pipe(Effect.onError(() => cleanupMainScratchFolder(services, location.allocatedScratchDir)));

  let allowedSkillIds: ReadonlyArray<SkillId>;
  if (steeredTargetSnapshot !== undefined) {
    allowedSkillIds = [...steeredTargetSnapshot.allowedSkillIds];
  } else {
    const instance = yield* (
      Option.getOrUndefined(services.providerInstances)?.getInstance(modelSelection.instanceId) ??
        Effect.undefined
    );
    const discovered = yield* discoverExecutionSkills(
      instance,
      location.businessProjectId,
      workspace.workspaceIdentity.cwd,
    ).pipe(
      Effect.mapError((cause) =>
        mainError(
          "configuration_unavailable",
          { _tag: "configuration_unavailable" },
          { detail: cause.message },
        ),
      ),
      Effect.onError(() => cleanupMainScratchFolder(services, location.allocatedScratchDir)),
    );
    allowedSkillIds = resolveBotSkills({
      discovered: mergeDiscoveredWithCatalog(discovered, services.skillCatalog),
      configs: preRead.skillConfigs,
      targetProjectId: location.businessProjectId,
    }).allowedSkillIds;
  }
  return {
    bot: preRead.bot,
    conversationId: preRead.conversation.conversationId,
    existingBinding: preRead.existingBinding,
    replaceBinding: preRead.replaceBinding,
    targetBindingId,
    targetGeneration: preRead.targetGeneration,
    targetProjectId: location.businessProjectId,
    targetThreadId,
    targetCwd: location.targetCwd,
    threadProjectId: location.threadProjectId,
    allocatedScratchDir: location.allocatedScratchDir,
    modelSelection,
    runtimeMode: workspace.policy.runtimeMode,
    workspaceIdentity: workspace.workspaceIdentity,
    allowedSkillIds,
    steeredTargetSnapshot,
    heldQueueDisposition: payload.heldQueueDisposition,
  };
});
