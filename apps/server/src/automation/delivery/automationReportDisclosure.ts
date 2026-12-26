import { hasActiveProjectGrantInTx } from "../../access/project-grants/ProjectGrants.ts";
import { AutomationGrantCeiling } from "@exodus/contracts/automation";
import type { ExecutionDisclosureRef } from "@exodus/contracts/execution";
import type {
  ObservationRule,
  ObservationSubscription,
  SealedObservationDisclosure,
} from "@exodus/contracts/observation";
import {
  ProjectId,
  type BotId,
  type ConversationId,
  type ObservationDeliveryId,
  type ObservationRuleId,
  type Revision,
  type RoomId,
  type WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { SourceRef, SourceRevisionRef } from "@exodus/contracts/source";
import type { WorkItem } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { verifyLiveSourceDisclosureInTx } from "../../access/disclosure/sourceDisclosureStore.ts";
import { readExecutionSnapshot } from "../../execution/binding/executionSnapshots.ts";
import {
  readObservationDeliveryInTx,
  readSubscriptionInTx,
} from "../../observation/truth/observationStore.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import { readWorkItemInTx } from "../../work/item/workStore.ts";
import {
  hasActiveRoomMembership,
  verifyPinnedDisclosureInTx,
  verifyWorkDependencyDisclosuresLive,
} from "../../work/result/workResultPublication.ts";

const decodeCeilingOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(AutomationGrantCeiling),
);

type PinnedDisclosure = ExecutionDisclosureRef | SealedObservationDisclosure;

type TargetAudience =
  | { readonly kind: "main"; readonly conversationId: ConversationId; readonly botId: BotId }
  | {
      readonly kind: "room";
      readonly conversationId: ConversationId;
      readonly roomId: RoomId;
      readonly roomProjectId: ProjectId | null;
      readonly liveMemberBotIds: ReadonlyArray<BotId>;
    };

export function dedupeSourceRevisionRefs(
  refs: ReadonlyArray<SourceRevisionRef>,
): ReadonlyArray<SourceRevisionRef> {
  const unique = new Map<string, SourceRevisionRef>();
  for (const ref of refs) unique.set(`${ref.sourceId}:${ref.revision}`, ref);
  return [...unique.values()];
}

const verifyRuleGrantForReportInTx = Effect.fn("AutomationReportDelivery.verifyRuleGrant")(
  function* (rule: ObservationRule, targetConversationId: ConversationId) {
    if (rule.status === "revoked" || rule.status === "unbound") {
      return "Automation rule is no longer active for report delivery";
    }
    if (rule.grantId === null) return "Automation rule lacks an active authorization grant";
    const sql = yield* SqlClient.SqlClient;
    const [grantRow] = yield* sql<{
      readonly ceilingJson: string;
      readonly revokedAt: string | null;
    }>`
      SELECT ceiling_json AS ceilingJson, revoked_at AS revokedAt
      FROM exodus_automation_grants WHERE grant_id = ${rule.grantId} LIMIT 1
    `;
    if (grantRow === undefined || grantRow.revokedAt !== null) {
      return "Automation grant was revoked before report delivery";
    }
    const ceiling = decodeCeilingOption(grantRow.ceilingJson);
    if (Option.isNone(ceiling)) return "Automation grant ceiling could not be verified";
    if (!(ceiling.value.allowedReportConversationIds?.includes(targetConversationId) ?? false)) {
      return "Target conversation is outside the Automation grant ceiling";
    }
    return null;
  },
);

