import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import {
  HostResourcesSnapshot,
  PhysicalResourceOperationProjection,
  PhysicalResourceOperationalNotice,
} from "../environment/resourceTelemetry.ts";
import { EnvironmentAuthorizationError } from "../identity/auth.ts";
import {
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "../identity/baseSchemas.ts";
import { CommandEnvelope, CommandError, CommandReceipt, InternalFault } from "./command.ts";
import { EvidenceQueryRequest, EvidenceQueryResponse } from "./evidence.ts";
import {
  AutomationGrantId,
  BotId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  SourceDisclosureId,
  SourceId,
} from "./ids.ts";
import {
  BotArchiveImpact,
  BotArchiveImpactRequest,
  BotDeletionJobQueryRequest,
  BotDeletionJobQueryResponse,
  LifecycleArchiveImpactError,
} from "./lifecycle/lifecycle.ts";
import { DeepLinkResolution, MilestoneDeepLinkOpenRequest } from "./notifications.ts";
import {
  AutomationGrantCeiling,
  ObservationInstant,
} from "./observation/grants.ts";
import {
  ObservationDelivery,
  ObservationEvent,
  ObservationProjectionSnapshot,
  ObservationProjectionStreamItem,
  ObservationSnapshotRequest,
  ObservationSubscribeRequest,
} from "./observation/observation.ts";
import {
  PersonaCurrentQueryRequest,
  PersonaCurrentQueryResponse,
  PersonaHistoryQueryRequest,
  PersonaHistoryQueryResponse,
  PersonaIntegrityError,
} from "./persona.ts";
import { DomainProjectionStreamItem, DomainProjectionSubscribeRequest } from "./projection.ts";
import {
  RichContentListRequest,
  RichContentListResponse,
  RichContentReplayRequest,
  RichContentReplayResponse,
} from "./rich-content/actions.ts";
import {
  TimelineQueryError,
  TimelineRulerRequest,
  TimelineRulerResponse,
  TimelineSearchRequest,
  TimelineSearchResponse,
  TimelineWindowAroundRequest,
  TimelineWindowAroundResponse,
} from "./timeline/timeline.ts";
import { AttributedUsageQueryRequest, AttributedUsageQueryResponse } from "./usage.ts";

export const EXODUS_WS_METHODS = {
  dispatchCommand: "exodus.command.dispatch",
  subscribeProjection: "exodus.projection.subscribe",
  queryEvidence: "exodus.evidence.query",
} as const;

export const EXODUS_PERSONA_QUERY_METHODS = {
  current: "exodus.persona.current",
  history: "exodus.persona.history",
} as const;

export const EXODUS_TIMELINE_QUERY_METHODS = {
  ruler: "exodus.timeline.ruler",
  windowAround: "exodus.timeline.windowAround",
  search: "exodus.timeline.search",
} as const;

export const EXODUS_RICH_CONTENT_QUERY_METHODS = {
  list: "exodus.richContent.list",
  replay: "exodus.richContent.replay",
} as const;

export const EXODUS_OBSERVATION_QUERY_METHODS = {
  snapshot: "exodus.observation.snapshot",
  subscribe: "exodus.observation.subscribe",
  summary: "exodus.observation.summary",
  history: "exodus.observation.history",
} as const;

export const EXODUS_USAGE_QUERY_METHODS = {
  query: "exodus.usage.query",
} as const;

export const EXODUS_LIFECYCLE_QUERY_METHODS = {
  archiveImpact: "exodus.lifecycle.archiveImpact",
  deletionJob: "exodus.lifecycle.deletionJob",
} as const;

export const EXODUS_MILESTONE_DEEP_LINK_METHODS = {
  open: "exodus.milestoneDeepLink.open",
} as const;

export const EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS = {
  snapshot: "exodus.physicalResource.snapshot",
  subscribe: "exodus.physicalResource.subscribe",
} as const;

export const EXODUS_AUTOMATION_COMMAND_METHODS = {
  putGrant: "exodus.automation.putGrant",
  revokeGrant: "exodus.automation.revokeGrant",
  confirmProposal: "exodus.automation.confirmProposal",
  rejectProposal: "exodus.automation.rejectProposal",
} as const;

export const EXODUS_SOURCE_DISCLOSURE_COMMAND_METHODS = {
  grant: "exodus.disclosure.grant",
  revoke: "exodus.disclosure.revoke",
} as const;

export const ObservationSnapshotPaginatedRequest = Schema.Struct({
  ...ObservationSnapshotRequest.fields,
  cursor: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  limit: Schema.optionalKey(PositiveInt),
});
export type ObservationSnapshotPaginatedRequest = typeof ObservationSnapshotPaginatedRequest.Type;

export const ObservationSummaryResponse = Schema.Struct({
  subscriptionsActive: NonNegativeInt,
  subscriptionsPaused: NonNegativeInt,
  rulesActive: NonNegativeInt,
  rulesPaused: NonNegativeInt,
  rulesAwaitingApproval: NonNegativeInt,
  deliveriesPending: NonNegativeInt,
  deliveriesWithheldRulePaused: NonNegativeInt,
  deliveriesSuppressedQuota: NonNegativeInt,
  deliveriesSuppressedOffline: NonNegativeInt,
  deliveriesDeniedAuth: NonNegativeInt,
  automationGrantsActive: NonNegativeInt,
  disclosureGrantsActive: NonNegativeInt,
});
export type ObservationSummaryResponse = typeof ObservationSummaryResponse.Type;

export const ObservationHistoryRequest = Schema.Struct({
  kind: Schema.Literals(["events", "deliveries"]),
  subscriptionId: Schema.optionalKey(ObservationSubscriptionId),
  botId: Schema.optionalKey(BotId),
  after: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  limit: Schema.optionalKey(PositiveInt),
});
export type ObservationHistoryRequest = typeof ObservationHistoryRequest.Type;

export const ObservationHistoryResponse = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("events"),
    items: Schema.Array(ObservationEvent),
    nextCursor: Schema.NullOr(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("deliveries"),
    items: Schema.Array(ObservationDelivery),
    nextCursor: Schema.NullOr(TrimmedNonEmptyString),
  }),
]);
export type ObservationHistoryResponse = typeof ObservationHistoryResponse.Type;

