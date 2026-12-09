import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import {
  defineCommandDescriptor,
  makeCommandEnvelopeSchema,
  strictCommandStruct,
} from "../../protocol/command/primitives.ts";
import { Bot } from "../../protocol/identity/domain.ts";
import {
  BotId,
  DeliveryId,
  EntityVersion,
  ObservationRuleId,
  ObservationSubscriptionId,
  RoomId,
  WorkItemId,
} from "../../protocol/identity/ids.ts";

export const BotArchiveCommand = "bot.archive";
export const BotRestoreCommand = "bot.restore";
export const BotPermanentDeleteCommand = "bot.permanentDelete";
export const BotResumeDeletionCleanupCommand = "bot.resumeDeletionCleanup";

export const LifecycleUserCommands = [
  BotArchiveCommand,
  BotRestoreCommand,
  BotPermanentDeleteCommand,
  BotResumeDeletionCleanupCommand,
] as const;

export const BotDeletionJobId = TrimmedNonEmptyString.pipe(Schema.brand("ExodusBotDeletionJobId"));
export type BotDeletionJobId = typeof BotDeletionJobId.Type;

export const BotArchiveBlocker = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("main_bot_successor_required"),
    candidateBotIds: Schema.Array(BotId),
  }),
  Schema.Struct({
    kind: Schema.Literal("room_coordinator_assigned"),
    roomId: RoomId,
  }),
  Schema.Struct({
    kind: Schema.Literal("active_work_item"),
    workItemId: WorkItemId,
  }),
  Schema.Struct({
    kind: Schema.Literal("pending_room_delivery"),
    deliveryId: DeliveryId,
    roomId: RoomId,
  }),
]);
export type BotArchiveBlocker = typeof BotArchiveBlocker.Type;

export const BotArchiveImpact = Schema.Struct({
  botId: BotId,
  isMain: Schema.Boolean,
  isSoleActiveBot: Schema.Boolean,
  returnsToOnboarding: Schema.Boolean,
  blockers: Schema.Array(BotArchiveBlocker),
  activeObservationRuleIds: Schema.Array(ObservationRuleId),
  exclusiveSubscriptionIds: Schema.Array(ObservationSubscriptionId),
  canArchive: Schema.Boolean,
});
export type BotArchiveImpact = typeof BotArchiveImpact.Type;

export const BotArchivePayload = strictCommandStruct({
  botId: BotId,
  successorMainBotId: Schema.optionalKey(Schema.NullOr(BotId)),
  expectedVersion: Schema.optionalKey(Schema.NullOr(EntityVersion)),
});
export type BotArchivePayload = typeof BotArchivePayload.Type;

export const BotArchiveResult = Schema.Struct({
  bot: Bot,
  promotedMainBotId: Schema.NullOr(BotId),
  returnedToOnboarding: Schema.Boolean,
  pausedRuleIds: Schema.Array(ObservationRuleId),
  pausedExclusiveSubscriptionIds: Schema.Array(ObservationSubscriptionId),
});
export type BotArchiveResult = typeof BotArchiveResult.Type;

export const BotRestorePayload = strictCommandStruct({
  botId: BotId,
  expectedVersion: Schema.optionalKey(Schema.NullOr(EntityVersion)),
});
export type BotRestorePayload = typeof BotRestorePayload.Type;

export const BotRestoreResult = Schema.Struct({
  bot: Bot,
  reclaimedMain: Schema.Literal(false),
  reclaimedCoordinatorRooms: Schema.Tuple([]),
  reopenedRuleIds: Schema.Tuple([]),
});
export type BotRestoreResult = typeof BotRestoreResult.Type;

export const BotPermanentDeletePayload = strictCommandStruct({
  botId: BotId,
  expectedVersion: Schema.optionalKey(Schema.NullOr(EntityVersion)),
  successorMainBotId: BotArchivePayload.fields.successorMainBotId,
});
export type BotPermanentDeletePayload = typeof BotPermanentDeletePayload.Type;

export const BotResumeDeletionCleanupPayload = strictCommandStruct({
  botId: BotId,
  jobId: Schema.optionalKey(Schema.NullOr(BotDeletionJobId)),
});
export type BotResumeDeletionCleanupPayload = typeof BotResumeDeletionCleanupPayload.Type;

export const BotDeletionStepKinds = [
  "stop_active_runs",
  "cleanup_observation_rules",
  "cleanup_rich_content",
  "cleanup_persona",
  "cleanup_private_sessions",
  "cleanup_attachments_and_avatar",
  "cleanup_execution_snapshots",
  "finalize_tombstone",
] as const;

export const BotDeletionStepKind = Schema.Literals(BotDeletionStepKinds);
export type BotDeletionStepKind = typeof BotDeletionStepKind.Type;

