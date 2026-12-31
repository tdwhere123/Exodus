export {
  EventSearchToolName,
  EventReadToolName,
  EventSearchHit,
  EventSearchInput,
  EventReadInput,
  EventSearchResult,
  EventReadResult,
} from "./eventLookup.ts";
export {
  DocumentExtensionState,
  ExtensionAssistantInput,
  ExtensionAssistantResult,
  ExtensionInstallRequest,
  DocumentRegistryChange,
  DocumentExtensionRequest,
  DocumentExtensionResponse,
} from "./documentExtensions.ts";
export {
  ObservationSubscriptionCreateCommand,
  ObservationSubscriptionDeleteCommand,
  ObservationSubscriptionPauseCommand,
  ObservationSubscriptionResumeCommand,
  ObservationSubscriptionUpdateCommand,
} from "./subscription/commands.ts";

export {
  MAX_WEBHOOK_DELIVERY_AGE_MINUTES,
  MAX_WEBHOOK_FILTERS,
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  ScheduledTaskSchedule,
  ScheduledTaskTimeSchedule,
  ScheduledTaskThreadMode,
  ScheduledTaskUpsertSchedule,
  ScheduledTaskWebhookSignature,
  isWebhookDedupeTemplate,
} from "./subscription/scheduleTrigger.ts";

export {
  LEGACY_OBSERVATION_SOURCE_KINDS,
  ObservationInstant,
  ObservationSourceKind,
} from "./truth/sourceKind.ts";

export {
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
  CALENDAR_GOOGLE_CONNECTOR_KIND,
  CALENDAR_GOOGLE_READONLY_SCOPE,
  ExternalAccountPublic,
  ExternalAccountRejected,
  ExternalAccountRevokeRequest,
  ExternalAccountRevokeResponse,
  ExternalAccountStatus,
  ExternalAccountTestConnectionRequest,
  ExternalAccountTestConnectionResponse,
} from "./externalAccount.ts";

export {
  InboxNotificationReference,
  InboxNotificationArchiveTarget,
  InboxNotificationArchiveEntry,
  InboxNotificationArchiveListRequest,
  InboxNotificationArchiveListResponse,
  InboxNotificationSetArchivedRequest,
  InboxNotificationSetArchivedResponse,
} from "./inboxArchive.ts";

export {
  WorkspaceFileSubscriptionConfig,
  WorkspaceFileWatchFailure,
  CurrentFileRequest,
  EditorDisclosure,
  CurrentFileResponse,
  WorkspaceFileWatchPreviewRequest,
  WorkspaceFileWatchPreviewResponse,
  WorkspaceFileWatchStatusRequest,
  WorkspaceFileWatchStatusResponse,
} from "./workspaceFileWatch.ts";
export type { WorkspaceFileWatchMount } from "./workspaceFileWatch.ts";

export {
  ObservationSourceCatalogEntry,
  NewsSourceRequest,
  PublicFeedGrantRequest,
  publicFeedTarget,
  PublicFeedGrantResponse,
  NewsPageKey,
  NewsSourceResponse,
  NewsSourceCandidate,
  ForgeSourceRequest,
  forgeSourceKind,
  hasCollectionAttempts,
  ForgeSourceResponse,
  HostMemoryCondition,
  HOST_MEMORY_HISTORY,
  isHostMemoryCondition,
  hostObservationRecord,
  decodeHostObservationRecord,
  ObservationSourceCatalogRequest,
  ObservationSourceCatalogResponse,
  ObservationSourceConfigField,
} from "./sourceCatalog.ts";

export {
  ObservationCorrelation,
  ObservationCoverageInterval,
  ObservationCoverageMode,
  ObservationCursor,
  ObservationEvent,
  ObservationSnapshotRequest,
  ObservationSubscribeRequest,
  ObservationSubscription,
  THIN_OBSERVATION_WAKE_MAX_REFS,
  ThinObservationWakeHeader,
} from "./truth/observation.ts";

// Compatibility re-exports preserving public imports from `@exodus/contracts/observation`
// while automation rules, deliveries, projections, and composite command catalogs reside under `../automation/`.
export {
  ObservationCommand,
  ObservationCommandDescriptors,
  ObservationCrudCommands,
  ObservationHumanCommands,
} from "../automation/delivery/commands.ts";

export type { ObservationCrudCommandTag } from "../automation/delivery/commands.ts";

export {
  ObservationDelivery,
  ObservationDeliveryChannel,
  ObservationDeliveryStatus,
  SealedObservationAction,
  SealedObservationDisclosure,
} from "../automation/delivery/delivery.ts";

export {
  ObservationProjectionChange,
  ObservationProjectionDelta,
  ObservationProjectionEntity,
  ObservationProjectionKey,
  ObservationProjectionSnapshot,
  ObservationProjectionSnapshotPage,
  ObservationProjectionStreamItem,
} from "../automation/delivery/projection.ts";

export { ObservationRule } from "../automation/rule/rules.ts";

export {
  GMAIL_CONNECTOR_KIND,
  GMAIL_OBSERVATION_SOURCE_KIND,
  GMAIL_READONLY_SCOPE,
  MailSubscriptionConfig,
  gmailConfigFromRecord,
  normalizeMailFilter,
  normalizeMailTarget,
} from "./gmailSource.ts";

export {
  IMAP_CONNECTOR_KIND,
  IMAP_READONLY_SCOPE,
  ImapSubscriptionConfig,
  imapConfigFromRecord,
  normalizeImapTarget,
  normalizeImapFilter,
} from "./imapSource.ts";
export { ExternalAccountImapCreateRequest, ImapAccountCredential } from "./externalAccount.ts";
