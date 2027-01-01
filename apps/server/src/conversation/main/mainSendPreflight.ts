import type { MainContextTransfer } from "./mainContextTransfer.ts";
import {
  isCompactionCommandMessage,
  ExecutionSnapshotId,
  ExplicitPiModelSelection,
  type ExecutionAppThread,
  type ExecutionRun,
  type ExecutionThreadProjection,
  type RuntimeMode,
  type ExecutionSnapshot,
  type SkillId,
  type WorkspaceIdentity,
} from "@exodus/contracts/execution";
import {
  PositiveInt,
  ThreadId,
  BindingId,
  type ProjectId,
  type RunId,
  type Bot,
  type ConversationId,
} from "@exodus/contracts/protocol/identity";
import type { BotModelReadiness } from "@exodus/contracts/bot";
import type { ServerProvider } from "@exodus/contracts/host";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { MainSendCommand, MainSendPayload } from "@exodus/contracts/conversation";
import { isPiDefaultModel } from "@exodus/shared/exodusModelReadiness";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import { resolveMainSendTargetInTx } from "./mainContext.ts";
import {
  closedOwnMatterInTx,
  ordinaryMainSend,
  plainNextMatterSend,
  resolveNextMatterFocusInTx,
  type NextMatterFocus,
} from "./mainNextMatterFocus.ts";

