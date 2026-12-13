/**
 * Shared internal state types and status helpers for the engine-local
 * `AgentRuntimeSession` bridge.
 */
import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type {
  MessageId,
  NodeId,
  ProviderDriverKind,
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

import type {
  AgentRuntimeSession,
  AgentRuntimeSessionError,
} from "@exodus/provider-core/server/AgentRuntimeProtocol";
import type { RuntimeTurnOwner } from "../../../binding/RuntimeTurnOwner.ts";
import type { ProviderAdapterV2Event } from "../../policy/runtime/providerRuntimeEvents.ts";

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
  readonly runtimeRequestId: RuntimeRequestId;
  readonly method: "select" | "confirm" | "input" | "editor" | "ask_user";
  readonly kind: OrchestrationV2RuntimeRequest["kind"];
  readonly createdAt: DateTime.Utc;
  readonly node: OrchestrationV2ExecutionNode;
  readonly turnItem?: OrchestrationV2TurnItem | undefined;
}

export interface BridgeTurnContext {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly runOrdinal: number;
  readonly rootNodeId: NodeId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly providerTurn: OrchestrationV2ProviderTurn;
  readonly toolItems: Map<string, TrackedTool>;
  readonly contentItems: Map<number, TrackedContent>;
  nextItemOrdinal: number;
  abortRequested?: boolean | undefined;
  compactionItem?:
    | {
        readonly manual: boolean;
        readonly itemId: TurnItemId;
        readonly nodeId: NodeId;
        readonly ordinal: number;
        readonly startedAt: DateTime.Utc;
        turnItem?: Extract<OrchestrationV2TurnItem, { readonly type: "compaction" }> | undefined;
      }
    | undefined;
}

export interface BridgeMutableState {
  activeThread: OrchestrationV2ProviderThread | null;
  stopRequested: boolean;
  readonly endEvents?: (() => Effect.Effect<void>) | undefined;
  sessionEntity: OrchestrationV2ProviderSession;
  readonly sessionEntityRef: Ref.Ref<OrchestrationV2ProviderSession>;
  currentRuntime: {
    readonly owner: TurnOwner;
    session: AgentRuntimeSession;
    scope: Scope.Closeable;
    forwarder: Fiber.Fiber<void, never>;
  } | null;
}

export type EmitEvent = (ev: ProviderAdapterV2Event) => Effect.Effect<void>;

export type TurnOwner = RuntimeTurnOwner<BridgeTurnContext, TrackedRequest>;

export const isRecord = (u: unknown): u is Record<string, unknown> =>
  typeof u === "object" && u !== null && !Array.isArray(u);

export const publishSessionStatus = Effect.fn("AgentRuntimeBridge.publishSessionStatus")(function* (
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

export type { AgentRuntimeSessionError };
