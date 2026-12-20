import type {
  ModelSelection,
  OrchestrationV2ProviderCapabilities,
} from "@exodus/contracts/execution";
import { modelSelectionsEqual } from "@exodus/shared/model";

export { PI_PROVIDER_CAPABILITIES as PiProviderCapabilitiesV2 } from "../../../src/execution/provider/piCapabilities.ts";

// Non-production profiles exercise session and handoff policies absent from Pi.
export const CodexProviderCapabilitiesV2 = {
  sessions: {
    supportsMultipleProviderThreadsPerSession: true,
    supportsModelSwitchInSession: true,
    supportsProviderSwitchingViaHandoff: true,
    supportsRuntimeModeSwitchInSession: true,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canRollbackThread: true,
    canForkThread: true,
    canForkFromTurn: true,
    canForkWhileSourceRunning: true,
  },
  turns: {
    exposesNativeTurnId: true,
    supportsInterrupt: true,
    supportsNativeResume: true,
    supportsActiveSteering: true,
    activeSteeringDuringCompaction: true,
    supportsQueuedMessages: true,
  },
  tools: { supportsBackgroundWait: false },
  planning: {
    supportsStructuredQuestions: true,
  },
  context: {
    acceptsSyntheticUserContext: true,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: true,
    supportsFullThreadHandoff: true,
  },
  checkpointing: {
    providerCanRollbackConversation: true,
    providerRollbackReturnsSnapshot: true,
  },
  identity: {
    nativeThreadIds: "strong",
  },
  runtimePolicy: {
    enforcement: "native",
  },
} satisfies OrchestrationV2ProviderCapabilities;

export const ClaudeProviderCapabilitiesV2 = {
  sessions: {
    supportsMultipleProviderThreadsPerSession: false,
    supportsModelSwitchInSession: true,
    supportsProviderSwitchingViaHandoff: true,
    supportsRuntimeModeSwitchInSession: false,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canRollbackThread: true,
    canForkThread: true,
    canForkFromTurn: true,
    canForkWhileSourceRunning: true,
  },
  turns: {
    exposesNativeTurnId: false,
    supportsInterrupt: true,
    supportsNativeResume: true,
    supportsActiveSteering: true,
    activeSteeringInterruptsTools: false,
    supportsQueuedMessages: true,
  },
  tools: {
    supportsBackgroundWait: true,
  },
  planning: {
    supportsStructuredQuestions: true,
  },
  context: {
    acceptsSyntheticUserContext: true,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: true,
    supportsFullThreadHandoff: true,
  },
  checkpointing: {
    providerCanRollbackConversation: true,
    providerRollbackReturnsSnapshot: true,
  },
  identity: {
    nativeThreadIds: "strong",
  },
  runtimePolicy: {
    enforcement: "native",
  },
} satisfies OrchestrationV2ProviderCapabilities;

export const CursorProviderCapabilitiesV2 = {
  sessions: {
    supportsMultipleProviderThreadsPerSession: false,
    supportsModelSwitchInSession: true,
    supportsProviderSwitchingViaHandoff: true,
    supportsRuntimeModeSwitchInSession: false,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canRollbackThread: true,
    canForkThread: false,
    canForkFromTurn: false,
  },
  turns: {
    exposesNativeTurnId: true,
    supportsInterrupt: true,
    supportsNativeResume: true,
    supportsActiveSteering: true,
    activeSteeringInterruptsTools: true,
    activeSteeringAcceptsAttachments: false,
    supportsQueuedMessages: true,
  },
  tools: {
    supportsBackgroundWait: true,
  },
  planning: {
    supportsStructuredQuestions: false,
  },
  context: {
    acceptsSyntheticUserContext: true,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: true,
    supportsFullThreadHandoff: true,
  },
  checkpointing: {
    providerCanRollbackConversation: true,
    providerRollbackReturnsSnapshot: true,
  },
  identity: {
    nativeThreadIds: "strong",
  },
  runtimePolicy: {
    enforcement: "native",
  },
} satisfies OrchestrationV2ProviderCapabilities;

export const AcpProviderCapabilitiesV2 = {
  sessions: {
    supportsMultipleProviderThreadsPerSession: false,
    supportsModelSwitchInSession: false,
    supportsProviderSwitchingViaHandoff: true,
    supportsRuntimeModeSwitchInSession: false,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canRollbackThread: true,
    canForkThread: false,
    canForkFromTurn: false,
  },
  turns: {
    exposesNativeTurnId: false,
    supportsInterrupt: true,
    supportsNativeResume: false,
    supportsActiveSteering: false,
    supportsQueuedMessages: true,
  },
  tools: { supportsBackgroundWait: false },
  planning: {
    supportsStructuredQuestions: true,
  },
  context: {
    acceptsSyntheticUserContext: true,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: true,
    supportsFullThreadHandoff: true,
  },
  checkpointing: {
    providerCanRollbackConversation: false,
    providerRollbackReturnsSnapshot: true,
  },
  identity: {
    nativeThreadIds: "strong",
  },
  runtimePolicy: {
    enforcement: "client-boundary",
  },
} satisfies OrchestrationV2ProviderCapabilities;

export const GrokProviderCapabilitiesV2 = {
  ...AcpProviderCapabilitiesV2,
  sessions: {
    ...AcpProviderCapabilitiesV2.sessions,
    supportsModelSwitchInSession: true,
    supportsRuntimeModeSwitchInSession: false,
  },
  threads: {
    ...AcpProviderCapabilitiesV2.threads,
    canForkThread: false,
    canForkFromTurn: false,
  },
  turns: {
    ...AcpProviderCapabilitiesV2.turns,
    supportsActiveSteering: true,
    activeSteeringInterruptsTools: false,
  },
} satisfies OrchestrationV2ProviderCapabilities;

export function normalizeCodexThreadLoadModelSelection(selection: ModelSelection): ModelSelection {
  const { options, ...rest } = selection;
  const loadOptions = options?.filter((option) => option.id !== "reasoningEffort");
  return { ...rest, ...(loadOptions?.length ? { options: loadOptions } : {}) };
}

export function canReuseCodexContextUsage(previous: ModelSelection, next: ModelSelection): boolean {
  return modelSelectionsEqual(
    {
      ...previous,
      options: (previous.options ?? []).filter((option) => option.id !== "reasoningEffort"),
    },
    { ...next, options: (next.options ?? []).filter((option) => option.id !== "reasoningEffort") },
  );
}
