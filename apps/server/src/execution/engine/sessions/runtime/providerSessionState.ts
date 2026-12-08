import { PortDiscovery } from "../../../../workspace/preview/session/PortScanner.ts";
import type { ProviderSessionManagerV2LayerOptions } from "./providerSessionTypes.ts";
import { AgentScope } from "@exodus/shared/AgentScope";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import { resolveProjectSettings } from "@exodus/shared/projectSettings";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2PromptSuggestion,
} from "@exodus/contracts/execution";
import type { ProviderSessionId, ThreadId, RunId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ProviderInstallationGate from "../../../provider/installation/ProviderInstallationGate.ts";
import * as ProjectService from "../../../../workspace/project/store/ProjectService.ts";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import * as ServerSettings from "../../../../host/settings/serverSettings.ts";
import * as ProviderMcpCredentialPort from "@exodus/provider-core/server/ProviderMcpCredentialPort";
import * as SourceAuthorization from "../../../../access/disclosure/SourceAuthorization.ts";
import * as EventSink from "../../commit/EventSink.ts";
import * as CommandOutputHub from "../CommandOutputHub.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as ProviderEventIngestor from "../../commit/ProviderEventIngestor.ts";
import * as HostResources from "../../../../host/perception/telemetry/HostResources.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import * as Pool from "../idleSessionPool.ts";
import { sessionKey } from "../IdleCompactionSession.ts";
import * as ProjectionStore from "../../projection/ProjectionStore.ts";
import type { LiveSessionEntry } from "../liveSessionEntry.ts";
import { DEFAULT_MAX_IDLE_PIN_MS } from "./providerSessionTypes.ts";

export const captureProviderSessionState = Effect.fnUntraced(function* ({
  options,
}: {
  readonly options: ProviderSessionManagerV2LayerOptions;
}) {
  const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const fileSystem = yield* FileSystem.FileSystem;
  const mcpCredentials = yield* ProviderMcpCredentialPort.ProviderMcpCredentialPort;
  const sourceAuthorization = yield* Effect.serviceOption(SourceAuthorization.SourceAuthorization);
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
  const scanner = yield* Effect.serviceOption(PortDiscovery);
  const hasAgentListener = (threads: ReadonlySet<ThreadId>) =>
    threads.size > 0 && Option.isSome(scanner)
      ? scanner.value
          .hasAgentServerForThreads(threads)
          .pipe(Effect.catchCause(() => Effect.succeed(false)))
      : Effect.succeed(false);
  const installationGate = yield* ProviderInstallationGate.ProviderInstallationGate;
  // Labs flag, read live: Codex per turn (its shared session outlives a toggle), Claude per query.
  // Unreadable settings keep it off.
  const promptSuggestionsEnabled = Option.isNone(serverSettings)
    ? Effect.succeed(false)
    : serverSettings.value.getSettings.pipe(
        Effect.map((settings) => settings.promptSuggestionsEnabled),
        Effect.orElseSucceed(() => false),
      );
  const agentAccessSettings = Effect.fn("ProviderSessionManagerV2.agentAccessSettings")(function* (
    threadId: ThreadId,
  ) {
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
            device: settings.enableDeviceSupport && !deviceOver && settings.enableAgentDeviceAccess,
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
        Effect.logWarning("Could not resolve agent access; withholding browser and device tools.", {
          threadId,
          cause,
        }).pipe(Effect.as({ browser: false, device: false })),
      ),
    );
  });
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
  const skippedCompactionRuns = yield* Ref.make<ReadonlyMap<ThreadId, RunId | null>>(new Map());
  const clearSkippedCompaction = (threadIds: Iterable<ThreadId>) =>
    Ref.update(skippedCompactionRuns, (c) => Pool.withoutSkippedCompaction(c, threadIds));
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
  const updateSessionEntry = (
    providerSessionId: ProviderSessionId,
    update: (entry: LiveSessionEntry) => LiveSessionEntry,
  ) =>
    Ref.update(sessions, (current) =>
      Pool.updateMapEntry(current, sessionKey(providerSessionId), update),
    );

  return {
    registry,
    fileSystem,
    mcpCredentials,
    sourceAuthorization,
    mcpSessions,
    eventSink,
    commandOutput,
    promptSuggestionStore,
    idAllocator,
    providerEventIngestor,
    projectionStore,
    agentScope,
    hasAgentListener,
    installationGate,
    promptSuggestionsEnabled,
    agentAccessSettings,
    readLinkedEnvironments,
    layerScope,
    shutdownSignal,
    sessions,
    releaseRecordRetries,
    nextSubscriberId,
    sessionOpen,
    threadAttachment,
    threadAttachmentKey,
    idlePoolPolicy,
    maxIdlePinMs,
    nextIdleSeq,
    skippedCompactionRuns,
    clearSkippedCompaction,
    reclaimSemaphore,
    readHostMemory,
    resolveThreadIdleClass,
    updateSessionEntry,
  };
});