const verifyDeliveryDisclosureInTx = Effect.fn("AutomationReportDelivery.verifyDisclosure")(
  function* (pinned: PinnedDisclosure, targetBotId: BotId, ruleId: ObservationRuleId, now: string) {
    if (pinned.revision !== undefined) {
      return yield* verifyPinnedDisclosureInTx(
        {
          disclosureId: pinned.disclosureId,
          revision: pinned.revision,
          expiresAt: pinned.expiresAt,
          sourceId: pinned.sourceId,
          sourceRevision: pinned.sourceRevision,
          subscriptionId: pinned.subscriptionId,
        },
        targetBotId,
        ruleId,
        now,
      );
    }
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{ readonly ruleId: string | null }>`
      SELECT rule_id AS ruleId FROM exodus_source_disclosure_grants
      WHERE disclosure_id = ${pinned.disclosureId} AND target_bot_id = ${targetBotId}
        AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ${now})
      LIMIT 1
    `;
    if (row === undefined) return false;
    if (row.ruleId === null) return true;
    if (row.ruleId !== ruleId) return false;
    const [rule] = yield* sql<{ readonly status: string }>`
      SELECT status FROM exodus_observation_rules
      WHERE rule_id = ${row.ruleId} AND responsible_bot_id = ${targetBotId} LIMIT 1
    `;
    return rule !== undefined && rule.status !== "revoked" && rule.status !== "unbound";
  },
);

const verifyProjectGrantedForTargetInTx = Effect.fn("AutomationReportDelivery.verifyProjectGrant")(
  function* (target: TargetAudience, projectId: ProjectId) {
    if (target.kind === "main") return yield* hasActiveProjectGrantInTx(target.botId, projectId);
    if (target.roomProjectId !== projectId) return false;
    for (const memberBotId of target.liveMemberBotIds) {
      if (!(yield* hasActiveProjectGrantInTx(memberBotId, projectId))) return false;
    }
    return true;
  },
);

const verifySingleEvidenceSourceInTx = Effect.fn("AutomationReportDelivery.verifyEvidenceSource")(
  function* (input: {
    readonly target: TargetAudience;
    readonly source: SourceRef;
    readonly expectedRevision: Revision;
    readonly ruleId: ObservationRuleId;
    readonly pinnedDisclosures: ReadonlyArray<PinnedDisclosure>;
    readonly currentWorkItemId: WorkItemId | null;
    readonly now: string;
    readonly visitedWork?: Set<string>;
  }): Effect.fn.Return<string | null, SqlError, SqlClient.SqlClient> {
    const { target, source, expectedRevision, ruleId, pinnedDisclosures, currentWorkItemId, now } =
      input;
    if (source.deletedAt !== null || source.revision !== expectedRevision) {
      return "Referenced evidence source is unavailable or superseded";
    }
    if (
      source.metadata?.location.kind === "project_relative" &&
      !(yield* verifyProjectGrantedForTargetInTx(target, source.metadata.location.projectId))
    ) {
      return target.kind === "room"
        ? "Room member lacks project grant for evidence artifact"
        : "Target Bot lacks project grant for evidence artifact";
    }
    switch (source.owner.kind) {
      case "user_private": {
        if (target.kind === "room")
          return "Private user evidence cannot be disclosed to a Room conversation";
        const pinned = pinnedDisclosures.find((entry) =>
          entry.sourceId !== null && entry.sourceRevision !== null
            ? entry.sourceId === source.sourceId && entry.sourceRevision === source.revision
            : source.locator.kind === "environment_event" &&
              entry.subscriptionId !== null &&
              entry.subscriptionId === source.locator.subscriptionId,
        );
        const verified = yield* verifyLiveSourceDisclosureInTx({
          targetBotId: target.botId,
          source,
          ...(pinned === undefined
            ? {}
            : {
                disclosureId: pinned.disclosureId,
                ...(pinned.revision === undefined ? {} : { expectedRevision: pinned.revision }),
              }),
          requirePinnedMatch: false,
          ruleId,
          now: now as never,
        });
        return verified.decision === "allow"
          ? null
          : "Target Bot lacks live disclosure for user-private evidence";
      }
      case "bot_private":
        if (target.kind === "room")
          return "Bot-private evidence cannot be disclosed to a Room conversation";
        return source.owner.botId === target.botId ? null : "Evidence belongs to a different Bot";
      case "room":
        if (target.kind === "room") {
          return source.owner.roomId === target.roomId
            ? null
            : "Evidence belongs to a different Room";
        }
        return (yield* hasActiveRoomMembership(source.owner.roomId, target.botId))
          ? null
          : "Target Bot is not an active member of evidence Room";
      case "project":
        return (yield* verifyProjectGrantedForTargetInTx(target, source.owner.projectId))
          ? null
          : target.kind === "room"
            ? "Room member lacks project grant for evidence source"
            : "Target Bot lacks project grant for evidence source";
      case "restricted_work":
        if (source.owner.workItemId === currentWorkItemId) return null;
        if (target.kind === "main") {
          return yield* verifyMainRestrictedWorkDependencyInTx(
            source.owner.workItemId,
            target,
            ruleId,
            now,
            input.visitedWork,
          );
        }
        return yield* verifyRoomRestrictedWorkDependencyInTx(
          source.owner.workItemId,
          target,
          ruleId,
          now,
          input.visitedWork,
        );
    }
  },
);

