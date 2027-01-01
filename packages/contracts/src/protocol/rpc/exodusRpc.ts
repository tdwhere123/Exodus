import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import {
  HostResourcesSnapshot,
  PhysicalResourceOperationProjection,
  PhysicalResourceOperationalNotice,
} from "../../host/perception/resourceTelemetry.ts";
import {
  PersonalReadFolderManageRequest,
  PersonalReadFolderListRequest,
  PersonalReadFolderResponse,
} from "../../access/personalReadFolders.ts";
import { EnvironmentAuthorizationError } from "../../access/session/auth.ts";
import { NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "../identity/baseSchemas.ts";
import {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
  InternalFault,
} from "../command/command.ts";
import { EvidenceQueryRequest, EvidenceQueryResponse } from "../../source/reader/evidence.ts";
import { SourceReadResult } from "../../source/catalog/sources.ts";
import { ForkConclusionSourceReadRequest } from "../../conversation/fork/fork.ts";
import {
  EditorMaterialSummaryInput,
  EditorMaterialSummaryResponse,
} from "../../execution/records/editorMaterial.ts";
import { BotId, ObservationRuleId, ObservationSubscriptionId } from "../identity/ids.ts";
import {
  BotArchiveImpact,
  BotArchiveImpactRequest,
  BotDeletionJobQueryRequest,
  BotDeletionJobQueryResponse,
  LifecycleArchiveImpactError,
} from "../../bot/lifecycle/lifecycle.ts";
import {
  EXODUS_EXTERNAL_ACCOUNT_METHODS,
  EXODUS_EXTERNAL_MCP_METHODS,
  EXODUS_INBOX_NOTIFICATION_METHODS,
  EXODUS_PERSONAL_READ_FOLDER_METHODS,
  EXODUS_LIFECYCLE_QUERY_METHODS,
  EXODUS_MATTER_METHODS,
  EXODUS_MILESTONE_DEEP_LINK_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_OBSERVATION_SOURCE_QUERY_METHODS,
  EXODUS_PUBLIC_FEED_GRANT_METHOD,
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS,
  EXODUS_RICH_CONTENT_QUERY_METHODS,
  EXODUS_TIMELINE_QUERY_METHODS,
  EXODUS_USAGE_QUERY_METHODS,
  EXODUS_VOICE_METHODS,
  EXODUS_WS_METHODS,
} from "../command/rpcMethods.ts";
import { DeepLinkResolution, MilestoneDeepLinkOpenRequest } from "../resource-ref/notifications.ts";
import { WorkAttemptId } from "../identity/ids.ts";
import { WorkDetailRequest, WorkDetailResponse } from "../../work/item/work.ts";
import { WorkHistoryRequest, WorkHistoryResponse } from "../../work/item/workHistory.ts";
import { WorkBatchRequest, WorkBatchResponse } from "../../work/item/workBatch.ts";
import {
  WorkDeliveryHistoryRequest,
  WorkDeliveryHistoryResponse,
} from "../../work/item/workDeliveryHistory.ts";
import { ObservationSourceKind } from "../../observation/truth/sourceKind.ts";
import {
  DocumentExtensionRequest,
  DocumentExtensionResponse,
} from "../../observation/documentExtensions.ts";
import {
  CurrentFileRequest,
  CurrentFileResponse,
  WorkspaceFileWatchPreviewRequest,
  WorkspaceFileWatchPreviewResponse,
  WorkspaceFileWatchStatusRequest,
  WorkspaceFileWatchStatusResponse,
} from "../../observation/workspaceFileWatch.ts";
import {
  ObservationCursor,
  ObservationEvent,
  ObservationSnapshotRequest,
  ObservationSubscribeRequest,
  ObservationSubscription,
} from "../../observation/truth/observation.ts";
import { ObservationDelivery } from "../../automation/delivery/delivery.ts";
import {
  ObservationProjectionSnapshot,
  ObservationProjectionStreamItem,
} from "../../automation/delivery/projection.ts";
import { ObservationRule } from "../../automation/rule/rules.ts";
import {
  PersonaCurrentQueryRequest,
  PersonaCurrentQueryResponse,
  PersonaHistoryQueryRequest,
  PersonaHistoryQueryResponse,
  PersonaIntegrityError,
} from "../../bot/persona/persona.ts";
import {
  DomainProjectionStreamItem,
  DomainProjectionSubscribeRequest,
} from "../projection/projection.ts";
import {
  RichContentListRequest,
  RichContentListResponse,
  RichContentListSavedRequest,
  RichContentReplayRequest,
  RichContentReplayResponse,
  RichContentReuseRequest,
  RichContentSaveRequest,
  RichContentSaveResponse,
} from "../../content/rich/actions.ts";
import {
  TimelineQueryError,
  TimelineRoomHistoryRequest,
  TimelineRoomHistoryResponse,
  TimelineRulerRequest,
  TimelineRulerResponse,
  TimelineSearchRequest,
  TimelineSearchResponse,
  TimelineWindowAroundRequest,
  TimelineWindowAroundResponse,
} from "../../conversation/timeline/timeline.ts";
import {
  AttributedUsageQueryRequest,
  AttributedUsageQueryResponse,
} from "../../execution/usage/exodusUsage.ts";
import { UsageExportRequest, UsageExportResponse } from "../../execution/usage/usageBudget.ts";
import {
  TtsCancelRequest,
  TtsCancelResponse,
  TtsSynthesisRequest,
  TtsSynthesisResponse,
} from "../../host/connection/tts.ts";
import {
  ExternalAccountBeginAuthorizationRequest,
  ExternalAccountBeginAuthorizationResponse,
  ExternalAccountCompleteAuthorizationRequest,
  ExternalAccountCompleteAuthorizationResponse,
  ExternalAccountCreateRequest,
  ExternalAccountCreateResponse,
  ExternalAccountGetRequest,
  ExternalAccountGetResponse,
  ExternalAccountListRequest,
  ExternalAccountListGmailLabelsRequest,
  ExternalAccountListGmailLabelsResponse,
  ExternalAccountListResponse,
  ExternalAccountRejected,
  ExternalAccountRevokeRequest,
  ExternalAccountRevokeResponse,
  ExternalAccountTestConnectionRequest,
  ExternalAccountTestConnectionResponse,
} from "../../observation/externalAccount.ts";
import {
  ExternalMcpChange,
  ExternalMcpChanged,
  ExternalMcpListResponse,
  ExternalMcpRejected,
} from "../mcp/externalMcp.ts";
import { ExternalMcpOAuthRequest, ExternalMcpOAuthResponse } from "../mcp/oauth.ts";
import {
  NewsSourceRequest,
  PublicFeedGrantRequest,
  PublicFeedGrantResponse,
  NewsSourceResponse,
  ForgeSourceRequest,
  ForgeSourceResponse,
  ObservationSourceCatalogRequest,
  ObservationSourceCatalogResponse,
} from "../../observation/sourceCatalog.ts";
import {
  InboxNotificationArchiveListRequest,
  InboxNotificationArchiveListResponse,
  InboxNotificationSetArchivedRequest,
  InboxNotificationSetArchivedResponse,
} from "../../observation/inboxArchive.ts";
import {
  MatterChange,
  MatterChangeResult,
  MatterQuery,
  MatterQueryResult,
} from "../../work/matter/matters.ts";

export {
  EXODUS_EXTERNAL_ACCOUNT_METHODS,
  EXODUS_EXTERNAL_MCP_METHODS,
  EXODUS_INBOX_NOTIFICATION_METHODS,
  EXODUS_PERSONAL_READ_FOLDER_METHODS,
  EXODUS_LIFECYCLE_QUERY_METHODS,
  EXODUS_MATTER_METHODS,
  EXODUS_MILESTONE_DEEP_LINK_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_OBSERVATION_SOURCE_QUERY_METHODS,
  EXODUS_PUBLIC_FEED_GRANT_METHOD,
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS,
  EXODUS_RICH_CONTENT_QUERY_METHODS,
  EXODUS_TIMELINE_QUERY_METHODS,
  EXODUS_USAGE_QUERY_METHODS,
  EXODUS_VOICE_METHODS,
  EXODUS_WS_METHODS,
};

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

export const ObservationSubscriptionGetRequest = Schema.Struct({
  subscriptionId: ObservationSubscriptionId,
});
export const ObservationSubscriptionGetResponse = Schema.Struct({
  subscription: Schema.NullOr(ObservationSubscription),
  cursor: Schema.NullOr(ObservationCursor),
  supported: Schema.Boolean,
});
export const ObservationSubscriptionListRequest = Schema.Struct({
  botId: Schema.optionalKey(BotId),
  sourceKind: Schema.optionalKey(ObservationSourceKind),
  status: Schema.optionalKey(ObservationSubscription.fields.status),
  includeDeleted: Schema.optionalKey(Schema.Boolean),
});
export const ObservationSubscriptionListResponse = Schema.Struct({
  subscriptions: Schema.Array(ObservationSubscription),
});
export const AutomationRuleGetRequest = Schema.Struct({
  ruleId: ObservationRuleId,
});
export const AutomationRuleGetResponse = Schema.Struct({
  rule: Schema.NullOr(ObservationRule),
});
export const AutomationRuleListRequest = Schema.Struct({
  subscriptionId: Schema.optionalKey(ObservationSubscriptionId),
  botId: Schema.optionalKey(BotId),
  status: Schema.optionalKey(ObservationRule.fields.status),
});
export const AutomationRuleListResponse = Schema.Struct({
  rules: Schema.Array(ObservationRule),
});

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
const ExternalAccountFault = Schema.Union([
  InternalFault,
  EnvironmentAuthorizationError,
  ExternalAccountRejected,
]);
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
  Rpc.make(EXODUS_TIMELINE_QUERY_METHODS.roomHistory, {
    payload: TimelineRoomHistoryRequest,
    success: TimelineRoomHistoryResponse,
    error: TimelineQueryRpcError,
  }),
);

