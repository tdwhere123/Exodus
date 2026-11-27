import {
  AutomationGrantCeiling,
  AutomationReportCardL1,
  type AutomationReportProjection,
} from "@exodus/contracts/automation";
import type { ExecutionDisclosureRef } from "@exodus/contracts/execution";
import type {
  ObservationRule,
  ObservationSubscription,
  SealedObservationDisclosure,
} from "@exodus/contracts/observation";
import {
  AutomationReportId,
  EntityVersion,
  NonNegativeInt,
  ProjectId,
  Revision,
  RoomId,
  SourceId,
  WorkItemId,
  type BotId,
  type ConversationId,
  type ObservationDeliveryId,
  type ObservationRuleId,
} from "@exodus/contracts/protocol/identity";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import { SourceResourceMetadata, type SourceRef, SourceRevisionRef } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";

import { verifyLiveSourceDisclosureInTx } from "../../access/disclosure/sourceDisclosureStore.ts";
import { readExecutionSnapshot } from "../../execution/binding/executionSnapshots.ts";
import {
  readObservationDeliveryInTx,
  readObservationRuleInTx,
  readSubscriptionInTx,
} from "../../observation/truth/observationStore.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import { mainMessageDigest } from "../../source/reader/mainMessageSources.ts";
import { createFormalSource } from "../../source/reader/sourceStore.ts";
import { readWorkItemInTx } from "../../work/item/workStore.ts";
import {
  hasActiveProjectGrant,
  hasActiveRoomMembership,
  verifyPinnedDisclosureInTx,
  verifyWorkDependencyDisclosuresLive,
  type WorkResultAutomationReportInput,
} from "../../work/result/workResultPublication.ts";

const decodeCeilingOption = Schema.decodeUnknownOption(Schema.fromJsonString(AutomationGrantCeiling));
const encodeEvidenceRefsJson = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Array(SourceRevisionRef)),
);
const decodeReport = Schema.decodeUnknownEffect(AutomationReportCardL1);
const UnknownJson = Schema.fromJsonString(Schema.Unknown);
const decodeUnknownJsonOption = Schema.decodeUnknownOption(UnknownJson);
const encodeUnknownJsonOption = Schema.encodeUnknownOption(UnknownJson);
const decodeStructuredWorkflowOutput = Schema.decodeUnknownOption(
  Schema.Struct({
    title: Schema.optionalKey(Schema.String),
    summary: Schema.optionalKey(Schema.String),
    bodyMarkdown: Schema.optionalKey(Schema.String),
    body: Schema.optionalKey(Schema.String),
    evidenceRefs: Schema.optionalKey(Schema.Array(SourceRevisionRef)),
  }),
);

export interface DeliverAutomationReportInput {
  readonly deliveryId: ObservationDeliveryId;
  readonly ruleId: ObservationRuleId;
  readonly workItemId: WorkItemId | null;
  readonly responsibleBotId: BotId | null;
  readonly title: string;
  readonly summary: string;
  readonly bodyMarkdown: string;
  readonly evidenceRefs: ReadonlyArray<SourceRevisionRef>;
  readonly executionSnapshotId?: string | null;
  readonly sourceDependencies?: ReadonlyArray<SourceRevisionRef>;
  readonly disclosures?: ReadonlyArray<ExecutionDisclosureRef>;
  readonly now: string;
}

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

export function automationReportProjectionChange(
  report: AutomationReportProjection,
): DomainProjectionChange {
  return { kind: "upsert", entity: { entity: "automation_report", value: report } };
}

function normalizeRequiredText(primary: string, fallback: string): string {
  const trimmed = primary.trim();
  if (trimmed.length > 0) return trimmed;
  const alt = fallback.trim();
  return alt.length > 0 ? alt : "Automation report";
}