const verifyWorkSnapshotDependenciesInTx = Effect.fn(
  "AutomationReportDelivery.verifyWorkSnapshotDeps",
)(function* (input: {
  readonly work: WorkItem;
  readonly target: TargetAudience;
  readonly ruleId: ObservationRuleId;
  readonly now: string;
  readonly visited: Set<string>;
  readonly deniedMessage: string;
}): Effect.fn.Return<string | null, SqlError, SqlClient.SqlClient> {
  const { work, target, ruleId, now, visited, deniedMessage } = input;
  if (work.currentAttemptId === null) return null;
  const sql = yield* SqlClient.SqlClient;
  const [attempt] = yield* sql<{ readonly executionSnapshotId: string | null }>`
    SELECT execution_snapshot_id AS executionSnapshotId
    FROM exodus_work_attempts WHERE attempt_id = ${work.currentAttemptId} LIMIT 1
  `;
  if (attempt?.executionSnapshotId == null) return null;
  const snapshot = yield* readExecutionSnapshot({
    snapshotId: attempt.executionSnapshotId as never,
  }).pipe(Effect.catchTags({ SchemaError: () => Effect.undefined }));
  if (snapshot === undefined) return deniedMessage;
  const snapshotDisclosures = snapshot.disclosures ?? [];
  if (target.kind === "room" && snapshotDisclosures.length > 0) return deniedMessage;
  for (const dep of snapshot.sourceDependencies ?? snapshot.explicitSources ?? []) {
    const source = yield* lookupFormalSource(dep.sourceId).pipe(
      Effect.catchTags({ SchemaError: () => Effect.undefined }),
    );
    if (source === undefined) return deniedMessage;
    const reason = yield* verifySingleEvidenceSourceInTx({
      target,
      source,
      expectedRevision: dep.revision,
      ruleId,
      pinnedDisclosures: target.kind === "room" ? [] : snapshotDisclosures,
      currentWorkItemId: null,
      now,
      visitedWork: visited,
    });
    if (reason !== null) return reason;
  }
  return null;
});

const verifyMainRestrictedWorkDependencyInTx = Effect.fn(
  "AutomationReportDelivery.verifyMainWorkDependency",
)(function* (
  workItemId: WorkItemId,
  target: Extract<TargetAudience, { readonly kind: "main" }>,
  ruleId: ObservationRuleId,
  now: string,
  visited = new Set<string>(),
): Effect.fn.Return<string | null, SqlError, SqlClient.SqlClient> {
  const denied = "Target Bot lacks disclosure for dependency work output";
  if (visited.has(workItemId)) return denied;
  visited.add(workItemId);
  const work = yield* readWorkItemInTx(workItemId).pipe(
    Effect.catchTags({ SchemaError: () => Effect.succeed(null) }),
  );
  if (work == null) return denied;
  switch (work.origin.audience.kind) {
    case "bot_private":
      if (work.origin.audience.botId !== target.botId) return denied;
      break;
    case "room": {
      if (!(yield* hasActiveRoomMembership(work.origin.audience.roomId, target.botId))) {
        return denied;
      }
      if (work.projectId !== null) {
        const sql = yield* SqlClient.SqlClient;
        const [room] = yield* sql<{ readonly projectId: ProjectId | null }>`
          SELECT project_id AS projectId FROM exodus_rooms
          WHERE room_id = ${work.origin.audience.roomId} LIMIT 1
        `;
        if (room === undefined || room.projectId !== work.projectId) return denied;
      }
      break;
    }
    case "project":
      if (!(yield* hasActiveProjectGrantInTx(target.botId, work.origin.audience.projectId))) {
        return denied;
      }
      break;
    case "user_private":
    case "restricted_work":
      return denied;
  }
  if (
    work.projectId !== null &&
    !(yield* hasActiveProjectGrantInTx(target.botId, work.projectId))
  ) {
    return denied;
  }
  if (!(yield* verifyWorkDependencyDisclosuresLive(workItemId, target.botId, now))) {
    return denied;
  }
  return yield* verifyWorkSnapshotDependenciesInTx({
    work,
    target,
    ruleId,
    now,
    visited,
    deniedMessage: denied,
  });
});

