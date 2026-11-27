import {
  MessageId,
  PositiveInt,
  ProjectId,
  ThreadId,
  BindingId,
  ExecutionBindingProjection,
  Revision,
  WorkAttemptId,
  type Bot,
  type BotId,
  type NodeId,
  type RoomId,
  type RunId,
} from "@exodus/contracts/protocol/identity";
import type { BotModelReadiness } from "@exodus/contracts/bot";
import type { ServerProvider } from "@exodus/contracts/host";
import { type ExecutionCallerContext } from "@exodus/contracts/access";
import { MessageId as OriginMessageId } from "@exodus/contracts/conversation";
import { ExplicitPiModelSelection, type SkillId } from "@exodus/contracts/execution";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import type { StartWorkerPayload, WorkItem, WorkLaunchMode, WorkOrigin } from "@exodus/contracts/work";
import { derive } from "@exodus/provider-core/server/IdAllocator";
import type { DiscoveredBotSkill } from "@exodus/shared/exodusSkills";
import * as Context from "effect/Context";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import {
  executionCallerConversationId,
  type SourceAuthorization,
} from "../../access/disclosure/SourceAuthorization.ts";
import type { FrozenWorkerDispatchActor } from "../../access/project-grants/projectGrantRequestStore.ts";
import { ServerConfig } from "../../platform/config/ServerConfig.ts";
import { ProjectStoreV2 } from "../../workspace/project/store/ProjectStore.ts";
import { ManagedProjectFolders } from "../../workspace/project/store/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../execution/provider/registry/ProviderRegistry.ts";
import { requireActiveBot } from "../../protocol/command/CommandPreconditions.ts";
import { workerDelegationCommandId, workerSnapshotId } from "../../execution/binding/DispatchEffect.ts";
import {
  executionDispatchSelection,
  resolveExecutionWorkspace,
} from "../../execution/binding/executionStart.ts";
import { type ExecutionSnapshotAdmission } from "../../execution/binding/executionSnapshots.ts";
import { discoverExecutionSkills } from "../../execution/binding/skillResolution.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import { validateAndPinWorkerSources } from "../result/workResultPublication.ts";
import {
  appendRetryAttemptInTx,
  createWorkItemWithInitialAttemptInTx,
  resumeWaitingWorkItemWithInitialAttemptInTx,
} from "../item/workStore.ts";
import { workerToolPolicy } from "./workerToolPolicy.ts";

export interface WorkBotParticipantShape {
  readonly readBotById: (
    sql: SqlClient.SqlClient,
    botId: BotId,
  ) => Effect.Effect<
    Pick<Bot, "botId" | "lifecycle" | "version" | "defaultModel"> | undefined,
    SqlError
  >;
  readonly evaluateBotModelReadiness: (
    bot: Pick<Bot, "botId" | "defaultModel">,
    providers: ReadonlyArray<ServerProvider>,
    cwd?: string | null,
    defaultEffort?: "medium" | "off",
  ) => BotModelReadiness;
  readonly resolveAllowedSkillIds: (input: {
    readonly sql: SqlClient.SqlClient;
    readonly discovered: ReadonlyArray<DiscoveredBotSkill>;
    readonly botId: BotId;
    readonly targetProjectId: ProjectId | null;
  }) => Effect.Effect<ReadonlyArray<SkillId>, SqlError>;
}

const defaultWorkBotParticipant: WorkBotParticipantShape = {
  readBotById: () => Effect.undefined,
  evaluateBotModelReadiness: (bot) => ({
    botId: bot.botId,
    status: "unready",
    model: null,
    reason: "unconfigured",
  }),
  resolveAllowedSkillIds: () => Effect.succeed([]),
};

export class WorkBotParticipant extends Context.Reference<WorkBotParticipantShape>(
  "@exodus/server/work/attempt/workAdmission/WorkBotParticipant",
  { defaultValue: () => defaultWorkBotParticipant },
) {}

const invalidated = { _tag: "target_invalidated" } as const;
const denied = { _tag: "permission_denied" } as const;
// This signal rolls back stale preflight without recording an admission failure receipt.
export const workerGrantChanged = Symbol("WorkerGrantChanged");
const unavailable = { _tag: "configuration_unavailable" } as const;
const decodeBinding = Schema.decodeUnknownEffect(ExecutionBindingProjection);
const decodeModel = Schema.decodeUnknownEffect(ExplicitPiModelSelection);

