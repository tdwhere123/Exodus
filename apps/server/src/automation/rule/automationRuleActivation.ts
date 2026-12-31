import { hasActiveProjectGrantInTx } from "../../access/project-grants/ProjectGrants.ts";
import {
  RoomId,
  type ProjectId,
  type AutomationGrantId,
  type BotId,
  type ConversationId,
  type ObservationRuleId,
  type ObservationSubscriptionId,
} from "@exodus/contracts/protocol/identity";
import {
  AutomationGrant,
  AutomationGrantCeiling,
  type AutomationRuleProposal,
} from "@exodus/contracts/automation";
import type { ObservationRule, ObservationSubscription } from "@exodus/contracts/observation";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS as builtins,
  type EnvironmentSourceRegistry,
} from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { listActiveSourceDisclosuresInTx } from "../../access/disclosure/sourceDisclosureStore.ts";
import { hasLiveRoomSourceMembershipInTx } from "../../access/disclosure/roomSourceAuthorization.ts";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import {
  permitsExternalMcp,
  resolveFrozenToolIds,
} from "../../execution/context/frozenToolAdmission.ts";
import { readSubscriptionInTx } from "../../observation/truth/observationStore.ts";
import { getAuthorizedDocumentPackage } from "../../observation/documentRegistry.ts";
import { acceptsMatterWorkInTx } from "../../work/matter/matterWork.ts";
import {
  canonicalObservationSourceKind,
  isSupportedObservationSourceKind,
  unsupportedSourceKindError,
} from "../../observation/subscription/sourceKindSupport.ts";

const decodeGrant = Schema.decodeUnknownEffect(
  Schema.Struct({
    ...AutomationGrant.fields,
    ceiling: Schema.fromJsonString(AutomationGrantCeiling),
  }),
);
const encodeExactSelectors = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(Schema.Tuple([Schema.String, Schema.NullOr(Schema.Number)]))),
);
const invalidated = { _tag: "target_invalidated" } as const;

