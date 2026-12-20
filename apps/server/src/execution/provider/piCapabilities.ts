import type { ModelSelection, ExecutionProviderCapabilities } from "@exodus/contracts/execution";
import { modelSelectionsEqual } from "@exodus/shared/model";

export interface ProviderSelectionTransitionInput {
  readonly current: ModelSelection;
  readonly target: ModelSelection;
  readonly sessionCapabilities: ExecutionProviderCapabilities;
}

export type ProviderSelectionTransitionPlan =
  | { readonly type: "apply_on_next_turn" }
  | { readonly type: "restart_session" }
  | { readonly type: "create_with_handoff" }
  | { readonly type: "reject"; readonly reason: string };

export function turnScopedSelectionTransition(
  input: ProviderSelectionTransitionInput,
): ProviderSelectionTransitionPlan {
  if (
    !modelSelectionsEqual(input.current, input.target) &&
    !input.sessionCapabilities.sessions.supportsModelSwitchInSession
  ) {
    return { type: "restart_session" };
  }
  return { type: "apply_on_next_turn" };
}

/** Canonical runtime capability profile for Pi sessions. */
export const PI_PROVIDER_CAPABILITIES: ExecutionProviderCapabilities = {
  runtimePolicy: { enforcement: "client-boundary" },
  sessions: {
    supportsModelSwitchInSession: true,
    supportsProviderSwitchingViaHandoff: true,
    supportsRuntimeModeSwitchInSession: false,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canRollbackThread: true,
    canForkThread: true,
    canForkFromTurn: true,
  },
  turns: {
    exposesNativeTurnId: false,
    supportsInterrupt: true,
    supportsActiveSteering: true,
    supportsQueuedMessages: true,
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
};
