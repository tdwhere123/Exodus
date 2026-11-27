export {
  DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
  DesktopAppActivationErrorCode,
  DesktopAppActivationFailure,
  DesktopAppActivationPlatform,
  DesktopAppActivationRequest,
  DesktopAppActivationResponse,
  DesktopAppActivationSuccess,
} from "./connection/desktopAppActivation.ts";

export {
  DESKTOP_UPDATE_IN_PROGRESS_MARKER_FILE,
  DESKTOP_UPDATE_IN_PROGRESS_TTL_MS,
  DESKTOP_UPDATE_RESTART_MARKER_FILE,
  DesktopBackendBootstrap,
  SERVER_EXIT_CODE_STATE_DIR_OWNED,
} from "./connection/desktopBootstrap.ts";

export { DesktopBrowserCommand, DesktopBrowserEvent } from "./connection/desktopBrowser.ts";

export {
  DesktopRuntimeArchSchema,
  DesktopUpdateChannelSchema,
  DesktopUpdateReleaseNoteSchema,
  DesktopUpdateStateSchema,
  DesktopUpdateStatusSchema,
} from "./connection/desktopUpdates.ts";
export type {
  DesktopRuntimeArch,
  DesktopUpdateChannel,
  DesktopUpdateReleaseNote,
  DesktopUpdateState,
  DesktopUpdateStatus,
} from "./connection/desktopUpdates.ts";

export {
  CLIENT_CAPABILITIES_QUERY_PARAM,
  ENVIRONMENT_MACHINE_KINDS,
  EnvironmentMachineKind,
  ExecutionEnvironmentCapabilities,
  ExecutionEnvironmentDescriptor,
  ExecutionEnvironmentPlatform,
  ExecutionEnvironmentPlatformArch,
  ExecutionEnvironmentPlatformOs,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
  RepositoryIdentity,
  RepositoryIdentityLocator,
  RepositoryOrigin,
  SETTINGS_SECRET_REFERENCES_CAPABILITY,
  ScopedProjectRef,
  ScopedThreadRef,
  ServerInstallation,
  ServerSelfUpdateCapability,
  ServerSelfUpdateMethod,
  ThreadEnvMode,
  WorktreeSubmodules,
  isEnvironmentMachineKind,
  repositoryGroupingDisplayNameOf,
  repositoryGroupingKeyOf,
} from "./connection/environment.ts";

export {
  AuthClientSessionRevokeResult,
  AuthOtherClientSessionsRevokeResult,
  AuthPairingLinkRevokeResult,
} from "./connection/http/authAndMetadataRoutes.ts";

export {
  EnvironmentAuthInvalidError,
  EnvironmentAuthInvalidReason,
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentCloudEndpointUnavailableError,
  EnvironmentConnectApprovalPendingError,
  EnvironmentHttpBadRequestError,
  EnvironmentHttpCommonError,
  EnvironmentHttpConflictError,
  EnvironmentHttpForbiddenError,
  EnvironmentHttpInternalServerError,
  EnvironmentHttpUnauthorizedError,
  EnvironmentInternalError,
  EnvironmentInternalErrorReason,
  EnvironmentOperationForbiddenError,
  EnvironmentOperationForbiddenReason,
  EnvironmentRequestInvalidError,
  EnvironmentRequestInvalidReason,
  EnvironmentResourceNotFoundError,
  EnvironmentResourceNotFoundReason,
  EnvironmentScopeRequiredError,
} from "./connection/http/errors.ts";
export type { EnvironmentSessionPrincipalShape } from "./connection/http/errors.ts";

export {
  EnvironmentOrchestrationShellSnapshotQuery,
  EnvironmentOrchestrationThreadBoundedSnapshotQuery,
  EnvironmentOrchestrationThreadHistoryQuery,
} from "./connection/http/orchestrationAndWorkspaceRoutes.ts";