export type WorkerActor =
  | { readonly kind: "retry" }
  | { readonly kind: "bot"; readonly caller: ExecutionCallerContext; readonly runId: RunId }
  | {
      readonly kind: "automation";
      readonly deliveryId: Extract<WorkOrigin["initiator"], { kind: "automation" }>["deliveryId"];
      readonly authorize: (attemptId: WorkAttemptId) => Effect.Effect<
        Pick<ExecutionSnapshotAdmission, "automationGrant" | "disclosures" | "runtimeCeiling">,
        typeof denied | SqlError,
        SqlClient.SqlClient
      >;
    }
  | {
      readonly kind: "workflow_step";
      readonly runId: string;
      readonly stepName: string;
    };

export const invalidateWorkerBindingInTx = Effect.fn("WorkerAdmission.invalidateBinding")(
  function* (bindingId: BindingId) {
    const sql = yield* SqlClient.SqlClient;
    const now = DateTime.formatIso(yield* DateTime.now);
    const [record] = yield* sql`
    UPDATE exodus_execution_bindings
    SET status = 'invalidated', invalidation_reason = 'cancelled', version = version + 1, updated_at = ${now}
    WHERE binding_id = ${bindingId} AND status = 'valid' AND kind = 'ephemeral_worker'
    RETURNING binding_id AS bindingId, conversation_id AS conversationId, bot_id AS botId,
              kind, generation, project_id AS projectId, thread_id AS threadId, status, version,
              invalidation_reason AS invalidationReason, created_at AS createdAt, updated_at AS updatedAt
  `;
    if (record === undefined) return [];
    const binding = yield* decodeBinding(record).pipe(Effect.orDie);
    return [{ kind: "upsert", entity: { entity: "binding", value: binding } }] satisfies DomainProjectionChange[];
  },
);

export const readWorkerOrigin = Effect.fn("WorkerAdmission.readOrigin")(function* (
  origin: Pick<WorkOrigin, "bindingId" | "conversationId">,
  actor?: WorkerActor,
) {
  const sql = yield* SqlClient.SqlClient;
  const [binding] = yield* sql<ExecutionCallerContext & { readonly roomId: RoomId | null }>`
    SELECT b.binding_id AS bindingId, b.conversation_id AS conversationId, b.bot_id AS botId,
           b.kind, b.generation, b.project_id AS projectId, b.thread_id AS threadId,
           c.room_id AS roomId
    FROM exodus_execution_bindings b
    JOIN exodus_conversations c ON c.conversation_id = b.conversation_id
    JOIN exodus_bots bot ON bot.bot_id = b.bot_id
    WHERE b.binding_id = ${origin.bindingId} AND b.conversation_id = ${origin.conversationId}
      AND b.status = 'valid' AND b.kind <> 'ephemeral_worker'
      AND bot.lifecycle = 'active' AND bot.deletion_barrier_at IS NULL
  `;
  if (binding === undefined) return yield* Effect.fail(invalidated);
  if (
    actor?.kind === "bot" &&
    (actor.caller.bindingId !== binding.bindingId ||
      actor.caller.generation !== binding.generation ||
      actor.caller.threadId !== binding.threadId ||
      actor.caller.botId !== binding.botId)
  )
    return yield* Effect.fail(denied);
  if (binding.projectId !== null && !(yield* hasWorkerGrant(binding.botId, binding.projectId))) {
    return yield* Effect.fail(denied);
  }
  return binding;
});

export const resolveParent = Effect.fn("WorkerAdmission.resolveParent")(function* (
  origin: ExecutionCallerContext | null,
  actor: WorkerActor,
  expected: RunId | null | undefined,
  retry: boolean,
) {
  if (origin === null) {
    if (expected != null) return yield* Effect.fail(invalidated);
    return null;
  }
  const sql = yield* SqlClient.SqlClient;
  const [active] = yield* sql<{
    readonly runId: RunId;
    readonly rootNodeId: NodeId | null;
    readonly messageId: string | null;
  }>`
    SELECT run_id AS runId, json_extract(payload_json, '$.rootNodeId') AS rootNodeId,
      json_extract(payload_json, '$.userMessageId') AS messageId
    FROM orchestration_v2_projection_runs WHERE thread_id = ${origin.threadId}
      AND status IN ('preparing', 'starting', 'running', 'waiting')
    ORDER BY ordinal DESC LIMIT 1
  `;
  if (actor.kind === "bot" && actor.runId !== active?.runId) return yield* Effect.fail(denied);
  if (expected !== undefined && expected !== (active?.runId ?? null))
    return yield* Effect.fail(invalidated);
  if (active !== undefined) {
    if (active.rootNodeId === null) return yield* Effect.fail(invalidated);
    return active;
  }
  if (!retry && origin.kind !== "bot_main") return yield* Effect.fail(invalidated);
  return null;
});

