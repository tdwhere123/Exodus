import { AgentScope } from "@exodus/shared/AgentScope";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import { resolveProjectSettings } from "@exodus/shared/projectSettings";
import {
  CommandId,
  isOrchestrationV2WorkActive,
  ModelSelection,
  type OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderSession,
  type OrchestrationV2PromptSuggestion,
  type OrchestrationV2RestartCancelledBackgroundWork as Work,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
  type OrchestrationV2Subagent,
  ProviderInstanceId,
  ProviderSessionId,
  type RunId,
  ThreadId,
  type OrchestrationV2TurnItem,
  type ProviderThreadId,
  type ProviderTurnId,
} from "@exodus/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { normalizeModelMetricLabel } from "../../observability/Attributes.ts";
import {
  providerSessionsTotal,
  providerTurnDuration,
  providerTurnsTotal,
  withMetrics,
} from "../../observability/Metrics.ts";
import { ProviderWorkspaceMissingError } from "../../provider/registry/Errors.ts";
import * as ProviderInstallationGate from "../../provider/installation/ProviderInstallationGate.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import * as ServerSettings from "../../settings/serverSettings.ts";
import * as McpSessionRegistry from "../../mcp/McpSessionRegistry.ts";
import type { McpCapability } from "../../mcp/McpInvocationContext.ts";
import type { ExecutionRunIdentity } from "@exodus/provider-core/server/mcpSession";
import * as SourceAuthorization from "../../exodus/authorization/SourceAuthorization.ts";
import * as EffectOutbox from "../journal/EffectOutbox.ts";
import * as EventSink from "../commit/EventSink.ts";
import {
  awaitingProviderThreadId,
  cancelledRosterTaskWork,
  cancelledTurnItemWork,
  latestStartedRun,
  mergeRestartCancelledBackgroundWork,
} from "../policy/messages/RestartBackgroundNote.ts";
import * as CommandOutputHub from "./CommandOutputHub.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as ProviderEventIngestor from "../commit/ProviderEventIngestor.ts";
import * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import { makeProviderFailure } from "@exodus/provider-core/server/failure";
import {
  endOrphanedNativeSubagent,
  endRunlessRootTurns,
} from "@exodus/provider-core/server/subagentProjection";
import * as HostResources from "../../resourceTelemetry/HostResources.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as Pool from "./idleSessionPool.ts";
import {
  cancelIdleFiber,
  makeIdleCompactionSession,
  observeSessionActivity as observeActivity,
  sessionKey,
  type CompactIdleThread,
} from "./IdleCompactionSession.ts";
import * as ProjectionStore from "../projection/ProjectionStore.ts";

const DEFAULT_MAX_IDLE_PIN_MS = 4 * 60 * 60 * 1000;
const RELEASE_SCOPE_CLOSE_TIMEOUT_MS = 30 * 1000;
/** Past adapters' own 10 s stop fallbacks, so they settle first when the provider answers at all. */
export const PROVIDER_INTERRUPT_TIMEOUT_MS = 15 * 1000;

const busyTurnPrefix = (providerThreadId: ProviderThreadId) => `${providerThreadId}#`;
const busyTurnKey = (providerThreadId: ProviderThreadId, runOrdinal: number) =>
  `${busyTurnPrefix(providerThreadId)}${runOrdinal}`;
interface OwnBusyTurns {
  readonly providerThreadIds: ReadonlyArray<ProviderThreadId>;
  readonly throughRunOrdinal: number;
}
const isOwnBusyTurn = (turnKey: string, own: OwnBusyTurns) =>
  own.providerThreadIds.some((id) => {
    const prefix = busyTurnPrefix(id);
    return (
      turnKey.startsWith(prefix) && Number(turnKey.slice(prefix.length)) <= own.throughRunOrdinal
    );
  });
const UNLOAD_THREAD_TIMEOUT_MS = 10 * 1000;
// Providers can announce a retry and never resume. Longer than any adapter's own stall handling.
const PROVIDER_RETRY_STALL_TIMEOUT = Duration.minutes(15);
type ProviderErrorItem = Extract<OrchestrationV2TurnItem, { readonly type: "error" }>;
type ProviderRetryItem = ProviderErrorItem & {
  readonly providerTurnId: ProviderTurnId;
  readonly providerThreadId: ProviderThreadId;
  readonly retry: NonNullable<ProviderErrorItem["retry"]>;
};
/** Suggestions outlive their sessions, so keep only the most recently updated threads. */
const MAX_PROMPT_SUGGESTIONS = 256;
const WORKING_RUN_STATUSES: ReadonlySet<string> = new Set([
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

export const ProviderSessionReleaseReason = Schema.Literals([
  "idle_timeout",
  "runtime_error",
  "manual_shutdown",
  "server_shutdown",
]);
export type ProviderSessionReleaseReason = typeof ProviderSessionReleaseReason.Type;

// Tool calls that only a live provider process can end.
const releasedToolCallTypes: ReadonlyArray<OrchestrationV2TurnItem["type"]> = [
  "command_execution",
  "dynamic_tool",
];
const lostWorkItemTypes: ReadonlyArray<OrchestrationV2TurnItem["type"]> = [
  ...releasedToolCallTypes,
  "subagent",
];
const lostTurnItemStatuses: ReadonlyArray<OrchestrationV2TurnItem["status"]> = [
  "interrupted",
  "failed",
  "cancelled",
];
const activeTurnItemStatuses: ReadonlyArray<OrchestrationV2TurnItem["status"]> = [
  "pending",
  "running",
  "waiting",
];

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
    readonly runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
    readonly execution?: ProviderAdapter.ProtectedProviderExecution;
    readonly resumeFromSession?: OrchestrationV2ProviderSession;
    readonly initialNativeThreadId?: string;
    readonly initialProviderItemIdentityVersion?: 2;
    readonly sessionIdleClass?: Pool.SessionIdleClass;
  }) => Effect.Effect<
    ProviderAdapter.ProviderAdapterV2SessionRuntime,
    ProviderSessionManagerV2Error
  >;
  readonly get: (
    providerSessionId: ProviderSessionId,
  ) => Effect.Effect<
    Option.Option<ProviderAdapter.ProviderAdapterV2SessionRuntime>,
    ProviderSessionManagerV2Error
  >;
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
    readonly runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
  }) => Effect.Effect<void>;
  /** The thread's latest predicted next prompt, then each replacement. */
  readonly subscribePromptSuggestion: (
    threadId: ThreadId,
  ) => Stream.Stream<OrchestrationV2PromptSuggestion>;
}

export class ProviderSessionManagerV2 extends Context.Service<
  ProviderSessionManagerV2,
  ProviderSessionManagerV2Shape
>()("@exodus/server/orchestration-v2/sessions/ProviderSessionManager/ProviderSessionManagerV2") {}

interface LiveSessionEntry extends Pool.IdleSessionEntryState {
  readonly execution?: ExecutionRunIdentity;
  readonly attachedThreadIds: ReadonlySet<ThreadId>;
  readonly loadedProviderThreadKeyByThread: ReadonlyMap<ThreadId, string>;
  /** null marks an unknown catalog; undefined means MCP refresh is not configured. */
  readonly openedWithLinkedEnvironments: boolean | null | undefined;
  readonly linkedEnvironmentsByThread: ReadonlyMap<ThreadId, boolean | null>;
  /** Scope revocation to recorded credential ids so superseded sessions cannot revoke replacements opened before detach. */
  readonly mcpCredentialIdByThread: ReadonlyMap<ThreadId, string>;
  readonly supportsMultipleProviderThreads: boolean;
  readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
  readonly exposedRuntime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
  readonly eventSubscribers: Ref.Ref<
    ReadonlyMap<number, Queue.Queue<ProviderSessionEventSignal, Cause.Done>>
  >;
  readonly requestEventPermit: Semaphore.Semaphore;
  readonly scope: Scope.Closeable;
  readonly idleGeneration: number;
  readonly busyTurns: ReadonlySet<string>;
  readonly idleFiber: Fiber.Fiber<void, never> | null;
  readonly pinnedSinceMs: number | null;
  /** Keyed by native thread: a fresh session leaves the replaced one to unload on its own timer. */
  readonly idleThreadUnloads: ReadonlyMap<ProviderThreadId, IdleThreadUnload>;
}

interface IdleThreadUnload {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly generation: number;
  readonly fiber: Fiber.Fiber<void, never> | null;
}

type ProviderSessionEventSignal =
  | { readonly type: "event"; readonly event: ProviderAdapter.ProviderAdapterV2Event }
  | {
      readonly type: "failure";
      readonly cause: Cause.Cause<ProviderAdapter.ProviderAdapterV2Error>;
    };

export interface ProviderSessionManagerV2LayerOptions extends Pool.IdleSessionPoolOptions {
  readonly maxIdlePinMs?: number;
  readonly configureMcp?: boolean;
}

const openSessionError = (
  instanceId: ProviderInstanceId,
  providerSessionId: ProviderSessionId,
  cause: unknown,
) => new ProviderSessionOpenError({ instanceId, providerSessionId, cause });

const eventStreamError = (
  runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime,
  cause: unknown,
  detachedThreadId?: ThreadId,
) =>
  new ProviderAdapter.ProviderAdapterEventStreamError({
    driver: runtime.driver,
    providerSessionId: runtime.providerSessionId,
    raisedByT3: true,
    ...(detachedThreadId === undefined ? {} : { detachedThreadId }),
    cause,
  });

const mapCloseError = (providerSessionId: ProviderSessionId) =>
  Effect.mapError((cause: unknown) => new ProviderSessionCloseError({ providerSessionId, cause }));

const mapReleaseError = (
  providerSessionId: ProviderSessionId,
  reason: ProviderSessionReleaseReason,
) =>
  Effect.catchCause((cause: unknown) =>
    Effect.fail(new ProviderSessionReleaseError({ providerSessionId, reason, cause })),
  );

const withoutMapKey = <K, V>(map: ReadonlyMap<K, V>, key: K): ReadonlyMap<K, V> => {
  const next = new Map(map);
  next.delete(key);
  return next;
};
type ReleaseEventBase = {
  readonly threadId: ThreadId;
  readonly driver: OrchestrationV2DomainEvent["driver"];
  readonly occurredAt: DateTime.Utc;
};
type ReleaseNode = Extract<
  OrchestrationV2DomainEvent,
  { readonly type: "node.updated" }
>["payload"];
const releasedRuntimeStatus = (r: ProviderSessionReleaseReason) =>
  r === "runtime_error" ? ("failed" as const) : ("cancelled" as const);
const releasedNodeEvent = (
  id: OrchestrationV2DomainEvent["id"],
  common: ReleaseEventBase,
  node: ReleaseNode,
  status: "failed" | "cancelled" | "interrupted",
): OrchestrationV2DomainEvent => ({
  ...common,
  id,
  type: "node.updated",
  ...(node.runId === null ? {} : { runId: node.runId }),
  nodeId: node.id,
  payload: { ...node, status, completedAt: common.occurredAt },
});
const releasedTurnItemEvent = (
  id: OrchestrationV2DomainEvent["id"],
  common: ReleaseEventBase,
  item: OrchestrationV2TurnItem,
  status: "failed" | "cancelled" | "interrupted",
): OrchestrationV2DomainEvent => ({
  ...common,
  id,
  type: "turn-item.updated",
  ...(item.runId === null ? {} : { runId: item.runId }),
  ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
  payload: { ...item, status, completedAt: common.occurredAt, updatedAt: common.occurredAt },
});

function releaseStatusFor(
  r: ProviderSessionReleaseReason,
): OrchestrationV2ProviderSession["status"] {
  return r === "runtime_error" ? "error" : "stopped";
}
function releasedRuntimeRequestStatusFor(
  r: ProviderSessionReleaseReason,
): OrchestrationV2RuntimeRequest["status"] {
  return r === "manual_shutdown" || r === "server_shutdown" ? "cancelled" : "expired";
}