export {
  EnvironmentCloudLinkStateResult,
  EnvironmentCloudPreferencesRequest,
  EnvironmentCloudRelayConfigResult,
  EnvironmentConnectReachability,
  EnvironmentConnectReachabilityCause,
  EnvironmentHttpApi,
  EnvironmentVoiceBodyLimit,
  EnvironmentVoiceHttpApi,
  T3_CONNECT_TROUBLESHOOTING_SECTIONS,
  connectReachabilityHelpUrl,
  formatConnectReachable,
  t3ConnectTroubleshootingUrl,
} from "./connection/http/voiceAndConnectRoutes.ts";
export type { T3ConnectTroubleshootingSection } from "./connection/http/voiceAndConnectRoutes.ts";

export {
  ContextMenuItemSchema, ContextMenuSource, DesktopAppBrandingSchema, DesktopAppStageLabelSchema,
  DesktopAppleSpeechResultSchema, DesktopAppleSpeechTranscribeInputSchema,
  DesktopCaptureConfigApplied, DesktopCaptureConfigPreview, DesktopCaptureConfigRequest,
  DesktopCaptureExtensionState, DesktopCaptureHelperState, DesktopMediaReadSchema,
  DesktopPendingSnapShot, DesktopSnapShot, DesktopSnapShotAnimationDestination, DesktopSnapShotEvent,
  DesktopSnapShotId, DesktopSnapShotMode, DesktopSnapShotSetupAction,
  DesktopSnapShotShortcutAvailability, DesktopSnapShotState, DesktopThemeSchema,
  SystemSettingsPaneSchema,
} from "./connection/ipc/ipcDesktopHost.ts";
export type {
  ConfirmDialogOptions, ConfirmDialogVariant, ContextMenuItem, ContextMenuItemSchemaType,
  DesktopAppBranding, DesktopAppStageLabel, DesktopAppleSpeechResult, DesktopMediaRead,
  DesktopTheme, QuitShortcutHintEvent, SystemSettingsPane,
} from "./connection/ipc/ipcDesktopHost.ts";

export {
  DesktopCliCommandStateSchema, DesktopDiscoveredSshHostSchema, DesktopEnvironmentBootstrapSchema,
  DesktopServerExposureModeSchema, DesktopServerExposureStateSchema,
  DesktopSshBearerBootstrapInputSchema, DesktopSshBearerRequestInputSchema,
  DesktopSshEnvironmentBootstrapSchema, DesktopSshEnvironmentEnsureInputSchema,
  DesktopSshEnvironmentEnsureOptionsSchema, DesktopSshEnvironmentEnsureResultSchema,
  DesktopSshEnvironmentTargetSchema, DesktopSshHostSourceSchema, DesktopSshHttpBaseUrlInputSchema,
  DesktopSshPasswordPromptCancelledResultSchema, DesktopSshPasswordPromptCancelledType,
  DesktopSshPasswordPromptResolutionInputSchema, DesktopUpdateActionResultSchema,
  DesktopUpdateCheckResultSchema, DesktopWslDistroSchema, DesktopWslStateSchema,
  PRIMARY_LOCAL_ENVIRONMENT_ID, PersistedSavedEnvironmentRecordSchema, PickFolderOptionsSchema,
  PickedThemeFileSchema,
} from "./connection/ipc/ipcDesktopEnvironments.ts";
export type {
  DesktopCliCommandState, DesktopDiscoveredSshHost, DesktopEnvironmentBootstrap, DesktopRuntimeInfo,
  DesktopServerExposureMode, DesktopServerExposureState, DesktopSshEnvironmentBootstrap,
  DesktopSshEnvironmentTarget, DesktopSshHostSource, DesktopSshPasswordPromptRequest,
  DesktopUpdateActionResult, DesktopUpdateCheckResult, DesktopWslDistro, DesktopWslState,
  PersistedSavedEnvironmentRecord, PickFolderOptions, PickedThemeFile,
} from "./connection/ipc/ipcDesktopEnvironments.ts";