export const PhysicalResourceAdmissionProjectionSnapshotSchema = Schema.Struct({
  hostResources: HostResourcesSnapshot,
  epoch: Schema.String,
  revision: NonNegativeInt,
  reservedBytes: NonNegativeInt,
  availableBytes: Schema.NullOr(NonNegativeInt),
  operations: Schema.Array(PhysicalResourceOperationProjection),
  notices: Schema.Array(PhysicalResourceOperationalNotice),
});
export type PhysicalResourceAdmissionProjectionSnapshotSchema =
  typeof PhysicalResourceAdmissionProjectionSnapshotSchema.Type;

export const HumanPutAutomationGrantRequest = Schema.Struct({
  requestId: RequestId,
  expectedVersion: Schema.NullOr(Revision),
  grantId: AutomationGrantId,
  botId: BotId,
  projectId: Schema.NullOr(ProjectId),
  ceiling: AutomationGrantCeiling,
});
export type HumanPutAutomationGrantRequest = typeof HumanPutAutomationGrantRequest.Type;

export const HumanRevokeAutomationGrantRequest = Schema.Struct({
  requestId: RequestId,
  expectedVersion: Revision,
  grantId: AutomationGrantId,
  botId: BotId,
  projectId: Schema.NullOr(ProjectId),
  ceiling: Schema.optionalKey(AutomationGrantCeiling),
});
export type HumanRevokeAutomationGrantRequest = typeof HumanRevokeAutomationGrantRequest.Type;

export const HumanConfirmAutomationProposalRequest = Schema.Struct({
  requestId: RequestId,
  expectedVersion: PositiveInt,
  subscriptionId: ObservationSubscriptionId,
  ruleId: ObservationRuleId,
  proposalDigest: TrimmedNonEmptyString,
  proposalRequestId: RequestId,
  grantId: AutomationGrantId,
  expectedGrantRevision: Revision,
});
export type HumanConfirmAutomationProposalRequest =
  typeof HumanConfirmAutomationProposalRequest.Type;