export const listAutomationGrantsInTx = Effect.fn("AutomationGrants.list")(function* (
  botId: BotId,
  projectId: ProjectId | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT grant_id AS grantId, bot_id AS botId, project_id AS projectId,
      ceiling_json AS ceiling, revision, revoked_at AS revokedAt,
      command_request_id AS commandRequestId, created_at AS createdAt, updated_at AS updatedAt
    FROM exodus_automation_grants WHERE bot_id = ${botId} AND project_id IS ${projectId}
    ORDER BY grant_id
  `;
  return yield* Effect.forEach(rows, (row) => decodeGrant(row));
});

export function resolvedRuleReportTarget(
  rule: Pick<ObservationRule, "action" | "reportTargetConversationId">,
): ConversationId | null {
  return rule.action.reportTargetConversationId !== undefined
    ? rule.action.reportTargetConversationId
    : (rule.reportTargetConversationId ?? null);
}

export const validateReportTargetConversationInTx = Effect.fn(
  "AutomationRuleActivation.validateReportTarget",
)(function* (conversationId: ConversationId) {
  const sql = yield* SqlClient.SqlClient;
  const [conversation] = yield* sql<{
    readonly kind: string;
    readonly botId: string | null;
    readonly roomId: string | null;
  }>`
    SELECT kind, bot_id AS botId, room_id AS roomId
    FROM exodus_conversations
    WHERE conversation_id = ${conversationId}
    LIMIT 1
  `;
  if (
    conversation === undefined ||
    (conversation.kind !== "main" && conversation.kind !== "room")
  ) {
    return yield* Effect.fail(invalidated);
  }
  if (conversation.kind === "main") {
    if (conversation.botId === null) return yield* Effect.fail(invalidated);
    const [bot] = yield* sql`
      SELECT 1 FROM exodus_bots
      WHERE bot_id = ${conversation.botId}
        AND lifecycle = 'active'
        AND deletion_barrier_at IS NULL
      LIMIT 1
    `;
    if (bot === undefined) return yield* Effect.fail(invalidated);
    return;
  }
  if (conversation.roomId === null) return yield* Effect.fail(invalidated);
  const [room] = yield* sql`
    SELECT 1 FROM exodus_rooms room
    WHERE room.room_id = ${conversation.roomId}
      AND (
        EXISTS (
          SELECT 1 FROM exodus_bots coord
          WHERE coord.bot_id = room.coordinator_bot_id
            AND coord.lifecycle = 'active'
            AND coord.deletion_barrier_at IS NULL
        )
        OR EXISTS (
          SELECT 1 FROM exodus_room_members member
          INNER JOIN exodus_bots bot ON bot.bot_id = member.bot_id
          WHERE member.room_id = room.room_id
            AND member.status = 'active'
            AND bot.lifecycle = 'active'
            AND bot.deletion_barrier_at IS NULL
        )
      )
    LIMIT 1
  `;
  if (room === undefined) return yield* Effect.fail(invalidated);
});

function permitsReviewedSchedule(
  rule: Pick<ObservationRule, "action" | "targetProjectId" | "offlineCatchupEnabled">,
  grant: AutomationGrant,
  subscriptionKind: ObservationSubscription["sourceKind"],
) {
  const { action } = rule;
  const { ceiling } = grant;
  const remote = action.remoteReadPin;
  return (
    remote === undefined ||
    (action.executorKind === "deterministic_workflow" &&
      subscriptionKind === builtins.schedule &&
      rule.targetProjectId === null &&
      grant.projectId === null &&
      remote.botId === grant.botId &&
      remote.planDigest === action.workflowPlanDigest &&
      remote.approvalRequestId === grant.commandRequestId &&
      ceiling.maxCostUnitsPerWindow === remote.maxCostUnitsPerHour &&
      ceiling.quotaWindowMs === 3_600_000 &&
      !ceiling.allowOfflineCatchup &&
      !ceiling.allowWebhook &&
      !rule.offlineCatchupEnabled &&
      action.toolIds.length === 0 &&
      action.externalMcp === undefined &&
      (action.allowedSkillIds?.length ?? 0) === 0)
  );
}

export function evaluateAutomationGrant(input: {
  readonly subscription: ObservationSubscription;
  readonly rule: Pick<
    ObservationRule,
    | "responsibleBotId"
    | "targetProjectId"
    | "action"
    | "executorKind"
    | "workflowName"
    | "reportTargetConversationId"
    | "offlineCatchupEnabled"
    | "maxWakesPerWindow"
    | "quotaWindowMs"
  > &
    Partial<Pick<ObservationRule, "ruleId">>;
  readonly grant: AutomationGrant;
  readonly liveSourceRead: boolean;
  readonly projectGranted: boolean;
  readonly effectiveToolIds: readonly string[];
  readonly intervalMs: number;
}) {
  const { subscription, rule, grant, intervalMs } = input;
  const { ceiling } = grant;
  const action = rule.action;
  const sameAudience = (audience: AutomationRuleProposal["proposedAction"]["audience"]) => {
    const target = action.audience;
    switch (audience.kind) {
      case "bot_private":
        return target.kind === audience.kind && target.botId === audience.botId;
      case "room":
        return target.kind === audience.kind && target.roomId === audience.roomId;
      case "project":
        return target.kind === audience.kind && target.projectId === audience.projectId;
      default:
        return target.kind === audience.kind;
    }
  };
  const subscriptionKind = canonicalObservationSourceKind(subscription.sourceKind);
  const source =
    input.liveSourceRead &&
    (subscription.ownerKind !== "user_private" ||
      action.audience.kind === "user_private" ||
      action.audience.kind === "restricted_work" ||
      (action.audience.kind === "bot_private" && action.audience.botId === grant.botId)) &&
    ceiling.sourceSelectors.some((selector) => {
      if (
        selector.ownerKind !== subscription.ownerKind ||
        (selector.subscription !== undefined &&
          (selector.subscription.ruleId !== rule.ruleId ||
            selector.subscription.subscriptionId !== subscription.subscriptionId ||
            selector.subscription.targetKey !== subscription.targetKey ||
            selector.subscription.filterDigest !== subscription.filterDigest ||
            (selector.subscription.scheduleDigest !== undefined &&
              selector.subscription.scheduleDigest !==
                canonicalJsonDigest(subscription.schedule)))) ||
        (selector.sourceKind !== undefined &&
          canonicalObservationSourceKind(selector.sourceKind) !== subscriptionKind)
      )
        return false;
      switch (selector.ownerKind) {
        case "user_private":
          return true;
        case "project":
          return selector.projectId === subscription.ownerId;
        case "room":
          return selector.roomId === subscription.ownerId;
        case "bot_private":
          return selector.botId === subscription.ownerId;
      }
    });
  const project =
    rule.targetProjectId === grant.projectId &&
    (rule.targetProjectId === null || input.projectGranted);
  const tools =
    (!action.externalMcp ||
      (action.executorKind === "bot_worker" && permitsExternalMcp(action.toolIds))) &&
    action.toolIds.every(
      (id) => input.effectiveToolIds.includes(id) && ceiling.allowedToolIds.includes(id),
    );
  const remoteAllowed = permitsReviewedSchedule(rule, grant, subscriptionKind);
  const execution =
    remoteAllowed &&
    grant.revokedAt === null &&
    grant.botId === rule.responsibleBotId &&
    ceiling.triggers.some(
      (trigger) => canonicalObservationSourceKind(trigger) === subscriptionKind,
    ) &&
    ceiling.allowedAudiences.some(sameAudience) &&
    (action.executorKind !== "bot_worker" || action.audience.kind !== "restricted_work") &&
    ceiling.allowedActions.some((allowed) => {
      if (!sameAudience(allowed.audience) || allowed.executorKind !== action.executorKind)
        return false;
      return allowed.executorKind === "bot_worker"
        ? action.toolIds.every((id) => allowed.toolIds.includes(id)) &&
            (action.allowedSkillIds ?? []).every((id) => allowed.allowedSkillIds?.includes(id)) &&
            canonicalJsonDigest(allowed.externalMcp ?? null) ===
              canonicalJsonDigest(action.externalMcp ?? null)
        : allowed.workflowName === rule.workflowName &&
            allowed.workflowVersion !== undefined &&
            action.workflowVersion === allowed.workflowVersion &&
            action.workflowPlanDigest === allowed.workflowPlanDigest &&
            canonicalJsonDigest(action.remoteReadPin ?? null) ===
              canonicalJsonDigest(allowed.remoteReadPin ?? null);
    });
  const cadence =
    intervalMs >= ceiling.minIntervalMs &&
    rule.maxWakesPerWindow <= ceiling.maxRunsPerWindow &&
    rule.quotaWindowMs >= ceiling.quotaWindowMs &&
    (subscriptionKind !== builtins.webhook || ceiling.allowWebhook) &&
    (!rule.offlineCatchupEnabled || ceiling.allowOfflineCatchup);
  const resolvedReportTarget = resolvedRuleReportTarget(rule);
  const reportTarget =
    resolvedReportTarget === null ||
    (ceiling.allowedReportConversationIds?.includes(resolvedReportTarget) ?? false);
  return { source, project, tools, execution, cadence, reportTarget };
}

const hasPrivateObservationRead = Effect.fn("AutomationGrants.hasPrivateObservationRead")(
  function* (
    subscriptionId: ObservationSubscriptionId,
    targetBotId: BotId,
    ruleId: ObservationRuleId | undefined,
    disclosureScope: "subscription" | "source_or_subscription",
  ) {
    const grants = (yield* listActiveSourceDisclosuresInTx({ targetBotId })).filter(
      (grant) => grant.ruleId === null || grant.ruleId === ruleId,
    );
    if (grants.some((grant) => grant.subscriptionId === subscriptionId)) return true;
    if (disclosureScope === "subscription") return false;
    const exact = grants.flatMap((grant) =>
      grant.sourceId === null ? [] : [[grant.sourceId, grant.sourceRevision] as const],
    );
    if (exact.length === 0) return false;
    const sql = yield* SqlClient.SqlClient;
    const selectors = yield* encodeExactSelectors(exact).pipe(Effect.orDie);
    const [match] = yield* sql`
    SELECT 1 FROM json_each(${selectors}) selector
    JOIN exodus_source_refs source ON source.source_id = json_extract(selector.value, '$[0]')
      AND source.revision = json_extract(selector.value, '$[1]')
    WHERE source.native_kind = 'environment_event' AND source.native_scope_id = ${subscriptionId}
      AND source.owner_kind = 'user_private' AND source.deleted_at IS NULL
    LIMIT 1
  `;
    return match !== undefined;
  },
);

export const automationScopeInTx = Effect.fn("AutomationGrants.readScope")(function* (
  subscription: ObservationSubscription,
  botId: BotId,
  projectId: ProjectId | null,
  ruleId?: ObservationRuleId,
  disclosureScope: "subscription" | "source_or_subscription" = "source_or_subscription",
  externalMcp?: ObservationRule["action"]["externalMcp"],
) {
  const sql = yield* SqlClient.SqlClient;
  const [bot] = yield* sql`
    SELECT 1 FROM exodus_bots WHERE bot_id = ${botId}
      AND lifecycle = 'active' AND deletion_barrier_at IS NULL
  `;
  const projectGranted =
    bot !== undefined &&
    (projectId === null || (yield* hasActiveProjectGrantInTx(botId, projectId)));
  const liveSourceRead =
    bot !== undefined &&
    (subscription.exclusiveBotId === null || subscription.exclusiveBotId === botId) &&
    ((subscription.ownerKind === "project" &&
      subscription.ownerId === projectId &&
      projectGranted) ||
      (subscription.ownerKind === "bot_private" && subscription.ownerId === botId) ||
      (subscription.ownerKind === "room" &&
        (yield* hasLiveRoomSourceMembershipInTx(RoomId.make(subscription.ownerId), botId))) ||
      (subscription.ownerKind === "user_private" &&
        (yield* hasPrivateObservationRead(
          subscription.subscriptionId,
          botId,
          ruleId,
          disclosureScope,
        ))));
  return {
    projectGranted,
    liveSourceRead,
    effectiveToolIds: yield* resolveFrozenToolIds({
      kind: "ephemeral_worker",
      botId,
      ...(externalMcp ? { workerMcp: { mode: "automation" as const, task: externalMcp } } : {}),
      grantedProjectId: projectGranted ? projectId : null,
    }),
    intervalMs:
      subscription.schedule?.type === "interval"
        ? subscription.schedule.everyMs
        : subscription.schedule?.type === "fixed_time"
          ? 23 * 60 * 60 * 1_000
          : subscription.schedule?.type === "once"
            ? Number.POSITIVE_INFINITY
            : 0,
  };
});

export const checkRuleActivationInTx = Effect.fn("AutomationRuleActivation.check")(function* (
  rule: ObservationRule,
  grantId: AutomationGrantId | null,
  registry: EnvironmentSourceRegistry["Service"] | undefined,
) {
  const subscription = yield* readSubscriptionInTx(rule.subscriptionId);
  if (
    subscription === undefined ||
    subscription.status === "deleted" ||
    subscription.status === "revoked"
  ) {
    return yield* Effect.fail(invalidated);
  }
  if (!isSupportedObservationSourceKind(subscription.sourceKind, registry)) {
    return yield* Effect.fail(unsupportedSourceKindError(subscription.sourceKind));
  }
  const reportTarget = resolvedRuleReportTarget(rule);
  if (reportTarget !== null) {
    yield* validateReportTargetConversationInTx(reportTarget);
  }
  const matterId = rule.action.matterId ?? null;
  if (rule.action.eventHandling !== undefined && rule.executorKind !== "bot_worker")
    return yield* Effect.fail(invalidated);
  if (matterId !== null && !(yield* acceptsMatterWorkInTx(matterId))) {
    return yield* Effect.fail(invalidated);
  }
  if (rule.executorKind === "bot_worker" && rule.action.audience.kind === "restricted_work") {
    return yield* Effect.fail(invalidated);
  }

  const botId = rule.responsibleBotId;
  if (botId === null || grantId === null) return { grant: undefined, authorized: false };
  const grants = yield* listAutomationGrantsInTx(botId, rule.targetProjectId);
  const grant = grants.find((candidate) => candidate.grantId === grantId);
  if (grant === undefined || subscription.status !== "active") return { grant, authorized: false };
  const transform = grant.ceiling.summaryTransform;
  if (
    transform &&
    !(yield* getAuthorizedDocumentPackage({
      ...transform,
      botId,
      summary: true,
    }).pipe(Effect.catchTags({ DocumentRegistryError: () => Effect.fail(invalidated) })))
  ) {
    return { grant, authorized: false };
  }

  // Authority over future observations requires a live subscription disclosure.
  const scope = yield* automationScopeInTx(
    subscription,
    botId,
    rule.targetProjectId,
    rule.ruleId,
    "subscription",
    rule.action.externalMcp,
  );
  if (
    !Object.values(evaluateAutomationGrant({ ...scope, subscription, rule, grant })).every(Boolean)
  ) {
    return { grant, authorized: false };
  }
  const sql = yield* SqlClient.SqlClient;
  // The pause barrier still applies to clones unless both rules name distinct matters.
  const [pausedPeer] = yield* sql`
    SELECT 1 FROM exodus_observation_rules
    WHERE responsible_bot_id = ${botId} AND target_project_id IS ${rule.targetProjectId}
      AND rule_id <> ${rule.ruleId} AND status = 'paused' AND grant_id = ${grant.grantId}
      AND (${matterId} IS NULL OR json_extract(action_json, '$.matterId') IS NULL
        OR json_extract(action_json, '$.matterId') = ${matterId})
    LIMIT 1
  `;
  return { grant, authorized: pausedPeer === undefined };
});

export function automationProposalDigest(
  action: AutomationRuleProposal["proposedAction"],
  policy: AutomationRuleProposal["proposedPolicy"],
): string {
  return canonicalJsonDigest(policy === undefined ? action : { action, policy });
}