export {
  DESKTOP_PREVIEW_RECORDING_CAPTURE_TRIGGER, DesktopPortForwardInputSchema,
  DesktopPortForwardSchema, DesktopPreviewArtifactInputSchema, DesktopPreviewClearDataInputSchema,
  DesktopPreviewColorSchemeSchema, DesktopPreviewConfigInputSchema,
  DesktopPreviewCreateTabInputSchema, DesktopPreviewFindInPageInputSchema,
  DesktopPreviewNavigateInputSchema, DesktopPreviewRecordingArtifactSchema,
  DesktopPreviewRecordingInputSchema, DesktopPreviewRecordingSaveInputSchema,
  DesktopPreviewRegisterWebviewInputSchema, DesktopPreviewScreenshotArtifactSchema,
  DesktopPreviewSetAudioMutedInputSchema, DesktopPreviewSetCaptureDrawnInputSchema,
  DesktopPreviewSetColorSchemeInputSchema, DesktopPreviewSetShownInputSchema,
  DesktopPreviewSetZoomFactorInputSchema, DesktopPreviewTabIdSchema, DesktopPreviewTabInputSchema,
  DesktopPreviewTunnelAccessResolutionInputSchema, DesktopPreviewWebviewConfigSchema,
  DesktopSharesLoopbackInputSchema, FAVICON_CAPTURED_AT_MAX, FAVICON_DATA_URL_MAX_LENGTH,
} from "./connection/ipc/ipcDesktopPreviewSession.ts";
export type {
  DesktopPortForward, DesktopPreviewColorScheme, DesktopPreviewFavicon,
  DesktopPreviewFindResultEvent, DesktopPreviewNavStatus, DesktopPreviewOpenLinkEvent,
  DesktopPreviewPointerEvent, DesktopPreviewRecordingArtifact, DesktopPreviewRecordingFrame,
  DesktopPreviewRecordingInput, DesktopPreviewRecordingInputEvent, DesktopPreviewScreenshotArtifact,
  DesktopPreviewTabDefaults, DesktopPreviewTabState, DesktopPreviewTunnelAccessRequest,
  DesktopPreviewWebviewConfig,
} from "./connection/ipc/ipcDesktopPreviewSession.ts";

export {
  DesktopPreviewAnnotationSendEnabledInputSchema, DesktopPreviewAnnotationThemeInputSchema,
  DesktopPreviewAnnotationThemeSchema, DesktopPreviewAnnotationVoiceConfigSchema,
  DesktopPreviewAnnotationVoiceEventSchema, DesktopPreviewAnnotationVoiceStateSchema,
  DesktopPreviewPickElementInputSchema, PickedElementPayloadSchema, PickedElementStackFrameSchema,
  PreviewAnnotationElementTargetSchema, PreviewAnnotationPayloadSchema, PreviewAnnotationPointSchema,
  PreviewAnnotationRectSchema, PreviewAnnotationRegionTargetSchema,
  PreviewAnnotationScreenshotSchema, PreviewAnnotationStrokeTargetSchema,
  PreviewAnnotationStyleChangeSchema, PreviewAnnotationSubmissionResultSchema,
  PreviewAnnotationSubmissionSchema,
} from "./connection/ipc/ipcDesktopPreviewAnnotation.ts";
export type {
  DesktopPreviewAnnotationTheme, DesktopPreviewAnnotationVoiceConfig,
  DesktopPreviewAnnotationVoiceEvent, DesktopPreviewAnnotationVoiceState, PickedElementPayload,
  PickedElementStackFrame, PreviewAnnotationElementTarget, PreviewAnnotationPayload,
  PreviewAnnotationPoint, PreviewAnnotationRect, PreviewAnnotationRegionTarget,
  PreviewAnnotationScreenshot, PreviewAnnotationStrokeTarget, PreviewAnnotationStyleChange,
  PreviewAnnotationSubmission, PreviewAnnotationSubmissionResult,
} from "./connection/ipc/ipcDesktopPreviewAnnotation.ts";

export type { DesktopBridge, DesktopPreviewBridge, LocalApi } from "./connection/ipc/ipcDesktopBridge.ts";