function summarizeBodyText(bodyText: string, fallback: string): string {
  const collapsed = bodyText
    .split(/\r?\n/)
    .map((line) => line.replace(/^#{1,6}\s+/, "").trim())
    .filter((line) => line.length > 0)
    .join(" ");
  if (collapsed.length === 0) return normalizeRequiredText(fallback, "Automation report");
  return collapsed.length <= 240 ? collapsed : `${collapsed.slice(0, 237).trimEnd()}...`;
}

function dedupeSourceRevisionRefs(refs: ReadonlyArray<SourceRevisionRef>): ReadonlyArray<SourceRevisionRef> {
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
    const [grantRow] = yield* sql<{ readonly ceilingJson: string; readonly revokedAt: string | null }>`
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
    if (target.kind === "main") return yield* hasActiveProjectGrant(target.botId, projectId);
    if (target.roomProjectId !== null && target.roomProjectId !== projectId) return false;
    for (const memberBotId of target.liveMemberBotIds) {
      if (!(yield* hasActiveProjectGrant(memberBotId, projectId))) return false;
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
    const { target, source, expectedRevision, ruleId, pinnedDisclosures, currentWorkItemId, now } = input;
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
        if (target.kind === "room") return "Private user evidence cannot be disclosed to a Room conversation";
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
        return verified.decision === "allow" ? null : "Target Bot lacks live disclosure for user-private evidence";
      }
      case "bot_private":
        if (target.kind === "room") return "Bot-private evidence cannot be disclosed to a Room conversation";
        return source.owner.botId === target.botId ? null : "Evidence belongs to a different Bot";
      case "room":
        if (target.kind === "room") {
          return source.owner.roomId === target.roomId ? null : "Evidence belongs to a different Room";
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
          return (yield* verifyWorkDependencyDisclosuresLive(source.owner.workItemId, target.botId, now))
            ? null
            : "Target Bot lacks disclosure for dependency work output";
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
  if (work == null || work.origin.audience.kind !== "room" || work.origin.audience.roomId !== target.roomId) {
    return denied;
  }
  if (work.projectId !== null && !(yield* verifyProjectGrantedForTargetInTx(target, work.projectId))) {
    return denied;
  }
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
  if (snapshot === undefined || (snapshot.disclosures?.length ?? 0) > 0) return denied;
  for (const dep of snapshot.sourceDependencies ?? snapshot.explicitSources ?? []) {
    const source = yield* lookupFormalSource(dep.sourceId).pipe(
      Effect.catchTags({ SchemaError: () => Effect.undefined }),
    );
    if (source === undefined) return denied;
    const reason = yield* verifySingleEvidenceSourceInTx({
      target,
      source,
      expectedRevision: dep.revision,
      ruleId,
      pinnedDisclosures: [],
      currentWorkItemId: null,
      now,
      visitedWork: visited,
    });
    if (reason !== null) return reason;
  }
  return null;
});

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
    if (pinnedDisclosures.length > 0) return "Private disclosures cannot be delivered to a Room conversation";
    if (rule.action.audience.kind === "user_private" || rule.action.audience.kind === "restricted_work") {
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

  switch (subscription.ownerKind) {
    case "bot_private":
      if (target.kind === "room") return "Bot-private observation source cannot be disclosed to a Room conversation";
      if (subscription.ownerId !== target.botId) return "Observation source belongs to a different Bot";
      break;
    case "project":
      if (!(yield* verifyProjectGrantedForTargetInTx(target, ProjectId.make(subscription.ownerId)))) {
        return target.kind === "room"
          ? "Room member lacks project grant for observation source"
          : "Target Bot lacks project grant for observation source";
      }
      break;
    case "room":
      if (target.kind === "room" && subscription.ownerId !== target.roomId) {
        return "Observation source belongs to a different Room";
      }
      if (target.kind === "main" && !(yield* hasActiveRoomMembership(subscription.ownerId, target.botId))) {
        return "Target Bot is not an active member of source Room";
      }
      break;
    case "user_private": {
      if (target.kind === "room") return "Private user observation source cannot be disclosed to a Room conversation";
      const [subDisclosure] = yield* sql`
        SELECT 1 FROM exodus_source_disclosure_grants
        WHERE target_bot_id = ${target.botId} AND subscription_id = ${subscription.subscriptionId}
          AND (rule_id IS NULL OR rule_id = ${rule.ruleId}) AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > ${now})
        LIMIT 1
      `;
      if (subDisclosure === undefined && deliverySourceRefs.length === 0) {
        return "Live user disclosure for observation source is missing or revoked";
      }
      break;
    }
  }

  if (target.kind === "main") {
    for (const pinned of pinnedDisclosures) {
      if (!(yield* verifyDeliveryDisclosureInTx(pinned, target.botId, rule.ruleId, now))) {
        return "Pinned source disclosure is revoked, expired, or not granted to target Bot";
      }
    }
  }
  return null;
});

const resolveTargetAudienceInTx = Effect.fn("AutomationReportDelivery.resolveTargetAudience")(
  function* (targetConversationId: ConversationId) {
    const sql = yield* SqlClient.SqlClient;
    const [conversation] = yield* sql<{ readonly kind: string; readonly botId: BotId | null; readonly roomId: RoomId | null }>`
      SELECT kind, bot_id AS botId, room_id AS roomId
      FROM exodus_conversations WHERE conversation_id = ${targetConversationId} LIMIT 1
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
      if (room === undefined) return { kind: "invalid_target", reason: "Target Room no longer exists" } as const;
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
  },
);