function sessionScopedArtifactThreadId(
  event: ProviderAdapter.ProviderAdapterV2Event,
): ThreadId | undefined {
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

function providerThreadRuntimeKey(
  providerThread: Parameters<
    ProviderAdapter.ProviderAdapterV2SessionRuntime["resumeThread"]
  >[0]["providerThread"],
): string {
  const nativeThreadRef = providerThread.nativeThreadRef;
  return nativeThreadRef === null
    ? String(providerThread.id)
    : `${nativeThreadRef.driver}:${nativeThreadRef.nativeId}`;
}

function isLoadKeyFor(
  loadKey: string | undefined,
  providerThread: Parameters<typeof providerThreadRuntimeKey>[0],
): boolean {
  return (
    loadKey === undefined ||
    (JSON.parse(loadKey) as { providerThread: string }).providerThread ===
      providerThreadRuntimeKey(providerThread)
  );
}

function providerThreadLoadKey(input: {
  readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
  readonly providerThread: Parameters<
    ProviderAdapter.ProviderAdapterV2SessionRuntime["resumeThread"]
  >[0]["providerThread"];
  readonly modelSelection?: ModelSelection;
  readonly runtimePolicy?: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
}): string {
  const modelSelection =
    input.modelSelection === undefined
      ? undefined
      : (input.runtime.normalizeThreadLoadModelSelection?.(input.modelSelection) ??
        input.modelSelection);
  return JSON.stringify({
    providerThread: providerThreadRuntimeKey(input.providerThread),
    modelSelection: modelSelection ?? null,
    runtimePolicy: input.runtimePolicy ?? null,
  });
}

export const layerWithOptions = (
  options: ProviderSessionManagerV2LayerOptions = {},
): Layer.Layer<
  ProviderSessionManagerV2,
  never,
  | CommandOutputHub.CommandOutputHub
  | EventSink.EventSinkV2
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | McpSessionRegistry.McpSessionRegistry
  | ProjectionStore.ProjectionStoreV2
  | ProviderEventIngestor.ProviderEventIngestorV2
  | ProviderAdapterRegistry.ProviderAdapterRegistryV2
  | ProviderInstallationGate.ProviderInstallationGate
> =>
  Layer.effect(
    ProviderSessionManagerV2,
    Effect.gen(function* () {
      const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
      const fileSystem = yield* FileSystem.FileSystem;
      const mcpSessionRegistry = yield* McpSessionRegistry.McpSessionRegistry;
      const sourceAuthorization = yield* Effect.serviceOption(
        SourceAuthorization.SourceAuthorization,
      );
      const hostResources = yield* Effect.serviceOption(HostResources.HostResources);
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      /** Unreadable settings must preserve explicit browser-access opt-outs. */
      const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
      const projectService = yield* Effect.serviceOption(ProjectService.ProjectService);
      const eventSink = yield* EventSink.EventSinkV2;
      const commandOutput = yield* CommandOutputHub.CommandOutputHub;
      const promptSuggestionStore = yield* SubscriptionRef.make<
        ReadonlyMap<ThreadId, NonNullable<OrchestrationV2PromptSuggestion>>
      >(new Map());
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const providerEventIngestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const agentScope = yield* AgentScope;
      const installationGate = yield* ProviderInstallationGate.ProviderInstallationGate;
      // Labs flag, read live: Codex per turn (its shared session outlives a toggle), Claude per query.
      // Unreadable settings keep it off.
      const promptSuggestionsEnabled = Option.isNone(serverSettings)
        ? Effect.succeed(false)
        : serverSettings.value.getSettings.pipe(
            Effect.map((settings) => settings.promptSuggestionsEnabled),
            Effect.orElseSucceed(() => false),
          );
      const agentAccessSettings = Effect.fn("ProviderSessionManagerV2.agentAccessSettings")(
        function* (threadId: ThreadId) {
          if (Option.isNone(serverSettings)) return { browser: true, device: false };
          return yield* Effect.gen(function* () {
            const settings = yield* serverSettings.value.getSettings;
            const thread = yield* projectionStore.getThread(threadId);
            const overrides = Object.values(settings.projectSettingsOverrides);
            const browserOver = overrides.some((e) => e.enableAgentBrowserAccess !== undefined);
            const deviceOver = overrides.some((e) => e.enableAgentDeviceAccess !== undefined);
            if (browserOver || deviceOver) {
              const project = Option.isSome(projectService)
                ? yield* projectService.value.getById(thread.projectId)
                : Option.none();
              if (Option.isNone(project)) {
                return {
                  browser: browserOver ? false : settings.enableAgentBrowserAccess,
                  device:
                    settings.enableDeviceSupport && !deviceOver && settings.enableAgentDeviceAccess,
                };
              }
            }
            const eff = resolveProjectSettings(settings, thread.projectId).settings;
            return {
              browser: eff.enableAgentBrowserAccess,
              device: settings.enableDeviceSupport && eff.enableAgentDeviceAccess,
            };
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning(
                "Could not resolve agent access; withholding browser and device tools.",
                {
                  threadId,
                  cause,
                },
              ).pipe(Effect.as({ browser: false, device: false })),
            ),
          );
        },
      );
      const readLinkedEnvironments = Effect.gen(function* () {
        if (options.configureMcp === false || Option.isNone(serverSettings)) return undefined;
        return yield* serverSettings.value.getSettings.pipe(
          Effect.map((settings) => settings.linkedEnvironmentsEnabled),
          Effect.orElseSucceed(() => null),
        );
      });
      const layerScope = yield* Effect.scope;
      // Group signals stop providers before restart capture; drop post-signal events so recovery owns that state.
      const shutdownSignal = { received: false };
      const onShutdownSignal = () => {
        shutdownSignal.received = true;
      };
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          process.on("SIGINT", onShutdownSignal);
          process.on("SIGTERM", onShutdownSignal);
        }),
        () =>
          Effect.sync(() => {
            process.off("SIGINT", onShutdownSignal);
            process.off("SIGTERM", onShutdownSignal);
          }),
      );
      const sessions = yield* Ref.make(new Map<string, LiveSessionEntry>());
      // Retry per released entry; reusing ids must not lose cleanup for earlier threads.
      const releaseRecordRetries = yield* FiberSet.make();
      const nextSubscriberId = yield* Ref.make(0);
      const sessionOpen = yield* KeyedLock.make<ProviderSessionId>();
      const threadAttachment = yield* KeyedLock.make<string>();
      const threadAttachmentKey = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
      }) => `${input.providerSessionId}\u0000${input.threadId}`;
      const idlePoolPolicy = Pool.resolveIdleSessionPoolPolicy(options);
      const maxIdlePinMs = Math.max(0, options.maxIdlePinMs ?? DEFAULT_MAX_IDLE_PIN_MS);
      let idleSeq = 0;
      const nextIdleSeq = () => ++idleSeq;
      const skippedCompactionRuns = new Map<ThreadId, RunId | null>();
      const reclaimSemaphore = yield* Semaphore.make(1);
      const readHostMemory = Option.isNone(hostResources)
        ? Effect.succeed(null)
        : hostResources.value.read.pipe(Effect.catchCause(() => Effect.succeed(null)));
      const resolveThreadIdleClass = Effect.fn("ProviderSessionManager.resolveThreadIdleClass")(
        function* (
          threadId: ThreadId,
          explicit?: Pool.SessionIdleClass,
          knownThread?: OrchestrationV2AppThread,
        ): Effect.fn.Return<Pool.SessionIdleClass> {
          if (explicit !== undefined) return explicit;
          const worker =
            Option.isSome(sourceAuthorization) && sourceAuthorization.value.isWorkerThread
              ? yield* sourceAuthorization.value
                  .isWorkerThread(threadId)
                  .pipe(Effect.orElseSucceed(() => false))
              : false;
          if (worker) return "background_worker";
          const records = yield* projectionStore
            .getThreadRecords(threadId, ["runs"], { runStatuses: [], includeLatestRun: true })
            .pipe(Effect.option);
          if (Option.isNone(records)) return Pool.classifyThreadIdleClass({ thread: knownThread });
          const eff = knownThread ?? records.value.thread;
          const base = Pool.classifyThreadIdleClass({ thread: eff });
          if (base !== "interactive") return base;
          const latestRun = records.value.runs.at(-1);
          const msgRec = yield* projectionStore
            .getThreadRecords(threadId, ["messages"], {
              ...(latestRun === undefined ? {} : { messageRunIds: [latestRun.id] }),
              messageRoles: ["user"],
            })
            .pipe(Effect.option);
          return Pool.classifyThreadIdleClass({
            thread: eff,
            hasScheduledTaskMessage: Option.isSome(msgRec)
              ? msgRec.value.messages.some((m) => m.scheduledTaskId !== undefined)
              : false,
          });
        },
      );
      interface PreparedMcpCredential {
        readonly mcpCredentialId: string | undefined;
        readonly issued: boolean;
      }
      /** ACP and OpenCode consume credentials during openSession; reserve them against revocation until publication. */
      const mcpCredentialReservations = new Map<string, number>();
      const adjustMcpReservation = (threadId: ThreadId, mcpCredentialId: string, delta: 1 | -1) => {
        const key = `${threadId}\0${mcpCredentialId}`;
        const next = (mcpCredentialReservations.get(key) ?? 0) + delta;
        if (next <= 0) mcpCredentialReservations.delete(key);
        else mcpCredentialReservations.set(key, next);
      };
      const reserveMcpCredential = (t: ThreadId, id: string) => adjustMcpReservation(t, id, 1);
      const dropMcpCredentialReservation = (t: ThreadId, id: string) =>
        adjustMcpReservation(t, id, -1);
      const isMcpCredentialReserved = (threadId: ThreadId, mcpCredentialId: string) =>
        (mcpCredentialReservations.get(`${threadId}\0${mcpCredentialId}`) ?? 0) > 0;
      const mcpPrepareLock = yield* KeyedLock.make<ThreadId>();
      /** Serialize prepares per thread so concurrent rotations cannot revoke each other's credentials. */
      const prepareMcpSession = (
        threadId: ThreadId,
        providerInstanceId: ProviderInstanceId,
        execution?: ExecutionRunIdentity,
      ): Effect.Effect<PreparedMcpCredential> =>
        options.configureMcp === false
          ? mcpSessions
              .clear(threadId)
              .pipe(Effect.as<PreparedMcpCredential>({ mcpCredentialId: undefined, issued: false }))
          : mcpPrepareLock.withLock(
              threadId,
              Effect.gen(function* () {
                // Live providers build MCP clients once; reuse credentials across workspace handoffs.
                const { browser: browserToolsAvailable, device: deviceToolsAvailable } =
                  yield* agentAccessSettings(threadId);
                const capabilities = new Set<McpCapability>([
                  "orchestration",
                  "worktree",
                  "pull-requests",
                  "issues",
                  ...(browserToolsAvailable ? (["preview"] as const) : []),
                  ...(deviceToolsAvailable ? (["device"] as const) : []),
                ]);
                const backgroundWait = yield* registry.get(providerInstanceId).pipe(
                  Effect.flatMap((adapter) => adapter.getCapabilities()),
                  Effect.map((adapter) => adapter.tools.supportsBackgroundWait === true),
                  Effect.option,
                );
                if (Option.getOrElse(backgroundWait, () => false))
                  capabilities.add("background-wait");
                const subagent = yield* projectionStore.getThread(threadId).pipe(
                  Effect.map((thread) => thread.lineage.relationshipToParent === "subagent"),
                  Effect.orElseSucceed(() => false),
                );
                const existing = yield* mcpSessions.read(threadId);
                if (existing !== undefined) {
                  // Reserve before async validation so release cannot revoke between validation and reservation.
                  reserveMcpCredential(threadId, existing.providerSessionId);
                  const rawToken = existing.authorizationHeader.replace(/^Bearer\s+/, "");
                  // Interrupted resolution must release the reservation before the caller learns of it.
                  const resolved = yield* mcpSessionRegistry
                    .resolve(rawToken)
                    .pipe(
                      Effect.onInterrupt(() =>
                        Effect.sync(() =>
                          dropMcpCredentialReservation(threadId, existing.providerSessionId),
                        ),
                      ),
                    );
                  const ex = resolved?.thread.execution;
                  if (
                    resolved !== undefined &&
                    resolved.thread.threadId === threadId &&
                    resolved.thread.providerInstanceId === providerInstanceId &&
                    ex?.runId === execution?.runId &&
                    ex?.bindingId === execution?.bindingId &&
                    ex?.bindingGeneration === execution?.bindingGeneration &&
                    resolved.capabilities.has("preview") === browserToolsAvailable &&
                    resolved.capabilities.has("device") === deviceToolsAvailable &&
                    // A failed capability read cannot tell that the live credential is wrong.
                    (Option.isNone(backgroundWait) ||
                      resolved.capabilities.has("background-wait") === backgroundWait.value) &&
                    // A credential issued while the lineage read failed is replaced once it works.
                    (resolved.thread.subagent === true) === subagent
                  ) {
                    return { mcpCredentialId: existing.providerSessionId, issued: false };
                  }
                  dropMcpCredentialReservation(threadId, existing.providerSessionId);
                }
                yield* mcpSessionRegistry.revokeThread(threadId);
                const credential = yield* mcpSessionRegistry.issue({
                  threadId,
                  providerInstanceId,
                  browserToolsAvailable,
                  capabilities,
                  subagent,
                  ...(execution === undefined ? {} : { execution }),
                });
                yield* mcpSessions.set({
                  ...credential.config,
                  hasPendingWake: projectionStore
                    .getThreadRecords(threadId, ["runs", "subagents"])
                    .pipe(
                      Effect.map(delegatedTaskWillWake),
                      Effect.orElseSucceed(() => false),
                    ),
                });
                reserveMcpCredential(threadId, credential.config.providerSessionId);
                return { mcpCredentialId: credential.config.providerSessionId, issued: true };
              }),
            );
      const clearMcpSession = (threadId: ThreadId, mcpCredentialId?: string) =>
        mcpCredentialId === undefined
          ? mcpSessionRegistry
              .revokeThread(threadId)
              .pipe(Effect.tap(() => mcpSessions.clear(threadId)))
          : mcpSessionRegistry.revokeProviderSession(mcpCredentialId).pipe(
              Effect.tap(() =>
                Effect.gen(function* () {
                  if ((yield* mcpSessions.read(threadId))?.providerSessionId === mcpCredentialId) {
                    yield* mcpSessions.clear(threadId);
                  }
                }),
              ),
            );

      const subscriberReleaseCleanup = new WeakMap<
        Queue.Queue<ProviderSessionEventSignal, Cause.Done>,
        Effect.Effect<void>
      >();

      const publishToSubscribers = (
        subscribers: Ref.Ref<
          ReadonlyMap<number, Queue.Queue<ProviderSessionEventSignal, Cause.Done>>
        >,
        signal: ProviderSessionEventSignal,
      ) =>
        Ref.get(subscribers).pipe(
          Effect.flatMap((current) =>
            Effect.forEach(current.values(), (queue) => Queue.offer(queue, signal), {
              discard: true,
            }),
          ),
        );

      const drainSubscribers = (
        entry: LiveSessionEntry,
        onQueue: (
          queue: Queue.Queue<ProviderSessionEventSignal, Cause.Done>,
        ) => Effect.Effect<unknown>,
      ) =>
        Ref.getAndSet(entry.eventSubscribers, new Map()).pipe(
          Effect.flatMap((subscribers) =>
            Effect.forEach(subscribers.values(), onQueue, { discard: true }),
          ),
        );

      const failSubscribers = Effect.fn("ProviderSessionManager.failSubscribers")(function* (
        entry: LiveSessionEntry,
        detail: string,
        afterDrain: Effect.Effect<void>,
        cause?: Cause.Cause<ProviderAdapter.ProviderAdapterV2Error>,
        detachedThreadId?: ThreadId,
      ) {
        const signal: ProviderSessionEventSignal = {
          type: "failure",
          cause: cause ?? Cause.fail(eventStreamError(entry.runtime, detail, detachedThreadId)),
        };
        yield* drainSubscribers(entry, (queue) => {
          subscriberReleaseCleanup.set(queue, afterDrain);
          return Queue.offer(queue, signal);
        });
      });

      // Server shutdown interrupts subscribers rather than ending them: a
      // cleanly ended stream without a terminal fails its run, while an
      // interrupted one leaves run settlement to restart recovery.
      const interruptSubscribers = Effect.fn("ProviderSessionManager.interruptSubscribers")(
        (entry: LiveSessionEntry) =>
          drainSubscribers(entry, (queue) =>
            Queue.clear(queue).pipe(Effect.andThen(Queue.interrupt(queue))),
          ),
      );

      // Server shutdown intentionally clears them; a provider-announced Stop
      // must let consumers drain them before the stream completes.
      const endSubscribers = Effect.fn("ProviderSessionManager.endSubscribers")(
        (entry: LiveSessionEntry, afterDrain: Effect.Effect<void>) =>
          drainSubscribers(entry, (queue) => {
            subscriberReleaseCleanup.set(queue, afterDrain);
            return Queue.end(queue);
          }),
      );

      const writeProviderSessionEvents = Effect.fn(
        "ProviderSessionManager.writeProviderSessionEvents",
      )(function* (input: {
        readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
        readonly threadIds: Iterable<ThreadId>;
        readonly type: "provider-session.attached" | "provider-session.updated";
        readonly payload: OrchestrationV2ProviderSession;
      }) {
        const now = yield* DateTime.now;
        const events = yield* Effect.forEach(input.threadIds, (threadId) =>
          idAllocator.allocate
            .event({ threadId, providerSessionId: input.runtime.providerSessionId })
            .pipe(
              Effect.map((id): OrchestrationV2DomainEvent => ({
                id,
                type: input.type,
                threadId,
                driver: input.runtime.driver,
                providerInstanceId: input.runtime.instanceId,
                occurredAt: now,
                payload: input.payload,
              })),
            ),
        );
        if (events.length > 0) yield* eventSink.write({ events });
      });

      const writeReleasedSessionEvents = Effect.fn(
        "ProviderSessionManager.writeReleasedSessionEvents",
      )(function* (input: {
        readonly entry: LiveSessionEntry;
        readonly reason: ProviderSessionReleaseReason;
        readonly detail?: string;
      }) {
        const now = yield* DateTime.now;
        yield* writeProviderSessionEvents({
          runtime: input.entry.runtime,
          threadIds: input.entry.attachedThreadIds,
          type: "provider-session.updated",
          payload: {
            ...input.entry.runtime.providerSession,
            status: releaseStatusFor(input.reason),
            ...(input.entry.runtime.providerSession.extensionStatuses === undefined
              ? {}
              : { extensionStatuses: [] }),
            updatedAt: now,
            lastError:
              input.reason === "runtime_error"
                ? (input.detail ?? "Provider runtime failed.")
                : null,
          },
        });
      });

      // A detach removes its thread before releasing, but that thread's records still need releasing.
      const releasedThreadIds = (input: {
        readonly entry: LiveSessionEntry;
        readonly detachedThreadId?: ThreadId;
      }) => {
        const threadIds = new Set(input.entry.attachedThreadIds);
        if (input.detachedThreadId !== undefined) threadIds.add(input.detachedThreadId);
        return threadIds;
      };

      const writeReleasedRuntimeRequestEvents = Effect.fn(
        "ProviderSessionManager.writeReleasedRuntimeRequestEvents",
      )(function* (input: {
        readonly entry: LiveSessionEntry;
        readonly reason: ProviderSessionReleaseReason;
        readonly releasedAt: DateTime.Utc;
        readonly detachedThreadId?: ThreadId;
      }) {
        const providerSessionId = input.entry.runtime.providerSessionId;
        const now = yield* DateTime.now;
        const status = releasedRuntimeRequestStatusFor(input.reason);
        const reason =
          input.reason === "runtime_error"
            ? "Provider session failed before this runtime request was resolved."
            : "Provider session was closed before this runtime request was resolved.";

        const events: Array<OrchestrationV2DomainEvent> = [];
        for (const threadId of releasedThreadIds(input)) {
          const { runtimeRequests } = yield* projectionStore.getThreadRecords(
            threadId,
            ["runtimeRequests"],
            { runtimeRequestStatuses: ["pending"] },
          );
          const releasedRequests = runtimeRequests.filter(
            (r) =>
              r.status === "pending" &&
              r.responseCapability.type === "live" &&
              r.responseCapability.providerSessionId === providerSessionId &&
              DateTime.isLessThanOrEqualTo(r.createdAt, input.releasedAt) &&
              // Shutdown reconciliation decides which questions can survive the lost callback.
              !(input.reason === "server_shutdown" && r.kind === "user_input"),
          );
          if (releasedRequests.length === 0) continue;
          const records = yield* projectionStore.getThreadRecords(
            threadId,
            ["nodes", "turnItems"],
            {
              nodeIds: releasedRequests.map((r) => r.nodeId),
              turnItemRequestIds: releasedRequests.map((r) => r.id),
              turnItemTypes: ["approval_request", "user_input_request"],
            },
          );
          const base = { threadId, driver: input.entry.runtime.driver, occurredAt: now } as const;
          const nextId = () => idAllocator.allocate.event({ threadId, providerSessionId });
          const terminal = releasedRuntimeStatus(input.reason);
          for (const request of releasedRequests) {
            events.push({
              ...base,
              id: yield* nextId(),
              type: "runtime-request.updated",
              nodeId: request.nodeId,
              payload: {
                ...request,
                status,
                responseCapability: { type: "not_resumable", reason },
                resolvedAt: now,
              },
            });
            const node = records.nodes.find((n) => n.id === request.nodeId);
            if (node !== undefined)
              events.push(releasedNodeEvent(yield* nextId(), base, node, terminal));
            const item = records.turnItems.find(
              (t) =>
                (t.type === "approval_request" || t.type === "user_input_request") &&
                t.requestId === request.id,
            );
            if (item !== undefined)
              events.push(releasedTurnItemEvent(yield* nextId(), base, item, terminal));
          }
        }
        if (events.length > 0) yield* eventSink.write({ events });
      });

      // Read the session's provider threads as soon as it leaves the live map, before a
      // replacement reports its own tasks. Keep OpenCode's background work: its background
      // subagents share a server and can outlive the session.
      const readReleasedProviderThreads = Effect.fn(
        "ProviderSessionManager.readReleasedProviderThreads",
      )(
        function* (input: {
          readonly entry: LiveSessionEntry;
          readonly reason: ProviderSessionReleaseReason;
          readonly detachedThreadId?: ThreadId;
        }) {
          if (
            input.reason === "server_shutdown" ||
            input.entry.runtime.backgroundTasksEndWithProcess !== true
          ) {
            return [];
          }
          const providerSessionId = input.entry.runtime.providerSessionId;
          const released = [];
          for (const threadId of releasedThreadIds(input)) {
            const { providerThreads } = yield* projectionStore.getThreadRecords(threadId, [
              "providerThreads",
            ]);
            const sessionThreads = providerThreads.filter(
              (p) => p.providerSessionId === providerSessionId,
            );
            // Read before subscribers fail: a run's consumer may end this work first.
            const openItems =
              input.reason === "runtime_error" && sessionThreads.length > 0
                ? (yield* projectionStore.getThreadRecords(threadId, ["turnItems"], {
                    turnItemTypes: lostWorkItemTypes,
                    turnItemStatuses: activeTurnItemStatuses,
                  })).turnItems
                : [];
            for (const pt of sessionThreads) {
              const noteLost = input.reason === "runtime_error" && pt.ownerNodeId === null;
              const tasks = pt.pendingBackgroundTasks ?? [];
              released.push({
                threadId,
                providerSessionId,
                providerThreadId: pt.id,
                driver: pt.driver,
                taskIds: new Set(tasks.map((t) => t.taskId)),
                lostTasks: noteLost ? tasks : [],
                lostItems: noteLost
                  ? openItems.filter(
                      (i) =>
                        i.providerThreadId === pt.id &&
                        (i.type !== "subagent" || i.origin === "provider_native"),
                    )
                  : [],
              });
            }
          }
          return released;
        },
        (effect, input) =>
          effect.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.provider-session-release-roster-read-failed", {
                providerSessionId: input.entry.runtime.providerSessionId,
                cause,
              }).pipe(Effect.as([])),
            ),
          ),
      );
      type ReleasedProviderThread = Effect.Success<
        ReturnType<typeof readReleasedProviderThreads>
      >[number];

      // Dead processes cannot report task endings; stale rosters keep threads Waiting.
      const writeReleasedRosterEvents = Effect.fn(
        "ProviderSessionManager.writeReleasedRosterEvents",
      )(function* ({
        threadId,
        providerSessionId,
        providerThreadId,
        taskIds,
      }: ReleasedProviderThread) {
        if (taskIds.size === 0) return;
        for (let attempt = 0; attempt < 3; attempt++) {
          const { providerThreads } = yield* projectionStore.getThreadRecords(threadId, [
            "providerThreads",
          ]);
          const providerThread = providerThreads.find((c) => c.id === providerThreadId);
          const tasks = providerThread?.pendingBackgroundTasks ?? [];
          const remaining = tasks.filter((t) => !taskIds.has(t.taskId));
          if (providerThread === undefined || remaining.length === tasks.length) return;
          const now = yield* DateTime.now;
          const { committed } = yield* eventSink.writeIfProviderThreadUnchanged({
            expected: providerThread,
            events: [
              {
                id: yield* idAllocator.allocate.event({ threadId, providerSessionId }),
                type: "provider-thread.updated",
                threadId,
                driver: providerThread.driver,
                providerInstanceId: providerThread.providerInstanceId,
                occurredAt: now,
                payload: { ...providerThread, pendingBackgroundTasks: remaining, updatedAt: now },
              },
            ],
          });
          if (committed) return;
        }
        yield* Effect.logWarning("orchestration-v2.provider-session-release-roster-conflict", {
          providerSessionId,
          providerThreadId,
        });
      });

      const runReleaseConflictLoop = Effect.fnUntraced(function* <Pending, E1, R1, E2, R2>(
        readPending: Effect.Effect<ReadonlyArray<Pending>, E1, R1>,
        writePass: (pending: ReadonlyArray<Pending>) => Effect.Effect<void, E2, R2>,
        onConflict: (remaining: number) => Effect.Effect<void>,
      ) {
        let pending = yield* readPending;
        for (let pass = 0; pass < 3 && pending.length > 0; pass++) {
          yield* writePass(pending);
          pending = yield* readPending;
        }
        if (pending.length > 0) yield* onConflict(pending.length);
      });

      // Tool calls the dead process started never report an end either, and run finalization
      // keeps them open for a late result. Items started after the release belong to a
      // replacement session.
      const writeReleasedToolCallEvents = Effect.fn(
        "ProviderSessionManager.writeReleasedToolCallEvents",
      )(function* (released: ReleasedProviderThread, releasedAt: DateTime.Utc) {
        const { threadId, providerSessionId, providerThreadId, driver } = released;
        const readCutOff = projectionStore
          .getThreadRecords(threadId, ["turnItems"], {
            turnItemTypes: releasedToolCallTypes,
            turnItemStatuses: activeTurnItemStatuses,
          })
          .pipe(
            Effect.map((projection) =>
              projection.turnItems.filter(
                (item) =>
                  item.providerThreadId === providerThreadId &&
                  DateTime.isLessThanOrEqualTo(item.startedAt ?? item.updatedAt, releasedAt),
              ),
            ),
          );
        // One write per item: a late completion from the dead session's queued events rejects
        // only the interrupt of its own item, and that item then is no longer open. Read again
        // after each pass: queued events can also store more cut-off items.
        const nextId = () => idAllocator.allocate.event({ threadId, providerSessionId });
        yield* runReleaseConflictLoop(
          readCutOff,
          Effect.fnUntraced(function* (pending) {
            const { nodes } = yield* projectionStore.getThreadRecords(threadId, ["nodes"], {
              nodeIds: pending.flatMap((item) => (item.nodeId === null ? [] : [item.nodeId])),
            });
            for (const item of pending) {
              const now = yield* DateTime.now;
              const common = { threadId, driver, occurredAt: now } as const;
              const node = nodes.find((candidate) => candidate.id === item.nodeId);
              const events: Array<OrchestrationV2DomainEvent> = [];
              if (node !== undefined && isOrchestrationV2WorkActive(node.status)) {
                events.push(releasedNodeEvent(yield* nextId(), common, node, "interrupted"));
              }
              events.push(releasedTurnItemEvent(yield* nextId(), common, item, "interrupted"));
              yield* eventSink.writeIfTurnItemUnchanged({ expected: item, events });
            }
          }),
          (openToolCalls) =>
            Effect.logWarning("orchestration-v2.provider-session-release-tool-call-conflict", {
              providerSessionId,
              providerThreadId,
              openToolCalls,
            }),
        );
      });

      // Background native subagents die with the process too, often after their run completed,
      // so run finalization does not end them. One started or resumed after the release belongs
      // to a replacement session.
      const writeReleasedSubagentEvents = Effect.fn(
        "ProviderSessionManager.writeReleasedSubagentEvents",
      )(function* (released: ReleasedProviderThread, releasedAt: DateTime.Utc) {
        const { threadId, providerSessionId, providerThreadId, driver } = released;
        let cachedTurnItems: ReadonlyArray<OrchestrationV2TurnItem> = [];
        const readCutOff = projectionStore
          .getThreadRecords(threadId, ["subagents", "turnItems"], {
            omitSettledSubagents: true,
            turnItemTypes: ["subagent"],
            turnItemStatuses: activeTurnItemStatuses,
          })
          .pipe(
            Effect.map(({ subagents, turnItems }) => {
              cachedTurnItems = turnItems;
              return subagents.filter((subagent) => {
                if (
                  subagent.origin !== "provider_native" ||
                  subagent.driver !== driver ||
                  !isOrchestrationV2WorkActive(subagent.status) ||
                  DateTime.isGreaterThan(subagent.startedAt ?? subagent.updatedAt, releasedAt)
                ) {
                  return false;
                }
                // Record and item are written together; a record without a live item lost its end.
                const item = turnItems.find(
                  (c) => c.type === "subagent" && c.subagentId === subagent.id,
                );
                return item === undefined || item.providerThreadId === providerThreadId;
              });
            }),
          );
        const allocateEventId = () => idAllocator.allocate.event({ threadId, providerSessionId });
        yield* runReleaseConflictLoop(
          readCutOff,
          Effect.fnUntraced(function* (subagents) {
            const { nodes } = yield* projectionStore.getThreadRecords(threadId, ["nodes"], {
              nodeIds: subagents.map((subagent) => subagent.id),
            });
            const projection = { subagents, turnItems: cachedTurnItems, nodes };
            for (const subagent of subagents) {
              const now = yield* DateTime.now;
              const events = yield* endOrphanedNativeSubagent({
                projection,
                subagentId: subagent.id,
                status: "interrupted",
                now,
                emitted: [],
                allocateEventId,
              });
              if (subagent.childThreadId !== null) {
                const child = yield* projectionStore
                  .getThreadRecords(
                    subagent.childThreadId,
                    ["nodes", "providerTurns", "turnItems"],
                    { turnItemRunIds: [null], turnItemStatuses: activeTurnItemStatuses },
                  )
                  .pipe(
                    Effect.catchTags({
                      ProjectionStoreThreadNotFoundError: () => Effect.succeed(null),
                    }),
                  );
                if (child !== null) {
                  events.push(
                    ...(yield* endRunlessRootTurns({
                      threadId: subagent.childThreadId,
                      providerInstanceId: subagent.providerInstanceId,
                      projection: child,
                      status: "interrupted",
                      now,
                      emitted: events,
                      allocateEventId,
                    })),
                  );
                }
              }
              // A late update from the dead session's queued events or a resume rejects only this write.
              yield* eventSink.writeIfSubagentUnchanged({ expected: subagent, events });
            }
          }),
          (openSubagents) =>
            Effect.logWarning("orchestration-v2.provider-session-release-subagent-conflict", {
              providerSessionId,
              providerThreadId,
              openSubagents,
            }),
        );
      });

      // Like restart recovery: an unexpected exit records the work it cancelled on the run that
      // started it and wakes that run, so the agent restarts awaited work instead of waiting on it.
      const writeReleasedWorkNote = Effect.fn("ProviderSessionManager.writeReleasedWorkNote")(
        function* (
          released: Pick<
            ReleasedProviderThread,
            "threadId" | "providerSessionId" | "providerThreadId" | "lostTasks" | "lostItems"
          >,
        ) {
          const { threadId, providerSessionId, lostTasks, lostItems } = released;
          if (lostTasks.length === 0 && lostItems.length === 0) return;
          const { runs, turnItems } = yield* projectionStore.getThreadRecords(
            threadId,
            ["runs", "turnItems"],
            { turnItemTypes: lostWorkItemTypes, turnItemStatuses: lostTurnItemStatuses },
          );
          // Either this release or the run's consumer ended it; a late completion means it finished.
          const lostItemIds = new Set(lostItems.map((item) => item.id));
          const workByRun = new Map<RunId, { run: OrchestrationV2Run; work: Array<Work> }>();
          const addWork = (pid: ProviderThreadId | null | undefined, work: Work | undefined) => {
            if (pid == null || work === undefined) return;
            const run = latestStartedRun(runs, pid);
            if (run === undefined) return;
            const entry = workByRun.get(run.id) ?? { run, work: [] };
            entry.work.push(work);
            workByRun.set(run.id, entry);
          };
          for (const task of lostTasks)
            addWork(released.providerThreadId, cancelledRosterTaskWork(task));
          for (const item of turnItems) {
            if (lostItemIds.has(item.id))
              addWork(awaitingProviderThreadId(item, runs), cancelledTurnItemWork(item));
          }
          if (workByRun.size === 0) return;
          const now = yield* DateTime.now;
          const values = [...workByRun.values()];
          const events = yield* Effect.forEach(values, ({ run, work }) =>
            idAllocator.allocate.event({ threadId, providerSessionId }).pipe(
              Effect.map((id): OrchestrationV2DomainEvent => ({
                id,
                type: "run.background-work-cancelled",
                threadId,
                runId: run.id,
                providerInstanceId: run.providerInstanceId,
                occurredAt: now,
                payload: {
                  runId: run.id,
                  restartCancelledBackgroundWork: mergeRestartCancelledBackgroundWork(
                    run.restartCancelledBackgroundWork ?? [],
                    work,
                  ),
                },
              })),
            ),
          );
          const effects = values.map(({ run }): EffectOutbox.PendingOrchestrationEffectV2 => ({
            id: `effect:restart-continuation:${run.id}`,
            commandId: CommandId.make(`command:provider-exit-continuation:${run.id}`),
            threadId,
            request: {
              type: "provider-runtime.continue",
              sourceRunId: run.id,
              cause: "provider_exit",
            },
          }));
          yield* eventSink.writeWithEffects({ events, effects });
        },
      );

      const writeReleasedBackgroundWorkEvents = (
        released: ReadonlyArray<ReleasedProviderThread>,
        releasedAt: DateTime.Utc,
      ) =>
        Effect.forEach(
          released,
          (providerThread) =>
            writeReleasedRosterEvents(providerThread).pipe(
              Effect.andThen(writeReleasedToolCallEvents(providerThread, releasedAt)),
              Effect.andThen(writeReleasedSubagentEvents(providerThread, releasedAt)),
              Effect.andThen(writeReleasedWorkNote(providerThread)),
            ),
          { discard: true },
        );

      const writeReleaseRecords = (input: {
        readonly entry: LiveSessionEntry;
        readonly reason: ProviderSessionReleaseReason;
        readonly detail?: string;
        readonly releasedProviderThreads: ReadonlyArray<ReleasedProviderThread>;
        readonly releasedAt: DateTime.Utc;
        readonly detachedThreadId?: ThreadId;
        readonly replaced: boolean;
      }) =>
        Effect.all(
          [
            input.replaced
              ? Effect.succeed(Exit.void)
              : Effect.exit(writeReleasedSessionEvents(input)),
            Effect.exit(
              writeReleasedRuntimeRequestEvents(input).pipe(
                input.entry.requestEventPermit.withPermits(1),
              ),
            ),
            Effect.exit(
              writeReleasedBackgroundWorkEvents(input.releasedProviderThreads, input.releasedAt),
            ),
          ],
          { concurrency: 1 },
        ).pipe(Effect.flatMap(Exit.asVoidAll));

      // Retry after removal from the live map; later releases cannot clear stale ready sessions and approvals.
      const retryReleaseRecords = (
        input: Omit<Parameters<typeof writeReleaseRecords>[0], "replaced">,
      ) => {
        const providerSessionId = input.entry.runtime.providerSessionId;
        const attempt = Effect.gen(function* () {
          const exit = yield* Effect.exit(
            sessionOpen.withLock(
              providerSessionId,
              Effect.gen(function* () {
                const replaced = (yield* Ref.get(sessions)).has(sessionKey(providerSessionId));
                yield* writeReleaseRecords({ ...input, replaced });
              }),
            ),
          );
          if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) return yield* exit;
          yield* Effect.logWarning("orchestration-v2.provider-session-release-records-failed", {
            providerSessionId,
            cause: exit.cause,
          });
          // SQL commit failures are defects; retry every cause except interruption.
          return yield* Effect.fail(exit.cause);
        });
        return attempt.pipe(
          Effect.retry({
            schedule: Schedule.exponential("1 second").pipe(
              Schedule.modifyDelay(({ duration }) =>
                Effect.succeed(Duration.min(duration, Duration.seconds(30))),
              ),
            ),
          }),
          Effect.delay("1 second"),
          FiberSet.run(releaseRecordRetries),
        );
      };

      const logReleaseFailure =
        (providerSessionId: ProviderSessionId) =>
        <E, R>(release: Effect.Effect<void, E, R>) =>
          release.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.provider-session-release-failed", {
                providerSessionId,
                cause,
              }),
            ),
          );

      // A request the event pump is persisting for this runtime lands before
      // the cutoff, and once the entry is gone the pump persists no more for
      // it.
      const removeLiveEntry = Effect.fn("ProviderSessionManager.removeLiveEntry")(
        function* (input: {
          readonly providerSessionId: ProviderSessionId;
          readonly onlyIfIdle?: boolean;
          readonly onlyIfIdleGeneration?: number;
          readonly keepIfBusyOtherThan?: OwnBusyTurns;
          readonly keepIf?: Effect.Effect<boolean>;
        }): Effect.fn.Return<readonly [Option.Option<LiveSessionEntry>, DateTime.Utc]> {
          const key = sessionKey(input.providerSessionId);
          const candidate = (yield* Ref.get(sessions)).get(key);
          if (candidate === undefined) {
            return [Option.none<LiveSessionEntry>(), yield* DateTime.now] as const;
          }
          const remove = (keepRequested: boolean) =>
            Effect.zip(
              Ref.modify(sessions, (current) => {
                const existing = current.get(key);
                if (existing !== candidate) {
                  return [existing === undefined ? "gone" : "changed", current] as const;
                }
                if (
                  ((input.onlyIfIdle === true || input.onlyIfIdleGeneration !== undefined) &&
                    !Pool.isEntryIdleEvictable(existing)) ||
                  (input.onlyIfIdleGeneration !== undefined &&
                    existing.idleGeneration !== input.onlyIfIdleGeneration)
                ) {
                  return ["kept", current] as const;
                }
                const own = input.keepIfBusyOtherThan;
                if (
                  keepRequested ||
                  (own !== undefined &&
                    [...existing.busyTurns].some((turnKey) => !isOwnBusyTurn(turnKey, own)))
                ) {
                  if (own === undefined) return ["kept", current] as const;
                  // The caller settled its own turns; one whose end never arrives must not keep
                  // the session from going idle once the turn it was kept for ends.
                  const busyTurns = new Set(
                    [...existing.busyTurns].filter((turnKey) => !isOwnBusyTurn(turnKey, own)),
                  );
                  return ["kept", new Map(current).set(key, { ...existing, busyTurns })] as const;
                }
                const updated = new Map(current);
                updated.delete(key);
                return ["removed", updated] as const;
              }),
              DateTime.now,
            );
          const [outcome, releasedAt] = yield* (input.keepIf ?? Effect.succeed(false)).pipe(
            Effect.flatMap(remove),
            candidate.requestEventPermit.withPermits(1),
          );
          if (outcome === "changed") return yield* removeLiveEntry(input);
          return [
            outcome === "removed" ? Option.some(candidate) : Option.none<LiveSessionEntry>(),
            releasedAt,
          ] as const;
        },
      );

      // Scope close can wedge on a misbehaving adapter finalizer (e.g. a
      // provider process that never yields its message stream).
      const closeScopeWithin = Effect.fn("ProviderSessionManager.closeScopeWithin")(function* (
        scope: Scope.Closeable,
        annotations: { readonly providerSessionId?: ProviderSessionId; readonly reason: string },
      ) {
        const closeFiber = yield* Scope.close(scope, Exit.void).pipe(
          Effect.exit,
          Effect.forkDetach({ startImmediately: true }),
        );
        const closeExit = yield* Fiber.join(closeFiber).pipe(
          Effect.timeoutOption(RELEASE_SCOPE_CLOSE_TIMEOUT_MS),
        );
        if (Option.isNone(closeExit)) {
          yield* Effect.logWarning("orchestration-v2.provider-session-scope-close-timeout", {
            ...annotations,
            timeoutMs: RELEASE_SCOPE_CLOSE_TIMEOUT_MS,
          });
          yield* Fiber.join(closeFiber).pipe(
            Effect.flatMap((exit) =>
              Exit.isFailure(exit)
                ? Effect.logWarning("orchestration-v2.provider-session-scope-close-failed", {
                    ...annotations,
                    cause: exit.cause,
                  })
                : Effect.logInfo(
                    "orchestration-v2.provider-session-scope-close-completed-late",
                    annotations,
                  ),
            ),
            Effect.forkDetach,
          );
        }
        return closeExit;
      });

      const revokeUnusedMcpCredential = (input: {
        readonly threadId: ThreadId;
        readonly mcpCredentialId: string | undefined;
        readonly excludeRuntime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
      }) =>
        Ref.get(sessions).pipe(
          Effect.flatMap((current) => {
            const { mcpCredentialId } = input;
            const heldElsewhere =
              (mcpCredentialId !== undefined &&
                isMcpCredentialReserved(input.threadId, mcpCredentialId)) ||
              Array.from(current.values()).some(
                (other) =>
                  other.runtime !== input.excludeRuntime &&
                  (other.attachedThreadIds.has(input.threadId) ||
                    (mcpCredentialId !== undefined &&
                      other.mcpCredentialIdByThread.get(input.threadId) === mcpCredentialId)),
              );
            return heldElsewhere ? Effect.void : clearMcpSession(input.threadId, mcpCredentialId);
          }),
        );

      const releaseEntry = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly reason: ProviderSessionReleaseReason;
        readonly detail?: string;
        readonly detachedThreadId?: ThreadId;
        readonly cancelIdleFiber?: boolean;
        readonly onlyIfIdle?: boolean;
        readonly onlyIfIdleGeneration?: number;
        readonly keepIfBusyOtherThan?: OwnBusyTurns;
        readonly keepIf?: Effect.Effect<boolean>;
        readonly gracefulSubscribers?: boolean;
        readonly eventStreamCause?: Cause.Cause<ProviderAdapter.ProviderAdapterV2Error>;
      }) =>
        Effect.acquireUseRelease(
          removeLiveEntry(input),
          ([entry, releasedAt]) =>
            Option.match(entry, {
              onNone: () => Effect.void,
              onSome: (entry) =>
                Effect.gen(function* () {
                  const detachedThread =
                    input.detachedThreadId === undefined
                      ? {}
                      : { detachedThreadId: input.detachedThreadId };
                  const releasedProviderThreads = yield* readReleasedProviderThreads({
                    entry,
                    reason: input.reason,
                    ...detachedThread,
                  });
                  if (input.cancelIdleFiber !== false) {
                    yield* cancelIdleFiber(entry.idleFiber);
                  }
                  // Queued events can persist tool calls after the release-time scan.
                  const afterDrain = Effect.forEach(
                    releasedProviderThreads,
                    (thread) =>
                      writeReleasedToolCallEvents(thread, releasedAt).pipe(
                        Effect.andThen(writeReleasedSubagentEvents(thread, releasedAt)),
                      ),
                    { discard: true },
                  ).pipe(logReleaseFailure(input.providerSessionId));
                  if (input.gracefulSubscribers === true) {
                    yield* endSubscribers(entry, afterDrain);
                  } else if (input.reason === "server_shutdown") {
                    yield* interruptSubscribers(entry);
                  } else {
                    yield* failSubscribers(
                      entry,
                      input.detail ?? `Provider session released: ${input.reason}.`,
                      afterDrain,
                      input.eventStreamCause,
                      input.detachedThreadId,
                    );
                  }
                  const closeExit = yield* closeScopeWithin(entry.scope, {
                    providerSessionId: input.providerSessionId,
                    reason: input.reason,
                  });
                  const records = {
                    entry,
                    reason: input.reason,
                    ...(input.detail === undefined ? {} : { detail: input.detail }),
                    releasedProviderThreads,
                    releasedAt,
                    ...detachedThread,
                  };
                  const recorded = yield* Effect.exit(
                    writeReleaseRecords({ ...records, replaced: false }),
                  );
                  if (Exit.isFailure(recorded)) {
                    yield* retryReleaseRecords(records);
                    return yield* recorded;
                  }
                  if (Option.isSome(closeExit) && Exit.isFailure(closeExit.value)) {
                    return yield* Effect.failCause(closeExit.value.cause);
                  }
                }).pipe(
                  withMetrics({
                    counter: providerSessionsTotal,
                    attributes: {
                      provider: entry.runtime.driver,
                      operation: "release",
                      reason: input.reason,
                    },
                  }),
                ),
            }),
          ([entry]) =>
            Option.match(entry, {
              onNone: () => Effect.void,
              onSome: (entry) =>
                // Revoke recorded credentials after process death, except those held by live replacements.
                Effect.forEach(
                  entry.mcpCredentialIdByThread,
                  ([threadId, mcpCredentialId]) =>
                    revokeUnusedMcpCredential({
                      threadId,
                      mcpCredentialId,
                      excludeRuntime: entry.runtime,
                    }),
                  { discard: true },
                ),
            }),
        ).pipe(mapReleaseError(input.providerSessionId, input.reason));

      const archiveEntryIdleThreads = (id: ProviderSessionId, entry: LiveSessionEntry) =>
        Effect.forEach(
          entry.idleThreadUnloads,
          ([providerThreadId, pending]) =>
            unloadIdleThread({
              providerSessionId: id,
              threadId: pending.threadId,
              providerThreadId,
              generation: pending.generation,
              archiveOnly: true,
            }),
          { discard: true },
        );

      const reclaimIdleSessions: NonNullable<
        ProviderSessionManagerV2Shape["reclaimIdleSessions"]
      > = (input) =>
        reclaimSemaphore.withPermits(1)(
          Effect.gen(function* () {
            const candidates = Pool.buildIdleSessionCandidates((yield* Ref.get(sessions)).values());
            const preserveId = input?.preserveProviderSessionId;
            if (!Pool.hasEvictableIdleCandidate(candidates, preserveId)) return [];
            const plan = Pool.planIdleSessionEvictions(candidates, {
              ...idlePoolPolicy,
              memory: yield* readHostMemory,
              ...(preserveId === undefined ? {} : { preserveProviderSessionId: preserveId }),
            });
            const executed: Array<Pool.IdleSessionEvictionPlanItem> = [];
            for (const item of plan) {
              const mem = executed.length > 0 ? yield* readHostMemory : null;
              if (
                Pool.shouldStopCriticalEviction(item.reason, executed.length, mem, idlePoolPolicy)
              )
                break;
              const key = sessionKey(item.providerSessionId);
              const before = (yield* Ref.get(sessions)).get(key);
              if (before === undefined || !Pool.isEntryIdleEvictable(before)) continue;
              yield* archiveEntryIdleThreads(item.providerSessionId, before);
              yield* releaseEntry({
                providerSessionId: item.providerSessionId,
                reason: "idle_timeout",
                detail: Pool.evictionDetailForReason(item.reason),
                onlyIfIdle: true,
              }).pipe(logReleaseFailure(item.providerSessionId));
              const after = (yield* Ref.get(sessions)).get(key);
              if (after === undefined || after.scope !== before.scope) {
                executed.push(item);
                if (item.skipOptionalCompaction) {
                  Pool.recordSkippedCompaction(
                    skippedCompactionRuns,
                    before.attachedThreadIds,
                    before.execution?.runId ?? null,
                  );
                }
              }
            }
            return executed;
          }),
        );

      const updateSessionEntry = (
        providerSessionId: ProviderSessionId,
        update: (entry: LiveSessionEntry) => LiveSessionEntry,
      ) =>
        Ref.update(sessions, (current) => {
          const key = sessionKey(providerSessionId);
          const entry = current.get(key);
          if (entry === undefined) return current;
          const next = update(entry);
          return next === entry ? current : new Map(current).set(key, next);
        });

      const releaseIfStillIdle = Effect.fn("ProviderSessionManager.releaseIfStillIdle")(
        function* (input: {
          readonly providerSessionId: ProviderSessionId;
          readonly generation: number;
        }): Effect.fn.Return<void> {
          const key = sessionKey(input.providerSessionId);
          const entry = (yield* Ref.get(sessions)).get(key);
          if (
            entry === undefined ||
            !Pool.isEntryIdleEvictable(entry) ||
            entry.idleGeneration !== input.generation
          ) {
            return;
          }
          const entryTimeoutMs = Pool.resolveEntryIdleTimeout(entry, idlePoolPolicy);
          // Capture runtime identity before yielding; replacements can reuse the session id.
          const probedRuntime = entry.runtime;
          const hasPendingWork =
            (probedRuntime.hasPendingBackgroundWork === undefined
              ? false
              : yield* probedRuntime.hasPendingBackgroundWork.pipe(
                  Effect.catchCause(() => Effect.succeed(false)),
                )) ||
            // Closing now would skip the archive of a child whose parent has not taken its result.
            Option.isSome(
              yield* Effect.findFirst(entry.idleThreadUnloads.values(), ({ threadId }) =>
                delegatedChildArchive(threadId).pipe(
                  Effect.map((child) => child === "awaiting_delivery"),
                ),
              ),
            );
          if (hasPendingWork) {
            const nowMs = Number((yield* Clock.monotonicTimeNanos) / 1_000_000n);
            const pinnedSinceMs = entry.pinnedSinceMs ?? nowMs;
            const pinnedForMs = Math.max(0, nowMs - pinnedSinceMs);
            if (pinnedForMs < maxIdlePinMs) {
              const shouldContinuePin = yield* Ref.modify(sessions, (latest) => {
                const latestEntry = latest.get(key);
                if (
                  latestEntry === undefined ||
                  !Pool.isEntryIdleEvictable(latestEntry) ||
                  latestEntry.idleGeneration !== input.generation ||
                  latestEntry.runtime !== probedRuntime
                ) {
                  return [false, latest] as const;
                }
                return [true, new Map(latest).set(key, { ...latestEntry, pinnedSinceMs })] as const;
              });
              if (!shouldContinuePin) return;
              yield* Effect.logInfo("orchestration-v2.driver-session.idle-release-deferred", {
                providerSessionId: input.providerSessionId,
                pinnedForMs,
              });
              // Recheck on this fiber; scheduleIdleReleaseInternal would interrupt it and self-deadlock.
              yield* Effect.sleep(Duration.millis(entryTimeoutMs));
              return yield* releaseIfStillIdle(input);
            }
            yield* Effect.logWarning("orchestration-v2.driver-session.idle-release-pin-expired", {
              providerSessionId: input.providerSessionId,
              pinnedForMs,
            });
          }
          // Closing skips the threads' own idle unloads, so archive delivered children first.
          yield* archiveEntryIdleThreads(input.providerSessionId, entry);
          // Adapter probes yield; guard busyTurns and idleGeneration atomically when removing the entry.
          yield* releaseEntry({
            providerSessionId: input.providerSessionId,
            reason: "idle_timeout",
            cancelIdleFiber: false,
            onlyIfIdleGeneration: input.generation,
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.driver-session.idle-release-failed", {
                providerSessionId: input.providerSessionId,
                cause,
              }),
            ),
          );
        },
      );

      const withActivityError = <A, E, R>(
        providerSessionId: ProviderSessionId,
        effect: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, ProviderSessionActivityError, R> =>
        Effect.catchCause(effect, (cause) =>
          Effect.fail(new ProviderSessionActivityError({ providerSessionId, cause })),
        );

      // Provider activity restarts the pin budget, so background work that keeps
      // reporting progress (a long Claude workflow) is never cut off; only work
      // that went silent for maxIdlePinMs is released. Progress events can be
      // frequent, so keep this untraced.
      const scheduleIdleReleaseInternal = Effect.fnUntraced(function* (
        providerSessionId: ProviderSessionId,
        options?: { readonly providerActivity?: boolean },
      ) {
        const key = sessionKey(providerSessionId);
        const entry = (yield* Ref.get(sessions)).get(key);
        if (entry === undefined || entry.busyTurns.size > 0) return;
        yield* cancelIdleFiber(entry.idleFiber);
        const generation = entry.idleGeneration + 1;
        const entryTimeoutMs = Pool.resolveEntryIdleTimeout(entry, idlePoolPolicy);
        const nowMs = yield* Clock.currentTimeMillis;
        const seq = nextIdleSeq();
        const idleFiber = yield* Effect.sleep(Duration.millis(entryTimeoutMs)).pipe(
          Effect.andThen(releaseIfStillIdle({ providerSessionId, generation })),
          Effect.forkIn(layerScope),
        );
        yield* Ref.update(sessions, (latest) => {
          const latestEntry = latest.get(key);
          if (latestEntry === undefined || latestEntry.busyTurns.size > 0) return latest;
          return new Map(latest).set(key, {
            ...Pool.markEntryIdleState(latestEntry, nowMs, seq),
            idleGeneration: generation,
            idleFiber,
            ...(options?.providerActivity === true ? { pinnedSinceMs: null } : {}),
          });
        });
      });

      const scheduleIdleRelease = (providerSessionId: ProviderSessionId) =>
        withActivityError(providerSessionId, scheduleIdleReleaseInternal(providerSessionId));

      const touchActivity = (
        providerSessionId: ProviderSessionId,
        options?: { readonly providerActivity?: boolean },
      ) =>
        withActivityError(
          providerSessionId,
          scheduleIdleReleaseInternal(providerSessionId, options),
        );

      const attachThread = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
      }) =>
        withActivityError(
          input.providerSessionId,
          Ref.modify(sessions, (current) => {
            const key = sessionKey(input.providerSessionId);
            const entry = current.get(key);
            if (entry === undefined || entry.attachedThreadIds.has(input.threadId)) {
              return [undefined, current] as const;
            }
            return [
              entry.runtime,
              new Map(current).set(key, {
                ...entry,
                attachedThreadIds: new Set([...entry.attachedThreadIds, input.threadId]),
              }),
            ] as const;
          }),
        );

      const removeThreadAttachment = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
      }) =>
        updateSessionEntry(input.providerSessionId, (entry) =>
          entry.runtime !== input.runtime || !entry.attachedThreadIds.has(input.threadId)
            ? entry
            : Pool.detachThreadEntryState(entry, input.threadId).entry,
        );

      const isProviderThreadLoaded = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly providerThreadKey: string;
      }) =>
        Ref.get(sessions).pipe(
          Effect.map(
            (current) =>
              current
                .get(sessionKey(input.providerSessionId))
                ?.loadedProviderThreadKeyByThread.get(input.threadId) === input.providerThreadKey,
          ),
        );

      const forgetProviderThreadLoaded = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
      }) =>
        updateSessionEntry(input.providerSessionId, (entry) =>
          entry.runtime !== input.runtime ||
          !entry.loadedProviderThreadKeyByThread.has(input.threadId)
            ? entry
            : {
                ...entry,
                loadedProviderThreadKeyByThread: withoutMapKey(
                  entry.loadedProviderThreadKeyByThread,
                  input.threadId,
                ),
              },
        );

      /** Pass the setting read before a native load; cache hits keep the earlier record. */
      const markProviderThreadLoaded = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly providerThreadKey: string;
        readonly linkedEnvironments: boolean | null | undefined;
      }) =>
        updateSessionEntry(input.providerSessionId, (entry) => {
          const loadedProviderThreadKeyByThread = new Map(entry.loadedProviderThreadKeyByThread);
          loadedProviderThreadKeyByThread.set(input.threadId, input.providerThreadKey);
          const linkedEnvironmentsByThread = new Map(entry.linkedEnvironmentsByThread);
          if (
            input.linkedEnvironments !== undefined &&
            !linkedEnvironmentsByThread.has(input.threadId)
          ) {
            linkedEnvironmentsByThread.set(input.threadId, input.linkedEnvironments);
          }
          return { ...entry, loadedProviderThreadKeyByThread, linkedEnvironmentsByThread };
        });

      const loadNatively = <A, E>(load: Effect.Effect<A, E>) =>
        readLinkedEnvironments.pipe(
          Effect.flatMap((linkedEnvironments) =>
            load.pipe(Effect.map((loaded) => ({ loaded, linkedEnvironments }))),
          ),
        );

      const makeMcpReservationDropper = (threadId: ThreadId, getId: () => string | undefined) => {
        let dropped = false;
        return () => {
          const mcpCredentialId = getId();
          if (dropped || mcpCredentialId === undefined) return;
          dropped = true;
          dropMcpCredentialReservation(threadId, mcpCredentialId);
        };
      };

      const ensureThreadAttached = (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly providerInstanceId: ProviderInstanceId;
      }) =>
        Effect.suspend(() => {
          let attachedTo: ProviderAdapter.ProviderAdapterV2SessionRuntime | undefined;
          let preparedForCleanup: PreparedMcpCredential | undefined;
          const dropReservation = makeMcpReservationDropper(
            input.threadId,
            () => preparedForCleanup?.mcpCredentialId,
          );
          // Lock attach through rollback so concurrent attaches cannot observe an attachment about to be undone.
          const attach = Effect.gen(function* () {
            const attached = yield* attachThread(input).pipe(
              // Record without interruption so cleanup undoes only this call's attachment.
              Effect.tap((runtime) => Effect.sync(() => (attachedTo = runtime))),
              Effect.uninterruptible,
            );
            if (attached !== undefined) {
              const prepared = yield* prepareMcpSession(input.threadId, input.providerInstanceId);
              preparedForCleanup = prepared;
              if (prepared.mcpCredentialId !== undefined) {
                const mcpCredentialId = prepared.mcpCredentialId;
                yield* updateSessionEntry(input.providerSessionId, (entry) => ({
                  ...entry,
                  mcpCredentialIdByThread: new Map(entry.mcpCredentialIdByThread).set(
                    input.threadId,
                    mcpCredentialId,
                  ),
                }));
              }
              const entry = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
              if (entry !== undefined) {
                yield* withActivityError(
                  input.providerSessionId,
                  writeProviderSessionEvents({
                    runtime: entry.runtime,
                    threadIds: [input.threadId],
                    type: "provider-session.attached",
                    payload: entry.runtime.providerSession,
                  }),
                );
              }
            }
          }).pipe(
            Effect.onError(() => {
              if (attachedTo === undefined) return Effect.void;
              const excludeRuntime = attachedTo;
              return removeThreadAttachment({ ...input, runtime: excludeRuntime }).pipe(
                Effect.andThen(
                  Effect.suspend(() => {
                    dropReservation();
                    // Other live processes hold reused MCP credentials; revocation would break their clients.
                    if (preparedForCleanup?.issued !== true) return Effect.void;
                    return revokeUnusedMcpCredential({
                      threadId: input.threadId,
                      mcpCredentialId: preparedForCleanup.mcpCredentialId,
                      excludeRuntime,
                    });
                  }),
                ),
              );
            }),
          );
          return threadAttachment
            .withLock(threadAttachmentKey(input), attach)
            .pipe(Effect.ensuring(Effect.sync(dropReservation)));
        });

      // Marks only the entry this runtime belongs to: a released or replaced session must not
      // gain a busy turn that never ends. Succeeds with whether the turn was marked.
      const markBusy = (
        providerSessionId: ProviderSessionId,
        turnKey: string,
        runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime,
        threadId?: ThreadId,
        idleClass?: Pool.SessionIdleClass,
      ) =>
        withActivityError(
          providerSessionId,
          Effect.gen(function* () {
            const key = sessionKey(providerSessionId);
            const marked = yield* Ref.modify(sessions, (current) => {
              const entry = current.get(key);
              if (entry === undefined || entry.runtime !== runtime)
                return [undefined, current] as const;
              return [
                { idleFiber: entry.idleFiber },
                new Map(current).set(key, {
                  ...Pool.markEntryBusyState(entry, threadId, idleClass),
                  busyTurns: new Set(entry.busyTurns).add(turnKey),
                  idleFiber: null,
                  pinnedSinceMs: null,
                }),
              ] as const;
            });
            if (marked === undefined) return false;
            if (threadId !== undefined) skippedCompactionRuns.delete(threadId);
            yield* cancelIdleFiber(marked.idleFiber);
            return true;
          }),
        );

      const markIdle = (
        providerSessionId: ProviderSessionId,
        providerThreadId: ProviderThreadId,
        runOrdinal: number,
      ) =>
        withActivityError(
          providerSessionId,
          Effect.gen(function* () {
            const key = sessionKey(providerSessionId);
            const nowMs = yield* Clock.currentTimeMillis;
            const seq = nextIdleSeq();
            const becameIdle = yield* Ref.modify(sessions, (current) => {
              const entry = current.get(key);
              if (entry === undefined) return [false, current] as const;
              const busyTurns = new Set(entry.busyTurns);
              busyTurns.delete(busyTurnKey(providerThreadId, runOrdinal));
              const next =
                busyTurns.size === 0 ? Pool.markEntryIdleState(entry, nowMs, seq) : entry;
              return [
                busyTurns.size === 0,
                new Map(current).set(key, { ...next, busyTurns }),
              ] as const;
            });
            yield* scheduleIdleReleaseInternal(providerSessionId);
            yield* scheduleThreadUnload(providerSessionId, providerThreadId);
            if (becameIdle) {
              yield* reclaimIdleSessions({ preserveProviderSessionId: providerSessionId });
            }
          }),
        );

      const hasBusyTurn = (entry: LiveSessionEntry, providerThreadId: ProviderThreadId) => {
        const prefix = busyTurnPrefix(providerThreadId);
        for (const turnKey of entry.busyTurns) {
          if (turnKey.startsWith(prefix)) return true;
        }
        return false;
      };

      const updateIdleThreadUnload = (
        providerSessionId: ProviderSessionId,
        providerThreadId: ProviderThreadId,
        update: (current: IdleThreadUnload | undefined) => IdleThreadUnload | undefined,
      ) =>
        Ref.modify(sessions, (current) => {
          const key = sessionKey(providerSessionId);
          const entry = current.get(key);
          if (entry === undefined) return [undefined, current] as const;
          const previous = entry.idleThreadUnloads.get(providerThreadId);
          const next = update(previous);
          const idleThreadUnloads = new Map(entry.idleThreadUnloads);
          if (next === undefined) idleThreadUnloads.delete(providerThreadId);
          else idleThreadUnloads.set(providerThreadId, next);
          const updated = new Map(current);
          updated.set(key, { ...entry, idleThreadUnloads });
          return [previous, updated] as const;
        });

      /**
       * Called before the thread is resumed or given a turn, so an unload
       * cannot land between a resume that found the thread loaded and the turn
       * that relies on it.
       */
      const holdThreadLoaded = Effect.fn("ProviderSessionManager.holdThreadLoaded")(
        function* (input: {
          readonly providerSessionId: ProviderSessionId;
          readonly threadId: ThreadId;
          readonly providerThread: OrchestrationV2ProviderThread;
        }) {
          const entry = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
          if (
            entry === undefined ||
            !entry.supportsMultipleProviderThreads ||
            entry.exposedRuntime.unloadThread === undefined ||
            input.providerThread.nativeThreadRef === null
          ) {
            return;
          }
          const previous = yield* updateIdleThreadUnload(
            input.providerSessionId,
            input.providerThread.id,
            (current) => ({
              threadId: input.threadId,
              providerThread: input.providerThread,
              generation: (current?.generation ?? 0) + 1,
              fiber: null,
            }),
          );
          yield* cancelIdleFiber(previous?.fiber ?? null);
        },
      );

      const scheduleThreadUnload = Effect.fn("ProviderSessionManager.scheduleThreadUnload")(
        function* (providerSessionId: ProviderSessionId, providerThreadId: ProviderThreadId) {
          const entry = (yield* Ref.get(sessions)).get(sessionKey(providerSessionId));
          if (entry === undefined || hasBusyTurn(entry, providerThreadId)) return;
          const pending = entry.idleThreadUnloads.get(providerThreadId);
          if (pending === undefined) return;
          const generation = pending.generation + 1;
          const timeoutMs = Pool.resolveThreadEntryIdleTimeout(
            entry,
            pending.threadId,
            idlePoolPolicy,
          );
          const fiber = yield* Effect.sleep(Duration.millis(timeoutMs)).pipe(
            Effect.andThen(
              unloadIdleThread({
                providerSessionId,
                threadId: pending.threadId,
                providerThreadId,
                generation,
              }),
            ),
            Effect.forkIn(layerScope),
          );
          const previous = yield* updateIdleThreadUnload(
            providerSessionId,
            providerThreadId,
            (current) =>
              current?.generation === pending.generation
                ? { ...current, generation, fiber }
                : current,
          );
          yield* cancelIdleFiber(
            previous?.generation === pending.generation ? previous.fiber : fiber,
          );
        },
      );

      // Provider clients list a delegated child as an ordinary conversation, so a
      // finished one is archived once its parent has the result.
      const delegatedChildArchive = Effect.fn("ProviderSessionManager.delegatedChildArchive")(
        function* (threadId: ThreadId) {
          const { thread, runs } = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
            runStatuses: [],
            includeLatestRun: true,
          });
          // Follow-up tasks name their run; the initial task is the node the child forked from.
          const taskId =
            runs.at(-1)?.delegatedTaskId ??
            (thread.forkedFrom?.type === "node" ? thread.forkedFrom.nodeId : undefined);
          const parentThreadId = thread.lineage.parentThreadId;
          if (parentThreadId === null || taskId === undefined) return undefined;
          const task = (yield* projectionStore.getThreadRecords(parentThreadId, ["subagents"], {
            subagentIds: [taskId],
          })).subagents[0];
          if (
            task?.origin !== "app_owned" ||
            task.childThreadId !== threadId ||
            task.status !== "completed"
          ) {
            return undefined;
          }
          const delivery = task.completionDelivery?.state;
          if (delivery === "pending" || delivery === "claimed") return "awaiting_delivery";
          return delivery === "delivered" || delivery === "acknowledged" ? "ready" : undefined;
        },
        (effect) => effect.pipe(Effect.orElseSucceed(() => undefined)),
      );

      const clearThreadLinkedEnvironment = (
        providerSessionId: ProviderSessionId,
        runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime,
        threadId: ThreadId,
      ) =>
        updateSessionEntry(providerSessionId, (latest) =>
          latest.runtime !== runtime || !latest.linkedEnvironmentsByThread.has(threadId)
            ? latest
            : {
                ...latest,
                linkedEnvironmentsByThread: withoutMapKey(
                  latest.linkedEnvironmentsByThread,
                  threadId,
                ),
              },
        );

      const unloadWithTimeout = (
        unloadThread: NonNullable<ProviderAdapter.ProviderAdapterV2SessionRuntime["unloadThread"]>,
        meta: {
          readonly providerSessionId: ProviderSessionId;
          readonly threadId: ThreadId;
          readonly providerThread: OrchestrationV2ProviderThread;
          readonly logEvent: string;
        },
        archive?: boolean,
      ) =>
        unloadThread({
          providerThread: meta.providerThread,
          ...(archive === undefined ? {} : { archive }),
        }).pipe(
          Effect.timeout(UNLOAD_THREAD_TIMEOUT_MS),
          Effect.catchCause((cause) =>
            Effect.logWarning(meta.logEvent, {
              providerSessionId: meta.providerSessionId,
              threadId: meta.threadId,
              providerThreadId: meta.providerThread.id,
              cause,
            }),
          ),
        );

      const unloadIdleThread = Effect.fn("ProviderSessionManager.unloadIdleThread")(
        function* (input: {
          readonly providerSessionId: ProviderSessionId;
          readonly threadId: ThreadId;
          readonly providerThreadId: ProviderThreadId;
          readonly generation: number;
          /** Session release unloads only the threads it would archive, and never waits. */
          readonly archiveOnly?: boolean;
        }): Effect.fn.Return<void> {
          const deferredMs = yield* threadAttachment.withLock(
            threadAttachmentKey(input),
            Effect.gen(function* (): Effect.fn.Return<number | undefined> {
              const key = sessionKey(input.providerSessionId);
              const entry = (yield* Ref.get(sessions)).get(key);
              const pending = entry?.idleThreadUnloads.get(input.providerThreadId);
              const unloadThread = entry?.exposedRuntime.unloadThread;
              if (
                !entry ||
                !pending ||
                pending.generation !== input.generation ||
                !unloadThread ||
                !entry.attachedThreadIds.has(input.threadId) ||
                hasBusyTurn(entry, pending.providerThread.id)
              ) {
                return undefined;
              }
              const retryMs = Pool.resolveThreadEntryIdleTimeout(
                entry,
                input.threadId,
                idlePoolPolicy,
              );
              const pendingWork = entry.runtime.hasPendingBackgroundWorkForThread
                ? yield* entry.runtime
                    .hasPendingBackgroundWorkForThread(pending.providerThread)
                    .pipe(Effect.catchCause(() => Effect.succeed(false)))
                : false;
              if (pendingWork) return retryMs;
              const child = yield* delegatedChildArchive(input.threadId);
              if (child === "awaiting_delivery") return retryMs;
              const archive = child === "ready";
              if (input.archiveOnly === true && !archive) return undefined;
              const unloadsLoaded = yield* Ref.modify(
                sessions,
                (current): readonly [boolean | null, Map<string, LiveSessionEntry>] => {
                  const latest = current.get(key);
                  if (
                    latest?.runtime !== entry.runtime ||
                    latest.idleThreadUnloads.get(input.providerThreadId)?.generation !==
                      input.generation
                  ) {
                    return [null, current];
                  }
                  const isCurrent = isLoadKeyFor(
                    latest.loadedProviderThreadKeyByThread.get(input.threadId),
                    pending.providerThread,
                  );
                  return [
                    isCurrent,
                    new Map(current).set(key, {
                      ...latest,
                      loadedProviderThreadKeyByThread: isCurrent
                        ? withoutMapKey(latest.loadedProviderThreadKeyByThread, input.threadId)
                        : latest.loadedProviderThreadKeyByThread,
                      idleThreadUnloads: withoutMapKey(
                        latest.idleThreadUnloads,
                        input.providerThreadId,
                      ),
                    }),
                  ];
                },
              );
              if (unloadsLoaded === null) return undefined;
              const logUnloadWarn = (logEvent: string, cause: unknown) =>
                Effect.logWarning(logEvent, {
                  providerSessionId: input.providerSessionId,
                  threadId: input.threadId,
                  providerThreadId: pending.providerThread.id,
                  cause,
                });
              const run = (archiveThread: boolean) =>
                unloadThread({
                  providerThread: pending.providerThread,
                  archive: archiveThread,
                }).pipe(Effect.timeout(UNLOAD_THREAD_TIMEOUT_MS));
              yield* run(archive).pipe(
                Effect.catch((cause) =>
                  archive
                    ? logUnloadWarn(
                        "orchestration-v2.driver-session.idle-archive-failed",
                        cause,
                      ).pipe(Effect.andThen(run(false)))
                    : Effect.fail(cause),
                ),
                Effect.tap(() =>
                  unloadsLoaded
                    ? clearThreadLinkedEnvironment(
                        input.providerSessionId,
                        entry.runtime,
                        input.threadId,
                      )
                    : Effect.void,
                ),
                Effect.catchCause((cause) =>
                  logUnloadWarn("orchestration-v2.driver-session.idle-unload-failed", cause),
                ),
              );
              return undefined;
            }),
          );
          if (deferredMs !== undefined && input.archiveOnly !== true) {
            yield* Effect.sleep(Duration.millis(deferredMs));
            return yield* unloadIdleThread(input);
          }
        },
      );

      /** A shared runtime reloads only this idle thread so the others keep their processes. */
      const unloadForLinkedEnvironments = Effect.fn(
        "ProviderSessionManager.unloadForLinkedEnvironments",
      )(function* (input: {
        readonly providerSessionId: ProviderSessionId;
        readonly threadId: ThreadId;
        readonly providerThread: OrchestrationV2ProviderThread;
      }) {
        const key = sessionKey(input.providerSessionId);
        const entry = (yield* Ref.get(sessions)).get(key);
        const loadedWith = entry?.linkedEnvironmentsByThread.get(input.threadId);
        const unloadThread = entry?.runtime.unloadThread;
        if (
          entry === undefined ||
          !entry.supportsMultipleProviderThreads ||
          unloadThread === undefined ||
          loadedWith === undefined ||
          input.providerThread.nativeThreadRef === null
        ) {
          return;
        }
        const linkedEnvironments = yield* readLinkedEnvironments;
        if (typeof linkedEnvironments !== "boolean" || linkedEnvironments === loadedWith) return;
        yield* threadAttachment.withLock(
          threadAttachmentKey(input),
          Effect.gen(function* () {
            if (hasBusyTurn(entry, input.providerThread.id)) return;
            // Unloading ends the thread's background work; a failed probe keeps it loaded too.
            const hasPendingWork =
              entry.runtime.hasPendingBackgroundWorkForThread === undefined
                ? false
                : yield* entry.runtime
                    .hasPendingBackgroundWorkForThread(input.providerThread, {
                      includeSubagents: true,
                    })
                    .pipe(Effect.catchCause(() => Effect.succeed(true)));
            if (hasPendingWork) return;
            // Forget the load first so a timed-out unload still resumes natively next turn.
            const unloading = yield* Ref.modify(sessions, (current) => {
              const latest = current.get(key);
              if (
                latest?.runtime !== entry.runtime ||
                latest.linkedEnvironmentsByThread.get(input.threadId) !== loadedWith ||
                hasBusyTurn(latest, input.providerThread.id)
              ) {
                return [false, current] as const;
              }
              return [
                true,
                new Map(current).set(key, {
                  ...latest,
                  loadedProviderThreadKeyByThread: withoutMapKey(
                    latest.loadedProviderThreadKeyByThread,
                    input.threadId,
                  ),
                }),
              ] as const;
            });
            if (!unloading) return;
            yield* unloadWithTimeout(unloadThread, {
              ...input,
              logEvent: "orchestration-v2.driver-session.links-unload-failed",
            }).pipe(
              Effect.andThen(
                clearThreadLinkedEnvironment(
                  input.providerSessionId,
                  entry.runtime,
                  input.threadId,
                ),
              ),
            );
          }),
        );
      });

      /** An exclusive runtime configures MCP at open, so it reopens once nothing would be lost. */
      const releaseForLinkedEnvironments = Effect.fn(
        "ProviderSessionManager.releaseForLinkedEnvironments",
      )(function* (entry: LiveSessionEntry) {
        if (
          entry.supportsMultipleProviderThreads ||
          entry.runtime.canResumeAfterRestart === false ||
          entry.openedWithLinkedEnvironments === undefined ||
          entry.busyTurns.size > 0
        ) {
          return;
        }
        const linkedEnvironments = yield* readLinkedEnvironments;
        if (
          typeof linkedEnvironments !== "boolean" ||
          linkedEnvironments === entry.openedWithLinkedEnvironments
        ) {
          return;
        }
        const providerSessionId = entry.runtime.providerSessionId;
        // Any activity during these reads bumps the generation and keeps the runtime.
        const generation = entry.idleGeneration;
        const hasPendingWork =
          entry.runtime.hasPendingBackgroundWork === undefined
            ? false
            : yield* entry.runtime.hasPendingBackgroundWork.pipe(
                Effect.catchCause(() => Effect.succeed(true)),
              );
        if (hasPendingWork) return;
        // Checked under the request permit so a runless request mid-persist is not cancelled.
        const hasUnfinishedRecords = Effect.forEach(entry.attachedThreadIds, (threadId) =>
          projectionStore.getThreadRecords(threadId, ["runtimeRequests", "providerThreads"], {
            runtimeRequestStatuses: ["pending"],
          }),
        ).pipe(
          Effect.map((projections) =>
            projections.some(
              (p) =>
                p.runtimeRequests.some(
                  (r) =>
                    r.responseCapability.type === "live" &&
                    r.responseCapability.providerSessionId === providerSessionId,
                ) ||
                p.providerThreads.some(
                  (pt) =>
                    pt.providerSessionId === providerSessionId &&
                    (pt.pendingBackgroundTasks?.length ?? 0) > 0,
                ),
            ),
          ),
          Effect.orElseSucceed(() => true),
        );
        yield* releaseEntry({
          providerSessionId,
          reason: "idle_timeout",
          detail: "Linked environments changed; reopening the provider session.",
          onlyIfIdleGeneration: generation,
          keepIf: hasUnfinishedRecords,
        }).pipe(logReleaseFailure(providerSessionId));
      });

      const makeEventSubscription = Effect.fn("ProviderSessionManager.makeEventSubscription")(
        function* (
          subscribers: Ref.Ref<
            ReadonlyMap<number, Queue.Queue<ProviderSessionEventSignal, Cause.Done>>
          >,
        ): Effect.fn.Return<ProviderAdapter.ProviderAdapterV2EventSubscription> {
          const queue = yield* Queue.unbounded<ProviderSessionEventSignal, Cause.Done>();
          const subscriberId = yield* Ref.getAndUpdate(nextSubscriberId, (value) => value + 1);
          yield* Ref.update(subscribers, (current) => new Map(current).set(subscriberId, queue));
          const close = Ref.modify(subscribers, (current) => {
            if (!current.has(subscriberId)) return [false, current] as const;
            const updated = new Map(current);
            updated.delete(subscriberId);
            return [true, updated] as const;
          }).pipe(
            Effect.flatMap((removed) =>
              removed
                ? Queue.clear(queue).pipe(Effect.andThen(Queue.end(queue)), Effect.asVoid)
                : Effect.void,
            ),
            // Detached so the consumer's run failure is not ordered behind release cleanup.
            Effect.andThen(
              Effect.suspend(() => {
                const cleanup = subscriberReleaseCleanup.get(queue);
                subscriberReleaseCleanup.delete(queue);
                return cleanup === undefined ? Effect.void : Effect.forkDetach(cleanup);
              }),
            ),
          );
          const events = Stream.fromQueue(queue).pipe(
            Stream.mapEffect((signal) =>
              signal.type === "event"
                ? Effect.succeed(signal.event)
                : Effect.failCause(signal.cause),
            ),
            Stream.ensuring(close),
          );
          return { events, close } satisfies ProviderAdapter.ProviderAdapterV2EventSubscription;
        },
      );

      const decorateRuntime = (
        runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime,
        eventSubscribers: Ref.Ref<
          ReadonlyMap<number, Queue.Queue<ProviderSessionEventSignal, Cause.Done>>
        >,
      ): ProviderAdapter.ProviderAdapterV2SessionRuntime => {
        const providerSessionId = runtime.providerSessionId;
        const subscribeEvents = makeEventSubscription(eventSubscribers);
        const attachObserved = (threadId: ThreadId) =>
          observeActivity(
            providerSessionId,
            ensureThreadAttached({
              providerSessionId,
              threadId,
              providerInstanceId: runtime.instanceId,
            }),
          );
        const touchAndRun = <A, E>(effect: Effect.Effect<A, E>) =>
          observeActivity(providerSessionId, touchActivity(providerSessionId)).pipe(
            Effect.andThen(effect),
          );
        const turnMetrics = (operation: string, model?: string) =>
          withMetrics({
            counter: providerTurnsTotal,
            ...(operation === "send" ? { timer: providerTurnDuration } : {}),
            attributes: {
              provider: runtime.driver,
              operation,
              modelFamily: normalizeModelMetricLabel(model),
            },
          });
        const loadKeyFor = (
          providerThread: Parameters<
            ProviderAdapter.ProviderAdapterV2SessionRuntime["resumeThread"]
          >[0]["providerThread"],
          selection?: {
            readonly modelSelection?: ModelSelection;
            readonly runtimePolicy?: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
          },
        ) =>
          providerThreadLoadKey({
            runtime,
            providerThread,
            ...(selection?.modelSelection === undefined
              ? {}
              : { modelSelection: selection.modelSelection }),
            ...(selection?.runtimePolicy === undefined
              ? {}
              : { runtimePolicy: selection.runtimePolicy }),
          });
        const recordLoadedThread = (
          threadId: ThreadId,
          result: {
            readonly loaded: OrchestrationV2ProviderThread;
            readonly linkedEnvironments: boolean | null | undefined;
          },
          selection?: Parameters<typeof loadKeyFor>[1],
        ) =>
          markProviderThreadLoaded({
            providerSessionId,
            threadId,
            providerThreadKey: loadKeyFor(result.loaded, selection),
            linkedEnvironments: result.linkedEnvironments,
          }).pipe(Effect.as(result.loaded));
        return {
          ...runtime,
          // Pi replaces its session snapshot as metadata changes.
          get providerSession() {
            return runtime.providerSession;
          },
          subscribeEvents,
          events: Stream.unwrap(
            subscribeEvents.pipe(Effect.map((subscription) => subscription.events)),
          ),
          ensureThread: (input) =>
            attachObserved(input.threadId).pipe(
              Effect.andThen(loadNatively(runtime.ensureThread(input))),
              Effect.flatMap((result) => recordLoadedThread(input.threadId, result, input)),
            ),
          resumeThread: (input) => {
            const threadId = input.threadId ?? input.providerThread.appThreadId;
            if (threadId === null || threadId === undefined) return runtime.resumeThread(input);
            const providerThreadKey = loadKeyFor(input.providerThread, input);
            return attachObserved(threadId).pipe(
              Effect.andThen(
                holdThreadLoaded({
                  providerSessionId,
                  threadId,
                  providerThread: input.providerThread,
                }),
              ),
              Effect.andThen(
                unloadForLinkedEnvironments({
                  providerSessionId,
                  threadId,
                  providerThread: input.providerThread,
                }),
              ),
              Effect.andThen(
                isProviderThreadLoaded({ providerSessionId, threadId, providerThreadKey }),
              ),
              Effect.flatMap((loaded) =>
                loaded
                  ? Effect.succeed({ loaded: input.providerThread, linkedEnvironments: undefined })
                  : loadNatively(runtime.resumeThread(input)),
              ),
              Effect.flatMap((result) => recordLoadedThread(threadId, result, input)),
            );
          },
          forkThread: (input) =>
            attachObserved(input.targetThreadId).pipe(
              Effect.andThen(loadNatively(runtime.forkThread(input))),
              Effect.flatMap((result) => recordLoadedThread(input.targetThreadId, result, input)),
            ),
          startTurn: (input) =>
            attachObserved(input.threadId).pipe(
              // Failed or stopped starts may omit turn.terminal; clear their turns so sessions can idle.
              Effect.andThen(
                holdThreadLoaded({
                  providerSessionId,
                  threadId: input.threadId,
                  providerThread: input.providerThread,
                }),
              ),
              Effect.andThen(resolveThreadIdleClass(input.threadId, undefined, input.appThread)),
              Effect.flatMap((idleClass) =>
                Effect.acquireUseRelease(
                  markBusy(
                    providerSessionId,
                    busyTurnKey(input.providerThread.id, input.runOrdinal),
                    runtime,
                    input.threadId,
                    idleClass,
                  ).pipe(
                    Effect.catchCause((cause) =>
                      Effect.logWarning("orchestration-v2.driver-session.activity-failed", {
                        providerSessionId,
                        cause,
                      }).pipe(Effect.as(true)),
                    ),
                    // A release between attach and markBusy leaves nothing to mark: fail the
                    // start instead of running it on a runtime being torn down.
                    Effect.flatMap((marked) =>
                      marked
                        ? Effect.void
                        : Effect.fail(
                            new ProviderAdapter.ProviderAdapterTurnStartError({
                              driver: runtime.driver,
                              threadId: input.threadId,
                              providerThreadId: input.providerThread.id,
                              runId: input.runId,
                              cause: "The provider session was released while the turn started.",
                            }),
                          ),
                    ),
                  ),
                  () =>
                    runtime.startTurn(input).pipe(turnMetrics("send", input.modelSelection.model)),
                  (_, exit) =>
                    Exit.isFailure(exit)
                      ? observeActivity(
                          providerSessionId,
                          markIdle(providerSessionId, input.providerThread.id, input.runOrdinal),
                        ).pipe(
                          // A failed start can leave its native thread gone (Claude rejecting a
                          // resume), so the next start must ask the adapter to resume it again.
                          Effect.andThen(
                            forgetProviderThreadLoaded({
                              providerSessionId,
                              threadId: input.threadId,
                              runtime,
                            }),
                          ),
                        )
                      : Effect.void,
                ),
              ),
            ),
          steerTurn: (input) => touchAndRun(runtime.steerTurn(input).pipe(turnMetrics("steer"))),
          // A provider starved of memory can stop answering, so no caller may wait on it unbounded.
          interruptTurn: (input) =>
            touchAndRun(
              runtime.interruptTurn(input).pipe(
                Effect.timeoutOrElse({
                  duration: PROVIDER_INTERRUPT_TIMEOUT_MS,
                  orElse: () =>
                    Effect.fail(
                      new ProviderAdapter.ProviderAdapterInterruptTimeoutError({
                        driver: runtime.driver,
                        providerThreadId: input.providerThread.id,
                        providerTurnId: input.providerTurnId,
                        timeoutMs: PROVIDER_INTERRUPT_TIMEOUT_MS,
                      }),
                    ),
                }),
                turnMetrics("interrupt"),
              ),
            ),
          respondToRuntimeRequest: (input) =>
            touchAndRun(
              runtime.respondToRuntimeRequest(input).pipe(turnMetrics("runtime-request-response")),
            ),
        };
      };

      const persistProviderSessionUpdate = Effect.fn(
        "ProviderSessionManager.persistProviderSessionUpdate",
      )(
        function* (
          entry: LiveSessionEntry,
          event: Extract<
            ProviderAdapter.ProviderAdapterV2Event,
            { readonly type: "provider_session.updated" }
          >,
        ) {
          const current = (yield* Ref.get(sessions)).get(
            sessionKey(entry.runtime.providerSessionId),
          );
          if (current?.runtime !== entry.runtime) {
            return;
          }
          yield* writeProviderSessionEvents({
            runtime: entry.runtime,
            threadIds: current.attachedThreadIds,
            type: "provider-session.updated",
            payload: event.providerSession,
          });
        },
        (effect, entry, _event) =>
          effect.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.driver-session.status-persist-failed", {
                providerSessionId: entry.runtime.providerSessionId,
                cause,
              }),
            ),
          ),
      );

      const makeRetryStallWatch = (entry: LiveSessionEntry) => {
        const runningRetries = new Map<ProviderTurnId, ProviderRetryItem>();
        const stalledRetries = new Map<ProviderTurnId, ProviderRetryItem>();
        const stallTimers = new Map<ProviderTurnId, Fiber.Fiber<void>>();
        // Claude and Pi keep the retry row running while a recovered reply streams, so any
        // event on the retry's thread counts as the provider being alive.
        const activeSinceCheck = new Set<ProviderTurnId>();
        const noteThreadActivity = (event: ProviderAdapter.ProviderAdapterV2Event) => {
          if (runningRetries.size === 0) return;
          const threadId =
            event.type === "turn_item.updated"
              ? event.turnItem.threadId
              : event.type === "message.updated"
                ? event.message.threadId
                : event.type === "node.updated"
                  ? event.node.threadId
                  : event.type === "plan.updated"
                    ? event.plan.threadId
                    : undefined;
          if (threadId === undefined) return;
          for (const item of runningRetries.values()) {
            if (item.threadId === threadId) activeSinceCheck.add(item.providerTurnId);
          }
        };
        // Stops the stalled turn; its interrupted terminal is then reported as the retry's failure.
        const stopStalledRetry = Effect.fn("ProviderSessionManager.stopStalledRetry")(
          function* (item: ProviderRetryItem) {
            if (runningRetries.get(item.providerTurnId) !== item) return;
            // The terminal this stop causes must not interrupt the stop itself.
            stallTimers.delete(item.providerTurnId);
            const current = (yield* Ref.get(sessions)).get(
              sessionKey(entry.runtime.providerSessionId),
            );
            if (current?.runtime !== entry.runtime) return;
            const { providerThread } = yield* projectionStore.getProviderControlContext(
              item.threadId,
              { providerThreadId: item.providerThreadId, providerTurnId: item.providerTurnId },
            );
            if (providerThread === undefined || runningRetries.get(item.providerTurnId) !== item)
              return;
            stalledRetries.set(item.providerTurnId, item);
            yield* entry.exposedRuntime
              .interruptTurn({ providerThread, providerTurnId: item.providerTurnId })
              .pipe(
                // A slow stop can still end the turn later, so that terminal keeps the retry failure.
                Effect.catchTags({
                  ProviderAdapterInterruptTimeoutError: (cause) =>
                    Effect.logWarning("orchestration-v2.provider-retry-stall-stop-timed-out", {
                      providerSessionId: entry.runtime.providerSessionId,
                      cause,
                    }),
                }),
              );
          },
          (effect, item) =>
            effect.pipe(
              Effect.catchCause((cause) =>
                Effect.sync(() => stalledRetries.delete(item.providerTurnId)).pipe(
                  Effect.andThen(
                    Effect.logWarning("orchestration-v2.provider-retry-stall-stop-failed", {
                      providerSessionId: entry.runtime.providerSessionId,
                      cause,
                    }),
                  ),
                ),
              ),
            ),
        );
        const stopStallTimer = (providerTurnId: ProviderTurnId) => {
          const fiber = stallTimers.get(providerTurnId);
          stallTimers.delete(providerTurnId);
          activeSinceCheck.delete(providerTurnId);
          return fiber === undefined ? Effect.void : Fiber.interrupt(fiber);
        };
        const trackProviderRetry = (
          event: ProviderAdapter.ProviderAdapterV2Event,
        ): {
          readonly event: ProviderAdapter.ProviderAdapterV2Event;
          readonly armed?: ProviderRetryItem;
          readonly settled?: ProviderTurnId;
        } => {
          noteThreadActivity(event);
          if (event.type === "turn_item.updated") {
            const item = event.turnItem;
            if (
              item.type !== "error" ||
              item.retry === undefined ||
              item.providerTurnId === null ||
              item.providerThreadId === null
            )
              return { event };
            const retryItem = {
              ...item,
              providerTurnId: item.providerTurnId,
              providerThreadId: item.providerThreadId,
              retry: item.retry,
            };
            if (item.status === "running") {
              runningRetries.set(retryItem.providerTurnId, retryItem);
              return { event, armed: retryItem };
            }
            // A stall marker is set only once the stop is sent, so only the terminal clears it.
            runningRetries.delete(retryItem.providerTurnId);
            return { event, settled: retryItem.providerTurnId };
          }
          if (event.type === "provider_turn.updated") {
            if (event.providerTurn.status === "running") return { event };
            runningRetries.delete(event.providerTurn.id);
            const settled = event.providerTurn.id;
            return stalledRetries.has(settled) &&
              (event.providerTurn.status === "interrupted" ||
                event.providerTurn.status === "cancelled")
              ? {
                  event: { ...event, providerTurn: { ...event.providerTurn, status: "failed" } },
                  settled,
                }
              : { event, settled };
          }
          if (event.type !== "turn.terminal") return { event };
          runningRetries.delete(event.providerTurnId);
          const stalled = stalledRetries.get(event.providerTurnId);
          stalledRetries.delete(event.providerTurnId);
          const settled = event.providerTurnId;
          if (
            stalled === undefined ||
            (event.status !== "interrupted" && event.status !== "cancelled")
          )
            return { event, settled };
          return {
            settled,
            event: {
              type: "turn.terminal",
              driver: event.driver,
              providerThreadId: event.providerThreadId,
              providerTurnId: event.providerTurnId,
              runOrdinal: event.runOrdinal,
              failureItemOrdinal: stalled.ordinal,
              status: "failed",
              failure: { ...stalled.failure, retryable: false },
              retry: stalled.retry,
              ...(stalled.startedAt === null ? {} : { retryStartedAt: stalled.startedAt }),
              threadDisposition: event.threadDisposition,
              ...(event.retainedRuntimeRequestIds === undefined
                ? {}
                : { retainedRuntimeRequestIds: event.retainedRuntimeRequestIds }),
            },
          };
        };
        return {
          track: trackProviderRetry,
          // Runs for every provider event; spans would be per-event noise. Timers are children
          // of the pump fiber, so a released session takes them down.
          update: Effect.fnUntraced(function* (tracked: ReturnType<typeof trackProviderRetry>) {
            const item = tracked.armed;
            if (item === undefined) {
              if (tracked.settled !== undefined) yield* stopStallTimer(tracked.settled);
              return;
            }
            yield* stopStallTimer(item.providerTurnId);
            const window = Duration.sum(
              PROVIDER_RETRY_STALL_TIMEOUT,
              Duration.millis(item.retry.retryDelayMs ?? 0),
            );
            const timer = yield* Effect.gen(function* () {
              // Only a thread that stayed silent for a whole window has stalled.
              do {
                activeSinceCheck.delete(item.providerTurnId);
                yield* Effect.sleep(window);
              } while (activeSinceCheck.has(item.providerTurnId));
              yield* stopStalledRetry(item);
            }).pipe(Effect.forkChild({ startImmediately: true }));
            stallTimers.set(item.providerTurnId, timer);
          }),
        };
      };

      const startEventPump = (entry: LiveSessionEntry, sessionClosed: Deferred.Deferred<void>) => {
        let stoppedByProvider = false;
        let lastSessionStatus = entry.runtime.providerSession.status;
        const retryStalls = makeRetryStallWatch(entry);
        return entry.runtime.events.pipe(
          // Several adapters never end their event stream, and a parked pump retains the whole session.
          Stream.interruptWhen(Deferred.await(sessionClosed)),
          Stream.runForEach((nativeEvent) => {
            if (shutdownSignal.received) return Effect.void;
            // Live output bypasses persistence and subscribers so floods cannot delay domain events.
            if (nativeEvent.type === "command_output.delta") {
              return commandOutput.append(nativeEvent);
            }
            // A query process can exit under a live session, after the run's last event.
            if (nativeEvent.type === "background_work.lost") {
              return writeReleasedWorkNote({
                threadId: nativeEvent.threadId,
                providerSessionId: entry.runtime.providerSessionId,
                providerThreadId: nativeEvent.providerThreadId,
                lostTasks: nativeEvent.tasks,
                lostItems: [],
              }).pipe(Effect.mapError((cause) => eventStreamError(entry.runtime, cause)));
            }
            if (nativeEvent.type === "prompt_suggestion.updated") {
              return SubscriptionRef.update(promptSuggestionStore, (current) => {
                const next = new Map(current);
                next.delete(nativeEvent.threadId);
                next.set(nativeEvent.threadId, {
                  runId: nativeEvent.runId,
                  text: nativeEvent.text,
                });
                for (const threadId of next.keys()) {
                  if (next.size <= MAX_PROMPT_SUGGESTIONS) break;
                  next.delete(threadId);
                }
                return next;
              });
            }
            const tracked = retryStalls.track(nativeEvent);
            const event = tracked.event;
            const armRetryStall = retryStalls.update(tracked);
            const releaseLiveOutput =
              event.type === "turn_item.updated" &&
              event.turnItem.type === "command_execution" &&
              !isOrchestrationV2WorkActive(event.turnItem.status)
                ? commandOutput.finish({
                    threadId: event.turnItem.threadId,
                    itemId: event.turnItem.id,
                  })
                : Effect.void;
            // Metadata can change while idle without extending the runtime's lifetime.
            const metadataOnly =
              event.type === "provider_session.updated" &&
              event.providerSession.status === lastSessionStatus;
            if (event.type === "provider_session.updated") {
              lastSessionStatus = event.providerSession.status;
              if (lastSessionStatus === "stopped") stoppedByProvider = true;
            }
            return observeActivity(
              entry.runtime.providerSessionId,
              event.type === "turn.terminal"
                ? markIdle(
                    entry.runtime.providerSessionId,
                    event.providerThreadId,
                    event.runOrdinal,
                  )
                : metadataOnly
                  ? Effect.void
                  : touchActivity(entry.runtime.providerSessionId, { providerActivity: true }),
            ).pipe(
              Effect.andThen(armRetryStall),
              Effect.andThen(
                event.type === "provider_session.updated"
                  ? persistProviderSessionUpdate(entry, event)
                  : Effect.void,
              ),
              Effect.andThen(
                Effect.gen(function* () {
                  if (
                    event.type === "provider_thread.updated" &&
                    event.providerThread.status === "error" &&
                    event.providerThread.appThreadId !== null
                  ) {
                    yield* forgetProviderThreadLoaded({
                      providerSessionId: entry.runtime.providerSessionId,
                      threadId: event.providerThread.appThreadId,
                      runtime: entry.runtime,
                    });
                  }
                  // Requests and recovered background commands can arrive before a run subscribes.
                  const threadId = sessionScopedArtifactThreadId(event);
                  if (threadId !== undefined) {
                    yield* Effect.gen(function* () {
                      const current = (yield* Ref.get(sessions)).get(
                        sessionKey(entry.runtime.providerSessionId),
                      );
                      if (
                        current?.runtime !== entry.runtime ||
                        ((event.type === "provider_thread.updated" ||
                          (event.type === "turn_item.updated" &&
                            event.turnItem.type === "command_execution")) &&
                          !current.attachedThreadIds.has(threadId))
                      )
                        return;
                      yield* providerEventIngestor
                        .ingestNormalized({
                          providerSessionId: entry.runtime.providerSessionId,
                          providerInstanceId: entry.runtime.instanceId,
                          threadId,
                          event,
                        })
                        .pipe(Effect.mapError((cause) => eventStreamError(entry.runtime, cause)));
                    }).pipe(entry.requestEventPermit.withPermits(1));
                    yield* releaseLiveOutput;
                    return;
                  }
                  yield* publishToSubscribers(entry.eventSubscribers, { type: "event", event });
                  yield* releaseLiveOutput;
                }),
              ),
            );
          }),
          Effect.exit,
          Effect.flatMap((exit) =>
            Effect.gen(function* () {
              if (shutdownSignal.received) return;
              const current = (yield* Ref.get(sessions)).get(
                sessionKey(entry.runtime.providerSessionId),
              );
              if (current?.runtime !== entry.runtime) {
                return;
              }
              if (stoppedByProvider && Exit.isSuccess(exit)) {
                yield* releaseEntry({
                  providerSessionId: entry.runtime.providerSessionId,
                  reason: "manual_shutdown",
                  gracefulSubscribers: true,
                }).pipe(logReleaseFailure(entry.runtime.providerSessionId));
                return;
              }
              // Subscribers read an interrupt as server shutdown, so keep it for that.
              const cause =
                Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
                  ? exit.cause
                  : Cause.fail(
                      eventStreamError(entry.runtime, "Provider event stream ended unexpectedly."),
                    );
              // lastError is the thread banner, so it gets the same bounded
              // message as a failed turn; the raw cause survives only in the log.
              yield* Effect.logWarning("orchestration-v2.provider-session-runtime-failed", {
                providerSessionId: entry.runtime.providerSessionId,
                cause,
              });
              yield* releaseEntry({
                providerSessionId: entry.runtime.providerSessionId,
                reason: "runtime_error",
                detail: makeProviderFailure({ cause }).message,
                eventStreamCause: cause,
              }).pipe(logReleaseFailure(entry.runtime.providerSessionId));
            }),
          ),
          Effect.forkIn(layerScope),
        );
      };

      // Shutdown must fit the launcher's 5 s deadline with up to 15 sessions.
      const sessionScopes = yield* Scope.make("parallel");
      const shutdown = Effect.gen(function* () {
        const activeSessions = [...(yield* Ref.get(sessions)).values()];
        yield* Effect.forEach(
          activeSessions,
          (entry) =>
            releaseEntry({
              providerSessionId: entry.runtime.providerSessionId,
              reason: "server_shutdown",
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("orchestration-v2.driver-session.shutdown-release-failed", {
                  providerSessionId: entry.runtime.providerSessionId,
                  cause,
                }),
              ),
            ),
          { concurrency: "unbounded", discard: true },
        );
      }).pipe(Effect.withSpan("ProviderSessionManager.shutdown"));
      yield* Effect.addFinalizer(() =>
        shutdown.pipe(
          Effect.ensuring(closeScopeWithin(sessionScopes, { reason: "server_shutdown" })),
        ),
      );

      const compactIdleBase = yield* makeIdleCompactionSession({
        registry,
        mcpSessionRegistry,
        mcpSessions,
        clearMcpSession,
        idAllocator,
        installationGate,
        sessionOpen,
        configureMcp: options.configureMcp !== false,
        liveSessions: Ref.get(sessions),
        touch: (id) => observeActivity(id, touchActivity(id)),
      });
      const compactIdleThread: CompactIdleThread = Effect.fn(
        "ProviderSessionManager.compactIdleThread",
      )(function* (candidate) {
        const { appThreadId: threadId, providerSessionId } = candidate.providerThread;
        if (
          Pool.shouldSkipMemoryCompaction(skippedCompactionRuns, threadId, candidate.settledRunId)
        ) {
          return {
            status: "skipped",
            reason: "Optional idle compaction was skipped due to critical host memory pressure.",
          } as const;
        }
        if (providerSessionId === null) return yield* compactIdleBase(candidate);
        const key = sessionKey(providerSessionId);
        return yield* Effect.acquireUseRelease(
          Ref.modify(sessions, (c) => Pool.beginIdleCompactionMap(c, key)),
          () => compactIdleBase(candidate),
          (marked) =>
            marked === undefined
              ? Effect.void
              : updateSessionEntry(providerSessionId, (e) =>
                  Pool.finishIdleCompactionEntry(e, marked),
                ).pipe(Effect.andThen(scheduleIdleRelease(providerSessionId).pipe(Effect.ignore))),
        );
      });

      const setCompactionState = Effect.fn("ProviderSessionManager.setCompactionState")(function* (
        input: { readonly providerSessionId: ProviderSessionId } & Pool.CompactionStatePatch,
      ) {
        const entry = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
        if (entry === undefined) return;
        if (input.compactionPending === true) {
          for (const threadId of entry.attachedThreadIds) skippedCompactionRuns.delete(threadId);
        }
        yield* updateSessionEntry(input.providerSessionId, (c) =>
          Pool.applyCompactionStatePatch(c, input),
        );
      });

      const reuseExistingOpenSession = Effect.fn("ProviderSessionManager.reuseExistingOpenSession")(
        function* (
          existing: LiveSessionEntry,
          input: Parameters<ProviderSessionManagerV2Shape["open"]>[0],
        ) {
          const attached = existing.attachedThreadIds.has(input.threadId);
          if (!attached && !existing.supportsMultipleProviderThreads) {
            return yield* openSessionError(
              input.modelSelection.instanceId,
              input.providerSessionId,
              `Provider ${existing.runtime.driver} does not support attaching multiple app threads to one session.`,
            );
          }
          if (!attached) yield* agentScope.clear(input.threadId);
          yield* ensureThreadAttached({
            providerSessionId: input.providerSessionId,
            threadId: input.threadId,
            providerInstanceId: existing.runtime.instanceId,
          });
          if (
            input.sessionIdleClass !== undefined ||
            !existing.idleClassByThread.has(input.threadId)
          ) {
            const resolvedClass = yield* resolveThreadIdleClass(
              input.threadId,
              input.sessionIdleClass,
            );
            yield* updateSessionEntry(input.providerSessionId, (c) =>
              Pool.withThreadIdleClass(
                c,
                input.threadId,
                resolvedClass,
                input.sessionIdleClass !== undefined,
              ),
            );
          }
          skippedCompactionRuns.delete(input.threadId);
          yield* touchActivity(input.providerSessionId);
          yield* reclaimIdleSessions({ preserveProviderSessionId: input.providerSessionId });
          return existing.exposedRuntime;
        },
      );

      return ProviderSessionManagerV2.of({
        shutdown,
        compactIdleThread,
        setCompactionState,
        setSessionIdleClass: (input) =>
          updateSessionEntry(input.providerSessionId, (c) =>
            Pool.withThreadIdleClass(c, input.threadId, input.sessionIdleClass, true),
          ).pipe(
            Effect.andThen(
              scheduleIdleReleaseInternal(input.providerSessionId).pipe(Effect.ignore),
            ),
          ),
        reclaimIdleSessions,
        open: (input) =>
          sessionOpen.withLock(
            input.providerSessionId,
            Effect.gen(function* () {
              const execution = input.execution?.identity;
              const openError = (cause: unknown) =>
                openSessionError(input.modelSelection.instanceId, input.providerSessionId, cause);
              if (Option.isSome(sourceAuthorization)) {
                const allowed = yield* sourceAuthorization.value
                  .authorizeExecution({
                    threadId: input.threadId,
                    providerInstanceId: input.modelSelection.instanceId,
                    ...(execution === undefined ? {} : { execution }),
                  })
                  .pipe(
                    Effect.map((decision) => decision.decision === "allow"),
                    Effect.orElseSucceed(() => false),
                  );
                if (!allowed) return yield* openError("The thread has no live Run authorization.");
              } else if (execution !== undefined) {
                return yield* openError("Run authorization is unavailable.");
              }
              if (execution !== undefined && options.configureMcp === false) {
                return yield* openError("Protected execution requires MCP configuration.");
              }
              const cwd = input.runtimePolicy.cwd;
              if (cwd !== null) {
                const workspaceIsDirectory = yield* fileSystem.stat(cwd).pipe(
                  Effect.map((stat) => stat.type === "Directory"),
                  Effect.catch((error) => Effect.succeed(error.reason._tag !== "NotFound")),
                );
                if (!workspaceIsDirectory) {
                  return yield* new ProviderWorkspaceMissingError({
                    threadId: input.threadId,
                    cwd,
                  });
                }
              }
              const key = sessionKey(input.providerSessionId);
              const live = (yield* Ref.get(sessions)).get(key);
              if (
                live !== undefined &&
                (live.execution?.runId !== execution?.runId ||
                  live.execution?.bindingId !== execution?.bindingId ||
                  live.execution?.bindingGeneration !== execution?.bindingGeneration)
              ) {
                if (live.busyTurns.size > 0)
                  return yield* openError("The previous Run still owns this provider session.");
                // Native sessions can resume on a fresh process. An older process or retry
                // must never acquire the successor Run's immutable credential.
                yield* releaseEntry({
                  providerSessionId: input.providerSessionId,
                  reason: "manual_shutdown",
                });
              } else if (live !== undefined) {
                yield* releaseForLinkedEnvironments(live);
              }
              const existing = (yield* Ref.get(sessions)).get(key);
              if (existing !== undefined) return yield* reuseExistingOpenSession(existing, input);

              const adapter = yield* registry
                .get(input.modelSelection.instanceId)
                .pipe(Effect.mapError(openError));
              const openedWithLinkedEnvironments = yield* readLinkedEnvironments;
              const prepared = yield* prepareMcpSession(
                input.threadId,
                input.modelSelection.instanceId,
                execution,
              );
              const mcpCredentialId = prepared.mcpCredentialId;
              const dropReservation = Effect.sync(
                makeMcpReservationDropper(input.threadId, () => mcpCredentialId),
              );
              const sessionScope = yield* Scope.fork(sessionScopes);
              // Added before the adapter's finalizers so it runs after them: the pump drains shutdown events first.
              const sessionClosed = yield* Deferred.make<void>();
              yield* Scope.addFinalizer(sessionScope, Deferred.done(sessionClosed, Exit.void));
              yield* agentScope.clear(input.threadId);
              const runtime = yield* installationGate
                .execute(
                  input.modelSelection.instanceId,
                  adapter.openSession({
                    threadId: input.threadId,
                    providerSessionId: input.providerSessionId,
                    modelSelection: input.modelSelection,
                    runtimePolicy: input.runtimePolicy,
                    promptSuggestions: promptSuggestionsEnabled,
                    ...(input.execution ? { execution: input.execution } : {}),
                    ...(input.resumeFromSession
                      ? { resumeFromSession: input.resumeFromSession }
                      : {}),
                    ...(input.initialNativeThreadId !== undefined
                      ? { initialNativeThreadId: input.initialNativeThreadId }
                      : {}),
                    ...(input.initialProviderItemIdentityVersion !== undefined
                      ? {
                          initialProviderItemIdentityVersion:
                            input.initialProviderItemIdentityVersion,
                        }
                      : {}),
                  }),
                )
                .pipe(
                  Effect.provideService(Scope.Scope, sessionScope),
                  // Bound scope close after cleanup; a wedged finalizer must not hold the open lock or interrupter.
                  Effect.onError(() =>
                    dropReservation.pipe(
                      Effect.andThen(
                        prepared.issued
                          ? clearMcpSession(input.threadId, mcpCredentialId)
                          : Effect.void,
                      ),
                      Effect.ensuring(
                        closeScopeWithin(sessionScope, {
                          providerSessionId: input.providerSessionId,
                          reason: "open_failed",
                        }),
                      ),
                    ),
                  ),
                  Effect.mapError(openError),
                  withMetrics({
                    counter: providerSessionsTotal,
                    attributes: { provider: adapter.driver, operation: "open" },
                  }),
                );
              const nowMs = yield* Clock.currentTimeMillis;
              const resolvedIdleClass = yield* resolveThreadIdleClass(
                input.threadId,
                input.sessionIdleClass,
              );
              const eventSubscribers = yield* Ref.make<
                ReadonlyMap<number, Queue.Queue<ProviderSessionEventSignal, Cause.Done>>
              >(new Map());
              const exposedRuntime = decorateRuntime(runtime, eventSubscribers);
              const entry: LiveSessionEntry = {
                ...Pool.createInitialSessionEntryFields({
                  threadId: input.threadId,
                  idleClass: resolvedIdleClass,
                  explicitIdleClass: input.sessionIdleClass !== undefined,
                  nowMs,
                  idleSeq: nextIdleSeq(),
                  mcpCredentialId,
                  supportsMultipleProviderThreads:
                    runtime.providerSession.capabilities.sessions
                      .supportsMultipleProviderThreadsPerSession,
                }),
                ...(execution === undefined ? {} : { execution }),
                openedWithLinkedEnvironments,
                runtime,
                exposedRuntime,
                eventSubscribers,
                requestEventPermit: yield* Semaphore.make(1),
                scope: sessionScope,
              };
              yield* Ref.update(sessions, (current) => new Map(current).set(key, entry));
              yield* dropReservation;
              yield* withActivityError(
                input.providerSessionId,
                writeProviderSessionEvents({
                  runtime,
                  threadIds: [input.threadId],
                  type: "provider-session.attached",
                  payload: runtime.providerSession,
                }),
              ).pipe(
                // Release on interruption too; no event pump or idle timer exists to clean up yet.
                Effect.onError((cause) =>
                  releaseEntry({
                    providerSessionId: input.providerSessionId,
                    ...(Cause.hasInterruptsOnly(cause)
                      ? {
                          reason: "manual_shutdown" as const,
                          detail: "The provider session start was interrupted.",
                        }
                      : {
                          reason: "runtime_error" as const,
                          detail: "Failed to persist the provider-session attachment.",
                        }),
                  }).pipe(logReleaseFailure(input.providerSessionId)),
                ),
              );
              yield* startEventPump(entry, sessionClosed);
              yield* scheduleIdleRelease(input.providerSessionId);
              skippedCompactionRuns.delete(input.threadId);
              yield* reclaimIdleSessions({ preserveProviderSessionId: input.providerSessionId });
              return exposedRuntime;
            }),
          ),
        isLive: (providerSessionId) =>
          Ref.get(sessions).pipe(
            Effect.map((current) => current.has(sessionKey(providerSessionId))),
          ),
        get: Effect.fn("ProviderSessionManager.get")(
          function* (providerSessionId) {
            const entry = (yield* Ref.get(sessions)).get(sessionKey(providerSessionId));
            if (entry === undefined) return Option.none();
            yield* touchActivity(providerSessionId);
            return Option.some(entry.exposedRuntime);
          },
          (effect, providerSessionId) =>
            effect.pipe(
              Effect.mapError(
                (cause) => new ProviderSessionLookupError({ providerSessionId, cause }),
              ),
            ),
        ),
        close: (providerSessionId) =>
          releaseEntry({ providerSessionId, reason: "manual_shutdown" }).pipe(
            mapCloseError(providerSessionId),
          ),
        closeInstance: Effect.fn("ProviderSessionManager.closeInstance")(
          function* (instanceId) {
            const active = [...(yield* Ref.get(sessions)).values()].filter(
              (entry) => entry.runtime.instanceId === instanceId,
            );
            const outcomes = yield* Effect.forEach(
              active,
              (entry) =>
                releaseEntry({
                  providerSessionId: entry.runtime.providerSessionId,
                  reason: "manual_shutdown",
                  detail: `Provider instance ${instanceId} logged out.`,
                }).pipe(Effect.exit),
              { concurrency: "unbounded" },
            );
            const failure = outcomes.find(Exit.isFailure);
            if (failure !== undefined && Exit.isFailure(failure)) {
              return yield* Effect.failCause(failure.cause);
            }
          },
          (effect, instanceId) =>
            effect.pipe(
              mapCloseError(
                ProviderSessionId.make(`provider-session:provider-instance:${instanceId}`),
              ),
            ),
        ),
        release: releaseEntry,
        releaseUnlessBusy: Effect.fn("ProviderSessionManager.releaseUnlessBusy")(function* (input) {
          const key = sessionKey(input.providerSessionId);
          const before = (yield* Ref.get(sessions)).get(key);
          yield* releaseEntry({
            providerSessionId: input.providerSessionId,
            reason: input.reason,
            ...(input.detail === undefined ? {} : { detail: input.detail }),
            keepIfBusyOtherThan: {
              providerThreadIds: input.ownProviderThreadIds,
              throughRunOrdinal: input.throughRunOrdinal,
            },
            ...(input.keepIf === undefined ? {} : { keepIf: input.keepIf }),
          });
          // Scope, not presence: open can install a replacement under the same id meanwhile, and
          // a kept entry is rewritten with the same scope.
          const released =
            before !== undefined && (yield* Ref.get(sessions)).get(key)?.scope !== before.scope;
          // The stopped turn's markBusy cancelled the idle timer and its markIdle may never come.
          if (!released) yield* scheduleIdleReleaseInternal(input.providerSessionId);
          return released;
        }),
        otherWorkingThreads: Effect.fn("ProviderSessionManager.otherWorkingThreads")(
          function* (input) {
            const entry = (yield* Ref.get(sessions)).get(sessionKey(input.providerSessionId));
            if (entry === undefined || !entry.supportsMultipleProviderThreads) return [];
            return yield* Effect.filter(
              [...entry.attachedThreadIds].filter((threadId) => threadId !== input.threadId),
              (threadId) =>
                // Runs, not the shell's activeRunId: the shell omits silent runs such as idle
                // compaction. Background work outlives its run and still needs the process.
                Effect.zipWith(
                  projectionStore.getThreadRecords(threadId, ["runs"]),
                  projectionStore.getThreadShell(threadId),
                  ({ runs }, shell) =>
                    runs.some((run) => WORKING_RUN_STATUSES.has(run.status)) ||
                    (shell?.pendingBackgroundTasks?.length ?? 0) > 0,
                ).pipe(
                  // An unreadable thread may still be working; never kill it unseen.
                  Effect.orElseSucceed(() => true),
                ),
            );
          },
        ),
        detach: Effect.fn("ProviderSessionManager.detach")(
          function* (input) {
            const key = sessionKey(input.providerSessionId);
            const currentEntry = (yield* Ref.get(sessions)).get(key);
            let detachedProviderThreads: ReadonlyArray<OrchestrationV2ProviderThread> = [];
            if (currentEntry?.supportsMultipleProviderThreads === true) {
              const projection = yield* Effect.option(
                projectionStore.getThreadRecords(input.threadId, [
                  "providerThreads",
                  "providerTurns",
                ]),
              );
              if (Option.isSome(projection)) {
                const providerThreads = new Map(
                  projection.value.providerThreads
                    .filter((thread) => thread.providerSessionId === input.providerSessionId)
                    .map((thread) => [thread.id, thread] as const),
                );
                detachedProviderThreads = [...providerThreads.values()];
                const activeTurns = projection.value.providerTurns.filter(
                  (turn) => turn.status === "running" && providerThreads.has(turn.providerThreadId),
                );
                yield* Effect.forEach(
                  activeTurns,
                  (turn) =>
                    currentEntry.exposedRuntime
                      .interruptTurn({
                        providerThread: providerThreads.get(turn.providerThreadId)!,
                        providerTurnId: turn.id,
                      })
                      .pipe(
                        Effect.catchCause((cause) =>
                          Effect.logWarning(
                            "orchestration-v2.driver-session.detach-interrupt-failed",
                            {
                              providerSessionId: input.providerSessionId,
                              threadId: input.threadId,
                              providerTurnId: turn.id,
                              cause,
                            },
                          ),
                        ),
                      ),
                  { concurrency: 1, discard: true },
                );
              }
            }
            const detachResult = yield* Ref.modify(sessions, (current) => {
              const entry = current.get(key);
              if (entry === undefined || !entry.attachedThreadIds.has(input.threadId)) {
                return [undefined, current] as const;
              }
              const next = Pool.detachThreadEntryState(entry, input.threadId, {
                revokeMcpCredential: input.revokeMcpCredential === true,
                clearIdleUnloads: true,
              });
              return [next, new Map(current).set(key, next.entry)] as const;
            });
            if (detachResult !== undefined) {
              yield* Effect.forEach(detachResult.idleUnloadFibers, cancelIdleFiber, {
                discard: true,
              });
            }
            const detached = detachResult?.entry;
            // Plain detaches preserve credentials held by live shared providers across workspace handoffs.
            if (input.revokeMcpCredential === true) yield* clearMcpSession(input.threadId);
            if (detached === undefined) return;
            if (
              detached.attachedThreadIds.size === 0 &&
              !detached.supportsMultipleProviderThreads
            ) {
              yield* releaseEntry({
                providerSessionId: input.providerSessionId,
                reason: "manual_shutdown",
                ...(input.detail === undefined ? {} : { detail: input.detail }),
                detachedThreadId: input.threadId,
              });
              return;
            }
            const unloadThread = detached.exposedRuntime.unloadThread;
            if (detached.supportsMultipleProviderThreads && unloadThread !== undefined) {
              // The projection includes native children owned by other app threads;
              // lock each owner so an attached child stays loaded and later attaches wait.
              for (const providerThread of detachedProviderThreads) {
                if (providerThread.nativeThreadRef === null) continue;
                const ownerThreadId = providerThread.appThreadId ?? input.threadId;
                yield* threadAttachment.withLock(
                  threadAttachmentKey({
                    providerSessionId: input.providerSessionId,
                    threadId: ownerThreadId,
                  }),
                  Effect.gen(function* () {
                    const entry = (yield* Ref.get(sessions)).get(key);
                    if (
                      entry?.runtime !== detached.runtime ||
                      entry.attachedThreadIds.has(ownerThreadId)
                    )
                      return;
                    yield* unloadWithTimeout(unloadThread, {
                      providerSessionId: input.providerSessionId,
                      threadId: ownerThreadId,
                      providerThread,
                      logEvent: "orchestration-v2.driver-session.detach-unload-failed",
                    });
                  }),
                );
              }
            }
            yield* scheduleIdleRelease(input.providerSessionId);
          },
          (effect, input) =>
            effect.pipe(mapReleaseError(input.providerSessionId, "manual_shutdown")),
        ),
        forgetLoadedProviderThread: (input) =>
          updateSessionEntry(input.providerSessionId, (entry) =>
            entry.loadedProviderThreadKeyByThread.get(input.threadId) !==
            providerThreadLoadKey({ ...input, runtime: entry.runtime })
              ? entry
              : {
                  ...entry,
                  loadedProviderThreadKeyByThread: withoutMapKey(
                    entry.loadedProviderThreadKeyByThread,
                    input.threadId,
                  ),
                },
          ),
        // Stored suggestions can outlive a deleted thread, so check the thread before serving one.
        subscribePromptSuggestion: (threadId) =>
          SubscriptionRef.changes(promptSuggestionStore).pipe(
            Stream.map((suggestions) => suggestions.get(threadId) ?? null),
            Stream.changes,
            Stream.mapEffect((suggestion) =>
              suggestion === null
                ? Effect.succeed(null)
                : projectionStore.getThread(threadId).pipe(
                    Effect.map((thread) => (thread.deletedAt === null ? suggestion : null)),
                    Effect.orElseSucceed(() => null),
                  ),
            ),
            Stream.changes,
          ),
      } satisfies ProviderSessionManagerV2Shape);
    }),
  );

export const layer = layerWithOptions();