export {
  PEER_LINK_THREAD_HISTORY_ROUTE, PEER_LINK_THREAD_ITEM_ROUTE, PEER_LINK_THREAD_STREAM_ROUTE,
  PeerLink, PeerLinkClientPairingCredential, PeerLinkClientPairingInput, PeerLinkClientPairingRequest,
  PeerLinkClientPairingResult, PeerLinkCreateInput, PeerLinkError, PeerLinkLinkPairingInput,
  PeerLinkName, PeerLinkRemoveInput, PeerLinkRemoveResult, PeerLinkRequestAnswerInput,
  PeerLinkRequestError, PeerLinkRequestFailureReason, PeerLinkStatus, PeerLinkSummary,
  PeerLinkThreadHistoryInput, PeerLinkThreadInput, PeerLinkThreadItemInput, PeerLinkThreadReadError,
  peerLinkFailureKind,
} from "./connection/peerLink.ts";
export type { PeerLinkFailureKind } from "./connection/peerLink.ts";

export {
  DEFAULT_MANAGED_TUNNEL_LIMIT, RelayAgentActivityAggregateRow, RelayAgentActivityAggregateState,
  RelayAgentActivitySnapshotResponse, RelayAgentActivityState, RelayAgentAwarenessPhase,
  RelayAgentAwarenessPlatform, RelayAgentAwarenessPreferences, RelayApnsEnvironment,
  RelayClientDeviceRecord, RelayDeliveryKind, RelayDeliveryResult, RelayDeviceRegistrationRequest,
  RelayDeviceUnregistrationParams, RelayHealthResponse, RelayListDevicesResponse,
  RelayListDevicesResponseV1, RelayLiveActivityRegistrationRequest, RelayMobileTelemetrySignal,
  RelayOkResponse, RelayPublishResponse, RelayT3ChatLink, RelayT3ChatLinkRequestResponse,
  RelayT3ChatLinkResponse, RelayT3ChatPlan, T3CHAT_PLAN_TUNNEL_LIMITS,
} from "./connection/relay/relayDevicesAndActivity.ts";

export {
  RelayAgentActivityPublishProofPayload, RelayAgentActivityPublishRequest, RelayClientEnvironmentRecord,
  RelayCloudEnvironmentHealthProof, RelayCloudEnvironmentHealthProofPayload,
  RelayCloudEnvironmentHealthRequest, RelayCloudMintCredentialProof,
  RelayCloudMintCredentialProofPayload, RelayCloudMintCredentialRequest, RelayEnvironmentConfigRequest,
  RelayEnvironmentConnectRequest, RelayEnvironmentConnectResponse, RelayEnvironmentHealthResponse,
  RelayEnvironmentHealthResponseProofPayload, RelayEnvironmentLinkChallengeRequest,
  RelayEnvironmentLinkChallengeResponse, RelayEnvironmentLinkPreferencesRequest,
  RelayEnvironmentLinkProof, RelayEnvironmentLinkProofPayload, RelayEnvironmentLinkRequest,
  RelayEnvironmentLinkResponse, RelayEnvironmentLinkScope, RelayEnvironmentMintResponse,
  RelayEnvironmentMintResponseProofPayload, RelayEnvironmentStatusResponse,
  RelayEnvironmentStatusValue, RelayEnvironmentUnlinkParams, RelayHookDeliveryProofPayload,
  RelayLinkProofRequest, RelayListEnvironmentsResponse, RelayManagedEndpoint,
  RelayManagedEndpointOrigin, RelayManagedEndpointProviderKind,
  RelayManagedEndpointRecoveryProofPayload, RelayManagedEndpointRecoveryRegistrationRequest,
  RelayManagedEndpointRecoveryRegistrationResponse, RelayManagedEndpointRecoveryRequest,
  RelayManagedEndpointRecoveryResponse, RelayManagedEndpointRuntimeConfig, RelayWakeHeldHooksResponse,
} from "./connection/relay/relayEndpointsAndProofs.ts";