export const HumanRejectAutomationProposalRequest = Schema.Struct({
  requestId: RequestId,
  expectedVersion: PositiveInt,
  subscriptionId: ObservationSubscriptionId,
  ruleId: ObservationRuleId,
  proposalDigest: TrimmedNonEmptyString,
  proposalRequestId: RequestId,
});
export type HumanRejectAutomationProposalRequest = typeof HumanRejectAutomationProposalRequest.Type;

export const HumanGrantSourceDisclosureRequest = Schema.Struct({
  requestId: RequestId,
  disclosureId: Schema.optionalKey(SourceDisclosureId),
  targetBotId: BotId,
  ruleId: Schema.optionalKey(Schema.NullOr(ObservationRuleId)),
  sourceId: Schema.optionalKey(Schema.NullOr(SourceId)),
  sourceRevision: Schema.optionalKey(Schema.NullOr(Revision)),
  subscriptionId: Schema.optionalKey(Schema.NullOr(ObservationSubscriptionId)),
  expiresAt: Schema.optionalKey(Schema.NullOr(ObservationInstant)),
}).check(
  Schema.makeFilter(
    ({ sourceId, sourceRevision, subscriptionId }) =>
      sourceId !== undefined && sourceId !== null
        ? sourceRevision !== undefined &&
          sourceRevision !== null &&
          (subscriptionId === undefined || subscriptionId === null)
        : (sourceRevision === undefined || sourceRevision === null) &&
          subscriptionId !== undefined &&
          subscriptionId !== null,
    { expected: "exactly one source revision pair or subscription selector" },
  ),
);
export type HumanGrantSourceDisclosureRequest = typeof HumanGrantSourceDisclosureRequest.Type;

export const HumanRevokeSourceDisclosureRequest = Schema.Struct({
  requestId: RequestId,
  expectedRevision: Schema.optionalKey(Schema.NullOr(Revision)),
  disclosureId: SourceDisclosureId,
});
export type HumanRevokeSourceDisclosureRequest = typeof HumanRevokeSourceDisclosureRequest.Type;

const PersonaQueryError = Schema.Union([
  InternalFault,
  PersonaIntegrityError,
  EnvironmentAuthorizationError,
]);

const TimelineQueryRpcError = Schema.Union([
  InternalFault,
  TimelineQueryError,
  EnvironmentAuthorizationError,
]);

const ExodusReadFaultError = Schema.Union([InternalFault, EnvironmentAuthorizationError]);
const ExodusCommandFaultError = Schema.Union([CommandError, EnvironmentAuthorizationError]);

export const ExodusTimelineRpcGroup = RpcGroup.make(
  Rpc.make(EXODUS_TIMELINE_QUERY_METHODS.ruler, {
    payload: TimelineRulerRequest,
    success: TimelineRulerResponse,
    error: TimelineQueryRpcError,
  }),
  Rpc.make(EXODUS_TIMELINE_QUERY_METHODS.windowAround, {
    payload: TimelineWindowAroundRequest,
    success: TimelineWindowAroundResponse,
    error: TimelineQueryRpcError,
  }),
  Rpc.make(EXODUS_TIMELINE_QUERY_METHODS.search, {
    payload: TimelineSearchRequest,
    success: TimelineSearchResponse,
    error: TimelineQueryRpcError,
  }),
);

