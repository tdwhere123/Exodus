import type { ChatAttachment } from "@exodus/contracts/content";
import {
  MessageId,
  Revision,
  type ProjectId,
  type ThreadId,
  type Bot,
} from "@exodus/contracts/protocol/identity";
import {
  DEFAULT_NO_PROJECT_TOOL_IDS,
  ExecutionSnapshotId,
  ExplicitPiModelSelection,
  ToolId,
  type OrchestrationV2HeldQueueDisposition,
  type SkillId,
} from "@exodus/contracts/execution";
import {
  CreateBotsToolName,
  UpdateSelfAgreementToolName,
  UpdateSelfHabitsToolName,
  personaSelfWriteCeilingId,
} from "@exodus/contracts/bot";
import { BotHistoryToolNames, type ForkProjection } from "@exodus/contracts/conversation";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import * as RuntimePolicy from "../../execution/engine/projects/RuntimePolicy.ts";
import type { ProjectStoreV2 } from "../../workspace/project/store/ProjectStore.ts";
import type { ManagedProjectFolders } from "../../workspace/project/store/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../execution/provider/registry/ProviderInstanceRegistry.ts";
import type { ProviderRegistry } from "../../execution/provider/registry/ProviderRegistry.ts";
import { evaluateBotModelReadiness } from "../../bot/readiness/botModelReadiness.ts";
import { readBotSkillConfigs, resolveBotSkills } from "../../bot/identity/botSkills.ts";
import { StartWorkerToolName } from "../../access/tool-policy/toolExposurePolicy.ts";
import {
  executionDispatchSelection,
  resolveExecutionWorkspace,
} from "../../execution/binding/executionStart.ts";
import {
  type CatalogSkill,
  discoverExecutionSkills,
  mergeDiscoveredWithCatalog,
} from "../../execution/binding/skillResolution.ts";
import type { ForkBindingRow } from "./forkStore.ts";

const decodeExplicitModel = Schema.decodeUnknownEffect(ExplicitPiModelSelection);
const unavailable = { _tag: "configuration_unavailable" } as const;

export interface ForkSendDependencies {
  readonly providerRegistry: ProviderRegistry["Service"];
  readonly providerInstances: ProviderInstanceRegistry["Service"];
  readonly runtimePolicy: RuntimePolicy.RuntimePolicyV2["Service"];
  readonly projects: ProjectStoreV2["Service"];
  readonly managedFolders: ManagedProjectFolders["Service"] | undefined;
  readonly fileSystem: FileSystem.FileSystem;
  readonly skillCatalog: ReadonlyArray<CatalogSkill>;
}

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
    ...BotHistoryToolNames.map((name) => ToolId.make(name)),
    ToolId.make(StartWorkerToolName),
  ];
  const candidate = projectId === null ? base : [...PROJECT_DEFAULT_TOOL_IDS, ...base];
  return [...new Set(candidate)].filter((tool) => tool !== CreateBotsToolName);
}

export const allocateForkScratch = Effect.fn("ExodusForkSend.allocateScratch")(function* (
  forkThreadId: ThreadId,
  managedFolders: ManagedProjectFolders["Service"] | undefined,
) {
  if (managedFolders === undefined) return yield* Effect.fail(unavailable);
  const scratch = yield* managedFolders.ensureScratchProject.pipe(
    Effect.mapError(() => unavailable),
  );
  const folder = yield* managedFolders
    .folderForThread({ projectId: scratch.projectId, threadId: forkThreadId, text: "Fork" })
    .pipe(Effect.mapError(() => unavailable));
  return yield* Effect.fromOption(folder).pipe(Effect.mapError(() => unavailable));
});

const resolveWorkspaceIdentityForSend = Effect.fn("ExodusForkSend.resolveWorkspaceIdentity")(
  function* (
    deps: ForkSendDependencies,
    input: {
      readonly snapshotId: ExecutionSnapshotId;
      readonly binding: ForkBindingRow;
      readonly projectId: ProjectId | null;
      readonly threadProjectId: ProjectId;
      readonly title: string;
      readonly originThreadId: ThreadId;
      readonly modelSelection: ExplicitPiModelSelection;
      readonly utcNow: DateTime.Utc;
    },
  ) {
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
      deps.managedFolders?.isScratchProject,
    ).pipe(
      Effect.provideService(ProviderInstanceRegistry, deps.providerInstances),
      Effect.provideService(RuntimePolicy.RuntimePolicyV2, deps.runtimePolicy),
      Effect.provideService(FileSystem.FileSystem, deps.fileSystem),
      Effect.map(({ workspaceIdentity }) => workspaceIdentity),
      Effect.mapError(() => unavailable),
    );
  },
);

export const resolveForkSendContext = Effect.fn("ExodusForkSend.resolveContext")(function* (
  deps: ForkSendDependencies,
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
  const providerList = yield* deps.providerRegistry.getProviders;
  const readiness = evaluateBotModelReadiness(
    { ...bot, defaultModel: effectiveSelection },
    providerList,
    binding.cwd,
  );
  if (readiness.status !== "ready") return yield* Effect.fail(unavailable);
  const modelSelection = yield* decodeExplicitModel(readiness.model).pipe(
    Effect.mapError(() => unavailable),
  );
  const instance = yield* deps.providerInstances.getInstance(modelSelection.instanceId);
  const skillConfigs = yield* readBotSkillConfigs(bot.botId);
  const discovered = yield* discoverExecutionSkills(instance, projectId, binding.cwd).pipe(
    Effect.mapError(() => unavailable),
  );
  const allowedSkillIds: ReadonlyArray<SkillId> = resolveBotSkills({
    discovered: mergeDiscoveredWithCatalog(discovered, deps.skillCatalog),
    configs: skillConfigs,
    targetProjectId: projectId,
  }).allowedSkillIds;
  const [nativeThread] = yield* sql<{ readonly projectId: ProjectId }>`
    SELECT project_id AS projectId FROM orchestration_v2_projection_threads
    WHERE thread_id = ${binding.threadId} AND deleted_at IS NULL LIMIT 1
  `;
  let threadProjectId = nativeThread?.projectId ?? projectId;
  if (threadProjectId === null) {
    const root = yield* deps.managedFolders?.scratchRoot ?? Effect.succeedNone;
    if (Option.isNone(root)) return yield* Effect.fail(unavailable);
    const scratch = yield* deps.projects.findActiveByWorkspaceRoot(root.value).pipe(
      Effect.flatMap(Effect.fromOption),
      Effect.mapError(() => unavailable),
    );
    threadProjectId = scratch.projectId;
  }
  const utcNow = yield* DateTime.now;
  const snapshotId = ExecutionSnapshotId.make(`fork-snap-${uuidV4Unsafe()}`);
  const workspaceIdentity = yield* resolveWorkspaceIdentityForSend(deps, {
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