export {
  RelayAccessTokenType, RelayAgentActivityPublishProofExpiredError,
  RelayAgentActivityPublishProofInvalidError, RelayAgentActivityPublishProofInvalidReason,
  RelayAuthInvalidError, RelayAuthInvalidReason, RelayAuthorizationServerMetadata,
  RelayBearerRequestHeaders, RelayClientAuth, RelayClientPrincipal, RelayDpopAccessTokenRequest,
  RelayDpopAccessTokenResponse, RelayDpopAccessTokenScope, RelayDpopClientAuth,
  RelayDpopFailureReason, RelayDpopProofRequestHeaders, RelayDpopRequestHeaders,
  RelayDpopTokenExchangeGrantType, RelayEnvironmentAuth, RelayEnvironmentConnectNotAuthorizedError,
  RelayEnvironmentConnectNotAuthorizedReason, RelayEnvironmentConnectScope,
  RelayEnvironmentEndpointFailure, RelayEnvironmentEndpointTimedOutError,
  RelayEnvironmentEndpointUnavailableError, RelayEnvironmentEndpointUnavailableReason,
  RelayEnvironmentLinkFailedError, RelayEnvironmentLinkFailedReason,
  RelayEnvironmentLinkLimitExceededError, RelayEnvironmentLinkProofExpiredError,
  RelayEnvironmentLinkProofInvalidError, RelayEnvironmentLinkProofInvalidReason,
  RelayEnvironmentLinkUnavailableError, RelayEnvironmentLinkUnavailableReason,
  RelayEnvironmentPrincipal, RelayEnvironmentStatusScope, RelayInternalError,
  RelayInternalErrorReason, RelayJwtSubjectTokenType, RelayMobileClientId,
  RelayMobileRegistrationScope, RelayProtectedError, RelayProtectedResourceMetadata,
  RelayPublicClientId, RelayWebClientId,
} from "./connection/relay/relayErrorsAndAuth.ts";

export {
  RelayAgentActivitySnapshotEndpoint, RelayApi, RelayConnectEnvironmentEndpoint,
  RelayExchangeDpopAccessTokenEndpoint, RelayGetEnvironmentStatusEndpoint, RelayRegisterDeviceEndpoint,
  RelayRegisterLiveActivityEndpoint, RelayUnregisterDeviceEndpoint,
} from "./connection/relay/relayHttpApi.ts";

export {
  RelayClientInstallFailedError, RelayClientInstallFailureReasonSchema,
  RelayClientInstallProgressEventSchema, RelayClientInstallProgressStageSchema,
  RelayClientStatusSchema,
} from "./connection/relayClient.ts";
export type {
  RelayClientInstallFailureReason, RelayClientInstallProgressEvent, RelayClientInstallProgressStage,
  RelayClientStatus,
} from "./connection/relayClient.ts";

export {
  AdvertisedEndpoint, AdvertisedEndpointCompatibility, AdvertisedEndpointHostedHttpsCompatibility,
  AdvertisedEndpointProvider, AdvertisedEndpointProviderKind, AdvertisedEndpointReachability,
  AdvertisedEndpointSource, AdvertisedEndpointStatus,
} from "./connection/remoteAccess.ts";

export {
  DesktopUpdateCommitInput, ServerConfig, ServerConfigEnvironmentThemesUpdatedPayload,
  ServerConfigIssue, ServerConfigKeybindingsUpdatedPayload, ServerConfigProviderStatusDeltasPayload,
  ServerConfigProviderStatusesPayload, ServerConfigSettingsUpdatedPayload,
  ServerConfigStreamEnvironmentThemesUpdatedEvent, ServerConfigStreamEvent,
  ServerConfigStreamKeybindingsUpdatedEvent, ServerConfigStreamProviderStatusDeltasEvent,
  ServerConfigStreamProviderStatusesEvent, ServerConfigStreamSettingsUpdatedEvent,
  ServerConfigStreamSnapshotEvent, ServerConfigUpdatedPayload, ServerLifecycleReadyPayload,
  ServerLifecycleStreamEvent, ServerLifecycleStreamReadyEvent, ServerLifecycleStreamWelcomeEvent,
  ServerLifecycleWelcomePayload, ServerNpmRelease, ServerNpmReleaseError, ServerNpmReleaseInput,
  ServerRemoveKeybindingInput, ServerRemoveKeybindingResult, ServerSelfUpdateError,
  ServerSelfUpdateInput, ServerSelfUpdateOutcome, ServerSelfUpdateProgressEvent,
  ServerSelfUpdateProgressStage, ServerSelfUpdateResult, ServerUpsertKeybindingInput,
  ServerUpsertKeybindingResult, resolveEnvironmentMachineKind,
} from "./connection/server/serverConfigAndLifecycle.ts";