export const ExodusCommandRpcGroup = RpcGroup.make(
  Rpc.make(EXODUS_WS_METHODS.dispatchCommand, {
    payload: CommandEnvelope,
    success: CommandReceipt,
    error: ExodusCommandFaultError,
  }).annotate(Rpc.ParseOptions, { onExcessProperty: "error" }),
);

export const InboxNotificationArchiveRpcGroup = RpcGroup.make(
  Rpc.make(EXODUS_INBOX_NOTIFICATION_METHODS.list, {
    payload: InboxNotificationArchiveListRequest,
    success: InboxNotificationArchiveListResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_INBOX_NOTIFICATION_METHODS.setArchived, {
    payload: InboxNotificationSetArchivedRequest,
    success: InboxNotificationSetArchivedResponse,
    error: ExodusReadFaultError,
  }),
);

export const ExodusQueryRpcGroup = RpcGroup.make(
  Rpc.make(EXODUS_PERSONAL_READ_FOLDER_METHODS.list, {
    payload: PersonalReadFolderListRequest,
    success: PersonalReadFolderResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_PERSONAL_READ_FOLDER_METHODS.manage, {
    payload: PersonalReadFolderManageRequest,
    success: PersonalReadFolderResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_TIMELINE_QUERY_METHODS.editorMaterialSummary, {
    payload: EditorMaterialSummaryInput,
    success: EditorMaterialSummaryResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_TIMELINE_QUERY_METHODS.sourceRead, {
    payload: ForkConclusionSourceReadRequest,
    success: SourceReadResult,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_WS_METHODS.readWorkDetail, {
    payload: WorkDetailRequest,
    success: WorkDetailResponse,
    error: ExodusReadFaultError,
  }).annotate(Rpc.ParseOptions, { onExcessProperty: "error" }),
  Rpc.make(EXODUS_WS_METHODS.readWorkHistory, {
    payload: WorkHistoryRequest,
    success: WorkHistoryResponse,
    error: ExodusReadFaultError,
  }).annotate(Rpc.ParseOptions, { onExcessProperty: "error" }),
  Rpc.make(EXODUS_WS_METHODS.readWorkBatch, {
    payload: WorkBatchRequest,
    success: WorkBatchResponse,
    error: ExodusReadFaultError,
  }).annotate(Rpc.ParseOptions, { onExcessProperty: "error" }),
  Rpc.make(EXODUS_WS_METHODS.readWorkDeliveryHistory, {
    payload: WorkDeliveryHistoryRequest,
    success: WorkDeliveryHistoryResponse,
    error: ExodusReadFaultError,
  }).annotate(Rpc.ParseOptions, { onExcessProperty: "error" }),
  Rpc.make(EXODUS_WS_METHODS.readRemoteWorkerDiff, {
    payload: Schema.Struct({ attemptId: WorkAttemptId }),
    success: Schema.Union([
      Schema.Struct({ status: Schema.Literal("ready"), text: Schema.String }),
      Schema.Struct({ status: Schema.Literals(["denied", "unavailable"]) }),
    ]),
    error: ExodusReadFaultError,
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
  Rpc.make(EXODUS_RICH_CONTENT_QUERY_METHODS.listSaved, {
    payload: RichContentListSavedRequest,
    success: RichContentListResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_RICH_CONTENT_QUERY_METHODS.save, {
    payload: RichContentSaveRequest,
    success: RichContentSaveResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_RICH_CONTENT_QUERY_METHODS.reuse, {
    payload: RichContentReuseRequest,
    success: RichContentSaveResponse,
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
  Rpc.make(EXODUS_OBSERVATION_QUERY_METHODS.subscriptionGet, {
    payload: ObservationSubscriptionGetRequest,
    success: ObservationSubscriptionGetResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_OBSERVATION_QUERY_METHODS.subscriptionList, {
    payload: ObservationSubscriptionListRequest,
    success: ObservationSubscriptionListResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_OBSERVATION_QUERY_METHODS.documentExtensions, {
    payload: DocumentExtensionRequest,
    success: DocumentExtensionResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_OBSERVATION_QUERY_METHODS.currentFile, {
    payload: CurrentFileRequest,
    success: CurrentFileResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_OBSERVATION_QUERY_METHODS.workspaceFilePreview, {
    payload: WorkspaceFileWatchPreviewRequest,
    success: WorkspaceFileWatchPreviewResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_OBSERVATION_QUERY_METHODS.workspaceFileStatus, {
    payload: WorkspaceFileWatchStatusRequest,
    success: WorkspaceFileWatchStatusResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_OBSERVATION_QUERY_METHODS.ruleGet, {
    payload: AutomationRuleGetRequest,
    success: AutomationRuleGetResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_OBSERVATION_QUERY_METHODS.ruleList, {
    payload: AutomationRuleListRequest,
    success: AutomationRuleListResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_PUBLIC_FEED_GRANT_METHOD, {
    payload: PublicFeedGrantRequest,
    success: PublicFeedGrantResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.forge, {
    payload: ForgeSourceRequest,
    success: ForgeSourceResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.news, {
    payload: NewsSourceRequest,
    success: NewsSourceResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.catalog, {
    payload: ObservationSourceCatalogRequest,
    success: ObservationSourceCatalogResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_EXTERNAL_MCP_METHODS.list, {
    payload: Schema.Struct({}),
    success: ExternalMcpListResponse,
    error: Schema.Union([InternalFault, EnvironmentAuthorizationError, ExternalMcpRejected]),
  }),
  Rpc.make(EXODUS_EXTERNAL_MCP_METHODS.oauth, {
    payload: ExternalMcpOAuthRequest,
    success: ExternalMcpOAuthResponse,
    error: Schema.Union([InternalFault, EnvironmentAuthorizationError, ExternalMcpRejected]),
  }),
  Rpc.make(EXODUS_EXTERNAL_MCP_METHODS.change, {
    payload: ExternalMcpChange,
    success: ExternalMcpChanged,
    error: Schema.Union([InternalFault, EnvironmentAuthorizationError, ExternalMcpRejected]),
  }),
  Rpc.make(EXODUS_EXTERNAL_ACCOUNT_METHODS.list, {
    payload: ExternalAccountListRequest,
    success: ExternalAccountListResponse,
    error: ExternalAccountFault,
  }),
  Rpc.make(EXODUS_EXTERNAL_ACCOUNT_METHODS.listGmailLabels, {
    payload: ExternalAccountListGmailLabelsRequest,
    success: ExternalAccountListGmailLabelsResponse,
    error: ExternalAccountFault,
  }),
  Rpc.make(EXODUS_EXTERNAL_ACCOUNT_METHODS.get, {
    payload: ExternalAccountGetRequest,
    success: ExternalAccountGetResponse,
    error: ExternalAccountFault,
  }),
  Rpc.make(EXODUS_EXTERNAL_ACCOUNT_METHODS.create, {
    payload: ExternalAccountCreateRequest,
    success: ExternalAccountCreateResponse,
    error: ExternalAccountFault,
  }),
  Rpc.make(EXODUS_EXTERNAL_ACCOUNT_METHODS.revoke, {
    payload: ExternalAccountRevokeRequest,
    success: ExternalAccountRevokeResponse,
    error: ExternalAccountFault,
  }),
  Rpc.make(EXODUS_EXTERNAL_ACCOUNT_METHODS.beginAuthorization, {
    payload: ExternalAccountBeginAuthorizationRequest,
    success: ExternalAccountBeginAuthorizationResponse,
    error: ExternalAccountFault,
  }),
  Rpc.make(EXODUS_EXTERNAL_ACCOUNT_METHODS.completeAuthorization, {
    payload: ExternalAccountCompleteAuthorizationRequest,
    success: ExternalAccountCompleteAuthorizationResponse,
    error: ExternalAccountFault,
  }),
  Rpc.make(EXODUS_EXTERNAL_ACCOUNT_METHODS.testConnection, {
    payload: ExternalAccountTestConnectionRequest,
    success: ExternalAccountTestConnectionResponse,
    error: ExternalAccountFault,
  }),
  Rpc.make(EXODUS_MATTER_METHODS.query, {
    payload: MatterQuery,
    success: MatterQueryResult,
    error: ExodusReadFaultError,
  }).annotate(Rpc.ParseOptions, { onExcessProperty: "error" }),
  Rpc.make(EXODUS_MATTER_METHODS.change, {
    payload: MatterChange,
    success: MatterChangeResult,
    error: ExodusCommandFaultError,
  }).annotate(Rpc.ParseOptions, { onExcessProperty: "error" }),
  Rpc.make(EXODUS_USAGE_QUERY_METHODS.query, {
    payload: AttributedUsageQueryRequest,
    success: AttributedUsageQueryResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_USAGE_QUERY_METHODS.export, {
    payload: UsageExportRequest,
    success: UsageExportResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_VOICE_METHODS.synthesize, {
    payload: TtsSynthesisRequest,
    success: TtsSynthesisResponse,
    error: ExodusReadFaultError,
  }),
  Rpc.make(EXODUS_VOICE_METHODS.cancel, {
    payload: TtsCancelRequest,
    success: TtsCancelResponse,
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
).merge(ExodusTimelineRpcGroup, InboxNotificationArchiveRpcGroup);

export const ExodusRpcGroup = ExodusCommandRpcGroup.merge(ExodusQueryRpcGroup);