const verifyRoomRestrictedWorkDependencyInTx = Effect.fn(
  "AutomationReportDelivery.verifyRoomWorkDependency",
)(function* (
  workItemId: WorkItemId,
  target: Extract<TargetAudience, { readonly kind: "room" }>,
  ruleId: ObservationRuleId,
  now: string,
  visited = new Set<string>(),
): Effect.fn.Return<string | null, SqlError, SqlClient.SqlClient> {
  const denied = "Restricted work evidence is outside Room disclosure scope";
  if (visited.has(workItemId)) return denied;
  visited.add(workItemId);
  const work = yield* readWorkItemInTx(workItemId).pipe(
    Effect.catchTags({ SchemaError: () => Effect.succeed(null) }),
  );
  if (
    work == null ||
    work.origin.audience.kind !== "room" ||
    work.origin.audience.roomId !== target.roomId
  ) {
    return denied;
  }
  if (
    work.projectId !== null &&
    !(yield* verifyProjectGrantedForTargetInTx(target, work.projectId))
  ) {
    return denied;
  }
  return yield* verifyWorkSnapshotDependenciesInTx({
    work,
    target,
    ruleId,
    now,
    visited,
    deniedMessage: denied,
  });
});

const verifySubscriptionAccessInTx = Effect.fn("AutomationReportDelivery.verifySubscriptionAccess")(
  function* (input: {
    readonly target: TargetAudience;
    readonly ruleId: ObservationRuleId;
    readonly subscription: ObservationSubscription;
    readonly deliverySourceRefs: ReadonlyArray<SourceRevisionRef>;
    readonly now: string;
  }) {
    const { target, ruleId, subscription, deliverySourceRefs, now } = input;
    const sql = yield* SqlClient.SqlClient;
    switch (subscription.ownerKind) {
      case "bot_private":
        if (target.kind === "room") {
          return "Bot-private observation source cannot be disclosed to a Room conversation";
        }
        return subscription.ownerId === target.botId
          ? null
          : "Observation source belongs to a different Bot";
      case "project":
        return (yield* verifyProjectGrantedForTargetInTx(
          target,
          ProjectId.make(subscription.ownerId),
        ))
          ? null
          : target.kind === "room"
            ? "Room member lacks project grant for observation source"
            : "Target Bot lacks project grant for observation source";
      case "room":
        if (target.kind === "room" && subscription.ownerId !== target.roomId) {
          return "Observation source belongs to a different Room";
        }
        if (
          target.kind === "main" &&
          !(yield* hasActiveRoomMembership(subscription.ownerId, target.botId))
        ) {
          return "Target Bot is not an active member of source Room";
        }
        if (
          subscription.projectId !== null &&
          !(yield* verifyProjectGrantedForTargetInTx(target, subscription.projectId))
        ) {
          return target.kind === "room"
            ? "Room member lacks project grant for observation source"
            : "Target Bot lacks project grant for observation source";
        }
        return null;
      case "user_private": {
        if (target.kind === "room") {
          return "Private user observation source cannot be disclosed to a Room conversation";
        }
        const [subDisclosure] = yield* sql`
        SELECT 1 FROM exodus_source_disclosure_grants
        WHERE target_bot_id = ${target.botId} AND subscription_id = ${subscription.subscriptionId}
          AND (rule_id IS NULL OR rule_id = ${ruleId}) AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > ${now})
        LIMIT 1
      `;
        return subDisclosure === undefined && deliverySourceRefs.length === 0
          ? "Live user disclosure for observation source is missing or revoked"
          : null;
      }
    }
  },
);