export const hasWorkerGrant = Effect.fn("WorkerAdmission.hasGrant")(function* (
  botId: ExecutionCallerContext["botId"],
  projectId: ProjectId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [grant] = yield* sql`
    SELECT 1 FROM exodus_bot_project_grants
    WHERE bot_id = ${botId} AND project_id = ${projectId} AND status = 'active'
  `;
  return grant !== undefined;
});

const resolveReadyModelSelection = Effect.fn("WorkerAdmission.resolveModel")(function* (
  bot: Pick<Bot, "botId" | "defaultModel">,
  payloadModelSelection: StartWorkerPayload["modelSelection"],
  cwd: string,
  botParticipant: WorkBotParticipantShape,
) {
  const providers = yield* ProviderRegistry;
  const providerInstances = yield* ProviderInstanceRegistry;
  const readiness = botParticipant.evaluateBotModelReadiness(
    { ...bot, defaultModel: payloadModelSelection ?? bot.defaultModel },
    yield* providers.getProviders,
    cwd,
    "off",
  );
  if (readiness.status !== "ready") return yield* Effect.fail(unavailable);
  const modelSelection = yield* decodeModel(readiness.model).pipe(
    Effect.mapError(() => unavailable),
  );
  const instance = yield* providerInstances.getInstance(modelSelection.instanceId);
  return { modelSelection, instance };
});

const prepareIsolatedWorkerWorkspace = Effect.fn("WorkerAdmission.prepareIsolatedWorkspace")(
  function* (
    attemptId: WorkAttemptId,
    bot: Pick<Bot, "botId" | "defaultModel">,
    payloadModelSelection: StartWorkerPayload["modelSelection"],
    botParticipant: WorkBotParticipantShape,
  ) {
    const configOpt = yield* Effect.serviceOption(ServerConfig);
    const pathOpt = yield* Effect.serviceOption(Path.Path);
    const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
    const baseStateDir = Option.isSome(configOpt) ? configOpt.value.stateDir : "/tmp";
    const rawIsolatedCwd = Option.isSome(pathOpt)
      ? pathOpt.value.join(baseStateDir, "exodus-isolated-workers", attemptId)
      : `${baseStateDir}/exodus-isolated-workers/${attemptId}`;
    const cwd = Option.isSome(fsOpt)
      ? yield* Effect.gen(function* () {
          yield* fsOpt.value.makeDirectory(rawIsolatedCwd, { recursive: true });
          return yield* fsOpt.value.realPath(rawIsolatedCwd);
        }).pipe(Effect.mapError(() => unavailable))
      : rawIsolatedCwd;
    const { modelSelection, instance } = yield* resolveReadyModelSelection(
      bot,
      payloadModelSelection,
      cwd,
      botParticipant,
    );
    if (instance?.driverKind !== "pi" || !instance.enabled) return yield* Effect.fail(unavailable);
    return {
      nativeProjectId: ProjectId.make(`exodus-isolated-worker:${attemptId}`),
      cwd,
      projectRoot: null as string | null,
      modelSelection,
      model: executionDispatchSelection(modelSelection),
      workspaceIdentity: {
        cwdSource: "override" as const,
        cwd,
        trackedRoots: [],
        extraRoots: [],
      } satisfies ExecutionSnapshotAdmission["workspaceIdentity"],
      discovered: [] as Effect.Success<ReturnType<typeof discoverExecutionSkills>>,
    };
  },
);