const evaluateReportWithheldReasonInTx = Effect.fn(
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
  if (subscription === undefined || subscription.status === "deleted" || subscription.status === "revoked") {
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

const persistAutomationReportInTx = Effect.fn("AutomationReportDelivery.persistReport")(function* (input: {
  readonly deliveryId: ObservationDeliveryId;
  readonly rule: ObservationRule;
  readonly workItemId: WorkItemId | null;
  readonly responsibleBotId: BotId | null;
  readonly targetConversationId: ConversationId;
  readonly targetResult: Extract<Effect.Success<ReturnType<typeof resolveTargetAudienceInTx>>, { readonly kind: "resolved" | "invalid_target" }>;
  readonly withheldReason: string | null;
  readonly title: string;
  readonly summary: string;
  readonly bodyMarkdown: string;
  readonly evidenceRefs: ReadonlyArray<SourceRevisionRef>;
  readonly now: string;
}) {
  const { rule, targetResult, withheldReason } = input;
  const reportId = AutomationReportId.make(uuidV4Unsafe());
  const sourceId = SourceId.make(`automation-report:${reportId}`);
  const sourceRevision = Revision.make(1);
  const title = normalizeRequiredText(input.title, rule.action.subject);
  const summary = normalizeRequiredText(input.summary, title);
  const bodyMarkdown = normalizeRequiredText(input.bodyMarkdown, summary);
  const delivered = withheldReason === null && targetResult.kind === "resolved";
  const owner = delivered
    ? targetResult.audience.kind === "room"
      ? ({ kind: "room", roomId: targetResult.audience.roomId } as const)
      : ({ kind: "bot_private", botId: targetResult.audience.botId } as const)
    : ({ kind: "restricted_work", workItemId: WorkItemId.make(input.deliveryId) } as const);
  const metadata: SourceResourceMetadata = {
    resourceKind: "document",
    mimeType: "text/markdown",
    byteSize: NonNegativeInt.make(Buffer.byteLength(bodyMarkdown, "utf8")),
    location: { kind: "inline_data" },
  };
  yield* createFormalSource({
    sourceId,
    revision: sourceRevision,
    digest: mainMessageDigest(bodyMarkdown),
    owner,
    locator: { kind: "automation_report", ruleId: rule.ruleId, reportId },
    author: { kind: "system" },
    publicationStatus: "committed",
    createdAt: input.now,
    metadata,
  });

  const evidenceRefsJson = yield* encodeEvidenceRefsJson(input.evidenceRefs);
  const report = yield* decodeReport({
    kind: "automation_report",
    reportId,
    ruleId: rule.ruleId,
    deliveryId: input.deliveryId,
    workItemId: input.workItemId,
    targetConversationId: input.targetConversationId,
    responsibleBotId: input.responsibleBotId ?? rule.responsibleBotId,
    author: { kind: "automation", ruleId: rule.ruleId, label: normalizeRequiredText(rule.action.subject, "Automation") },
    source: { sourceId, revision: sourceRevision },
    deliveryStatus: delivered ? "delivered" : "withheld_disclosure",
    title,
    summary,
    evidenceRefs: input.evidenceRefs,
    withheldReason: delivered ? null : normalizeRequiredText(withheldReason ?? "", "Disclosure requirements are not met"),
    version: EntityVersion.make(1),
    createdAt: input.now,
    updatedAt: input.now,
  });

  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_automation_reports (
      report_id, rule_id, delivery_id, work_item_id, target_conversation_id,
      responsible_bot_id, author_label, source_id, source_revision, delivery_status,
      title, summary, body_markdown, evidence_refs_json, withheld_reason,
      version, created_at, updated_at
    ) VALUES (
      ${report.reportId}, ${report.ruleId}, ${report.deliveryId}, ${report.workItemId},
      ${report.targetConversationId}, ${report.responsibleBotId}, ${report.author.label},
      ${report.source.sourceId}, ${report.source.revision}, ${report.deliveryStatus},
      ${report.title}, ${report.summary}, ${bodyMarkdown}, ${evidenceRefsJson},
      ${report.withheldReason}, ${report.version}, ${report.createdAt}, ${report.updatedAt}
    )
  `;
  return report;
});

export const deliverAutomationReportInTx = Effect.fn("AutomationReportDelivery.deliverInTx")(
  function* (input: DeliverAutomationReportInput) {
    const rule = yield* readObservationRuleInTx(input.ruleId);
    if (rule === undefined) return [];
    const targetConversationId = rule.reportTargetConversationId ?? rule.action.reportTargetConversationId ?? null;
    if (targetConversationId === null) return [];

    const sql = yield* SqlClient.SqlClient;
    const [existing] = yield* sql`
      SELECT 1 FROM exodus_automation_reports
      WHERE delivery_id = ${input.deliveryId} AND target_conversation_id = ${targetConversationId}
      LIMIT 1
    `;
    if (existing !== undefined) return [];

    const targetResult = yield* resolveTargetAudienceInTx(targetConversationId);
    if (targetResult.kind === "missing_conversation") return [];

    const evidenceRefs = dedupeSourceRevisionRefs(input.evidenceRefs);
    const withheldReason = yield* evaluateReportWithheldReasonInTx({
      targetResult,
      rule,
      deliveryId: input.deliveryId,
      targetConversationId,
      sourcesToVerify: [...(input.sourceDependencies ?? []), ...evidenceRefs],
      explicitDisclosures: input.disclosures ?? [],
      executionSnapshotId: input.executionSnapshotId,
      workItemId: input.workItemId,
      now: input.now,
    });
    const report = yield* persistAutomationReportInTx({
      deliveryId: input.deliveryId,
      rule,
      workItemId: input.workItemId,
      responsibleBotId: input.responsibleBotId,
      targetConversationId,
      targetResult,
      withheldReason,
      title: input.title,
      summary: input.summary,
      bodyMarkdown: input.bodyMarkdown,
      evidenceRefs,
      now: input.now,
    });
    return [automationReportProjectionChange(report)];
  },
);

export const deliverAutomationReportForCompletedWorkInTx = Effect.fn(
  "AutomationReportDelivery.deliverForCompletedWork",
)(function* (input: WorkResultAutomationReportInput) {
  const { workItem, attempt, result, bodyText, now } = input;
  if (workItem.origin.initiator.kind !== "automation") return [];
  const delivery = yield* readObservationDeliveryInTx(workItem.origin.initiator.deliveryId);
  if (delivery === undefined || delivery.ruleId === null) return [];
  const rule = yield* readObservationRuleInTx(delivery.ruleId);
  if (rule === undefined) return [];
  const title = normalizeRequiredText(rule.action.subject, workItem.goal);
  const summary = summarizeBodyText(bodyText, title);
  return yield* deliverAutomationReportInTx({
    deliveryId: delivery.deliveryId,
    ruleId: delivery.ruleId,
    workItemId: workItem.workItemId,
    responsibleBotId: workItem.responsibleBotId,
    title,
    summary,
    bodyMarkdown: normalizeRequiredText(bodyText, summary),
    evidenceRefs: dedupeSourceRevisionRefs([result, ...workItem.artifacts]),
    executionSnapshotId: attempt?.executionSnapshotId ?? null,
    now,
  });
});

function formatWorkflowOutputText(
  resultJson: string | null,
  runDetail: string | null,
  stepRows: ReadonlyArray<{ readonly said: string | null; readonly resultJson: string | null; readonly detail: string | null }>,
  fallbackTitle: string,
) {
  const stepText = stepRows
    .map((step) => step.said ?? step.resultJson ?? step.detail ?? "")
    .find((text) => text.trim().length > 0);
  const parsed = resultJson === null ? Option.none() : decodeUnknownJsonOption(resultJson);
  if (Option.isSome(parsed) && parsed.value !== null) {
    const structured = decodeStructuredWorkflowOutput(parsed.value);
    if (Option.isSome(structured)) {
      const value = structured.value;
      const bodyRaw = value.bodyMarkdown ?? value.body ?? value.summary ?? value.title;
      const serialized =
        bodyRaw !== undefined && bodyRaw.trim().length > 0
          ? bodyRaw
          : normalizeRequiredText(stepText ?? runDetail ?? "", fallbackTitle);
      return {
        title: normalizeRequiredText(value.title ?? "", fallbackTitle),
        summary: normalizeRequiredText(value.summary ?? "", summarizeBodyText(serialized, fallbackTitle)),
        bodyMarkdown: normalizeRequiredText(serialized, fallbackTitle),
        evidenceRefs: value.evidenceRefs ?? ([] as ReadonlyArray<SourceRevisionRef>),
      };
    }
    const text =
      typeof parsed.value === "string"
        ? normalizeRequiredText(parsed.value, stepText ?? runDetail ?? fallbackTitle)
        : Option.getOrElse(encodeUnknownJsonOption(parsed.value), () => fallbackTitle);
    return {
      title: fallbackTitle,
      summary: summarizeBodyText(text, fallbackTitle),
      bodyMarkdown: text,
      evidenceRefs: [] as ReadonlyArray<SourceRevisionRef>,
    };
  }
  const bodyMarkdown = normalizeRequiredText(stepText ?? runDetail ?? "", fallbackTitle);
  return {
    title: fallbackTitle,
    summary: summarizeBodyText(bodyMarkdown, fallbackTitle),
    bodyMarkdown,
    evidenceRefs: [] as ReadonlyArray<SourceRevisionRef>,
  };
}

export const reconcileDeterministicWorkflowReportsInTx = Effect.fn(
  "AutomationReportDelivery.reconcileWorkflowReports",
)(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly deliveryId: ObservationDeliveryId;
    readonly ruleId: ObservationRuleId;
    readonly runId: string;
    readonly runTitle: string;
    readonly resultJson: string | null;
    readonly runDetail: string | null;
    readonly endedAt: string;
    readonly responsibleBotId: BotId | null;
  }>`
    SELECT d.delivery_id AS deliveryId, d.rule_id AS ruleId, r.run_id AS runId,
           r.title AS runTitle, r.result_json AS resultJson, r.detail AS runDetail,
           r.ended_at AS endedAt, rule.responsible_bot_id AS responsibleBotId
    FROM exodus_observation_deliveries d
    INNER JOIN workflow_runs r ON r.run_id = d.execution_ref
    INNER JOIN exodus_observation_rules rule ON rule.rule_id = d.rule_id
    WHERE d.channel = 'deterministic_execution' AND d.status = 'admitted' AND d.rule_id IS NOT NULL
      AND r.status = 'completed' AND r.ended_at IS NOT NULL
      AND COALESCE(rule.report_target_conversation_id, json_extract(rule.action_json, '$.reportTargetConversationId')) IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM exodus_automation_reports ar
        WHERE ar.delivery_id = d.delivery_id
          AND ar.target_conversation_id = COALESCE(
            rule.report_target_conversation_id,
            json_extract(rule.action_json, '$.reportTargetConversationId')
          )
      )
    ORDER BY r.ended_at, d.delivery_id LIMIT 64
  `;
  if (rows.length === 0) return [];
  const emitted: Array<DomainProjectionChange> = [];
  for (const row of rows) {
    const stepRows = yield* sql<{ readonly said: string | null; readonly resultJson: string | null; readonly detail: string | null }>`
      SELECT said, result_json AS resultJson, detail
      FROM workflow_steps WHERE run_id = ${row.runId} ORDER BY started_at DESC
    `;
    const rule = yield* readObservationRuleInTx(row.ruleId);
    const fallbackTitle = normalizeRequiredText(rule?.action.subject ?? row.runTitle, row.runTitle);
    const formatted = formatWorkflowOutputText(row.resultJson, row.runDetail, stepRows, fallbackTitle);
    const changes = yield* deliverAutomationReportInTx({
      deliveryId: row.deliveryId,
      ruleId: row.ruleId,
      workItemId: null,
      responsibleBotId: row.responsibleBotId,
      title: formatted.title,
      summary: formatted.summary,
      bodyMarkdown: formatted.bodyMarkdown,
      evidenceRefs: formatted.evidenceRefs,
      now: row.endedAt,
    });
    emitted.push(...changes);
  }
  return emitted;
});
