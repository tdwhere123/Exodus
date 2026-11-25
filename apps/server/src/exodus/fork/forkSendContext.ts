import {
  type ChatAttachment,
  MessageId,
  type OrchestrationV2HeldQueueDisposition,
  ProjectId,
  type ThreadId,
} from "@exodus/contracts";
import {
  type Bot,
  CreateBotsToolName,
  DEFAULT_NO_PROJECT_TOOL_IDS,
  ExecutionSnapshotId,
  ExplicitPiModelSelection,
  type ForkProjection,
  Revision,
  type SkillId,
  type SourceRevisionRef,
  ToolId,
  UpdateSelfAgreementToolName,
  UpdateSelfHabitsToolName,
  personaSelfWriteCeilingId,
} from "@exodus/contracts/exodus";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import * as RuntimePolicy from "../../orchestration-v2/projects/RuntimePolicy.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../provider/registry/ProviderRegistry.ts";
import { evaluateBotModelReadiness } from "../bots/botModelReadiness.ts";
import { readBotSkillConfigs, resolveBotSkills } from "../bots/botSkills.ts";
import { StartWorkerToolName } from "../mcp/tools.ts";
import {
  executionDispatchSelection,
  resolveExecutionWorkspace,
} from "../runtime/executionStart.ts";
import {
  ExecutionSkillCatalog,
  discoverExecutionSkills,
  mergeDiscoveredWithCatalog,
} from "../runtime/skillResolution.ts";
import { readSegmentProjectInTx } from "../segments/segmentStore.ts";
import type { ForkBindingRow } from "./forkStore.ts";

const decodeExplicitModel = Schema.decodeUnknownEffect(ExplicitPiModelSelection);
const unavailable = { _tag: "configuration_unavailable" } as const;

const PROJECT_DEFAULT_TOOL_IDS: ReadonlyArray<ToolId> = [
  ToolId.make("read"),
  ToolId.make("write"),
  ToolId.make("edit"),
  ToolId.make("grep"),
  ToolId.make("find"),
  ToolId.make("ls"),
  ToolId.make("bash"),
];

function resolveForkAllowedToolIds(projectId: ProjectId | null): ReadonlyArray<ToolId> {
  const base: ReadonlyArray<ToolId> = [
    ...DEFAULT_NO_PROJECT_TOOL_IDS,
    ToolId.make("mcp__exodus__tool_search"),
    ToolId.make(personaSelfWriteCeilingId(UpdateSelfAgreementToolName)),
    ToolId.make(personaSelfWriteCeilingId(UpdateSelfHabitsToolName)),
    ToolId.make(StartWorkerToolName),
  ];
  const candidate = projectId === null ? base : [...PROJECT_DEFAULT_TOOL_IDS, ...base];
  return [...new Set(candidate)].filter((tool) => tool !== CreateBotsToolName);
}

export const resolveForkTargetWorkspace = Effect.fn("ExodusForkSend.resolveTargetWorkspace")(
  function* (
    sql: SqlClient.SqlClient,
    targetProjectId: ProjectId | null,
    forkThreadId: ThreadId,
    originCwd: string,
    allocateScratchFolder = true,
  ) {
    if (targetProjectId !== null) {
      const project = yield* readSegmentProjectInTx(targetProjectId).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
      );
      if (project === undefined) return yield* Effect.fail({ _tag: "target_invalidated" } as const);
      return { cwd: project.cwd, threadProjectId: targetProjectId };
    }
    const managedFolders = Option.getOrUndefined(
      yield* Effect.serviceOption(ManagedProjectFolders),
    );
    if (managedFolders === undefined) {
      return {
        cwd: `/scratch/${forkThreadId}`,
        threadProjectId: ProjectId.make("scratch-default"),
      };
    }
    const scratch = yield* managedFolders.ensureScratchProject.pipe(
      Effect.mapError(() => unavailable),
    );
    if (!allocateScratchFolder) {
      return {
        cwd: originCwd,
        threadProjectId: scratch.projectId,
      };
    }
    const folder = yield* managedFolders
      .folderForThread({ projectId: scratch.projectId, threadId: forkThreadId, text: "Fork" })
      .pipe(Effect.mapError(() => unavailable));
    return {
      cwd: Option.getOrElse(folder, () => `/scratch/${forkThreadId}`),
      threadProjectId: scratch.projectId,
    };
  },
);

