import {
  isOrchestrationV2WorkActive,
  type ModelSelection,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2AppThread,
  type OrchestrationV2PromptSuggestion,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import {
  ProviderInstanceId,
  ProviderSessionId,
  type ThreadId,
  type ProviderThreadId,
  type ProviderTurnId,
} from "@exodus/contracts/protocol/identity";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";
import { ProviderWorkspaceMissingError } from "../../../provider/registry/Errors.ts";
import { ProviderAdapterEventStreamError } from "../../policy/runtime/providerRuntimeErrors.ts";
import type { ProviderAdapterV2Event } from "../../policy/runtime/providerRuntimeEvents.ts";
import type {
  ProtectedProviderExecution,
  ProviderAdapterV2RuntimePolicy,
  ProviderAdapterV2SessionRuntime,
} from "../../policy/runtime/providerRuntimeTypes.ts";
import * as Pool from "../idleSessionPool.ts";
import type { CompactIdleThread } from "../IdleCompactionSession.ts";
import type { LiveSessionEntry } from "../liveSessionEntry.ts";
import { ProviderSessionReleaseReason } from "../sessionReleaseReconciliation.ts";

export const DEFAULT_MAX_IDLE_PIN_MS = 4 * 60 * 60 * 1000;
export const RELEASE_SCOPE_CLOSE_TIMEOUT_MS = 30 * 1000;
/** Past adapters' own 10 s stop fallbacks, so they settle first when the provider answers at all. */
export const PROVIDER_INTERRUPT_TIMEOUT_MS = 15 * 1000;

const busyTurnPrefix = (providerThreadId: ProviderThreadId) => `${providerThreadId}#`;
export const busyTurnKey = (providerThreadId: ProviderThreadId, runOrdinal: number) =>
  `${busyTurnPrefix(providerThreadId)}${runOrdinal}`;
export interface OwnBusyTurns {
  readonly providerThreadIds: ReadonlyArray<ProviderThreadId>;
  readonly throughRunOrdinal: number;
}
export const isOwnBusyTurn = (turnKey: string, own: OwnBusyTurns) =>
  own.providerThreadIds.some((id) => {
    const prefix = busyTurnPrefix(id);
    return (
      turnKey.startsWith(prefix) && Number(turnKey.slice(prefix.length)) <= own.throughRunOrdinal
    );
  });
export const UNLOAD_THREAD_TIMEOUT_MS = 10 * 1000;
// Providers can announce a retry and never resume. Longer than any adapter's own stall handling.
export const PROVIDER_RETRY_STALL_TIMEOUT = Duration.minutes(15);
export type ProviderErrorItem = Extract<OrchestrationV2TurnItem, { readonly type: "error" }>;
export type ProviderRetryItem = ProviderErrorItem & {
  readonly providerTurnId: ProviderTurnId;
  readonly providerThreadId: ProviderThreadId;
  readonly retry: NonNullable<ProviderErrorItem["retry"]>;
};
/** Suggestions outlive their sessions, so keep only the most recently updated threads. */
export const MAX_PROMPT_SUGGESTIONS = 256;
export const WORKING_RUN_STATUSES: ReadonlySet<string> = new Set([
  "preparing",
  "starting",
  "running",
  "waiting",
]);

/** Matches planDelegatedCompletionDelivery: true while a delegated task's result still wakes the thread. */
export const delegatedTaskWillWake = (records: {
  readonly thread: Pick<OrchestrationV2AppThread, "archivedAt" | "deletedAt">;
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "delegatedCompletion">>;
  readonly subagents: ReadonlyArray<
    Pick<OrchestrationV2Subagent, "origin" | "status" | "runId" | "completionDelivery">
  >;
}): boolean =>
  records.thread.archivedAt === null &&
  records.thread.deletedAt === null &&
  records.subagents.some((task) => {
    const run = records.runs.find((candidate) => candidate.id === task.runId);
    const delivery = task.completionDelivery?.state;
    return (
      task.origin === "app_owned" &&
      isOrchestrationV2WorkActive(task.status) &&
      run !== undefined &&
      (run.delegatedCompletion?.disposition ?? "open") === "open" &&
      delivery !== "acknowledged" &&
      delivery !== "delivered" &&
      delivery !== "disposed"
    );
  });

export class ProviderSessionOpenError extends Schema.TaggedError<ProviderSessionOpenError>()(
  "ProviderSessionOpenError",
  {
    instanceId: ProviderInstanceId,
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to open provider instance ${this.instanceId} session ${this.providerSessionId}.`;
  }
}

export class ProviderSessionLookupError extends Schema.TaggedError<ProviderSessionLookupError>()(
  "ProviderSessionLookupError",
  {
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to look up provider session ${this.providerSessionId}.`;
  }
}

export class ProviderSessionCloseError extends Schema.TaggedError<ProviderSessionCloseError>()(
  "ProviderSessionCloseError",
  {
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to close provider session ${this.providerSessionId}.`;
  }
}

export class ProviderSessionReleaseError extends Schema.TaggedError<ProviderSessionReleaseError>()(
  "ProviderSessionReleaseError",
  {
    providerSessionId: ProviderSessionId,
    reason: ProviderSessionReleaseReason,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to release provider session ${this.providerSessionId}.`;
  }
}

export class ProviderSessionActivityError extends Schema.TaggedError<ProviderSessionActivityError>()(
  "ProviderSessionActivityError",
  {
    providerSessionId: ProviderSessionId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to update provider session activity for ${this.providerSessionId}.`;
  }
}

export const ProviderSessionManagerV2Error = Schema.Union([
  ProviderSessionOpenError,
  ProviderWorkspaceMissingError,
  ProviderSessionLookupError,
  ProviderSessionCloseError,
  ProviderSessionReleaseError,
  ProviderSessionActivityError,
]);
export type ProviderSessionManagerV2Error = typeof ProviderSessionManagerV2Error.Type;

export interface ProviderSessionManagerV2Shape {
  readonly shutdown: Effect.Effect<void>;
  readonly open: (input: {
    readonly threadId: ThreadId;
    readonly providerSessionId: ProviderSessionId;
    readonly modelSelection: ModelSelection;
    readonly runtimePolicy: ProviderAdapterV2RuntimePolicy;
    readonly execution?: ProtectedProviderExecution;
    readonly resumeFromSession?: OrchestrationV2ProviderSession;
    readonly initialNativeThreadId?: string;
    readonly initialProviderItemIdentityVersion?: 2;
    readonly sessionIdleClass?: Pool.SessionIdleClass;
  }) => Effect.Effect<ProviderAdapterV2SessionRuntime, ProviderSessionManagerV2Error>;
  readonly get: (
    providerSessionId: ProviderSessionId,
  ) => Effect.Effect<Option.Option<ProviderAdapterV2SessionRuntime>, ProviderSessionManagerV2Error>;
  readonly compactIdleThread?: CompactIdleThread;
  readonly setCompactionState?: (
    input: { readonly providerSessionId: ProviderSessionId } & Pool.CompactionStatePatch,
  ) => Effect.Effect<void>;
  readonly setSessionIdleClass?: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly sessionIdleClass: Pool.SessionIdleClass;
  }) => Effect.Effect<void>;
  readonly reclaimIdleSessions?: (input?: {
    readonly preserveProviderSessionId?: ProviderSessionId;
  }) => Effect.Effect<ReadonlyArray<Pool.IdleSessionEvictionPlanItem>>;
  readonly isLive: (providerSessionId: ProviderSessionId) => Effect.Effect<boolean>;
  readonly close: (
    providerSessionId: ProviderSessionId,
  ) => Effect.Effect<void, ProviderSessionManagerV2Error>;
  readonly closeInstance: (
    instanceId: ProviderInstanceId,
  ) => Effect.Effect<void, ProviderSessionManagerV2Error>;
  readonly release: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly reason: ProviderSessionReleaseReason;
    readonly detail?: string;
  }) => Effect.Effect<void, ProviderSessionManagerV2Error>;
  readonly detach: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly detail?: string;
    readonly revokeMcpCredential?: boolean;
  }) => Effect.Effect<void, ProviderSessionManagerV2Error>;
  /**
   * Releases the session unless, at the moment of removal, a turn is busy on it other than one
   * of `ownProviderThreadIds` from a run up to `throughRunOrdinal`. Checked atomically with turn
   * starts. Succeeds with whether it was released.
   */
  readonly releaseUnlessBusy: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly ownProviderThreadIds: ReadonlyArray<ProviderThreadId>;
    readonly throughRunOrdinal: number;
    /** Keeps the session when it succeeds with true, checked atomically with the removal. */
    readonly keepIf?: Effect.Effect<boolean>;
    readonly reason: ProviderSessionReleaseReason;
    readonly detail?: string;
  }) => Effect.Effect<boolean, ProviderSessionManagerV2Error>;
  /**
   * Other threads with a run or background work on this session's shared process; empty when
   * it serves one thread.
   */
  readonly otherWorkingThreads: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
  }) => Effect.Effect<ReadonlyArray<ThreadId>>;
  /**
   * Forgets that the thread has this provider thread loaded, so its next resume reaches the
   * adapter. Leaves the attachment, idle unload and MCP credential alone, unlike detach.
   */
  readonly forgetLoadedProviderThread: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly threadId: ThreadId;
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly modelSelection: ModelSelection;
    readonly runtimePolicy: ProviderAdapterV2RuntimePolicy;
  }) => Effect.Effect<void>;
  /** The thread's latest predicted next prompt, then each replacement. */
  readonly subscribePromptSuggestion: (
    threadId: ThreadId,
  ) => Stream.Stream<OrchestrationV2PromptSuggestion>;
}

export interface ProviderSessionManagerV2LayerOptions extends Pool.IdleSessionPoolOptions {
  readonly maxIdlePinMs?: number;
  readonly configureMcp?: boolean;
}

export const openSessionError = (
  instanceId: ProviderInstanceId,
  providerSessionId: ProviderSessionId,
  cause: unknown,
) => new ProviderSessionOpenError({ instanceId, providerSessionId, cause });

export const eventStreamError = (
  runtime: ProviderAdapterV2SessionRuntime,
  cause: unknown,
  detachedThreadId?: ThreadId,
) =>
  new ProviderAdapterEventStreamError({
    driver: runtime.driver,
    providerSessionId: runtime.providerSessionId,
    raisedByT3: true,
    ...(detachedThreadId === undefined ? {} : { detachedThreadId }),
    cause,
  });

export const mapCloseError = (providerSessionId: ProviderSessionId) =>
  Effect.mapError((cause: unknown) => new ProviderSessionCloseError({ providerSessionId, cause }));

export const mapReleaseError = (
  providerSessionId: ProviderSessionId,
  reason: ProviderSessionReleaseReason,
) =>
  Effect.catchCause((cause: unknown) =>
    Effect.fail(new ProviderSessionReleaseError({ providerSessionId, reason, cause })),
  );

export const withoutMapKey = <K, V>(map: ReadonlyMap<K, V>, key: K): ReadonlyMap<K, V> => {
  const next = new Map(map);
  next.delete(key);
  return next;
};

export function sessionScopedArtifactThreadId(event: ProviderAdapterV2Event): ThreadId | undefined {
  switch (event.type) {
    case "provider_thread.updated":
      return event.sessionScoped === true
        ? (event.providerThread.appThreadId ?? undefined)
        : undefined;
    case "runtime_request.updated":
      return event.runtimeRequest.providerTurnId === null ? event.threadId : undefined;
    case "node.updated":
      return event.node.runId === null && event.node.runtimeRequestId !== null
        ? event.node.threadId
        : undefined;
    case "turn_item.updated":
      if (event.turnItem.type === "command_execution")
        return event.sessionScoped === true ? event.turnItem.threadId : undefined;
      return event.turnItem.runId === null &&
        (event.turnItem.type === "approval_request" || event.turnItem.type === "user_input_request")
        ? event.turnItem.threadId
        : undefined;
    default:
      return undefined;
  }
}

export interface PreparedMcpCredential {
  readonly mcpCredentialId: string | undefined;
  readonly issued: boolean;
}
export const hasBusyTurn = (entry: LiveSessionEntry, providerThreadId: ProviderThreadId) => {
  const prefix = busyTurnPrefix(providerThreadId);
  for (const turnKey of entry.busyTurns) {
    if (turnKey.startsWith(prefix)) return true;
  }
  return false;
};