export const requireActiveNonScratchProject = Effect.fn("WorkerAdmission.requireProject")(function* (
  projectId: ProjectId,
) {
  const managed = yield* ManagedProjectFolders;
  if (yield* managed.isScratchProject(projectId)) return yield* Effect.fail(invalidated);
  const projects = yield* ProjectStoreV2;
  const project = yield* projects.get(projectId).pipe(Effect.mapError(() => unavailable));
  if (Option.isNone(project) || project.value.archivedAt !== null) return yield* Effect.fail(invalidated);
  return project.value;
});

const prepareProjectWorkerWorkspace = Effect.fn("WorkerAdmission.prepareProjectWorkspace")(
  function* (input: {
    readonly projectId: ProjectId;
    readonly snapshotId: ReturnType<typeof workerSnapshotId>;
    readonly childThreadId: ThreadId;
    readonly title: string;
    readonly bot: Pick<Bot, "botId" | "defaultModel">;
    readonly payloadModelSelection: StartWorkerPayload["modelSelection"];
    readonly now: Effect.Success<typeof DateTime.now>;
    readonly botParticipant: WorkBotParticipantShape;
  }) {
    const managed = yield* ManagedProjectFolders;
    const project = yield* requireActiveNonScratchProject(input.projectId);
    const { modelSelection, instance } = yield* resolveReadyModelSelection(
      input.bot,
      input.payloadModelSelection,
      project.workspaceRoot,
      input.botParticipant,
    );
    const model = executionDispatchSelection(modelSelection);
    const workspace = yield* resolveExecutionWorkspace(
      { snapshotId: input.snapshotId, t3ThreadId: input.childThreadId, projectId: input.projectId, modelSelection },
      {
        id: input.childThreadId, projectId: input.projectId, title: input.title,
        providerInstanceId: model.instanceId, modelSelection: model,
        createdBy: "agent", creationSource: "mcp", runtimeMode: "approval-required",
        interactionMode: "default", branch: null, worktreePath: null, activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: input.childThreadId },
        forkedFrom: null, createdAt: input.now, updatedAt: input.now,
        archivedAt: null, settledOverride: null, settledAt: null, lastVisitedAt: null, deletedAt: null,
      },
      managed.isScratchProject,
    ).pipe(Effect.mapError(() => unavailable));
    const cwd = workspace.workspaceIdentity.cwd;
    return {
      nativeProjectId: input.projectId,
      cwd,
      projectRoot: project.workspaceRoot as string | null,
      modelSelection,
      model,
      workspaceIdentity: workspace.workspaceIdentity,
      discovered: yield* discoverExecutionSkills(instance, input.projectId, cwd).pipe(
        Effect.mapError(() => unavailable),
      ),
    };
  },
);

export type OriginContext = Effect.Success<ReturnType<typeof readWorkerOrigin>>;
export type ParentContext = Effect.Success<ReturnType<typeof resolveParent>>;

export function resolveWorkerAudience(
  origin: OriginContext | null,
  payload: StartWorkerPayload,
): WorkOrigin["audience"] {
  return origin === null || payload.origin.conversationId === null
    ? payload.origin.audience
    : origin.roomId === null
      ? { kind: "bot_private", botId: origin.botId }
      : { kind: "room", roomId: origin.roomId };
}

export const verifyWorkerExplicitSources = Effect.fn("WorkerAdmission.verifyExplicitSources")(
  function* (resolvedAudience: WorkOrigin["audience"], payload: StartWorkerPayload) {
    if (
      (resolvedAudience.kind === "room" || resolvedAudience.kind === "project") &&
      (payload.explicitSources?.length ?? 0) > 0
    ) {
      for (const ref of payload.explicitSources!) {
        const source = yield* lookupFormalSource(ref.sourceId).pipe(
          Effect.catchTags({ SchemaError: () => Effect.undefined }),
        );
        if (source?.owner.kind === "user_private") {
          return yield* Effect.fail(denied);
        }
      }
    }
  },
);

const expectedResumeParentRunId = (
  payload: StartWorkerPayload,
  actor: FrozenWorkerDispatchActor,
): RunId | null =>
  payload.parentRunId !== undefined
    ? payload.parentRunId
    : actor.kind === "bot"
      ? actor.runId
      : null;