const verifyTargetLivenessAndSubscriptionInTx = Effect.fn(
  "AutomationReportDelivery.verifyTargetAndSub",
)(function* (input: {
  readonly target: TargetAudience;
  readonly rule: ObservationRule;
  readonly subscription: ObservationSubscription;
  readonly deliverySourceRefs: ReadonlyArray<SourceRevisionRef>;
  readonly pinnedDisclosures: ReadonlyArray<PinnedDisclosure>;
  readonly now: string;
}) {
  const { target, rule, subscription, deliverySourceRefs, pinnedDisclosures, now } = input;
  const sql = yield* SqlClient.SqlClient;
  if (target.kind === "room") {
    if (target.liveMemberBotIds.length === 0) return "Target Room has no active members";
    if (pinnedDisclosures.length > 0)
      return "Private disclosures cannot be delivered to a Room conversation";
    if (
      rule.action.audience.kind === "user_private" ||
      rule.action.audience.kind === "restricted_work"
    ) {
      return "Private automation audience cannot be delivered to a Room conversation";
    }
  } else {
    const [activeBot] = yield* sql`
      SELECT 1 FROM exodus_bots
      WHERE bot_id = ${target.botId} AND lifecycle = 'active' AND deletion_barrier_at IS NULL
      LIMIT 1
    `;
    if (activeBot === undefined) return "Target Bot is archived or deleting";
  }

  if (
    rule.targetProjectId !== null &&
    !(yield* verifyProjectGrantedForTargetInTx(target, rule.targetProjectId))
  ) {
    return target.kind === "room"
      ? "Room member lacks required project grant for automation report"
      : "Target Bot lacks required project grant for automation report";
  }

  const subReason = yield* verifySubscriptionAccessInTx({
    target,
    ruleId: rule.ruleId,
    subscription,
    deliverySourceRefs,
    now,
  });
  if (subReason !== null) return subReason;

  if (target.kind === "main") {
    for (const pinned of pinnedDisclosures) {
      if (!(yield* verifyDeliveryDisclosureInTx(pinned, target.botId, rule.ruleId, now))) {
        return "Pinned source disclosure is revoked, expired, or not granted to target Bot";
      }
    }
  }
  return null;
});

export const resolveTargetAudienceInTx = Effect.fn(
  "AutomationReportDelivery.resolveTargetAudience",
)(function* (targetConversationId: ConversationId) {
  const sql = yield* SqlClient.SqlClient;
  const [conversation] = yield* sql<{
    readonly kind: string;
    readonly botId: BotId | null;
    readonly roomId: RoomId | null;
  }>`
      SELECT c.kind, c.bot_id AS botId, c.room_id AS roomId
      FROM exodus_conversations AS c
      LEFT JOIN exodus_bots AS b ON b.bot_id = c.bot_id
      WHERE c.conversation_id = ${targetConversationId} AND b.deletion_barrier_at IS NULL
    `;
  if (conversation === undefined) return { kind: "missing_conversation" } as const;
  if (conversation.kind === "main" && conversation.botId !== null) {
    return {
      kind: "resolved",
      audience: { kind: "main", conversationId: targetConversationId, botId: conversation.botId },
    } as const;
  }
  if (conversation.kind === "room" && conversation.roomId !== null) {
    const [room] = yield* sql<{ readonly projectId: ProjectId | null }>`
        SELECT project_id AS projectId FROM exodus_rooms WHERE room_id = ${conversation.roomId} LIMIT 1
      `;
    if (room === undefined)
      return { kind: "invalid_target", reason: "Target Room no longer exists" } as const;
    const members = yield* sql<{ readonly botId: BotId }>`
        SELECT member.bot_id AS botId FROM exodus_room_members member
        INNER JOIN exodus_bots bot ON bot.bot_id = member.bot_id
        WHERE member.room_id = ${conversation.roomId} AND member.status = 'active'
          AND bot.lifecycle = 'active' AND bot.deletion_barrier_at IS NULL
        ORDER BY member.bot_id
      `;
    return {
      kind: "resolved",
      audience: {
        kind: "room",
        conversationId: targetConversationId,
        roomId: conversation.roomId,
        roomProjectId: room.projectId,
        liveMemberBotIds: members.map((member) => member.botId),
      },
    } as const;
  }
  return {
    kind: "invalid_target",
    reason: "Target conversation is not eligible for automation report delivery",
  } as const;
});