export {
  EnvironmentTheme, EnvironmentThemeColor, EnvironmentThemeFile, EnvironmentThemeId,
  OtlpEndpointCheckInput, OtlpEndpointCheckResult, OtlpEndpointSource, OtlpSignal,
  ServerDirectEndpoint, ServerDirectEndpointKind, ServerEventLoopStall, ServerFeatureFlags,
  ServerObservability, ServerProcessDiagnosticsEntry, ServerProcessDiagnosticsResult,
  ServerProcessResourceHistoryBucket, ServerProcessResourceHistoryFailureTag,
  ServerProcessResourceHistoryInput, ServerProcessResourceHistoryResult,
  ServerProcessResourceHistorySummary, ServerProcessSignal, ServerSignalProcessInput,
  ServerSignalProcessResult, ServerTraceDiagnosticsErrorKind, ServerTraceDiagnosticsFailureSummary,
  ServerTraceDiagnosticsLogEvent, ServerTraceDiagnosticsRecentFailure, ServerTraceDiagnosticsResult,
  ServerTraceDiagnosticsSpanOccurrence, ServerTraceDiagnosticsSpanSummary, THEME_CSS_MAX_LENGTH,
  environmentThemeFileHasColors,
} from "./connection/server/serverDiagnosticsAndThemes.ts";

export {
  PROVIDER_WORKSPACE_SNAPSHOT_TTL_MS, ServerProvider, ServerProviderAuth, ServerProviderAuthStatus,
  ServerProviderAvailability, ServerProviderCompatibilityAdvisory, ServerProviderCompatibilityStatus,
  ServerProviderContinuation, ServerProviderDelta, ServerProviderModel, ServerProviderSkill,
  ServerProviderSlashCommand, ServerProviderSlashCommandInput, ServerProviderState,
  ServerProviderSubProvider, ServerProviderUpdateError, ServerProviderUpdateInput,
  ServerProviderUpdateRequiredModel, ServerProviderUpdateState, ServerProviderUpdateStatus,
  ServerProviderUpdatedPayload, ServerProviderVersionAdvisory, ServerProviderVersionAdvisoryStatus,
  ServerProviderWorkspaceSnapshot, ServerProviders, applyServerProviderDeltas, isProviderAvailable,
  isProviderTextGenerationCapable, isProviderWorkspaceSnapshotCurrent,
  isProviderWorkspaceSnapshotPending, serverProviderDeltas,
} from "./connection/server/serverProviders.ts";

