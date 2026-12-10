/**
 * Shared internal state types, capabilities, and status helpers for the temporary
 * `LegacyProviderAdapterBridge`.
 *
 * Removal gate: delete alongside `LegacyProviderAdapterBridge.ts` once
 * `apps/server/src/execution/engine` is removed.
 */
import type {
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2RuntimeRequest,
} from "@exodus/contracts/execution";
import type {
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import type * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";

import type { AgentRuntimeSession } from "../../AgentRuntimeProtocol.ts";
import type * as ProviderAdapter from "../ProviderAdapter.ts";

export interface TrackedTool {
  readonly itemId: TurnItemId;
  readonly nodeId: NodeId;
  readonly parentItemId: TurnItemId | null;
  readonly ordinal: number;
  readonly toolName: string;
  readonly args: unknown;
  readonly startedAt: DateTime.Utc;
}

export interface TrackedContent {
  readonly itemId: TurnItemId;
  readonly nodeId: NodeId;
  readonly messageId: MessageId;
  readonly ordinal: number;
  readonly kind: "text" | "reasoning";
  text: string;
  readonly startedAt: DateTime.Utc;
}

export interface TrackedRequest {
  readonly itemId: TurnItemId;
  readonly nodeId: NodeId;
  readonly runtimeRequestId: RuntimeRequestId;
  readonly method: "select" | "confirm" | "input" | "editor" | "ask_user";
  readonly kind: OrchestrationV2RuntimeRequest["kind"];
  readonly ordinal: number;
  readonly createdAt: DateTime.Utc;
}

export interface BridgeTurnContext {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly runOrdinal: number;
  readonly attemptId: RunAttemptId;
  readonly rootNodeId: NodeId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly providerTurn: OrchestrationV2ProviderTurn;
  readonly startedAt: DateTime.Utc;
  readonly toolItems: Map<string, TrackedTool>;
  readonly contentItems: Map<number, TrackedContent>;
  readonly requests: Map<string, TrackedRequest>;
  nextItemOrdinal: number;
  compactionItem?:
    | {
        readonly itemId: TurnItemId;
        readonly nodeId: NodeId;
        readonly ordinal: number;
        readonly startedAt: DateTime.Utc;
      }
    | undefined;
}

export interface BridgeMutableState {
  readonly fallbackAppThreadId: ThreadId;
  readonly fallbackSessionId: ProviderSessionId;
  activeThread: OrchestrationV2ProviderThread | null;
  activeTurn: BridgeTurnContext | null;
  sessionEntity: OrchestrationV2ProviderSession;
  readonly sessionEntityRef: Ref.Ref<OrchestrationV2ProviderSession>;
  readonly pendingRequests: Map<string, TrackedRequest>;
  currentRuntime: {
    session: AgentRuntimeSession;
    scope: Scope.Closeable;
    forwarder: Fiber.Fiber<void, never>;
  } | null;
}

export type EmitEvent = (ev: ProviderAdapter.ProviderAdapterV2Event) => Effect.Effect<void>;

export const isRecord = (u: unknown): u is Record<string, unknown> =>
  typeof u === "object" && u !== null && !Array.isArray(u);

export const publishSessionStatus = Effect.fn("LegacyBridge.publishSessionStatus")(function* (
  driver: ProviderDriverKind,
  state: BridgeMutableState,
  emit: EmitEvent,
  patch: (cur: OrchestrationV2ProviderSession) => OrchestrationV2ProviderSession,
) {
  const updated = yield* Ref.modify(state.sessionEntityRef, (cur) => {
    const next = patch(cur);
    if (Equal.equals(cur, next)) return [null, cur] as const;
    state.sessionEntity = next;
    return [next, next] as const;
  });
  if (updated !== null)
    yield* emit({ type: "provider_session.updated", driver, providerSession: updated });
});

export const applyBridgeExtensionStatus = (
  statuses: ReadonlyArray<{ readonly key: string; readonly text: string }>,
  key: string,
  text: string,
) => {
  const index = statuses.findIndex((s) => s.key === key);
  if (index < 0 ? text.length === 0 || statuses.length >= 32 : statuses[index]?.text === text)
    return null;
  if (index < 0) return [...statuses, { key, text }];
  return text.length === 0
    ? [...statuses.slice(0, index), ...statuses.slice(index + 1)]
    : statuses.map((s, i) => (i === index ? { key, text } : s));
};

export const DEFAULT_CAPABILITIES: OrchestrationV2ProviderCapabilities = {
  runtimePolicy: { enforcement: "client-boundary" },
  sessions: {
    supportsMultipleProviderThreadsPerSession: false,
    supportsModelSwitchInSession: true,
    supportsProviderSwitchingViaHandoff: true,
    supportsRuntimeModeSwitchInSession: false,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canCreateEmptyThread: true,
    canReadThreadSnapshot: true,
    canRollbackThread: true,
    canForkThread: true,
    canForkFromTurn: true,
    canForkFromSubagentThread: false,
    exposesNativeThreadId: true,
  },
  turns: {
    exposesNativeTurnId: false,
    emitsTurnStarted: true,
    emitsTurnCompleted: true,
    supportsInterrupt: true,
    supportsNativeResume: false,
    supportsActiveSteering: true,
    supportsSteeringByInterruptRestart: false,
    supportsQueuedMessages: true,
    terminalStatusQuality: "strong",
  },
  streaming: {
    streamsAssistantText: true,
    streamsReasoning: true,
    streamsToolOutput: true,
    streamsPlanText: false,
    emitsMessageCompleted: true,
  },
  tools: {
    exposesToolItemIds: true,
    emitsToolStarted: true,
    emitsToolCompleted: true,
    emitsToolOutput: true,
    supportsMcpTools: true,
    supportsDynamicToolCallbacks: false,
  },
  approvals: {
    supportsCommandApproval: true,
    supportsFileReadApproval: false,
    supportsFileChangeApproval: true,
    supportsApplyPatchApproval: false,
    approvalsHaveNativeRequestIds: true,
    approvalCallbacksAreLiveOnly: true,
    approvalsCanOriginateFromSubagents: false,
  },
  planning: {
    emitsPlanUpdated: false,
    emitsTodoList: false,
    emitsProposedPlan: false,
    supportsStructuredQuestions: true,
    planDeltasHaveItemIds: false,
  },
  subagents: {
    supportsSubagents: true,
    exposesSubagentThreadIds: false,
    emitsSubagentLifecycle: true,
    canWaitForSubagents: false,
    canCloseSubagents: false,
    canForkSubagentThread: false,
  },
  context: {
    acceptsSystemContext: false,
    acceptsDeveloperContext: false,
    acceptsSyntheticUserContext: true,
    canGenerateSummaries: false,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: true,
    supportsFullThreadHandoff: true,
    maxRecommendedHandoffChars: null,
  },
  checkpointing: {
    appCanCheckpointFilesystem: true,
    supportsNestedCheckpointScopes: false,
    providerCanRollbackConversation: true,
    providerRollbackReturnsSnapshot: true,
    providerCanReadConversationSnapshot: true,
  },
  identity: {
    nativeThreadIds: "strong",
    nativeTurnIds: "weak",
    nativeItemIds: "strong",
    nativeRequestIds: "strong",
  },
};