const resolveWorkspaceIdentityForSend = Effect.fn("ExodusForkSend.resolveWorkspaceIdentity")(
  function* (input: {
    readonly snapshotId: ExecutionSnapshotId;
    readonly binding: ForkBindingRow;
    readonly projectId: ProjectId | null;
    readonly threadProjectId: ProjectId;
    readonly title: string;
    readonly originThreadId: ThreadId;
    readonly modelSelection: ExplicitPiModelSelection;
    readonly utcNow: DateTime.Utc;
  }) {
    const providerInstances = Option.getOrUndefined(
      yield* Effect.serviceOption(ProviderInstanceRegistry),
    );
    const runtimePolicy = Option.getOrUndefined(
      yield* Effect.serviceOption(RuntimePolicy.RuntimePolicyV2),
    );
    const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
    if (providerInstances === undefined || runtimePolicy === undefined || Option.isNone(fsOpt)) {
      return {
        cwdSource: "worktreePath" as const,
        cwd: input.binding.cwd,
        trackedRoots: [],
        extraRoots: [],
      };
    }
    return yield* resolveExecutionWorkspace(
      {
        snapshotId: input.snapshotId,
        t3ThreadId: input.binding.threadId,
        projectId: input.projectId,
        modelSelection: input.modelSelection,
      },
      {
        createdBy: "user",
        creationSource: "web",
        id: input.binding.threadId,
        projectId: input.threadProjectId,
        title: input.title,
        providerInstanceId: input.modelSelection.instanceId,
        modelSelection: executionDispatchSelection(input.modelSelection),
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: input.binding.cwd,
        activeProviderThreadId: null,
        lineage: {
          parentThreadId: input.originThreadId,
          relationshipToParent: "fork",
          rootThreadId: input.originThreadId,
        },
        forkedFrom: null,
        createdAt: input.utcNow,
        updatedAt: input.utcNow,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
      Option.getOrUndefined(yield* Effect.serviceOption(ManagedProjectFolders))?.isScratchProject,
    ).pipe(
      Effect.provideService(ProviderInstanceRegistry, providerInstances),
      Effect.provideService(RuntimePolicy.RuntimePolicyV2, runtimePolicy),
      Effect.provideService(FileSystem.FileSystem, fsOpt.value),
      Effect.map(({ workspaceIdentity }) => workspaceIdentity),
      Effect.mapError(() => unavailable),
    );
  },
);

export const resolveForkSendContext = Effect.fn("ExodusForkSend.resolveContext")(function* (
  sql: SqlClient.SqlClient,
  bot: Bot,
  binding: ForkBindingRow,
  projectId: ProjectId | null,
  modelOverride: Bot["defaultModel"],
  title: string,
  originThreadId: ThreadId,
) {
  const effectiveSelection = modelOverride ?? bot.defaultModel;
  if (effectiveSelection === null) return yield* Effect.fail(unavailable);
  const providers = Option.getOrUndefined(yield* Effect.serviceOption(ProviderRegistry));
  if (providers !== undefined) {
    const providerList = yield* providers.getProviders;
    if (
      providerList.length > 0 &&
      evaluateBotModelReadiness(
        { ...bot, defaultModel: effectiveSelection },
        providerList,
        binding.cwd,
      ).status !== "ready"
    ) {
      return yield* Effect.fail(unavailable);
    }
  }
  const modelSelection = yield* decodeExplicitModel({
    instanceId: effectiveSelection.instanceId,
    model: effectiveSelection.model,
    effort: effectiveSelection.effort ?? "medium",
  }).pipe(Effect.mapError(() => unavailable));
  const providerInstances = Option.getOrUndefined(
    yield* Effect.serviceOption(ProviderInstanceRegistry),
  );
  const instance =
    providerInstances === undefined
      ? undefined
      : yield* providerInstances.getInstance(modelSelection.instanceId);
  const skillCatalog = Option.getOrElse(
    yield* Effect.serviceOption(ExecutionSkillCatalog),
    () => [],
  );
  const skillConfigs = yield* readBotSkillConfigs(bot.botId);
  const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
  const pathOpt = yield* Effect.serviceOption(Path.Path);
  const discovered =
    Option.isSome(fsOpt) && Option.isSome(pathOpt)
      ? yield* discoverExecutionSkills(instance, projectId, binding.cwd).pipe(
          Effect.provideService(FileSystem.FileSystem, fsOpt.value),
          Effect.provideService(Path.Path, pathOpt.value),
          Effect.mapError(() => unavailable),
        )
      : [];
  const allowedSkillIds: ReadonlyArray<SkillId> = resolveBotSkills({
    discovered: mergeDiscoveredWithCatalog(discovered, skillCatalog),
    configs: skillConfigs,
    targetProjectId: projectId,
  }).allowedSkillIds;
  const [nativeThread] = yield* sql<{ readonly projectId: ProjectId }>`
    SELECT project_id AS projectId FROM orchestration_v2_projection_threads
    WHERE thread_id = ${binding.threadId} AND deleted_at IS NULL LIMIT 1
  `;
  const threadProjectId =
    nativeThread?.projectId ??
    projectId ??
    (yield* resolveForkTargetWorkspace(sql, null, binding.threadId, binding.cwd, false))
      .threadProjectId;
  const utcNow = yield* DateTime.now;
  const snapshotId = ExecutionSnapshotId.make(`fork-snap-${uuidV4Unsafe()}`);
  const workspaceIdentity = yield* resolveWorkspaceIdentityForSend({
    snapshotId,
    binding,
    projectId,
    threadProjectId,
    title,
    originThreadId,
    modelSelection,
    utcNow,
  });
  return {
    modelSelection,
    allowedSkillIds,
    allowedToolIds: resolveForkAllowedToolIds(projectId),
    snapshotId,
    threadProjectId,
    hasNativeThread: nativeThread !== undefined,
    workspaceIdentity,
    now: DateTime.formatIso(utcNow),
  };
});

export function buildForkSendDispatch(input: {
  readonly fork: ForkProjection;
  readonly binding: ForkBindingRow;
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly explicitSources: ReadonlyArray<SourceRevisionRef>;
  readonly heldQueueDisposition: OrchestrationV2HeldQueueDisposition | undefined;
  readonly context: {
    readonly modelSelection: ExplicitPiModelSelection;
    readonly allowedSkillIds: ReadonlyArray<SkillId>;
    readonly allowedToolIds: ReadonlyArray<ToolId>;
    readonly snapshotId: ExecutionSnapshotId;
    readonly threadProjectId: ProjectId;
    readonly hasNativeThread: boolean;
    readonly workspaceIdentity: {
      readonly cwdSource: "projectRoot" | "worktreePath" | "override";
      readonly cwd: string;
      readonly trackedRoots: ReadonlyArray<string>;
      readonly extraRoots: ReadonlyArray<string>;
    };
    readonly now: string;
  };
}) {
  const messageId = MessageId.make(`fork-msg-${uuidV4Unsafe()}`);
  const dispatchSelection = executionDispatchSelection(input.context.modelSelection);
  return {
    result: {
      kind: "accepted" as const,
      forkConversationId: input.fork.forkConversationId,
      bindingId: input.binding.bindingId,
      threadId: input.binding.threadId,
      messageId,
      snapshotId: input.context.snapshotId,
      modelSelection: input.context.modelSelection,
      allowedSkillIds: [...input.context.allowedSkillIds],
      allowedToolIds: [...input.context.allowedToolIds],
      handoffId: input.fork.handoffId,
    },
    effect: {
      threadId: input.binding.threadId,
      request: {
        type: "exodus.native.dispatch" as const,
        create: input.context.hasNativeThread
          ? null
          : {
              type: "thread.create" as const,
              projectId: input.context.threadProjectId,
              title: input.fork.title,
              modelSelection: dispatchSelection,
              runtimeMode: "full-access" as const,
              interactionMode: "default" as const,
              branch: null,
              worktreePath: input.binding.cwd,
              createdBy: "user" as const,
              creationSource: "web" as const,
            },
        message: {
          type: "message.dispatch" as const,
          messageId,
          text: input.text,
          attachments: [...input.attachments],
          modelSelection: dispatchSelection,
          dispatchMode: { type: "start_immediately" as const },
          ...(input.heldQueueDisposition === undefined
            ? {}
            : { heldQueueDisposition: input.heldQueueDisposition }),
          createdBy: "user" as const,
          creationSource: "web" as const,
        },
      },
      snapshot: {
        snapshotId: input.context.snapshotId,
        bindingId: input.binding.bindingId,
        bindingGeneration: input.binding.generation,
        conversationId: input.fork.forkConversationId,
        projectId: input.fork.projectId,
        t3ThreadId: input.binding.threadId,
        workspaceIdentity: input.context.workspaceIdentity,
        modelSelection: input.context.modelSelection,
        allowedToolIds: [...input.context.allowedToolIds],
        toolPolicyRevision: Revision.make(1),
        allowedSkillIds: [...input.context.allowedSkillIds],
        createdAt: input.context.now,
        ...(input.explicitSources.length === 0
          ? {}
          : { explicitSources: [...input.explicitSources] }),
      },
    },
  };
}
