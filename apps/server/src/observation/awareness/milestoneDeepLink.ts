import {
  ProjectId,
  BindingId,
  BotId,
  ConversationId,
  ObservationSubscriptionId,
  RoomId,
  SourceId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { RichViewId } from "@exodus/contracts/content";
import { SourceOwner } from "@exodus/contracts/source";
import type {
  DeepLinkResolution,
  DeepLinkRoute,
  ResourceRef,
  ResourceRefOf,
  ResourceRefResolution,
  ResourceRefRoute,
} from "@exodus/contracts/protocol/resource-ref";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import * as HumanPrincipal from "../../access/session/HumanPrincipal.ts";
import * as SourceAuthorization from "../../access/disclosure/SourceAuthorization.ts";
import { verifyWorkItemDisclosuresLiveInTx } from "../../access/disclosure/sourceDisclosureStore.ts";
import { findViewById } from "../../content/rich/richContentStore.ts";
import { verifyLiveViewScope } from "../../content/rich/richViewAccess.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import { readExactObservationSummary } from "./observationFocus.ts";
import {
  allowResolution as allow,
  asInternalFault as asFault,
  authorizeFormalSourceForActor,
  buildSourceRouteMetadata,
  denyResolution as deny,
  isDeletedBotLifecycle as isDeletedLifecycle,
  mapViewFailureToDenyReason,
  verifyActiveRoomMember,
  verifyBotProjectGrant,
  verifyCallerProjectAccess,
  verifyLiveCallerBinding,
  verifyLiveProjectExists,
  verifyUserPrivateSubscriptionCaller,
  type ResolverActor,
} from "./resourceAccess.ts";

export type {
  DeepLinkResolution,
  DeepLinkRoute,
  ResourceRef,
  ResourceRefResolution,
  ResourceRefRoute,
};

const decodeAudience = Schema.decodeUnknownOption(Schema.fromJsonString(SourceOwner));

export class MilestoneDeepLink extends Context.Service<
  MilestoneDeepLink,
  {
    readonly resolveForCaller: (
      target: ResourceRef,
      caller: ExecutionCallerContext,
    ) => Effect.Effect<ResourceRefResolution, InternalFault>;
    readonly resolveForPrincipal: (
      target: ResourceRef,
      principal: HumanPrincipal.VerifiedHumanPrincipal,
      includeObservationEvent?: true,
    ) => Effect.Effect<ResourceRefResolution, InternalFault>;
  }
>()("@exodus/server/observation/awareness/milestoneDeepLink") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const authorization = yield* SourceAuthorization.SourceAuthorization;

  const resolveRoomConversation = Effect.fn("MilestoneDeepLink.resolveRoomConversation")(function* (
    target: ResourceRef,
    conversationId: ConversationId,
    roomId: RoomId,
    actor: ResolverActor,
  ) {
    const [room] = yield* sql<{
      readonly coordinatorBotId: string;
      readonly projectId: string | null;
      readonly lifecycle: string;
      readonly deletionBarrierAt: string | null;
    }>`
        SELECT r.coordinator_bot_id AS coordinatorBotId, r.project_id AS projectId,
               bot.lifecycle, bot.deletion_barrier_at AS deletionBarrierAt
        FROM exodus_rooms AS r
        JOIN exodus_bots AS bot ON bot.bot_id = r.coordinator_bot_id
        WHERE r.room_id = ${roomId}
      `;
    if (room === undefined) return deny("not_found");
    const projectId = room.projectId === null ? null : ProjectId.make(room.projectId);
    if (actor.kind === "principal") {
      if (isDeletedLifecycle(room.lifecycle, room.deletionBarrierAt)) {
        return deny("bot_not_active");
      }
      return allow({
        resource: target,
        conversationId,
        roomId,
        botId: BotId.make(room.coordinatorBotId),
        projectId,
      });
    }
    const membership = yield* verifyActiveRoomMember(actor.caller.botId, roomId);
    if (membership !== undefined) return membership;
    const grant = yield* verifyBotProjectGrant(actor.caller.botId, projectId);
    if (grant !== undefined) return grant;
    return allow({
      resource: target,
      conversationId,
      roomId,
      botId: actor.caller.botId,
      projectId,
    });
  });

  const resolveConversationResource = Effect.fn("MilestoneDeepLink.resolveConversation")(function* (
    resource: ResourceRef,
    conversationId: ConversationId,
    actor: ResolverActor,
  ) {
    const [conv] = yield* sql<{
      readonly kind: string;
      readonly botId: string | null;
      readonly roomId: string | null;
      readonly lifecycle: string | null;
    }>`
        SELECT c.kind, c.bot_id AS botId, c.room_id AS roomId, b.lifecycle
        FROM exodus_conversations AS c
        LEFT JOIN exodus_bots AS b ON b.bot_id = c.bot_id
        WHERE c.conversation_id = ${conversationId}
      `;
    if (conv === undefined) return deny("not_found");
    if (conv.kind === "room") {
      return conv.roomId === null
        ? deny("not_found")
        : yield* resolveRoomConversation(resource, conversationId, RoomId.make(conv.roomId), actor);
    }
    if (conv.lifecycle !== "active") return deny("bot_not_active");
    if (actor.kind === "caller") {
      if (actor.caller.conversationId !== conversationId) {
        return deny("cross_conversation_denied");
      }
      if (conv.botId !== actor.caller.botId) return deny("source_scope_denied");
      const grant = yield* verifyBotProjectGrant(actor.caller.botId, actor.caller.projectId);
      if (grant !== undefined) return grant;
      return allow({
        resource,
        conversationId,
        botId: actor.caller.botId,
        bindingId: actor.caller.bindingId,
        projectId: actor.caller.projectId,
      });
    }
    const [binding] = yield* sql<{
      readonly bindingId: string;
      readonly projectId: string | null;
    }>`
        SELECT binding_id AS bindingId, project_id AS projectId
        FROM exodus_execution_bindings
        WHERE conversation_id = ${conversationId} AND status = 'valid'
        ORDER BY generation DESC, rowid DESC
        LIMIT 1
      `;
    const forkRows =
      conv.kind === "fork"
        ? yield* sql<{ readonly projectId: string | null }>`
              SELECT project_id AS projectId FROM exodus_forks
              WHERE fork_conversation_id = ${conversationId} LIMIT 1
            `
        : [];
    const forkRow = forkRows[0];
    const resolvedProjectId =
      binding !== undefined
        ? binding.projectId === null
          ? null
          : ProjectId.make(binding.projectId)
        : forkRow !== undefined
          ? forkRow.projectId === null
            ? null
            : ProjectId.make(forkRow.projectId)
          : undefined;
    return allow({
      resource,
      conversationId,
      ...(binding === undefined ? {} : { bindingId: BindingId.make(binding.bindingId) }),
      ...(resolvedProjectId === undefined ? {} : { projectId: resolvedProjectId }),
      ...(conv.botId === null ? {} : { botId: BotId.make(conv.botId) }),
    });
  });

  const resolveBotProfileResource = Effect.fn("MilestoneDeepLink.resolveBotProfile")(function* (
    target: ResourceRefOf<"bot-profile">,
    actor: ResolverActor,
  ) {
    const [bot] = yield* sql<{
      readonly lifecycle: string;
      readonly deletionBarrierAt: string | null;
    }>`
      SELECT lifecycle, deletion_barrier_at AS deletionBarrierAt
      FROM exodus_bots WHERE bot_id = ${target.botId}
    `;
    if (bot === undefined) return deny("not_found");
    if (isDeletedLifecycle(bot.lifecycle, bot.deletionBarrierAt)) return deny("bot_not_active");
    if (actor.kind === "caller") {
      if (actor.caller.kind === "room_member" || actor.caller.botId !== target.botId) {
        return deny("source_scope_denied");
      }
      if (bot.lifecycle !== "active") return deny("bot_not_active");
    }
    return allow({ resource: target, botId: target.botId });
  });

  const authorizeWorkItemCallerScope = Effect.fn("MilestoneDeepLink.authorizeWorkItemCaller")(
    function* (
      caller: ExecutionCallerContext,
      workItemId: WorkItemId,
      originConversationId: string | null,
      audience: SourceOwner,
      responsibleBotId: string,
    ) {
      const [attempt] = yield* sql<{ readonly attemptId: string }>`
        SELECT attempt_id AS attemptId FROM exodus_work_attempts
        WHERE work_item_id = ${workItemId} AND child_thread_id = ${caller.threadId}
      `;
      if (attempt !== undefined) return undefined;
      if (originConversationId === null) {
        if (audience.kind === "bot_private") {
          if (
            caller.botId !== audience.botId ||
            (caller.kind !== "bot_main" && caller.kind !== "bot_fork")
          ) {
            return deny("source_scope_denied");
          }
        } else if (audience.kind === "room") {
          const membership = yield* verifyActiveRoomMember(caller.botId, audience.roomId);
          if (membership !== undefined) return membership;
        } else {
          return deny("source_scope_denied");
        }
      } else if (originConversationId !== caller.conversationId) {
        if (audience.kind !== "room") return deny("source_scope_denied");
        const membership = yield* verifyActiveRoomMember(caller.botId, audience.roomId);
        if (membership !== undefined) return membership;
      } else if (audience.kind === "bot_private" && caller.botId !== audience.botId) {
        return deny("source_scope_denied");
      }
      if (caller.botId !== responsibleBotId && audience.kind !== "room") {
        return deny("source_scope_denied");
      }
      return undefined;
    },
  );

  const resolveBackgroundWorkResource = Effect.fn("MilestoneDeepLink.resolveBackgroundWork")(
    function* (target: ResourceRefOf<"background-work">, actor: ResolverActor) {
      const { workItemId, responsibleBotId, originConversationId, projectId, status } =
        target.filter;
      if (workItemId === undefined) return deny("unsupported_resource_kind");
      const [item] = yield* sql<{
        readonly originConversationId: string | null;
        readonly originAudienceJson: string;
        readonly responsibleBotId: string;
        readonly projectId: string | null;
        readonly status: string;
        readonly lifecycle: string;
      }>`
        SELECT wi.origin_conversation_id AS originConversationId,
               wi.origin_audience_json AS originAudienceJson,
               wi.responsible_bot_id AS responsibleBotId,
               wi.project_id AS projectId, wi.status, bot.lifecycle
        FROM exodus_work_items AS wi
        JOIN exodus_bots AS bot ON bot.bot_id = wi.responsible_bot_id
        WHERE wi.work_item_id = ${workItemId}
      `;
      if (
        item === undefined ||
        (responsibleBotId !== undefined && item.responsibleBotId !== responsibleBotId) ||
        (originConversationId !== undefined &&
          item.originConversationId !== originConversationId) ||
        (projectId !== undefined && item.projectId !== projectId) ||
        (status !== undefined && item.status !== status)
      ) {
        return deny("not_found");
      }
      const audience = decodeAudience(item.originAudienceJson);
      if (Option.isNone(audience)) return deny("source_scope_denied");
      const resolvedProjectId = item.projectId === null ? null : ProjectId.make(item.projectId);
      if (actor.kind === "principal") {
        if (item.lifecycle !== "active") return deny("bot_not_active");
        return allow({
          resource: target,
          workItemId,
          ...(item.originConversationId === null
            ? {}
            : { conversationId: ConversationId.make(item.originConversationId) }),
          ...(audience.value.kind === "room" ? { roomId: audience.value.roomId } : {}),
          botId: BotId.make(item.responsibleBotId),
          projectId: resolvedProjectId,
        });
      }
      const scopeDenied = yield* authorizeWorkItemCallerScope(
        actor.caller,
        workItemId,
        item.originConversationId,
        audience.value,
        item.responsibleBotId,
      );
      if (scopeDenied !== undefined) return scopeDenied;
      if (
        !(yield* verifyWorkItemDisclosuresLiveInTx(workItemId, BotId.make(item.responsibleBotId)))
      ) {
        return deny("source_scope_denied");
      }
      const grant = yield* verifyBotProjectGrant(actor.caller.botId, resolvedProjectId);
      if (grant !== undefined) return grant;
      return allow({
        resource: target,
        workItemId,
        ...(item.originConversationId === null
          ? {}
          : { conversationId: ConversationId.make(item.originConversationId) }),
        ...(audience.value.kind === "room" ? { roomId: audience.value.roomId } : {}),
        botId: actor.caller.botId,
        projectId: resolvedProjectId,
      });
    },
  );

  const resolveAutomationResource = Effect.fn("MilestoneDeepLink.resolveAutomation")(function* (
    target: ResourceRefOf<"automation">,
    actor: ResolverActor,
  ) {
    if (target.ruleId === undefined) return deny("unsupported_resource_kind");
    const [rule] = yield* sql<{
      readonly subscriptionId: string;
      readonly responsibleBotId: string | null;
      readonly targetProjectId: string | null;
      readonly subStatus: string;
      readonly botLifecycle: string | null;
      readonly botBarrier: string | null;
    }>`
      SELECT r.subscription_id AS subscriptionId, r.responsible_bot_id AS responsibleBotId,
             r.target_project_id AS targetProjectId, s.status AS subStatus,
             b.lifecycle AS botLifecycle, b.deletion_barrier_at AS botBarrier
      FROM exodus_observation_rules AS r
      JOIN exodus_observation_subscriptions AS s ON s.subscription_id = r.subscription_id
      LEFT JOIN exodus_bots AS b ON b.bot_id = r.responsible_bot_id
      WHERE r.rule_id = ${target.ruleId}
    `;
    if (rule === undefined || rule.subStatus === "deleted") return deny("not_found");
    if (rule.responsibleBotId !== null && isDeletedLifecycle(rule.botLifecycle, rule.botBarrier)) {
      return deny("bot_not_active");
    }
    const targetProjectId =
      rule.targetProjectId === null ? null : ProjectId.make(rule.targetProjectId);
    if (actor.kind === "caller") {
      if (
        rule.responsibleBotId === null ||
        rule.responsibleBotId !== actor.caller.botId ||
        actor.caller.kind === "room_member"
      ) {
        return deny("source_scope_denied");
      }
      if (rule.botLifecycle !== "active") return deny("bot_not_active");
      const grant = yield* verifyBotProjectGrant(actor.caller.botId, targetProjectId);
      if (grant !== undefined) return grant;
    }
    return allow({
      resource: target,
      ruleId: target.ruleId,
      subscriptionId: ObservationSubscriptionId.make(rule.subscriptionId),
      ...(rule.responsibleBotId === null ? {} : { botId: BotId.make(rule.responsibleBotId) }),
      projectId: targetProjectId,
    });
  });

  const authorizeSubscriptionOwner = Effect.fn("MilestoneDeepLink.authorizeSubscriptionOwner")(
    function* (
      sub: {
        readonly subscriptionId: ObservationSubscriptionId;
        readonly ownerKind: string;
        readonly ownerId: string;
        readonly projectId: string | null;
        readonly exclusiveBotId: string | null;
      },
      actor: ResolverActor,
    ) {
      if (actor.kind === "principal") {
        const botToCheck = sub.ownerKind === "bot_private" ? sub.ownerId : sub.exclusiveBotId;
        if (botToCheck === null) return undefined;
        const [bot] = yield* sql<{
          readonly lifecycle: string;
          readonly deletionBarrierAt: string | null;
        }>`
          SELECT lifecycle, deletion_barrier_at AS deletionBarrierAt
          FROM exodus_bots WHERE bot_id = ${botToCheck}
        `;
        return bot !== undefined && isDeletedLifecycle(bot.lifecycle, bot.deletionBarrierAt)
          ? deny("bot_not_active")
          : undefined;
      }
      const { caller } = actor;
      if (sub.exclusiveBotId !== null && caller.botId !== sub.exclusiveBotId) {
        return deny("source_scope_denied");
      }
      if (sub.ownerKind === "user_private") {
        const denied = yield* verifyUserPrivateSubscriptionCaller(caller, sub.subscriptionId);
        if (denied !== undefined) return denied;
      } else if (sub.ownerKind === "bot_private") {
        if (caller.kind === "room_member" || caller.botId !== sub.ownerId) {
          return deny("source_scope_denied");
        }
      } else if (sub.ownerKind === "room") {
        const membership = yield* verifyActiveRoomMember(caller.botId, RoomId.make(sub.ownerId));
        if (membership !== undefined) return membership;
      } else if (sub.ownerKind === "project") {
        const grant = yield* verifyCallerProjectAccess(caller, ProjectId.make(sub.ownerId));
        if (grant !== undefined) return grant;
      }
      return sub.projectId !== null && sub.ownerKind !== "project"
        ? yield* verifyBotProjectGrant(caller.botId, ProjectId.make(sub.projectId))
        : undefined;
    },
  );

  const resolveObservationResource = Effect.fn("MilestoneDeepLink.resolveObservation")(function* (
    target: ResourceRefOf<"observation">,
    actor: ResolverActor,
    includeObservationEvent = false,
  ) {
    const { sourceRevision, ...resource } = target;
    if (
      includeObservationEvent &&
      (sourceRevision === undefined || !target.eventId || !target.sourceId)
    )
      return deny("not_found");
    if (
      sourceRevision !== undefined &&
      target.sourceId === undefined &&
      target.eventId === undefined
    ) {
      return deny("not_found");
    }
    if (target.sourceId !== undefined || target.eventId !== undefined) {
      let resolvedSourceId = target.sourceId;
      if (resolvedSourceId === undefined) {
        if (target.eventId === undefined) return deny("not_found");
        const [eventRow] = yield* sql<{ readonly sourceId: string; readonly subStatus: string }>`
          SELECT evt.source_id AS sourceId, sub.status AS subStatus
          FROM exodus_observation_events AS evt
          JOIN exodus_observation_subscriptions AS sub ON sub.subscription_id = evt.subscription_id
          WHERE evt.event_id = ${target.eventId} AND evt.subscription_id = ${target.subscriptionId}
        `;
        if (eventRow === undefined || eventRow.subStatus === "deleted") return deny("not_found");
        resolvedSourceId = SourceId.make(eventRow.sourceId);
      }
      const source = yield* lookupFormalSource(resolvedSourceId).pipe(Effect.catch(asFault));
      if (
        source === undefined ||
        source.deletedAt !== null ||
        source.locator.kind !== "environment_event" ||
        source.locator.subscriptionId !== target.subscriptionId ||
        (target.eventId !== undefined && source.locator.eventId !== target.eventId)
      ) {
        return deny("not_found");
      }
      const [sub] = yield* sql<{ readonly status: string }>`
        SELECT status FROM exodus_observation_subscriptions
        WHERE subscription_id = ${target.subscriptionId}
      `;
      if (sub !== undefined && sub.status === "deleted") return deny("not_found");
      const denied = yield* authorizeFormalSourceForActor(authorization, source, actor);
      if (denied !== undefined) return denied;
      if (sourceRevision !== undefined && sourceRevision !== source.revision) {
        return deny("not_found");
      }
      const observationEvent = includeObservationEvent
        ? yield* readExactObservationSummary(sql, target)
        : undefined;
      if (includeObservationEvent && !observationEvent) return deny("not_found");
      return allow({
        ...(observationEvent ? { observationEvent } : {}),
        resource,
        subscriptionId: target.subscriptionId,
        ...buildSourceRouteMetadata(source, actor),
        // Only a client requesting this check receives versioned route metadata.
        ...(sourceRevision !== undefined ? { revision: source.revision } : {}),
      });
    }
    const [sub] = yield* sql<{
      readonly ownerKind: string;
      readonly ownerId: string;
      readonly projectId: string | null;
      readonly exclusiveBotId: string | null;
      readonly status: string;
    }>`
      SELECT owner_kind AS ownerKind, owner_id AS ownerId, project_id AS projectId,
             exclusive_bot_id AS exclusiveBotId, status
      FROM exodus_observation_subscriptions WHERE subscription_id = ${target.subscriptionId}
    `;
    if (sub === undefined || sub.status === "deleted") return deny("not_found");
    const denied = yield* authorizeSubscriptionOwner(
      { ...sub, subscriptionId: target.subscriptionId },
      actor,
    );
    if (denied !== undefined) return denied;
    const botId =
      sub.ownerKind === "bot_private"
        ? BotId.make(sub.ownerId)
        : sub.exclusiveBotId !== null
          ? BotId.make(sub.exclusiveBotId)
          : actor.kind === "caller" && sub.ownerKind !== "user_private"
            ? actor.caller.botId
            : undefined;
    return allow({
      resource: target,
      subscriptionId: target.subscriptionId,
      ...(botId === undefined ? {} : { botId }),
      ...(sub.ownerKind === "room" ? { roomId: RoomId.make(sub.ownerId) } : {}),
      ...(sub.projectId === null ? {} : { projectId: ProjectId.make(sub.projectId) }),
    });
  });

  const resolveViewArtifact = Effect.fn("MilestoneDeepLink.resolveViewArtifact")(function* (
    target: ResourceRefOf<"artifact">,
    viewId: RichViewId,
    actor: ResolverActor,
  ) {
    const view = yield* findViewById(viewId);
    if (view === undefined || view.status === "deleted") return deny("not_found");
    if (target.workItemId !== undefined && view.workItemId !== target.workItemId) {
      return deny("not_found");
    }
    const scopeCheck = yield* verifyLiveViewScope(
      view,
      actor.kind === "caller" ? actor.caller : undefined,
      authorization,
      {
        enforceOriginBindingAlways: false,
        ...(actor.kind === "principal" ? { principal: actor.principal } : {}),
      },
    );
    if (!scopeCheck.ok) return deny(mapViewFailureToDenyReason(scopeCheck.failure));
    if (target.sourceId !== undefined) {
      const source = yield* lookupFormalSource(target.sourceId).pipe(Effect.catch(asFault));
      if (source === undefined || source.deletedAt !== null) return deny("not_found");
      const sourceDenied = yield* authorizeFormalSourceForActor(authorization, source, actor);
      if (sourceDenied !== undefined) return sourceDenied;
    }
    return allow({
      resource: target,
      viewId,
      conversationId: view.conversationId,
      ...(view.roomId === null ? {} : { roomId: view.roomId }),
      ...(view.workItemId === null ? {} : { workItemId: view.workItemId }),
      ...(view.author.kind === "bot" ? { botId: view.author.botId } : {}),
      ...(target.sourceId === undefined ? {} : { sourceId: target.sourceId }),
      projectId: view.projectId,
    });
  });

  const resolveArtifactResource = Effect.fn("MilestoneDeepLink.resolveArtifact")(function* (
    target: ResourceRefOf<"artifact">,
    actor: ResolverActor,
  ) {
    if (target.revision !== undefined && (!target.sourceId || target.viewId !== undefined)) {
      return deny("not_found");
    }
    if (target.viewId !== undefined)
      return yield* resolveViewArtifact(target, target.viewId, actor);
    if (target.sourceId === undefined) {
      const matchingView = yield* findViewById(RichViewId.make(target.artifactId));
      if (matchingView !== undefined)
        return yield* resolveViewArtifact(target, matchingView.viewId, actor);
    }
    let resolvedSourceId = target.sourceId;
    if (resolvedSourceId === undefined) {
      const [row] =
        target.workItemId !== undefined
          ? yield* sql<{ readonly sourceId: string }>`
              SELECT source_id AS sourceId FROM exodus_source_refs
              WHERE source_id = ${target.artifactId}
                 OR (native_kind = 'work_artifact' AND native_scope_id = ${target.workItemId} AND native_id = ${target.artifactId})
              LIMIT 1
            `
          : yield* sql<{ readonly sourceId: string }>`
              SELECT source_id AS sourceId FROM exodus_source_refs
              WHERE source_id = ${target.artifactId}
                 OR (native_kind = 'work_artifact' AND native_id = ${target.artifactId})
              LIMIT 1
            `;
      if (row === undefined) return deny("not_found");
      resolvedSourceId = SourceId.make(row.sourceId);
    }
    const source = yield* lookupFormalSource(resolvedSourceId).pipe(Effect.catch(asFault));
    if (source === undefined || source.deletedAt !== null) return deny("not_found");
    if (target.revision !== undefined && source.revision !== target.revision) {
      return deny("not_found");
    }
    if (target.workItemId !== undefined) {
      const matchesWorkItem =
        (source.owner.kind === "restricted_work" &&
          source.owner.workItemId === target.workItemId) ||
        (source.locator.kind === "work_artifact" &&
          source.locator.workItemId === target.workItemId);
      if (!matchesWorkItem) return deny("not_found");
    }
    const denied = yield* authorizeFormalSourceForActor(authorization, source, actor);
    if (denied !== undefined) return denied;
    return allow({ resource: target, ...buildSourceRouteMetadata(source, actor) });
  });

  const resolveProjectScopedResource = Effect.fn("MilestoneDeepLink.resolveProjectScoped")(
    function* (target: ResourceRefOf<"file" | "diff" | "git">, actor: ResolverActor) {
      const missing = yield* verifyLiveProjectExists(target.projectId);
      if (missing !== undefined) return missing;
      if (actor.kind === "caller") {
        const denied = yield* verifyCallerProjectAccess(actor.caller, target.projectId);
        if (denied !== undefined) return denied;
      }
      if (
        target.kind === "diff" &&
        (target.scope.kind === "turn_range" || target.scope.kind === "turn")
      ) {
        const convResolution = yield* resolveConversationResource(
          target,
          target.scope.conversationId,
          actor,
        );
        if (convResolution.status === "denied") return convResolution;
        if (target.scope.kind === "turn") {
          const { bindingId, bindingGeneration, threadId, conversationId } = target.scope;
          if (actor.kind === "caller" && actor.caller.bindingId !== bindingId) {
            return deny("source_scope_denied");
          }
          const [binding] = yield* sql`
            SELECT 1 FROM exodus_execution_bindings
            WHERE binding_id = ${bindingId} AND generation = ${bindingGeneration} AND status = 'valid'
              AND thread_id = ${threadId} AND conversation_id = ${conversationId}
              AND project_id = ${target.projectId}
          `;
          if (!binding) return deny("not_found");
          return allow({ ...convResolution.route, bindingId, projectId: target.projectId });
        }
        return allow({ ...convResolution.route, projectId: target.projectId });
      }
      return allow({
        resource: target,
        projectId: target.projectId,
        ...(actor.kind === "caller" ? { botId: actor.caller.botId } : {}),
      });
    },
  );

  const resolveWorkflowResource = Effect.fn("MilestoneDeepLink.resolveWorkflow")(function* (
    target: ResourceRefOf<"workflow">,
    actor: ResolverActor,
  ) {
    const [run] = yield* sql<{ readonly workflow: string }>`
      SELECT workflow FROM workflow_runs WHERE run_id = ${target.runId}
    `;
    if (run === undefined || (target.workflow !== undefined && run.workflow !== target.workflow)) {
      return deny("not_found");
    }
    if (actor.kind === "principal") return allow({ resource: target });
    if (actor.caller.kind === "room_member") return deny("source_scope_denied");
    const [work] = yield* sql<{ readonly workItemId: string; readonly projectId: string | null }>`
      SELECT work_item_id AS workItemId, project_id AS projectId FROM exodus_work_items
      WHERE workflow_run_id = ${target.runId} AND responsible_bot_id = ${actor.caller.botId}
      LIMIT 1
    `;
    if (work === undefined) return deny("source_scope_denied");
    const projectId = work.projectId === null ? null : ProjectId.make(work.projectId);
    const grant = yield* verifyBotProjectGrant(actor.caller.botId, projectId);
    return (
      grant ??
      allow({
        resource: target,
        workItemId: WorkItemId.make(work.workItemId),
        botId: actor.caller.botId,
        projectId,
      })
    );
  });

  // Route carries canonical ResourceRef + authorized context pointers only; zero model wake or dispatch.
  const resolveResourceInTx = Effect.fn("MilestoneDeepLink.resolveResourceInTx")(function* (
    target: ResourceRef,
    actorInput: ResolverActor,
    includeObservationEvent?: true,
  ) {
    if (includeObservationEvent && target.kind !== "observation")
      return deny("unsupported_resource_kind");
    let actor = actorInput;
    if (actor.kind === "principal") {
      if (!HumanPrincipal.isVerifiedHumanPrincipal(actor.principal)) {
        return deny("source_scope_denied");
      }
    } else {
      const live = yield* verifyLiveCallerBinding(actor.caller);
      if (live.ok === false) return live.resolution;
      actor = { kind: "caller", caller: live.caller };
    }
    switch (target.kind) {
      case "conversation":
        return yield* resolveConversationResource(target, target.conversationId, actor);
      case "bot-profile":
        return yield* resolveBotProfileResource(target, actor);
      case "background-work":
        return yield* resolveBackgroundWorkResource(target, actor);
      case "automation":
        return yield* resolveAutomationResource(target, actor);
      case "observation":
        return yield* resolveObservationResource(target, actor, includeObservationEvent);
      case "artifact":
        return yield* resolveArtifactResource(target, actor);
      case "file":
      case "diff":
      case "git":
        return yield* resolveProjectScopedResource(target, actor);
      case "workflow":
        return yield* resolveWorkflowResource(target, actor);
      case "contacts":
      case "attention":
      case "activity-feed":
      case "matter":
      case "daily-files":
      case "terminal":
      case "preview":
      case "pr":
      case "issue":
      case "device":
        return deny("unsupported_resource_kind");
    }
  });

  const runInTransaction = (
    effect: Effect.Effect<
      ResourceRefResolution,
      SqlError | Schema.SchemaError | InternalFault,
      SqlClient.SqlClient
    >,
    readOnly: boolean,
  ) => {
    const executed = sql
      .withTransaction(effect)
      .pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.catchTags({ SqlError: asFault, SchemaError: asFault }),
      );
    return readOnly ? executed.pipe(NodeSqliteClient.readOnly) : executed;
  };

  return MilestoneDeepLink.of({
    resolveForCaller: Effect.fn("MilestoneDeepLink.resolveForCaller")((target, caller) =>
      runInTransaction(
        resolveResourceInTx(target, { kind: "caller", caller }),
        target.kind !== "observation" && target.kind !== "artifact",
      ),
    ),
    resolveForPrincipal: Effect.fn("MilestoneDeepLink.resolveForPrincipal")(
      (target, principal, includeObservationEvent) =>
        runInTransaction(
          resolveResourceInTx(target, { kind: "principal", principal }, includeObservationEvent),
          target.kind !== "artifact",
        ),
    ),
  });
});

export const layer = Layer.effect(MilestoneDeepLink, make);
