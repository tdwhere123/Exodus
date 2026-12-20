import type {
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RunAttemptId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ProviderFailure,
  OrchestrationV2ProviderRetry,
  OrchestrationV2ProviderRef,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type { AgentRuntimeEvent } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import type * as DateTime from "effect/DateTime";

// In-process events receive their host identity once. The runtime protocol owns
// the payload. Validation of persisted records belongs to the domain commit.
type Native<K extends AgentRuntimeEvent["type"]> = Extract<AgentRuntimeEvent, { type: K }>;

interface TurnOwner {
  readonly driver: ProviderDriverKind;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly rootNodeId: NodeId;
  readonly providerThreadId: ProviderThreadId;
  readonly providerTurnId: ProviderTurnId;
}

interface Positioned extends TurnOwner {
  readonly ordinal: number;
  readonly startedAt: DateTime.Utc;
}

interface Interaction {
  readonly driver: ProviderDriverKind;
  readonly threadId: ThreadId;
  readonly runId: RunId | null;
  readonly rootNodeId: NodeId;
  readonly providerThreadId: ProviderThreadId | null;
  readonly providerTurnId: ProviderTurnId | null;
  readonly providerSessionId: ProviderSessionId;
  readonly runtimeRequestId: RuntimeRequestId;
  readonly itemId: TurnItemId | null;
  readonly nodeId: NodeId;
  readonly ordinal: number;
  readonly request: Native<"interaction.requested">;
}

type Settlement = {
  readonly type: "turn.settled";
  readonly driver: ProviderDriverKind;
  readonly providerThreadId: ProviderThreadId;
  readonly providerTurnId: ProviderTurnId;
  readonly runOrdinal: number;
  readonly threadDisposition: "reusable" | "broken";
  /** The request was dropped before native history persisted it. */
  readonly promptDropped?: true | undefined;
  readonly retainedRuntimeRequestIds?: readonly RuntimeRequestId[] | undefined;
} & (
  | {
      readonly outcome: Exclude<Native<"turn.settled">["outcome"], "failed">;
      readonly failure: null;
      readonly reason?: string | undefined;
    }
  | {
      readonly outcome: "failed";
      readonly failureItemOrdinal: number;
      readonly failure: OrchestrationV2ProviderFailure;
      readonly retry?: OrchestrationV2ProviderRetry | undefined;
      readonly retryStartedAt?: DateTime.Utc | undefined;
    }
) &
  // Host failures and handoffs cannot invent a native history snapshot.
  (
    | { readonly origin: "host" }
    | (Native<"turn.settled"> & {
        readonly origin: "native";
        readonly providerThread: OrchestrationV2ProviderThread;
        readonly rootNodeId: NodeId;
        readonly attemptId: RunAttemptId;
        readonly providerTurnOrdinal: number;
        readonly startedAt: DateTime.Utc;
        readonly failureItemOrdinal: number;
      })
  );

export type RuntimeRunEvent =
  // Admission exposes Stop ownership before dispatch. The native ACK confirms the same turn.
  | (TurnOwner & {
      readonly type: "turn.admitted";
      readonly attemptId: RunAttemptId;
      readonly turnId: string;
      readonly timestamp: DateTime.Utc;
      readonly providerTurnOrdinal: number;
      readonly startedAt: DateTime.Utc;
      readonly nativeThreadRef?: OrchestrationV2ProviderRef | undefined;
    })
  | (TurnOwner & Native<"turn.started"> & { readonly attemptId: RunAttemptId })
  | (Positioned & Native<"content.delta" | "content.completed">)
  | (Positioned &
      Native<"tool.started" | "tool.completed"> & {
        readonly itemId: TurnItemId;
        readonly nodeId: NodeId;
        readonly parentItemId: TurnItemId | null;
        readonly args: unknown;
        readonly interrupted: boolean;
      })
  | (Positioned & {
      readonly itemId: TurnItemId;
      readonly nodeId: NodeId;
      readonly nativeId: string;
    } & (
        | Native<"compaction.started">
        | (Native<"compaction.completed"> & {
            readonly contextUsage?:
              | { readonly usedTokens: number; readonly timestamp: DateTime.Utc }
              | undefined;
          })
      ))
  | (Interaction & Pick<Native<"interaction.requested">, "type" | "timestamp">)
  | (Interaction & Pick<Native<"interaction.resolved">, "type" | "timestamp" | "origin" | "status">)
  | Settlement
  | {
      readonly type: "steer.updated";
      readonly driver: ProviderDriverKind;
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly messageId: MessageId;
      readonly status: "pending" | "completed" | "cancelled";
    };

type SessionStatus = { readonly type: "session.status" } & Pick<
  OrchestrationV2ProviderSession,
  "status" | "extensionStatuses" | "updatedAt" | "lastError"
>;
export type RuntimeSessionEvent = RuntimeRunEvent | SessionStatus;

// Identity and capabilities belong to the opened session, never to an update.
export function sessionStatusEvent({
  status,
  extensionStatuses,
  updatedAt,
  lastError,
}: OrchestrationV2ProviderSession) {
  return {
    type: "session.status",
    status,
    extensionStatuses,
    updatedAt,
    lastError,
  } as const satisfies SessionStatus;
}

export function applySessionStatus(
  session: OrchestrationV2ProviderSession,
  { status, extensionStatuses, updatedAt, lastError }: SessionStatus,
): OrchestrationV2ProviderSession {
  return { ...session, status, extensionStatuses, updatedAt, lastError };
}

// Only these tools are interrupted when their provider process exits.
export const processBoundToolCallTypes: ReadonlyArray<OrchestrationV2TurnItem["type"]> = [
  "command_execution",
  "dynamic_tool",
];