export const BotDeletionJobStatus = Schema.Literals([
  "barrier_active",
  "cleaning",
  "completed",
  "failed_retryable",
]);
export type BotDeletionJobStatus = typeof BotDeletionJobStatus.Type;

export const BotDeletionStepStatus = Schema.Literals(["pending", "completed", "failed"]);
export type BotDeletionStepStatus = typeof BotDeletionStepStatus.Type;

export const BotDeletionJob = Schema.Struct({
  jobId: BotDeletionJobId,
  botId: BotId,
  barrierAt: IsoDateTime,
  status: BotDeletionJobStatus,
  lastError: Schema.NullOr(Schema.String),
  startedAt: IsoDateTime,
  updatedAt: IsoDateTime,
  completedAt: Schema.NullOr(IsoDateTime),
  version: EntityVersion,
}).check(
  Schema.makeFilter(
    ({ status, completedAt }) => (status === "completed") === (completedAt !== null),
    { expected: "completedAt present iff deletion job is completed" },
  ),
);
export type BotDeletionJob = typeof BotDeletionJob.Type;

export const BotDeletionStep = Schema.Struct({
  jobId: BotDeletionJobId,
  stepKind: BotDeletionStepKind,
  status: BotDeletionStepStatus,
  attempts: NonNegativeInt,
  detail: Schema.NullOr(Schema.Json),
  lastError: Schema.NullOr(Schema.String),
  updatedAt: IsoDateTime,
  completedAt: Schema.NullOr(IsoDateTime),
}).check(
  Schema.makeFilter(
    ({ status, completedAt }) => (status === "completed") === (completedAt !== null),
    { expected: "completedAt present iff deletion step is completed" },
  ),
);
export type BotDeletionStep = typeof BotDeletionStep.Type;

export const BotDeletionJobProgress = Schema.Struct({
  job: BotDeletionJob,
  steps: Schema.Array(BotDeletionStep),
});
export type BotDeletionJobProgress = typeof BotDeletionJobProgress.Type;

export const LifecycleCommandDescriptors = {
  [BotArchiveCommand]: defineCommandDescriptor({
    command: BotArchiveCommand,
    precondition: {},
    payload: BotArchivePayload,
    result: BotArchiveResult,
  }),
  [BotRestoreCommand]: defineCommandDescriptor({
    command: BotRestoreCommand,
    precondition: {},
    payload: BotRestorePayload,
    result: BotRestoreResult,
  }),
  [BotPermanentDeleteCommand]: defineCommandDescriptor({
    command: BotPermanentDeleteCommand,
    precondition: {},
    payload: BotPermanentDeletePayload,
    result: BotDeletionJobProgress,
  }),
  [BotResumeDeletionCleanupCommand]: defineCommandDescriptor({
    command: BotResumeDeletionCleanupCommand,
    precondition: {},
    payload: BotResumeDeletionCleanupPayload,
    result: BotDeletionJobProgress,
  }),
} as const;

export const LifecycleCommand = Schema.Union([
  makeCommandEnvelopeSchema(LifecycleCommandDescriptors[BotArchiveCommand]),
  makeCommandEnvelopeSchema(LifecycleCommandDescriptors[BotRestoreCommand]),
  makeCommandEnvelopeSchema(LifecycleCommandDescriptors[BotPermanentDeleteCommand]),
  makeCommandEnvelopeSchema(LifecycleCommandDescriptors[BotResumeDeletionCleanupCommand]),
]);
export type LifecycleCommand = typeof LifecycleCommand.Type;

export const BotArchiveImpactRequest = Schema.Struct({
  botId: BotId,
});
export type BotArchiveImpactRequest = typeof BotArchiveImpactRequest.Type;

export const BotDeletionJobQueryRequest = Schema.Union([
  Schema.Struct({ botId: BotId }),
  Schema.Struct({ jobId: BotDeletionJobId }),
]);
export type BotDeletionJobQueryRequest = typeof BotDeletionJobQueryRequest.Type;

export const BotDeletionJobQueryResponse = Schema.Struct({
  progress: Schema.NullOr(BotDeletionJobProgress),
});
export type BotDeletionJobQueryResponse = typeof BotDeletionJobQueryResponse.Type;

export const LifecycleArchiveImpactError = Schema.Union([
  Schema.TaggedStruct("target_invalidated", {
    botId: BotId,
    reason: Schema.Literals([
      "bot_not_found",
      "bot_not_active",
      "bot_not_archived",
      "deletion_barrier_active",
      "invalid_main_successor",
      "deletion_job_not_found",
    ]),
  }),
  Schema.TaggedStruct("internal_fault", {}),
]);
export type LifecycleArchiveImpactError = typeof LifecycleArchiveImpactError.Type;