export const evaluateReportWithheldReasonInTx = Effect.fn(
  "AutomationReportDelivery.evaluateWithheldReason",
)(function* (input: {
  readonly targetResult: Exclude<
    Effect.Success<ReturnType<typeof resolveTargetAudienceInTx>>,
    { readonly kind: "missing_conversation" }
  >;
  readonly rule: ObservationRule;
  readonly deliveryId: ObservationDeliveryId;
  readonly targetConversationId: ConversationId;
  readonly sourcesToVerify: ReadonlyArray<SourceRevisionRef>;
  readonly explicitDisclosures: ReadonlyArray<ExecutionDisclosureRef>;
  readonly executionSnapshotId: string | null | undefined;
  readonly workItemId: WorkItemId | null;
  readonly now: string;
}) {
  if (input.targetResult.kind === "invalid_target") return input.targetResult.reason;
  const grantReason = yield* verifyRuleGrantForReportInTx(input.rule, input.targetConversationId);
  if (grantReason !== null) return grantReason;
  const delivery = yield* readObservationDeliveryInTx(input.deliveryId);
  if (delivery === undefined) return "Observation delivery record is unavailable";
  const subscription = yield* readSubscriptionInTx(delivery.subscriptionId);
  if (
    subscription === undefined ||
    subscription.status === "deleted" ||
    subscription.status === "revoked"
  ) {
    return "Observation subscription is unavailable or revoked";
  }
  const snapshot =
    input.executionSnapshotId != null
      ? yield* readExecutionSnapshot({ snapshotId: input.executionSnapshotId as never }).pipe(
          Effect.catchTags({ SchemaError: () => Effect.undefined }),
        )
      : undefined;
  const pinnedDisclosures: ReadonlyArray<PinnedDisclosure> = [
    ...(delivery.sealedAction?.disclosures ?? []),
    ...(snapshot?.disclosures ?? []),
    ...input.explicitDisclosures,
  ];
  const baseReason = yield* verifyTargetLivenessAndSubscriptionInTx({
    target: input.targetResult.audience,
    rule: input.rule,
    subscription,
    deliverySourceRefs: delivery.sourceRefs,
    pinnedDisclosures,
    now: input.now,
  });
  if (baseReason !== null) return baseReason;
  const allRefs = dedupeSourceRevisionRefs([
    ...delivery.sourceRefs,
    ...(snapshot?.sourceDependencies ?? snapshot?.explicitSources ?? []),
    ...input.sourcesToVerify,
  ]);
  for (const ref of allRefs) {
    const source = yield* lookupFormalSource(ref.sourceId).pipe(
      Effect.catchTags({ SchemaError: () => Effect.undefined }),
    );
    if (source === undefined) return "Referenced evidence source is unavailable or superseded";
    const reason = yield* verifySingleEvidenceSourceInTx({
      target: input.targetResult.audience,
      source,
      expectedRevision: ref.revision,
      ruleId: input.rule.ruleId,
      pinnedDisclosures,
      currentWorkItemId: input.workItemId,
      now: input.now,
    });
    if (reason !== null) return reason;
  }
  return null;
});