import { isActiveRun } from "../../execution/kernel/queue/queueOrder.ts";
import * as ProjectStore from "../../workspace/project/store/ProjectStore.ts";
import type { BindingExecution } from "../../execution/kernel/BindingExecution.ts";
import { ManagedProjectFolders } from "../../workspace/project/store/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../execution/provider/registry/ProviderRegistry.ts";
import * as WorkspaceFoldersModule from "../../workspace/files/fs/WorkspaceFolders.ts";
import type { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import { evaluateBotModelReadiness } from "../../bot/readiness/botModelReadiness.ts";
import { readBotSkillInputs, resolveBotSkills } from "../../bot/identity/botSkills.ts";
import { readBotById } from "../../bot/identity/botStore.ts";
import {
  ExecutionPolicy,
  executionDispatchSelection,
  resolveExecutionWorkspace,
} from "../../execution/binding/executionStart.ts";
import { readExecutionSnapshot } from "../../execution/binding/executionSnapshots.ts";
import {
  type CatalogSkill,
  discoverExecutionSkills,
  mergeDiscoveredWithCatalog,
} from "../../execution/binding/skillResolution.ts";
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

function modelUnreadyError(readiness: BotModelReadiness): MainCommandError {
  const reason = readiness.reason ?? "model_unavailable";
  return mainError(
    "model_unready",
    {
      _tag: "configuration_unavailable",
      ...(reason === "effort_unavailable"
        ? {
            message: "This effort is not supported for this model in the current workspace.",
          }
        : {}),
      detail: { _tag: "model_readiness", reason },
    },
    { readiness },
  );
}

import { MainQuestionContinuationBinding } from "../../execution/binding/continuation/mainQuestionContinuation.ts";

export interface AmbientRuntimeServices {
  readonly sql: Option.Option<SqlClient.SqlClient>;
  readonly admission: CommandAdmission["Service"];
  readonly managedFolders: Option.Option<ManagedProjectFolders["Service"]>;
  readonly providerRegistry: Option.Option<ProviderRegistry["Service"]>;
  readonly providerInstances: Option.Option<ProviderInstanceRegistry["Service"]>;
  readonly runtimePolicy: Option.Option<ExecutionPolicy["Service"]>;
  readonly projectStore: Option.Option<ProjectStore.ProjectStoreV2["Service"]>;
  readonly workspaceFolders: Option.Option<WorkspaceFoldersModule.WorkspaceFolders["Service"]>;
  readonly bindingExecution: Option.Option<BindingExecution["Service"]>;
  readonly fileSystem: Option.Option<FileSystem.FileSystem>;
  readonly path: Option.Option<Path.Path>;
  readonly skillCatalog: ReadonlyArray<CatalogSkill>;
}

export interface PreparedMainSend {
  readonly transfer?: MainContextTransfer;
  readonly nextMatterFocus?: NextMatterFocus;
  readonly returnToDaily?: true;
  readonly bot: Bot;
  readonly conversationId: ConversationId;
  readonly existingBinding: Effect.Success<ReturnType<typeof readCurrentMainBindingInTx>>;
  readonly selectedBinding: MainBindingRow | undefined;
  readonly replaceBinding: boolean;
  readonly targetBindingId: BindingId;
  readonly targetGeneration: PositiveIntValue;
  readonly targetProjectId: ProjectId | null;
  readonly targetMatterId: string | null;
  readonly targetThreadId: ThreadId;
  readonly targetCwd: string;
  readonly allocatedScratchDir: string | null;
  readonly modelSelection: ExplicitPiModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly workspaceIdentity: WorkspaceIdentity;
  readonly allowedSkillIds: ReadonlyArray<SkillId>;
  readonly steeredTargetSnapshot: ExecutionSnapshot | undefined;
  readonly heldQueueDisposition: MainSendPayload["heldQueueDisposition"];
}

function buildProspectiveMainThread(input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly cwd: string;
  readonly title: string;
  readonly modelSelection: ExplicitPiModelSelection;
  readonly now: DateTime.Utc;
}): ExecutionAppThread {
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

export const cleanupMainScratchFolder = (
  services: AmbientRuntimeServices,
  folderPath: string | null,
) =>
  folderPath === null || Option.isNone(services.fileSystem)
    ? Effect.void
    : services.fileSystem.value.remove(folderPath, { recursive: true }).pipe(Effect.ignore);

const resolveOrdinaryMatterRoute = Effect.fn("ExodusMainPreflight.resolveOrdinaryMatterRoute")(
  function* (
    existingBinding: Effect.Success<ReturnType<typeof readCurrentMainBindingInTx>>,
    payload: MainSendPayload,
    newUserTurn: boolean,
  ) {
    const nextMatterFocus =
      newUserTurn && plainNextMatterSend(payload)
        ? yield* resolveNextMatterFocusInTx(existingBinding)
        : undefined;
    const returnToDaily =
      newUserTurn &&
      ordinaryMainSend(payload) &&
      nextMatterFocus === undefined &&
      (yield* closedOwnMatterInTx(existingBinding));
    return { nextMatterFocus, returnToDaily };
  },
);
function invalidatesMainSendBinding(
  payload: MainSendPayload,
  binding: MainBindingRow | undefined,
  changesBinding: boolean,
  newUserTurn: boolean,
  returnToDaily: boolean | undefined,
) {
  if (
    payload.fileTaskReview &&
    (changesBinding ||
      binding?.projectId == null ||
      binding.environmentId !== "local" ||
      !newUserTurn)
  )
    return true;
  // Only the ordinary closed-matter fallback retains user-supplied references:
  // it keeps the same Bot, project and cwd, not a suggested/explicit new scope.
  return (
    changesBinding &&
    (payload.steerTargetRunId !== undefined ||
      payload.heldQueueDisposition !== undefined ||
      (binding !== undefined && payload.composerContext !== undefined && !returnToDaily))
  );
}

const readPreSendDbState = Effect.fn("ExodusMainPreflight.readDbState")(function* (
  sql: SqlClient.SqlClient,
  envelope: CommandEnvelope<typeof MainSendCommand>,
  payload: MainSendPayload,
  transfer?: MainContextTransfer,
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
    const questionBinding = yield* MainQuestionContinuationBinding;
    if (existingBinding !== undefined) {
      if (
        existingBinding.projectId !== null &&
        !(yield* hasActiveProjectGrantInTx(bot.botId, existingBinding.projectId))
      ) {
        return yield* mainError("project_grant_required", { _tag: "permission_denied" });
      }
      // Internal answer retries keep their envelope; the frozen binding identity and
      // the pointer captured here are checked again when the send is admitted.
      const continuesCurrentQuestion =
        payload.matterId === undefined &&
        questionBinding?.bindingId === existingBinding.bindingId &&
        questionBinding.generation === existingBinding.generation &&
        questionBinding.threadId === existingBinding.threadId;
      if (
        envelope.expectedVersion === null &&
        (existingBinding.matterId !== null || payload.matterId !== undefined) &&
        !continuesCurrentQuestion
      ) {
        return yield* mainError("version_conflict", { _tag: "target_invalidated" });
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
    const skillConfigs = yield* readBotSkillInputs(bot.botId);
    const newUserTurn = transfer === undefined && questionBinding === undefined;
    const { nextMatterFocus, returnToDaily } = yield* resolveOrdinaryMatterRoute(
      existingBinding,
      payload,
      newUserTurn,
    );
    const { selectedBinding, replaceBinding, targetMatterId } = yield* resolveMainSendTargetInTx(
      conversation.conversationId,
      bot.botId,
      existingBinding,
      nextMatterFocus?.matterId ?? (returnToDaily ? null : payload.matterId),
      transfer,
    ).pipe(
      Effect.mapError((error) =>
        error._tag === "target_invalidated" ? mainError("binding_invalidated", error) : error,
      ),
    );
    const changesBinding =
      selectedBinding === undefined ||
      replaceBinding ||
      selectedBinding.bindingId !== existingBinding?.bindingId;
    if (
      invalidatesMainSendBinding(
        payload,
        existingBinding,
        changesBinding,
        newUserTurn,
        returnToDaily,
      )
    )
      return yield* mainError("binding_invalidated", { _tag: "target_invalidated" });
    // Maintenance only applies to the binding the user saw, never a freshly created replacement.
    if (isCompactionCommandMessage({ role: "user", ...payload })) {
      if (changesBinding) {
        return yield* mainError(replaceBinding ? "binding_invalidated" : "binding_missing", {
          _tag: "target_invalidated",
        });
      }
      if (payload.steerTargetRunId !== undefined) {
        return yield* mainError("invalid_steer_target", { _tag: "target_invalidated" });
      }
    }
    const targetGeneration =
      selectedBinding !== undefined && !replaceBinding
        ? selectedBinding.generation
        : yield* nextMainGenerationInTx(conversation.conversationId);
    return {
      bot,
      conversation,
      existingBinding,
      selectedBinding,
      skillConfigs,
      targetGeneration,
      replaceBinding,
      targetMatterId,
      nextMatterFocus,
      returnToDaily,
    };
  }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.mapError((error) =>
      isMainCommandError(error) ? error : mainError("internal_fault", { _tag: "internal_fault" }),
    ),
  );
});

const resolveSteerSnapshot = Effect.fn("ExodusMainPreflight.resolveSteerSnapshot")(function* (
  runs: ReadonlyArray<ExecutionRun>,
  sql: SqlClient.SqlClient,
  binding: MainBindingRow,
  steerTargetRunId: RunId,
) {
  const targetRun = runs.find((candidate) => candidate.id === steerTargetRunId);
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
  let projection: Pick<ExecutionThreadProjection, "thread" | "runs"> | undefined;
  if (existingBinding !== undefined) {
    if (Option.isNone(services.bindingExecution)) {
      return yield* mainError("configuration_unavailable", { _tag: "configuration_unavailable" });
    }
    projection = yield* services.bindingExecution.value
      .readControlState(existingBinding.threadId)
      .pipe(
        Effect.catch((error) =>
          error._tag === "BindingMissing"
            ? Effect.undefined
            : Effect.fail(mainError("internal_fault", { _tag: "internal_fault" })),
        ),
      );
  }
  if (existingBinding === undefined || projection === undefined) {
    if (payload.steerTargetRunId !== undefined) {
      return yield* mainError("invalid_steer_target", { _tag: "target_invalidated" });
    }
    if (payload.heldQueueDisposition !== undefined) {
      return yield* mainError("held_queue_not_active", { _tag: "target_invalidated" });
    }
    return { existingThread: undefined, steeredTargetSnapshot: undefined };
  }
  const hasHold = projection.thread.queuePause?.hold != null;
  if (payload.steerTargetRunId !== undefined) {
    if (payload.heldQueueDisposition !== undefined) {
      return yield* mainError("held_queue_not_active", { _tag: "target_invalidated" });
    }
    return {
      existingThread: projection.thread,
      steeredTargetSnapshot: yield* resolveSteerSnapshot(
        projection.runs,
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
  return { existingThread: projection.thread, steeredTargetSnapshot: undefined };
});

const allocateMainWorkspaceLocation = Effect.fn("ExodusMainPreflight.allocateWorkspace")(function* (
  services: AmbientRuntimeServices,
  locationBinding: MainBindingRow | undefined,
  targetThreadId: ThreadId,
  text: string,
) {
  if (locationBinding !== undefined) {
    return {
      projectId: locationBinding.projectId,
      targetCwd: locationBinding.cwd,
      allocatedScratchDir: null,
    };
  }
  const managedFolders = yield* Effect.fromOption(services.managedFolders).pipe(
    Effect.mapError(() =>
      mainError("configuration_unavailable", { _tag: "configuration_unavailable" }),
    ),
  );
  yield* managedFolders.ensureScratchRoot.pipe(
    Effect.mapError((cause) =>
      mainError(
        "configuration_unavailable",
        { _tag: "configuration_unavailable", message: cause.message },
        {
          detail: cause.message,
        },
      ),
    ),
  );
  const folderOpt = yield* managedFolders
    .folderForThread({ projectId: null, threadId: targetThreadId, text })
    .pipe(
      Effect.mapError((cause) =>
        mainError(
          "configuration_unavailable",
          { _tag: "configuration_unavailable", message: cause.message },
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
    projectId: null,
    targetCwd: folderPath,
    allocatedScratchDir: folderPath,
  };
});

const resolveWorkspaceDetails = Effect.fn("ExodusMainPreflight.resolveWorkspace")(function* (
  services: AmbientRuntimeServices,
  input: {
    readonly projectId: ProjectId | null;
    readonly threadId: ThreadId;
    readonly cwd: string;
    readonly botName: string;
    readonly modelSelection: ExplicitPiModelSelection;
    readonly existingThread: ExecutionAppThread | undefined;
  },
) {
  const providerInstances = yield* Effect.fromOption(services.providerInstances).pipe(
    Effect.mapError(() =>
      mainError("configuration_unavailable", { _tag: "configuration_unavailable" }),
    ),
  );
  const fileSystem = yield* Effect.fromOption(services.fileSystem).pipe(
    Effect.mapError(() =>
      mainError("configuration_unavailable", { _tag: "configuration_unavailable" }),
    ),
  );
  const runtimePolicy = yield* Effect.fromOption(services.runtimePolicy).pipe(
    Effect.mapError(() =>
      mainError("configuration_unavailable", { _tag: "configuration_unavailable" }),
    ),
  );
  const now = yield* DateTime.now;
  const thread =
    input.existingThread ??
    buildProspectiveMainThread({
      threadId: input.threadId,
      projectId: input.projectId,
      cwd: input.cwd,
      title: input.botName,
      modelSelection: input.modelSelection,
      now,
    });
  return yield* resolveExecutionWorkspace(
    {
      snapshotId: ExecutionSnapshotId.make(uuidV4Unsafe()),
      projectId: input.projectId,
      t3ThreadId: input.threadId,
      modelSelection: input.modelSelection,
    },
    thread,
  ).pipe(
    Effect.provideService(ProviderInstanceRegistry, providerInstances),
    Effect.provideService(FileSystem.FileSystem, fileSystem),
    Effect.provideService(ExecutionPolicy, runtimePolicy),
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
        { cwd: bindingCwd },
      );
      if (readiness.status !== "ready") {
        return yield* modelUnreadyError(readiness);
      }
      return {
        existingThread,
        steeredTargetSnapshot,
        modelSelection: steeredTargetSnapshot.modelSelection,
      };
    }

    const readiness = evaluateBotModelReadiness(bot, providers, { cwd: bindingCwd });
    if (readiness.status !== "ready") {
      return yield* modelUnreadyError(readiness);
    }
    const modelSelection = yield* decodeExplicitSelection(readiness.model).pipe(
      Effect.mapError(() => modelUnreadyError(readiness)),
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

// Explicit focus changes keep the location, including a locked scratch directory.
function workspaceBindingForSend(
  preRead: Effect.Success<ReturnType<typeof readPreSendDbState>>,
  payload: MainSendPayload,
  transfer: MainContextTransfer | undefined,
) {
  if (
    !transfer &&
    (payload.matterId !== undefined ||
      preRead.nextMatterFocus !== undefined ||
      preRead.returnToDaily ||
      preRead.existingBinding?.projectId != null)
  )
    return preRead.existingBinding;
  return preRead.replaceBinding ? undefined : preRead.selectedBinding;
}

export const prepareMainSend = Effect.fn("ExodusMainPreflight.prepareSend")(function* (
  services: AmbientRuntimeServices,
  envelope: CommandEnvelope<typeof MainSendCommand>,
  payload: MainSendPayload,
  transfer?: MainContextTransfer,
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
  const preRead = yield* readPreSendDbState(sql, envelope, payload, transfer);
  const existingBinding = preRead.replaceBinding ? undefined : preRead.selectedBinding;
  const questionBinding = yield* MainQuestionContinuationBinding;
  if (
    questionBinding !== undefined &&
    (existingBinding?.bindingId !== questionBinding.bindingId ||
      existingBinding.threadId !== questionBinding.threadId ||
      preRead.targetGeneration !== questionBinding.generation)
  )
    return yield* mainError("binding_invalidated", { _tag: "target_invalidated" });
  const initialProviders = yield* providerRegistry.getProviders;
  const selected = preRead.bot.defaultModel;
  const providers: ReadonlyArray<ServerProvider> =
    preRead.existingBinding === undefined &&
    payload.steerTargetRunId === undefined &&
    selected !== null &&
    !isPiDefaultModel(selected.model) &&
    evaluateBotModelReadiness(preRead.bot, initialProviders, null).status !== "ready"
      ? yield* providerRegistry.getProvidersAfterFirstCheck(selected.instanceId)
      : initialProviders;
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
    workspaceBindingForSend(preRead, payload, transfer),
    targetThreadId,
    payload.text,
  );
  const workspace = yield* resolveWorkspaceDetails(services, {
    projectId: location.projectId,
    threadId: targetThreadId,
    cwd: location.targetCwd,
    botName: preRead.bot.name,
    modelSelection,
    existingThread,
  }).pipe(Effect.onError(() => cleanupMainScratchFolder(services, location.allocatedScratchDir)));

  let allowedSkillIds: ReadonlyArray<SkillId>;
  if (payload.fileTaskReview) {
    allowedSkillIds = [];
  } else if (steeredTargetSnapshot !== undefined) {
    allowedSkillIds = [...steeredTargetSnapshot.allowedSkillIds];
  } else {
    const instance = yield* (
      Option.getOrUndefined(services.providerInstances)?.getInstance(modelSelection.instanceId) ??
        Effect.undefined
    );
    const discovered = yield* discoverExecutionSkills(
      instance,
      location.projectId,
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
      ...preRead.skillConfigs,
      targetProjectId: location.projectId,
    }).allowedSkillIds;
  }
  return {
    ...(transfer ? { transfer } : {}),
    bot: preRead.bot,
    conversationId: preRead.conversation.conversationId,
    existingBinding: preRead.existingBinding,
    selectedBinding: preRead.selectedBinding,
    replaceBinding: preRead.replaceBinding,
    targetBindingId,
    targetGeneration: preRead.targetGeneration,
    targetProjectId: location.projectId,
    targetMatterId: preRead.targetMatterId,
    ...(preRead.nextMatterFocus === undefined ? {} : { nextMatterFocus: preRead.nextMatterFocus }),
    ...(preRead.returnToDaily ? { returnToDaily: true as const } : {}),
    targetThreadId,
    targetCwd: location.targetCwd,
    allocatedScratchDir: location.allocatedScratchDir,
    modelSelection,
    runtimeMode: workspace.policy.runtimeMode,
    workspaceIdentity: workspace.workspaceIdentity,
    allowedSkillIds,
    steeredTargetSnapshot,
    heldQueueDisposition: payload.heldQueueDisposition,
  };
});