const resolveResumeParent = Effect.fn("WorkerAdmission.resolveResumeParent")(function* (
  origin: OriginContext | null,
  expectedParentRunId: RunId | null | undefined,
): Effect.fn.Return<ParentContext, typeof invalidated | SqlError, SqlClient.SqlClient> {
  if (origin === null || expectedParentRunId == null) return null;
  const sql = yield* SqlClient.SqlClient;
  const [parent] = yield* sql<{
    readonly runId: RunId;
    readonly rootNodeId: NodeId | null;
    readonly messageId: string | null;
  }>`
    SELECT run_id AS runId, json_extract(payload_json, '$.rootNodeId') AS rootNodeId,
      json_extract(payload_json, '$.userMessageId') AS messageId
    FROM orchestration_v2_projection_runs
    WHERE thread_id = ${origin.threadId} AND run_id = ${expectedParentRunId}
      AND status IN ('preparing', 'starting', 'running', 'waiting', 'completed')
  `;
  return parent?.rootNodeId == null ? null : parent;
});

const prepareAttemptWithResolvedContext = Effect.fn("WorkerAdmission.prepareWithContext")(function* (
  payload: StartWorkerPayload,
  actor: WorkerActor,
  origin: OriginContext | null,
  parent: ParentContext,
) {
  yield* verifyWorkerExplicitSources(resolveWorkerAudience(origin, payload), payload);
  const botParticipant = yield* WorkBotParticipant;
  const bot = yield* botParticipant.readBotById(yield* SqlClient.SqlClient, payload.responsibleBotId);
  if (bot?.lifecycle !== "active") return yield* Effect.fail(invalidated);

  const attemptId = WorkAttemptId.make(uuidV4Unsafe());
  const snapshotId = workerSnapshotId(attemptId);
  const nativeCommandId = workerDelegationCommandId(snapshotId);
  const childThreadId =
    parent === null
      ? ThreadId.make(`worker-${attemptId}`)
      : derive.delegatedTaskThread({ commandId: nativeCommandId });
  const now = yield* DateTime.now;
  const title = payload.title ?? payload.goal;
  const skillBotId = actor.kind === "bot" ? actor.caller.botId : bot.botId;

  const preparedEnv =
    payload.projectId === null
      ? yield* prepareIsolatedWorkerWorkspace(attemptId, bot, payload.modelSelection, botParticipant)
      : yield* prepareProjectWorkerWorkspace({
          projectId: payload.projectId,
          snapshotId,
          childThreadId,
          title,
          bot,
          payloadModelSelection: payload.modelSelection,
          now,
          botParticipant,
        });

  const bindingId = BindingId.make(`worker-${attemptId}`);
  return {
    kind: "prepared_attempt" as const,
    attemptId,
    bindingId,
    childThreadId,
    parent,
    projectId: payload.projectId,
    nativeProjectId: preparedEnv.nativeProjectId,
    title,
    model: preparedEnv.model,
    cwd: preparedEnv.cwd,
    projectRoot: preparedEnv.projectRoot,
    botVersion: bot.version,
    skillBotId,
    discovered: preparedEnv.discovered,
    snapshot: {
      snapshotId,
      bindingId,
      bindingGeneration: PositiveInt.make(1),
      conversationId: payload.origin.conversationId,
      projectId: payload.projectId,
      t3ThreadId: childThreadId,
      modelSelection: preparedEnv.modelSelection,
      workspaceIdentity: preparedEnv.workspaceIdentity,
      allowedToolIds: workerToolPolicy(payload.projectId, payload.allowedToolIds),
      toolPolicyRevision: Revision.make(1),
      createdAt: DateTime.formatIso(now),
      ...(payload.explicitSources === undefined
        ? {}
        : { explicitSources: payload.explicitSources }),
    },
  };
});

export const prepareWorkerAttempt = Effect.fn("WorkerAdmission.prepareAttempt")(function* (
  payload: StartWorkerPayload,
  actor: WorkerActor,
  retry: boolean,
) {
  const origin =
    payload.origin.conversationId === null ? null : yield* readWorkerOrigin(payload.origin, actor);
  const parent = yield* resolveParent(origin, actor, payload.parentRunId, retry);
  return yield* prepareAttemptWithResolvedContext(payload, actor, origin, parent);
});

export const prepareWorkerAttemptForGrantResume = Effect.fn(
  "WorkerAdmission.prepareForGrantResume",
)(function* (payload: StartWorkerPayload, actor: FrozenWorkerDispatchActor) {
  const origin =
    payload.origin.conversationId === null ? null : yield* readWorkerOrigin(payload.origin, actor);
  const parent = yield* resolveResumeParent(origin, expectedResumeParentRunId(payload, actor));
  return yield* prepareAttemptWithResolvedContext(payload, actor, origin, parent);
});

