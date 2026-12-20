import {
  ExecutionSnapshotId,
  ExplicitPiModelSelection,
  type OrchestrationV2AppThread,
} from "@exodus/contracts/execution";
import {
  PositiveInt,
  ThreadId,
  BindingId,
  EntityVersion,
  type ProjectId,
  type Bot,
  type BotId,
  type ExecutionBindingProjection,
  type Revision,
} from "@exodus/contracts/protocol/identity";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import type { Room } from "@exodus/contracts/conversation";
import type { BotModelReadinessReason } from "@exodus/contracts/bot";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { ProjectStoreV2 } from "../../../workspace/project/store/ProjectStore.ts";
import { ManagedProjectFolders } from "../../../workspace/project/store/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../../execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../execution/provider/registry/ProviderRegistry.ts";
import { evaluateBotModelReadiness } from "../../../bot/readiness/botModelReadiness.ts";
import { readBotSkillInputs, resolveBotSkills } from "../../../bot/identity/botSkills.ts";
import {
  executionDispatchSelection,
  resolveExecutionWorkspace,
} from "../../../execution/binding/executionStart.ts";
import {
  ExecutionSkillCatalog,
  discoverExecutionSkills,
  mergeDiscoveredWithCatalog,
} from "../../../execution/binding/skillResolution.ts";
import { readBotById } from "../../../bot/identity/botStore.ts";
import { hasActiveProjectGrantInTx } from "../../main/mainStore.ts";
import { mainMessageDigest } from "../../../source/reader/mainMessageSources.ts";
import { checkWorkLocationSwitchInTx } from "../../../workspace/location/workLocationPolicy.ts";

type RoomMemberBinding = ExecutionBindingProjection & { readonly cwd: string };

export const invalidRoomTarget = { _tag: "target_invalidated" } as const;
const roomConfigurationUnavailable = { _tag: "configuration_unavailable" } as const;
const roomModelUnavailable = (reason: BotModelReadinessReason) =>
  ({
    ...roomConfigurationUnavailable,
    detail: { _tag: "model_readiness", reason },
  }) as const;
const decodeModelSelection = Schema.decodeUnknownEffect(ExplicitPiModelSelection);

function bindingKey(room: Room, botId: BotId, projectId: ProjectId | null, generation: number) {
  return mainMessageDigest(JSON.stringify([room.roomId, botId, projectId, generation]));
}

export const readActiveRoomBotIds = Effect.fn("RoomMemberBindings.activeBots")(function* (
  room: Room,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ botId: BotId }>`
    SELECT member.bot_id AS botId
    FROM exodus_room_members AS member
    JOIN exodus_bots AS bot ON bot.bot_id = member.bot_id
    WHERE member.room_id = ${room.roomId} AND member.status = 'active' AND bot.lifecycle = 'active'
  `;
  return new Set(rows.map(({ botId }) => botId));
});

export const resolveRoomMemberProjectScope = Effect.fn("RoomMemberBindings.resolveScope")(
  function* (botId: BotId, scope: ProjectId | null) {
    return scope !== null && (yield* hasActiveProjectGrantInTx(botId, scope)) ? scope : null;
  },
);

export const readCurrentRoomMemberBinding = Effect.fn("RoomMemberBindings.readCurrentBinding")(
  function* (
    conversationId: Room["conversationId"],
    botId: BotId,
    scopeProjectId: ProjectId | null,
  ) {
    const sql = yield* SqlClient.SqlClient;
    const [pointer] = yield* sql<RoomMemberBinding & { pointerVersion: number }>`
      SELECT b.binding_id AS bindingId, b.conversation_id AS conversationId, b.bot_id AS botId,
             b.kind, b.generation, b.project_id AS projectId, b.cwd, b.thread_id AS threadId,
             b.status, b.invalidation_reason AS invalidationReason, b.version,
             b.created_at AS createdAt, b.updated_at AS updatedAt, pointer.version AS pointerVersion
      FROM exodus_current_bindings AS pointer
      JOIN exodus_execution_bindings AS b ON b.binding_id = pointer.binding_id
      WHERE pointer.conversation_id = ${conversationId} AND pointer.bot_id = ${botId}
        AND pointer.binding_kind = 'room_member' AND pointer.scope_project_id IS ${scopeProjectId}
    `;
    return pointer;
  },
);