export const ExodusQueryRpcGroup = RpcGroup.make(
  Rpc.make(EXODUS_RICH_CONTENT_QUERY_METHODS.list, {
    payload: RichContentListRequest,
    success: RichContentListResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_RICH_CONTENT_QUERY_METHODS.replay, {
    payload: RichContentReplayRequest,
    success: RichContentReplayResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_OBSERVATION_QUERY_METHODS.snapshot, {
    payload: ObservationSnapshotPaginatedRequest,
    success: ObservationProjectionSnapshot,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_OBSERVATION_QUERY_METHODS.subscribe, {
    payload: ObservationSubscribeRequest,
    success: ObservationProjectionStreamItem,
    error: ExodusReadFaultError,
    stream: true,
  }),
  Rpc.make(EXODUS_OBSERVATION_QUERY_METHODS.summary, {
    payload: ObservationSnapshotRequest,
    success: ObservationSummaryResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_OBSERVATION_QUERY_METHODS.history, {
    payload: ObservationHistoryRequest,
    success: ObservationHistoryResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_USAGE_QUERY_METHODS.query, {
    payload: AttributedUsageQueryRequest,
    success: AttributedUsageQueryResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_LIFECYCLE_QUERY_METHODS.archiveImpact, {
    payload: BotArchiveImpactRequest,
    success: BotArchiveImpact,
    error: Schema.Union([LifecycleArchiveImpactError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(EXODUS_LIFECYCLE_QUERY_METHODS.deletionJob, {
    payload: BotDeletionJobQueryRequest,
    success: BotDeletionJobQueryResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_MILESTONE_DEEP_LINK_METHODS.open, {
    payload: MilestoneDeepLinkOpenRequest,
    success: DeepLinkResolution,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.snapshot, {
    payload: Schema.Struct({}),
    success: PhysicalResourceAdmissionProjectionSnapshotSchema,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.subscribe, {
    payload: Schema.Struct({}),
    success: PhysicalResourceAdmissionProjectionSnapshotSchema,
    error: ExodusReadFaultError,
    stream: true,
  }),
);

export const ExodusRpcGroup = RpcGroup.make(
  Rpc.make(EXODUS_WS_METHODS.dispatchCommand, {
    payload: CommandEnvelope,
    success: CommandReceipt,
    error: ExodusCommandFaultError,
  }),
  Rpc.make(EXODUS_WS_METHODS.subscribeProjection, {
    payload: DomainProjectionSubscribeRequest,
    success: DomainProjectionStreamItem,
    error: ExodusReadFaultError,
    stream: true,
  }),
  Rpc.make(EXODUS_WS_METHODS.queryEvidence, {
    payload: EvidenceQueryRequest,
    success: EvidenceQueryResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_PERSONA_QUERY_METHODS.current, {
    payload: PersonaCurrentQueryRequest,
    success: PersonaCurrentQueryResponse,
    error: PersonaQueryError,
  }),
  Rpc.make(EXODUS_PERSONA_QUERY_METHODS.history, {
    payload: PersonaHistoryQueryRequest,
    success: PersonaHistoryQueryResponse,
    error: PersonaQueryError,
  }),
  Rpc.make(EXODUS_AUTOMATION_COMMAND_METHODS.putGrant, {
    payload: HumanPutAutomationGrantRequest,
    success: CommandReceipt,
    error: ExodusCommandFaultError,
  }),
  Rpc.make(EXODUS_AUTOMATION_COMMAND_METHODS.revokeGrant, {
    payload: HumanRevokeAutomationGrantRequest,
    success: CommandReceipt,
    error: ExodusCommandFaultError,
  }),
  Rpc.make(EXODUS_AUTOMATION_COMMAND_METHODS.confirmProposal, {
    payload: HumanConfirmAutomationProposalRequest,
    success: CommandReceipt,
    error: ExodusCommandFaultError,
  }),
  Rpc.make(EXODUS_AUTOMATION_COMMAND_METHODS.rejectProposal, {
    payload: HumanRejectAutomationProposalRequest,
    success: CommandReceipt,
    error: ExodusCommandFaultError,
  }),
  Rpc.make(EXODUS_SOURCE_DISCLOSURE_COMMAND_METHODS.grant, {
    payload: HumanGrantSourceDisclosureRequest,
    success: CommandReceipt,
    error: ExodusCommandFaultError,
  }),
  Rpc.make(EXODUS_SOURCE_DISCLOSURE_COMMAND_METHODS.revoke, {
    payload: HumanRevokeSourceDisclosureRequest,
    success: CommandReceipt,
    error: ExodusCommandFaultError,
  }),
)
  .merge(ExodusTimelineRpcGroup)
  .merge(ExodusQueryRpcGroup);