export type PreparedWorkerAttempt = Effect.Success<ReturnType<typeof prepareWorkerAttempt>>;

const insertWorkerBinding = Effect.fn("WorkerAdmission.insertBinding")(function* (
  { bindingId, childThreadId, cwd }: PreparedWorkerAttempt,
  conversationId: WorkOrigin["conversationId"],
  payload: StartWorkerPayload,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [record] = yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, version, created_at, updated_at
    ) VALUES (
      ${bindingId}, ${conversationId}, ${payload.responsibleBotId}, 'ephemeral_worker', 1,
      ${payload.projectId}, ${cwd}, ${childThreadId}, 'valid', 1, ${now}, ${now}
    )
    RETURNING binding_id AS bindingId, conversation_id AS conversationId, bot_id AS botId,
              kind, generation, project_id AS projectId, thread_id AS threadId, status, version,
              invalidation_reason AS invalidationReason, created_at AS createdAt, updated_at AS updatedAt
  `;
  return yield* decodeBinding(record).pipe(Effect.orDie);
});

function planWorkerDispatch(
  prepared: PreparedWorkerAttempt,
  snapshot: ExecutionSnapshotAdmission,
  payload: StartWorkerPayload,
  _actor: WorkerActor,
  originThreadId: ThreadId | undefined,
  launchMode: WorkLaunchMode,
) {
  const { childThreadId, attemptId } = prepared;
  const createdBy = "agent" as const;
  const creationSource = "mcp" as const;
  return {
    threadId: childThreadId,
    snapshot,
    request: {
      type: "exodus.native.dispatch" as const,
      create: {
        type: "thread.create" as const,
        projectId: prepared.nativeProjectId,
        title: prepared.title,
        modelSelection: prepared.model,
        runtimeMode: "approval-required" as const,
        interactionMode: "default" as const,
        branch: null,
        worktreePath: prepared.projectId === null ? prepared.cwd : null,
        createdBy,
        creationSource,
      },
      message: {
        type: "message.dispatch" as const,
        worker: { attemptId, launchMode },
        messageId:
          launchMode === "idle_standalone"
            ? MessageId.make(`worker-prompt-${attemptId}`)
            : derive.delegatedTaskMessage({ commandId: workerDelegationCommandId(snapshot.snapshotId) }),
        text: `${payload.prompt}\n\nGoal: ${payload.goal}\nCompletion condition: ${payload.completionCondition}`,
        attachments: [],
        modelSelection: prepared.model,
        dispatchMode: { type: "start_immediately" as const },
        ...(originThreadId === undefined || launchMode === "idle_standalone" ? {} : { senderThreadId: originThreadId }),
        createdBy,
        creationSource,
      },
    },
  };
}

export function resolveOriginWorkOrigin(
  payload: StartWorkerPayload,
  actor: WorkerActor,
  origin: OriginContext | null,
  parentMessageId: string | null | undefined,
  resolvedAudience: WorkOrigin["audience"],
): Effect.Effect<WorkOrigin, typeof denied> {
  if (origin === null || payload.origin.conversationId === null) return Effect.succeed(payload.origin);
  if (actor.kind !== "bot") return Effect.fail(denied);
  return Effect.succeed({
    conversationId: payload.origin.conversationId,
    bindingId: origin.bindingId,
    messageId: payload.origin.messageId ?? (parentMessageId == null ? null : OriginMessageId.make(parentMessageId)),
    audience: resolvedAudience,
    initiator: { kind: "bot", botId: origin.botId },
  });
}

export const verifyWorkflowStepRunningInTx = Effect.fn("WorkerAdmission.verifyWorkflowStep")(
  function* (actor: WorkerActor) {
    if (actor.kind !== "workflow_step") return;
    const sql = yield* SqlClient.SqlClient;
    const [step] = yield* sql`
      SELECT 1 FROM workflow_steps AS step
      JOIN workflow_runs AS run ON run.run_id = step.run_id
      WHERE step.run_id = ${actor.runId} AND step.name = ${actor.stepName}
        AND step.status = 'running' AND run.ended_at IS NULL
    `;
    if (step === undefined) return yield* Effect.fail(invalidated);
  },
);

export const revalidateWorkerTarget = Effect.fn("WorkerAdmission.revalidateTarget")(function* (
  target: {
    readonly projectId: ProjectId | null;
    readonly projectRoot: string | null;
    readonly cwd?: string;
  },
  originThreadId: ThreadId | undefined,
  messageId: WorkOrigin["messageId"],
) {
  const sql = yield* SqlClient.SqlClient;
  if (target.projectId !== null) {
    const [project] = yield* sql`
      SELECT 1 FROM projection_projects
      WHERE project_id = ${target.projectId} AND workspace_root = ${target.projectRoot}
        AND deleted_at IS NULL AND archived_at IS NULL
    `;
    if (project === undefined) return yield* Effect.fail(invalidated);
  } else if (target.cwd !== undefined) {
    const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
    if (Option.isSome(fsOpt)) {
      const info = yield* fsOpt.value.stat(target.cwd).pipe(Effect.orElseSucceed(() => undefined));
      if (info?.type !== "Directory") return yield* Effect.fail(invalidated);
    }
  }
  if (messageId !== null) {
    if (originThreadId === undefined) return yield* Effect.fail(invalidated);
    const [anchor] = yield* sql`
      SELECT 1 FROM orchestration_v2_projection_messages
      WHERE thread_id = ${originThreadId} AND message_id = ${messageId}
    `;
    if (anchor === undefined) return yield* Effect.fail(invalidated);
  }
});

const admitPreparedWorkerInTx = Effect.fn("WorkerAdmission.admitPrepared")(function* (input: {
  readonly payload: StartWorkerPayload;
  readonly actor: WorkerActor;
  readonly prepared: PreparedWorkerAttempt;
  readonly origin: OriginContext | null;
  readonly parent: ParentContext;
  readonly authorization: SourceAuthorization["Service"];
  readonly retry?: WorkItem;
  readonly resumeWorkItem?: WorkItem;
}) {
  const { payload, actor, prepared, origin, parent, authorization, retry, resumeWorkItem } = input;
  const automation = actor.kind === "automation" ? yield* actor.authorize(prepared.attemptId) : undefined;
  yield* verifyWorkflowStepRunningInTx(actor);
  yield* revalidateWorkerTarget(prepared, origin?.threadId, retry === undefined ? payload.origin.messageId : null);
  const now = DateTime.formatIso(yield* DateTime.now);
  const botParticipant = yield* WorkBotParticipant;
  const sql = yield* SqlClient.SqlClient;
  const allowedSkillIds =
    payload.projectId === null
      ? []
      : (yield* botParticipant.resolveAllowedSkillIds({
          sql,
          discovered: prepared.discovered,
          botId: prepared.skillBotId,
          targetProjectId: payload.projectId,
        })).filter((id) => payload.allowedSkillIds?.includes(id) ?? true);
  const resolvedAudience = resolveWorkerAudience(origin, payload);
  const binding = yield* insertWorkerBinding(prepared, payload.origin.conversationId, payload, now);
  const pinnedDisclosures = yield* validateAndPinWorkerSources({
    sources: payload.explicitSources ?? [],
    ...(actor.kind === "automation" ? { automationDeliveryId: actor.deliveryId } : {}),
    origin,
    binding: {
      bindingId: binding.bindingId,
      conversationId: executionCallerConversationId(binding.bindingId, binding.conversationId),
      botId: binding.botId,
      kind: binding.kind,
      generation: binding.generation,
      projectId: binding.projectId,
      threadId: binding.threadId,
    },
    audience: resolvedAudience,
    automationDisclosures: automation?.disclosures,
    authorization,
  });
  const snapshot: ExecutionSnapshotAdmission = {
    ...prepared.snapshot,
    ...automation,
    disclosures: pinnedDisclosures,
    sourceDependencies: payload.explicitSources ?? [],
    origin: payload.origin.initiator,
    audience: resolvedAudience,
    allowedSkillIds,
  };
  const launchMode = parent === null ? ("idle_standalone" as const) : ("parent_run_delegation" as const);
  const attemptInput = {
    attemptId: prepared.attemptId,
    bindingId: prepared.bindingId,
    childThreadId: prepared.childThreadId,
    launchMode,
    parentRunId: parent?.runId ?? null,
    delegatedTaskId: null,
    executionSnapshotId: snapshot.snapshotId,
    now,
  };
  const accepted =
    resumeWorkItem !== undefined
      ? yield* resumeWaitingWorkItemWithInitialAttemptInTx({ ...attemptInput, workItemId: resumeWorkItem.workItemId })
      : retry !== undefined
        ? yield* appendRetryAttemptInTx({ ...attemptInput, workItemId: retry.workItemId, expectedVersion: retry.version })
        : yield* createWorkItemWithInitialAttemptInTx({
            ...attemptInput,
            goal: payload.goal,
            completionCondition: payload.completionCondition,
            title: payload.title ?? null,
            responsibleBotId: payload.responsibleBotId,
            projectId: payload.projectId,
            ...(payload.causalRootId !== undefined ? { causalRootId: payload.causalRootId } : {}),
            ...(payload.causalDepth !== undefined ? { causalDepth: payload.causalDepth } : {}),
            origin: yield* resolveOriginWorkOrigin(payload, actor, origin, parent?.messageId, resolvedAudience),
          });
  return {
    attemptId: prepared.attemptId,
    value: {
      workItem: accepted.workItem,
      attempt: accepted.attempt,
      workerBindingId: prepared.bindingId,
      childThreadId: prepared.childThreadId,
    },
    changes: [{ kind: "upsert" as const, entity: { entity: "binding" as const, value: binding } }, ...accepted.changes],
    effects: [planWorkerDispatch(prepared, snapshot, payload, actor, origin?.threadId, launchMode)],
  };
});

export const admitWorkerAttempt = Effect.fn("WorkerAdmission.admitAttempt")(function* (
  payload: StartWorkerPayload,
  actor: WorkerActor,
  prepared: PreparedWorkerAttempt | undefined,
  authorization: SourceAuthorization["Service"],
  retry?: WorkItem,
) {
  const origin =
    payload.origin.conversationId === null ? null : yield* readWorkerOrigin(payload.origin, actor);
  yield* requireActiveBot(payload.responsibleBotId, prepared?.botVersion ?? null);
  const parent = yield* resolveParent(
    origin,
    actor,
    prepared === undefined ? payload.parentRunId : (prepared.parent?.runId ?? null),
    retry !== undefined,
  );
  const needsGrant =
    payload.projectId !== null && !(yield* hasWorkerGrant(payload.responsibleBotId, payload.projectId));
  if (needsGrant) {
    if (actor.kind === "bot" || actor.kind === "workflow_step") {
      return yield* Effect.die(workerGrantChanged);
    }
    return yield* Effect.fail(denied);
  }
  if (prepared === undefined) return yield* Effect.fail(unavailable);
  return yield* admitPreparedWorkerInTx({
    payload,
    actor,
    prepared,
    origin,
    parent,
    authorization,
    ...(retry === undefined ? {} : { retry }),
  });
});

export const admitResumedWorkerAttemptInTx = Effect.fn("WorkerAdmission.admitResumedAttempt")(
  function* (
    workItem: WorkItem,
    payload: StartWorkerPayload,
    actor: FrozenWorkerDispatchActor,
    prepared: PreparedWorkerAttempt,
    authorization: SourceAuthorization["Service"],
  ) {
    if (
      workItem.status !== "waiting" ||
      workItem.waitingReason !== "project_grant_approval" ||
      workItem.currentAttemptId !== null
    ) {
      return yield* Effect.fail(invalidated);
    }
    const origin =
      payload.origin.conversationId === null ? null : yield* readWorkerOrigin(payload.origin, actor);
    yield* requireActiveBot(payload.responsibleBotId, prepared.botVersion);
    const parent = yield* resolveResumeParent(origin, expectedResumeParentRunId(payload, actor));
    if ((parent?.runId ?? null) !== (prepared.parent?.runId ?? null)) return yield* Effect.fail(invalidated);
    if (payload.projectId !== null && !(yield* hasWorkerGrant(payload.responsibleBotId, payload.projectId))) {
      return yield* Effect.fail(denied);
    }
    return yield* admitPreparedWorkerInTx({
      payload,
      actor,
      prepared,
      origin,
      parent,
      authorization,
      resumeWorkItem: workItem,
    });
  },
);