export const readRoomMemberTarget = Effect.fn("RoomMemberBindings.readTarget")(function* (
  room: Room,
  botId: BotId,
  scope: ProjectId | null = room.projectId,
) {
  const sql = yield* SqlClient.SqlClient;
  const bot = yield* readBotById(botId).pipe(
    Effect.mapError((error) => (error._tag === "SqlError" ? error : roomConfigurationUnavailable)),
  );
  if (bot?.lifecycle !== "active") return yield* Effect.fail(invalidRoomTarget);
  const [member] = yield* sql<{ revision: Revision }>`
    SELECT revision FROM exodus_room_members
    WHERE room_id = ${room.roomId} AND bot_id = ${botId} AND status = 'active'
  `;
  if (member === undefined) return yield* Effect.fail(invalidRoomTarget);
  const projectId = yield* resolveRoomMemberProjectScope(botId, scope);
  const pointer = yield* readCurrentRoomMemberBinding(room.conversationId, botId, projectId);
  if (pointer?.status === "valid") {
    return {
      bot,
      projectId,
      bindingId: pointer.bindingId,
      threadId: pointer.threadId,
      generation: pointer.generation,
      cwd: pointer.cwd,
      memberRevision: member.revision,
      pointer,
      needsBinding: false as const,
    };
  }
  const [next] = yield* sql<{ generation: number }>`
    SELECT COALESCE(MAX(generation), 0) + 1 AS generation
    FROM exodus_execution_bindings
    WHERE conversation_id = ${room.conversationId} AND bot_id = ${botId} AND kind = 'room_member'
  `;
  const generation = PositiveInt.make(next!.generation);
  const key = bindingKey(room, botId, projectId, generation);
  return {
    bot,
    projectId,
    generation,
    bindingId: BindingId.make(`room-member:${key}`),
    threadId: ThreadId.make(`room-member:${key}`),
    cwd: undefined,
    memberRevision: member.revision,
    pointer,
    needsBinding: true as const,
  };
});

export type RoomMemberTarget = Effect.Success<ReturnType<typeof readRoomMemberTarget>>;

export function sameRoomMemberTarget(left: RoomMemberTarget, right: RoomMemberTarget) {
  return (
    left.bindingId === right.bindingId &&
    left.cwd === right.cwd &&
    left.bot.version === right.bot.version &&
    left.memberRevision === right.memberRevision &&
    left.bot.botId === right.bot.botId
  );
}

