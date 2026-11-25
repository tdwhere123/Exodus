import {
  MessageId,
  PositiveInt,
  ThreadId,
  type NodeId,
  type ProjectId,
  type RunId,
} from "@exodus/contracts";
import {
  BindingId,
  GrantBotProjectCommand,
  MessageId as OriginMessageId,
  ExecutionBindingProjection,
  Revision,
  ToolId,
  WorkAttemptId,
  ExplicitPiModelSelection,
  type CommandEnvelope,
  type DomainProjectionChange,
  type ExecutionCallerContext,
  type StartWorkerPayload,
  type WorkOrigin,
  type WorkLaunchMode,
  type WorkItem,
} from "@exodus/contracts/exodus";
import { derive } from "@exodus/provider-core/server/IdAllocator";
import { canonicalizeToolId } from "@exodus/provider-pi/server/toolCeiling";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";

import { ProjectStoreV2 } from "../../orchestration-v2/projects/ProjectStore.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../provider/registry/ProviderRegistry.ts";
import { requireActiveBot } from "../admission/CommandPreconditions.ts";
import { projectGrantCommandHandlers } from "../authorization/ProjectGrants.ts";
import { SourceAuthorization } from "../authorization/SourceAuthorization.ts";
import { evaluateBotModelReadiness } from "../bots/botModelReadiness.ts";
import { readBotSkillConfigs, resolveBotSkills } from "../bots/botSkills.ts";
import { readBotById } from "../bots/botStore.ts";
import { workerDelegationCommandId, workerSnapshotId } from "../effects/DispatchEffect.ts";
import {
  executionDispatchSelection,
  resolveExecutionWorkspace,
} from "../runtime/executionStart.ts";
import type { ExecutionSnapshotAdmission } from "../runtime/executionSnapshots.ts";
import { discoverExecutionSkills } from "../runtime/skillResolution.ts";
import { lookupFormalSource } from "../sources/SourceReader.ts";
import { appendRetryAttemptInTx, createWorkItemWithInitialAttemptInTx } from "./workStore.ts";

const invalidated = { _tag: "target_invalidated" } as const;
const denied = { _tag: "permission_denied" } as const;
const unavailable = { _tag: "configuration_unavailable" } as const;
const decodeBinding = Schema.decodeUnknownEffect(ExecutionBindingProjection);
const decodeModel = Schema.decodeUnknownEffect(ExplicitPiModelSelection);

export type WorkerActor =
  | { readonly kind: "user" }
  | { readonly kind: "bot"; readonly caller: ExecutionCallerContext; readonly runId: RunId };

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
    return [
      { kind: "upsert", entity: { entity: "binding", value: binding } },
    ] satisfies DomainProjectionChange[];
  },
);