export {
  DesktopElectronProcessMetric, DesktopElectronProcessType, DesktopHostTelemetryHello,
  DesktopHostTelemetryMessage, DesktopHostTelemetrySnapshot, DesktopShellEnvironmentSnapshot,
  DesktopTelemetryCancelDesktopUpdate, DesktopTelemetryCommitDesktopUpdate,
  DesktopTelemetryControlMessage, DesktopTelemetryRequestDesktopUpdate, DesktopTelemetryServerReady,
  DesktopTelemetrySetDiagnosticsDemand, DesktopTelemetrySetHostPowerIntervals,
  DesktopUpdateRemoteOutcome, DesktopUpdateStatusReport, HostResourceProvenance,
  HostResourcesSnapshot, PHYSICAL_RESOURCE_NOTICE_MAX_RETENTION_COUNT,
  PHYSICAL_RESOURCE_NOTICE_RETENTION_MS, PhysicalResourceContainmentLevel,
  PhysicalResourceOperationPhase, PhysicalResourceOperationProjection,
  PhysicalResourceOperationWaitReason, PhysicalResourceOperationalNotice,
  PhysicalResourceOperationalNoticeKind, RESOURCE_MONITOR_PROTOCOL_VERSION,
  ResourceAttributionEntry, ResourceAttributionSnapshot, ResourceMeasurementScope,
  ResourceMetricProvenance, ResourceMonitorCapabilities, ResourceMonitorCommand,
  ResourceMonitorConfigureCommand, ResourceMonitorErrorEvent, ResourceMonitorEvent,
  ResourceMonitorExternalProcess, ResourceMonitorHelloEvent, ResourceMonitorHistoryChunkEvent,
  ResourceMonitorProcessSample, ResourceMonitorProcessTableCommand,
  ResourceMonitorProcessTableEntry, ResourceMonitorProcessTableEvent,
  ResourceMonitorReadHistoryCommand, ResourceMonitorSampleNowCommand,
  ResourceMonitorSetExternalProcessesCommand, ResourceMonitorSetSampleIntervalCommand,
  ResourceMonitorSetStreamingCommand, ResourceMonitorShutdownCommand, ResourceMonitorSnapshotEvent,
  ResourceSampleFreshness, ResourceSampleFreshnessStatus, ResourceTelemetryAggregate,
  ResourceTelemetryGroups, ResourceTelemetryHealth, ResourceTelemetryHistory,
  ResourceTelemetryHistoryBucket, ResourceTelemetryHistoryInput, ResourceTelemetryIoSemantics,
  ResourceTelemetryProcess, ResourceTelemetryProcessCategory, ResourceTelemetryProcessIdentity,
  ResourceTelemetryProcessSummary, ResourceTelemetryRetryResult, ResourceTelemetrySnapshot,
  ResourceTelemetrySourceHealth, ResourceTelemetrySourceStatus, ShellEnvironmentPatch,
} from "./perception/resourceTelemetry.ts";

export {
  AppearanceContrast, BROWSER_CUSTOM_SEARCH_URL_MAX_LENGTH, BROWSER_RECORDING_FRAME_RATES,
  BrowserCustomSearchUrl, BrowserLinkTarget, BrowserRecordingFrameRate, BrowserSearchEngine,
  ChatWidth, ClientSettingsSchema, CodeFontSize, DEFAULT_BROWSER_AUTO_SHOW_FLOATING_PREVIEW,
  DEFAULT_BROWSER_LINK_TARGET, DEFAULT_BROWSER_RECORDING_FRAME_RATE, DEFAULT_BROWSER_SEARCH_ENGINE,
  DEFAULT_BROWSER_VIEWPORT, DEFAULT_CLIENT_SETTINGS, DEFAULT_CODE_FONT_SIZE,
  DEFAULT_ENVIRONMENT_IDENTIFICATION_MODE, DEFAULT_INTERFACE_FONT_SIZE, DEFAULT_PROMPT_FONT_SIZE,
  DEFAULT_SIDEBAR_PROJECT_SORT_ORDER, DEFAULT_SNOOZE_PRESETS, DefaultAppearancePreference,
  DefaultThemePreference, DiffColorScheme, DiffLayout, EffortDisplay, EnvironmentIdentificationMode,
  FontFamilyPreference, GlassOpacity, InterfaceFontSize, LoadBalancingWeights,
  MAX_APPEARANCE_CONTRAST, MAX_CODE_FONT_SIZE, MAX_GLASS_OPACITY, MAX_INTERFACE_FONT_SIZE,
  MAX_PANEL_ANIMATION_DURATION_MS, MAX_PROMPT_FONT_SIZE, MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
  MAX_SNOOZE_PRESETS, MAX_SNOOZE_PRESET_MINUTES, MAX_TERMINAL_FONT_SIZE, MIN_APPEARANCE_CONTRAST,
  MIN_CODE_FONT_SIZE, MIN_GLASS_OPACITY, MIN_INTERFACE_FONT_SIZE, MIN_PANEL_ANIMATION_DURATION_MS,
  MIN_PROMPT_FONT_SIZE, MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS, MIN_TERMINAL_FONT_SIZE, ModelFavorite,
  ModelFavorites, NotificationMode, PanelAnimationDurationMs, PromptFontSize,
  ProviderModelPreferences, QuitConfirmationMode, SNAP_SHOT_MODIFIERS, ScreenReaderAnnouncements,
  SideThreadOpenTarget, SidebarAutoSettleAfterDays, SidebarProjectGroupingMode,
  SidebarProjectSortOrder, SidebarThreadSortOrder, SnapShotKeyChord, SnapShotModifier,
  SnapShotShortcut, SnapShotSound, SnoozePresetDay, SnoozePresetSetting, SnoozePresetSettings,
  TerminalFontSize, TimestampFormat, ToolCallVisibility, VoiceMicrophoneEntry, VoiceShortcutMode,
  VoiceTranscriptionDestination, isModifierPairShortcut, snapShotModifierPairLabel,
  snapShotShortcutModifierPair,
} from "./settings/clientSettings.ts";
export type { ClientSettings, ModelPreferences, SnapShotModifierPairShortcut } from "./settings/clientSettings.ts";