export const establishRoomMemberBinding = Effect.fn("RoomMemberBindings.establish")(function* (
  room: Room,
  target: RoomMemberTarget,
  cwd: string,
  now: Room["updatedAt"],
) {
  const changes: Array<DomainProjectionChange> = [];
  if (!target.needsBinding) return changes;
  const { bindingId, bot, generation, projectId, threadId, pointer } = target;
  const botId: Bot["botId"] = bot.botId;
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd,
      thread_id, status, version, created_at, updated_at
    ) VALUES (
      ${bindingId}, ${room.conversationId}, ${botId}, 'room_member', ${generation}, ${projectId},
      ${cwd}, ${threadId}, 'valid', 1, ${now}, ${now}
    )
  `;
  const version = EntityVersion.make((pointer?.pointerVersion ?? 0) + 1);
  yield* checkWorkLocationSwitchInTx(room.conversationId, bindingId);
  yield* sql`
    INSERT INTO exodus_current_bindings
      (binding_id, conversation_id, bot_id, binding_kind, scope_project_id, version, updated_at)
    VALUES (${bindingId}, ${room.conversationId}, ${botId}, 'room_member', ${projectId}, ${version}, ${now})
    ON CONFLICT(conversation_id, bot_id, scope_project_key) WHERE binding_kind = 'room_member'
    DO UPDATE SET binding_id = excluded.binding_id, version = excluded.version, updated_at = excluded.updated_at
  `;
  changes.push(
    {
      kind: "upsert",
      entity: {
        entity: "binding",
        value: {
          bindingId,
          conversationId: room.conversationId,
          botId,
          kind: "room_member",
          generation,
          projectId,
          threadId,
          status: "valid",
          invalidationReason: null,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
      },
    },
    {
      kind: "upsert",
      entity: {
        entity: "current_binding",
        value: {
          scope: { kind: "room_member", roomId: room.roomId, botId, scopeProjectId: projectId },
          bindingId,
          version,
          updatedAt: now,
        },
      },
    },
  );
  return changes;
});

export const prepareRoomMemberExecution = Effect.fn("RoomMemberBindings.prepareExecution")(
  function* (
    room: Room,
    target: RoomMemberTarget,
    text: string,
    frozenModel?: ExplicitPiModelSelection,
  ) {
    const { bot, projectId, threadId } = target;
    const folders = yield* ManagedProjectFolders;
    const projects = yield* ProjectStoreV2;
    const providers = yield* ProviderRegistry;
    const instances = yield* ProviderInstanceRegistry;
    const { configs, managed } = yield* readBotSkillInputs(bot.botId);
    const configured = frozenModel ?? bot.defaultModel;
    if (configured === null) return yield* Effect.fail(roomModelUnavailable("unconfigured"));
    const readiness = evaluateBotModelReadiness(
      { botId: bot.botId, defaultModel: configured },
      yield* providers.getProviders,
      target.cwd,
    );
    if (readiness.status !== "ready")
      return yield* Effect.fail(roomModelUnavailable(readiness.reason));
    const modelSelection = yield* decodeModelSelection(readiness.model).pipe(
      Effect.mapError(() => roomModelUnavailable("model_unavailable")),
    );

    let nativeProjectId = projectId;
    let cwd = target.cwd;
    let allocatedScratchDir: string | undefined;
    if (projectId === null) {
      const scratch = yield* folders.ensureScratchProject.pipe(
        Effect.mapError(() => roomConfigurationUnavailable),
      );
      nativeProjectId = scratch.projectId;
      if (cwd === undefined) {
        const folder = yield* folders
          .folderForThread({ projectId: scratch.projectId, threadId, text })
          .pipe(Effect.mapError(() => roomConfigurationUnavailable));
        if (Option.isNone(folder)) return yield* Effect.fail(roomConfigurationUnavailable);
        cwd = allocatedScratchDir = folder.value;
      }
    } else if (cwd === undefined) {
      const project = yield* projects
        .get(projectId)
        .pipe(Effect.mapError(() => roomConfigurationUnavailable));
      if (Option.isNone(project) || project.value.archivedAt !== null) {
        return yield* Effect.fail(roomConfigurationUnavailable);
      }
      cwd = project.value.workspaceRoot;
    }

    return yield* Effect.gen(function* () {
      const now = yield* DateTime.now;
      const thread = {
        id: threadId,
        projectId: nativeProjectId!,
        title: room.name,
        createdBy: "user",
        creationSource: "web",
        providerInstanceId: modelSelection.instanceId,
        modelSelection: executionDispatchSelection(modelSelection),
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: cwd!,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        deletedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
      } satisfies OrchestrationV2AppThread;
      const { policy, workspaceIdentity } = yield* resolveExecutionWorkspace(
        {
          snapshotId: ExecutionSnapshotId.make(`room-preview:${target.bindingId}`),
          t3ThreadId: threadId,
          projectId,
          modelSelection,
        },
        thread,
        folders.isScratchProject,
      ).pipe(Effect.mapError(() => roomConfigurationUnavailable));
      const catalog = yield* ExecutionSkillCatalog;
      const instance = yield* instances.getInstance(modelSelection.instanceId);
      const discovered = yield* discoverExecutionSkills(
        instance,
        projectId,
        workspaceIdentity.cwd,
      ).pipe(Effect.mapError(() => roomConfigurationUnavailable));
      const allowedSkillIds = resolveBotSkills({
        discovered: mergeDiscoveredWithCatalog(discovered, catalog),
        configs,
        managed,
        targetProjectId: projectId,
      }).allowedSkillIds;
      return {
        target,
        cwd: cwd!,
        allocatedScratchDir,
        nativeProjectId: thread.projectId,
        runtimeMode: policy.runtimeMode,
        workspaceIdentity,
        modelSelection,
        configs,
        allowedSkillIds,
      };
    }).pipe(Effect.onError(() => discardUnusedRoomScratch(allocatedScratchDir)));
  },
);

export type PreparedRoomMember = Effect.Success<ReturnType<typeof prepareRoomMemberExecution>>;

export const discardUnusedRoomScratch = Effect.fn("RoomMemberBindings.discardUnusedScratch")(
  function* (folder: string | undefined) {
    if (folder === undefined) return;
    const fs = yield* FileSystem.FileSystem;
    yield* fs.remove(folder, { recursive: true }).pipe(Effect.ignore);
  },
);