export const readWorkerOrigin = Effect.fn("WorkerAdmission.readOrigin")(function* (
  origin: Pick<WorkOrigin, "bindingId" | "conversationId">,
  actor: WorkerActor,
) {
  const sql = yield* SqlClient.SqlClient;
  const [binding] = yield* sql<
    ExecutionCallerContext & { readonly roomId: import("@exodus/contracts/exodus").RoomId | null }
  >`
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
    actor.kind === "bot" &&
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

const resolveParent = Effect.fn("WorkerAdmission.resolveParent")(function* (
  origin: ExecutionCallerContext,
  actor: WorkerActor,
  expected: RunId | null | undefined,
  retry: boolean,
) {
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

function workerToolPolicy(
  projectId: ProjectId | null,
  requestedIds: readonly ToolId[] | undefined,
) {
  const allowedTools =
    projectId === null
      ? ["tool_search"]
      : ["tool_search", "read", "write", "edit", "grep", "find", "ls", "bash"];
  const requested = requestedIds?.map(canonicalizeToolId);

  return allowedTools
    .filter((id) => requested?.includes(canonicalizeToolId(id)) ?? true)
    .map((id) => ToolId.make(id));
}

export const prepareWorkerAttempt = Effect.fn("WorkerAdmission.prepareAttempt")(function* (
  payload: StartWorkerPayload,
  actor: WorkerActor,
  retry: boolean,
) {
  const origin = yield* readWorkerOrigin(payload.origin, actor);
  const parent = yield* resolveParent(origin, actor, payload.parentRunId, retry);
  const bot = yield* readBotById(payload.responsibleBotId);
  if (bot?.lifecycle !== "active") return yield* Effect.fail(invalidated);

  const attemptId = WorkAttemptId.make(uuidV4Unsafe());
  const snapshotId = workerSnapshotId(attemptId);
  const nativeCommandId = workerDelegationCommandId(snapshotId);
  const childThreadId =
    parent === null
      ? ThreadId.make(`worker-${attemptId}`)
      : derive.delegatedTaskThread({ commandId: nativeCommandId });
  const managed = yield* ManagedProjectFolders;
  const projectId =
    payload.projectId ??
    (yield* managed.ensureScratchProject.pipe(Effect.mapError(() => unavailable))).projectId;
  if (payload.projectId !== null && (yield* managed.isScratchProject(projectId))) {
    return yield* Effect.fail(invalidated);
  }
  const projects = yield* ProjectStoreV2;
  const project = yield* projects.get(projectId).pipe(Effect.mapError(() => unavailable));
  if (Option.isNone(project) || project.value.archivedAt !== null)
    return yield* Effect.fail(invalidated);
  const cwd = project.value.workspaceRoot;
  const providers = yield* ProviderRegistry;
  const selection = payload.modelSelection ?? bot.defaultModel;
  const readiness = evaluateBotModelReadiness(
    { ...bot, defaultModel: selection },
    yield* providers.getProviders,
    cwd,
  );
  if (readiness.status !== "ready" || selection === null) return yield* Effect.fail(unavailable);
  const modelSelection = yield* decodeModel({
    ...selection,
    effort: selection.effort ?? "off",
  }).pipe(Effect.mapError(() => unavailable));

  const providerInstances = yield* ProviderInstanceRegistry;
  const instance = yield* providerInstances.getInstance(modelSelection.instanceId);
  const now = yield* DateTime.now;
  const title = payload.title ?? payload.goal;
  const model = executionDispatchSelection(modelSelection);
  const workspace = yield* resolveExecutionWorkspace(
    {
      snapshotId,
      t3ThreadId: childThreadId,
      projectId: payload.projectId,
      modelSelection,
    },
    {
      id: childThreadId,
      projectId,
      title,
      providerInstanceId: model.instanceId,
      modelSelection: model,
      createdBy: actor.kind === "bot" ? "agent" : "user",
      creationSource: actor.kind === "bot" ? "mcp" : "web",
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: childThreadId },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    managed.isScratchProject,
  ).pipe(Effect.mapError(() => unavailable));
  const skillBotId = actor.kind === "bot" ? origin.botId : bot.botId;
  const discovered = yield* discoverExecutionSkills(
    instance,
    payload.projectId,
    workspace.workspaceIdentity.cwd,
  ).pipe(Effect.mapError(() => unavailable));

  const bindingId = BindingId.make(`worker-${attemptId}`);
  return {
    attemptId,
    bindingId,
    childThreadId,
    parent,
    projectId,
    title,
    model,
    cwd: workspace.workspaceIdentity.cwd,
    projectRoot: project.value.workspaceRoot,
    botVersion: bot.version,
    skillBotId,
    discovered,
    snapshot: {
      snapshotId,
      bindingId,
      bindingGeneration: PositiveInt.make(1),
      conversationId: origin.conversationId,
      projectId: payload.projectId,
      t3ThreadId: childThreadId,
      modelSelection,
      workspaceIdentity: workspace.workspaceIdentity,
      allowedToolIds: workerToolPolicy(payload.projectId, payload.allowedToolIds),
      toolPolicyRevision: Revision.make(1),
      createdAt: DateTime.formatIso(now),
      ...(payload.explicitSources === undefined
        ? {}
        : { explicitSources: payload.explicitSources }),
    },
  };
});

type PreparedWorkerAttempt = Effect.Success<ReturnType<typeof prepareWorkerAttempt>>;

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

const validateWorkerSources = Effect.fn("WorkerAdmission.validateSources")(function* (
  sources: NonNullable<StartWorkerPayload["explicitSources"]>,
  origin: ExecutionCallerContext,
  binding: ExecutionCallerContext,
  authorization: SourceAuthorization["Service"],
) {
  for (const ref of sources) {
    const source = yield* lookupFormalSource(ref.sourceId).pipe(
      Effect.catchTags({ SchemaError: () => Effect.fail(denied) }),
    );
    if (
      source === undefined ||
      source.revision !== ref.revision ||
      source.deletedAt !== null ||
      (yield* authorization.authorizeSourceRead(origin, source)).decision !== "allow" ||
      (yield* authorization.authorizeSourceRead(binding, source)).decision !== "allow"
    ) {
      return yield* Effect.fail(denied);
    }
  }
});

function planWorkerDispatch(
  prepared: PreparedWorkerAttempt,
  snapshot: ExecutionSnapshotAdmission,
  payload: StartWorkerPayload,
  actor: WorkerActor,
  originThreadId: ThreadId,
  launchMode: WorkLaunchMode,
) {
  const { childThreadId, attemptId } = prepared;
  const createdBy = actor.kind === "bot" ? ("agent" as const) : ("user" as const);
  const creationSource = actor.kind === "bot" ? ("mcp" as const) : ("web" as const);
  return {
    threadId: childThreadId,
    snapshot,
    request: {
      type: "exodus.native.dispatch" as const,
      create: {
        type: "thread.create" as const,
        projectId: prepared.projectId,
        title: prepared.title,
        modelSelection: prepared.model,
        runtimeMode: "approval-required" as const,
        interactionMode: "default" as const,
        branch: null,
        worktreePath: null,
        createdBy,
        creationSource,
      },
      message: {
        type: "message.dispatch" as const,
        worker: { attemptId, launchMode: launchMode },
        messageId:
          launchMode === "idle_standalone"
            ? MessageId.make(`worker-prompt-${attemptId}`)
            : derive.delegatedTaskMessage({
                commandId: workerDelegationCommandId(snapshot.snapshotId),
              }),
        text: `${payload.prompt}\n\nGoal: ${payload.goal}\nCompletion condition: ${payload.completionCondition}`,
        attachments: [],
        modelSelection: prepared.model,
        dispatchMode: { type: "start_immediately" as const },
        ...(launchMode === "idle_standalone" ? {} : { senderThreadId: originThreadId }),
        createdBy,
        creationSource,
      },
    },
  };
}

const revalidateWorkerTarget = Effect.fn("WorkerAdmission.revalidateTarget")(function* (
  prepared: PreparedWorkerAttempt,
  originThreadId: ThreadId,
  messageId: WorkOrigin["messageId"],
) {
  const sql = yield* SqlClient.SqlClient;
  const [project] = yield* sql`
    SELECT 1 FROM projection_projects
    WHERE project_id = ${prepared.projectId} AND workspace_root = ${prepared.projectRoot}
      AND deleted_at IS NULL AND archived_at IS NULL
  `;
  if (project === undefined) return yield* Effect.fail(invalidated);
  if (messageId !== null) {
    const [anchor] = yield* sql`
      SELECT 1 FROM orchestration_v2_projection_messages
      WHERE thread_id = ${originThreadId} AND message_id = ${messageId}
    `;
    if (anchor === undefined) return yield* Effect.fail(invalidated);
  }
});

const confirmWorkerGrant = Effect.fn("WorkerAdmission.confirmProjectGrant")(function* (
  envelope: CommandEnvelope,
  botId: ExecutionCallerContext["botId"],
  projectId: ProjectId | null,
) {
  const grant = yield* (
    projectGrantCommandHandlers.get(GrantBotProjectCommand)?.({
      ...envelope,
      expectedVersion: null,
      payload: {
        botId: botId,
        projectId: projectId,
        actor: { kind: "user" },
        reason: "Confirmed Worker project access",
      },
    }) ?? Effect.fail(unavailable)
  );
  return [...grant.changes];
});

export const admitWorkerAttempt = Effect.fn("WorkerAdmission.admitAttempt")(function* (
  envelope: CommandEnvelope,
  payload: StartWorkerPayload,
  actor: WorkerActor,
  prepared: PreparedWorkerAttempt | undefined,
  authorization: SourceAuthorization["Service"],
  retry?: WorkItem,
) {
  const origin = yield* readWorkerOrigin(payload.origin, actor);
  yield* requireActiveBot(payload.responsibleBotId, prepared?.botVersion ?? null);
  const parent = yield* resolveParent(
    origin,
    actor,
    prepared === undefined ? payload.parentRunId : (prepared.parent?.runId ?? null),
    retry !== undefined,
  );
  const needsGrant =
    payload.projectId !== null &&
    !(yield* hasWorkerGrant(payload.responsibleBotId, payload.projectId));
  if (needsGrant && !(actor.kind === "user" && payload.grantProjectAccessOnConfirm === true)) {
    return {
      value: {
        kind: "project_grant_required",
        botId: payload.responsibleBotId,
        projectId: payload.projectId,
      },
      changes: [],
      effects: [],
    };
  }
  if (prepared === undefined) return yield* Effect.fail(unavailable);
  yield* revalidateWorkerTarget(
    prepared,
    origin.threadId,
    retry === undefined ? payload.origin.messageId : null,
  );
  const now = DateTime.formatIso(yield* DateTime.now);
  const changes: DomainProjectionChange[] = needsGrant
    ? yield* confirmWorkerGrant(envelope, payload.responsibleBotId, payload.projectId)
    : [];
  const { bindingId, childThreadId, attemptId } = prepared;
  const { allowedSkillIds } = resolveBotSkills({
    discovered: prepared.discovered,
    configs: yield* readBotSkillConfigs(prepared.skillBotId),
    targetProjectId: payload.projectId,
  });
  const snapshot = {
    ...prepared.snapshot,
    allowedSkillIds: allowedSkillIds.filter((id) => payload.allowedSkillIds?.includes(id) ?? true),
  };
  const binding = yield* insertWorkerBinding(prepared, origin.conversationId, payload, now);
  changes.push({ kind: "upsert", entity: { entity: "binding", value: binding } });
  const attemptInput = {
    attemptId,
    bindingId,
    childThreadId,
    launchMode: parent === null ? ("idle_standalone" as const) : ("parent_run_delegation" as const),
    parentRunId: parent?.runId ?? null,
    delegatedTaskId: null,
    executionSnapshotId: snapshot.snapshotId,
    now,
  };
  const accepted =
    retry === undefined
      ? yield* createWorkItemWithInitialAttemptInTx({
          ...attemptInput,
          goal: payload.goal,
          completionCondition: payload.completionCondition,
          title: payload.title ?? null,
          responsibleBotId: payload.responsibleBotId,
          projectId: payload.projectId,
          origin: {
            conversationId: origin.conversationId,
            bindingId: origin.bindingId,
            messageId:
              payload.origin.messageId ??
              (parent?.messageId == null ? null : OriginMessageId.make(parent.messageId)),
            initiator:
              actor.kind === "bot" ? { kind: "bot", botId: origin.botId } : { kind: "user" },
            audience:
              origin.roomId === null
                ? { kind: "bot_private", botId: origin.botId }
                : { kind: "room", roomId: origin.roomId },
          },
        })
      : yield* appendRetryAttemptInTx({
          ...attemptInput,
          workItemId: retry.workItemId,
          expectedVersion: retry.version,
        });
  yield* validateWorkerSources(payload.explicitSources ?? [], origin, binding, authorization);
  return {
    attemptId,
    value: {
      workItem: accepted.workItem,
      attempt: accepted.attempt,
      workerBindingId: bindingId,
      childThreadId,
      projectGrantGranted: needsGrant,
    },
    changes: [...changes, ...accepted.changes],
    effects: [
      planWorkerDispatch(
        prepared,
        snapshot,
        payload,
        actor,
        origin.threadId,
        attemptInput.launchMode,
      ),
    ],
  };
});