export {
  IDLE_COMPACTION_MODES, IdleCompactionMode, ListTextGeneratorModelsInput,
  ListTextGeneratorModelsResult, SecretProviderConfig, SecretProviderKind, SecretProviderLabel,
  TextGeneratorConfig, TextGeneratorError, TextGeneratorKind, TextGeneratorModel,
  UsageModelPriceOverride, isSecretSetting, makeBinaryPathSetting, makeProviderSettingsSchema,
  secretSetting, secretSettingsFields,
} from "./settings/providerSettings.ts";
export type {
  ProviderSettingsFormAnnotation, ProviderSettingsFormControl, ProviderSettingsFormOption,
  ProviderSettingsFormSchemaAnnotation, ProviderSettingsOrder,
} from "./settings/providerSettings.ts";

export {
  BackgroundActivityOverrides, BackgroundActivityProfile, BackgroundActivityProfileSelection,
  BackgroundActivitySettings, BranchNamingMode, DATABASE_COMPACTION_RECOMMENDED_BYTES,
  DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL, DEFAULT_BACKGROUND_ACTIVITY_PROFILE,
  DEFAULT_PROVIDER_HEALTH_REFRESH_INTERVAL, DatabaseReclaimError, DatabaseStorageStatus,
  ObservabilitySettings, PROJECT_SCOPED_SERVER_SETTING_KEYS, ProjectProviderInstanceOverride,
  ProjectSettingsOverrides, ResponseStreamingMode, ServerSettingsError, ServerSettingsOperation,
  SourceControlHostSettings, SourceControlWritingStyleMode, SourceControlWritingStyleSettings,
  StorageCleanupReport, StorageCleanupReportEntry, StorageCleanupSettings, WorktreeCleanup,
  WorktreeCleanupRules, WorktreeKeepWhen, databaseReclaimMinutes, isNullableProjectSettingsOverride,
  keepUnknownOverrideKeys, shouldRecommendDatabaseCompaction,
} from "./settings/serverPolicySettings.ts";
export type { BranchNamingOptions, ProjectScopedServerSettingKey } from "./settings/serverPolicySettings.ts";

export {
  CloudSpeechCredentials, DEFAULT_SERVER_SETTINGS, DEFAULT_UNIFIED_SETTINGS, ServerSettings,
  isUnconfiguredDefaultInstanceEnabled, providerInstanceConfigEnabledFlag, resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled, resolveProviderInstanceEnabled,
  resolveTextGenerationSelectionEnabled, textGeneratorForSelection,
} from "./settings/serverSettings.ts";
export type { UnifiedSettings } from "./settings/serverSettings.ts";

export {
  ClientServerSettingsPatch, ClientSettingsPatch, ServerSettingsPatch,
  requiredScopesForProjectMutation, requiredScopesForServerSettingsPatch,
} from "./settings/settingsPatches.ts";

export {
  SecretSourceCheckResult, SettingsSecretUnresolvedError, SettingsSecretValue,
  acceptsSecretReference, containsSecretReference, isSecretReference, requireSettingsSecretLiteral,
  secretReferencesInSettings, withSettingsSecrets,
} from "./settings/settingsSecretValue.ts";
export type { SettingsSecretSlot } from "./settings/settingsSecretValue.ts";
