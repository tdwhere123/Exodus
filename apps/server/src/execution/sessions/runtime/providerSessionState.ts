import type { ProviderSessionManagerV2LayerOptions } from "./providerSessionTypes.ts";
import { AgentScope } from "@exodus/shared/AgentScope";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import { resolveProjectSettings } from "@exodus/shared/projectSettings";
import type { ExecutionAppThread } from "@exodus/contracts/execution";
import type { HostResourcesSnapshot } from "@exodus/contracts/host";
import type { ProviderSessionId, ThreadId, RunId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as ProviderInstallationGate from "../../provider/installation/ProviderInstallationGate.ts";
import * as ProjectService from "../../../workspace/project/store/ProjectService.ts";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import * as ProviderMcpCredentialPort from "@exodus/provider-core/server/ProviderMcpCredentialPort";
import * as SourceAuthorization from "../../../access/disclosure/SourceAuthorization.ts";
import * as EventSink from "../../commit/EventSink.ts";
import * as CommandOutputHub from "../CommandOutputHub.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as ProviderEventIngestor from "../../commit/ProviderEventIngestor.ts";
import * as HostResources from "../../../host/perception/telemetry/HostResources.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import * as Pool from "../idleSessionPool.ts";
import { sessionKey } from "../IdleCompactionSession.ts";
import * as ProjectionStore from "../../projection/ProjectionStore.ts";
import type { LiveSessionEntry } from "../liveSessionEntry.ts";

import { captureAgentListener } from "./idleReleaseProtection.ts";

const resolveAgentAccessSettings = Effect.fn("ProviderSessionManagerV2.agentAccessSettings")(
  function* (
    serverSettings: Option.Option<ServerSettings.ServerSettingsService["Service"]>,
    projectionStore: ProjectionStore.ProjectionStoreV2["Service"],
    projectService: Option.Option<ProjectService.ProjectService["Service"]>,
    threadId: ThreadId,
  ) {
    if (Option.isNone(serverSettings)) return { browser: true, device: false };
    return yield* Effect.gen(function* () {
      const settings = yield* serverSettings.value.getSettings;
      const thread = yield* projectionStore.getThread(threadId);
      const overrides = Object.values(settings.projectSettingsOverrides);
      const browserOver = overrides.some((e) => e.enableAgentBrowserAccess !== undefined);
      const deviceOver = overrides.some((e) => e.enableAgentDeviceAccess !== undefined);
      if ((browserOver || deviceOver) && thread.projectId !== null) {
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
  },
);

const resolveThreadIdleClassFor = Effect.fn("ProviderSessionManager.resolveThreadIdleClass")(
  function* (
    sourceAuthorization: Option.Option<SourceAuthorization.SourceAuthorization["Service"]>,
    projectionStore: ProjectionStore.ProjectionStoreV2["Service"],
    threadId: ThreadId,
    explicit?: Pool.SessionIdleClass,
    knownThread?: ExecutionAppThread,
  ): Effect.fn.Return<Pool.SessionIdleClass> {
    if (explicit !== undefined) return explicit;
    const worker =
      Option.isSome(sourceAuthorization) && sourceAuthorization.value.isWorkerThread
        ? yield* sourceAuthorization.value
            .isWorkerThread(threadId)
            .pipe(Effect.orElseSucceed(() => false))
        : false;
    if (worker) return "background_worker";
    const thread =
      knownThread ??
      (yield* projectionStore.getThread(threadId).pipe(Effect.orElseSucceed(() => undefined)));
    return Pool.classifyThreadIdleClass({ thread });
  },
);

// Layer lifecycle helper; inherits the caller's layer Scope for signal handler cleanup.
const installShutdownSignal = Effect.fnUntraced(function* () {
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
  return shutdownSignal;
});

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
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const providerEventIngestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const agentScope = yield* AgentScope;
  const installationGate = yield* ProviderInstallationGate.ProviderInstallationGate;
  const agentAccessSettings = (threadId: ThreadId) =>
    resolveAgentAccessSettings(serverSettings, projectionStore, projectService, threadId);
  const readLinkedEnvironments =
    options.configureMcp === false || Option.isNone(serverSettings)
      ? Effect.undefined
      : serverSettings.value.getSettings.pipe(
          Effect.map((settings) => settings.linkedEnvironmentsEnabled),
          Effect.orElseSucceed(() => null),
        );
  const layerScope = yield* Effect.scope;
  const shutdownSignal = yield* installShutdownSignal();
  const sessions = yield* Ref.make(new Map<string, LiveSessionEntry>());
  // Retry per released entry; reusing ids must not lose cleanup for earlier threads.
  const releaseRecordRetries = yield* FiberSet.make();
  const nextSubscriberId = yield* Ref.make(0);
  const sessionOpen = yield* KeyedLock.make<ProviderSessionId>();
  const idlePoolPolicy = Pool.resolveIdleSessionPoolPolicy(options);
  let idleSeq = 0;
  const nextIdleSeq = () => ++idleSeq;
  const skippedCompactionRuns = yield* Ref.make<ReadonlyMap<ThreadId, RunId | null>>(new Map());
  const clearSkippedCompaction = (threadIds: Iterable<ThreadId>) =>
    Ref.update(skippedCompactionRuns, (c) => Pool.withoutSkippedCompaction(c, threadIds));
  const reclaimSemaphore = yield* Semaphore.make(1);
  // Serialized by reclaimSemaphore. A sample can justify at most one pressure release,
  // including when a second reclamation pass starts before the next host poll.
  let consumedPressure: HostResourcesSnapshot | null = null;
  const recordPressureRelease = (snapshot: HostResourcesSnapshot) => {
    consumedPressure = snapshot;
  };
  const readHostMemory = Effect.gen(function* () {
    if (Option.isNone(hostResources)) return null;
    const { read, perception } = hostResources.value;
    let snapshot = yield* read;
    if (snapshot.freshness.status === "stale" && perception) {
      yield* perception.observeMemory ?? perception.refresh;
      snapshot = yield* read;
    }
    if (snapshot.freshness.status !== "fresh") return null;
    if (perception && snapshot.epoch !== perception.epoch) return null;
    if (
      snapshot.epoch === consumedPressure?.epoch &&
      snapshot.revision <= consumedPressure.revision
    )
      return null;
    return snapshot;
  }).pipe(Effect.catchCause(() => Effect.succeed(null)));
  const resolveThreadIdleClass = (
    threadId: ThreadId,
    explicit?: Pool.SessionIdleClass,
    knownThread?: ExecutionAppThread,
  ) =>
    resolveThreadIdleClassFor(
      sourceAuthorization,
      projectionStore,
      threadId,
      explicit,
      knownThread,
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
    idAllocator,
    providerEventIngestor,
    projectionStore,
    agentScope,
    hasAgentListener: yield* captureAgentListener,
    installationGate,
    agentAccessSettings,
    readLinkedEnvironments,
    layerScope,
    shutdownSignal,
    sessions,
    releaseRecordRetries,
    nextSubscriberId,
    sessionOpen,
    idlePoolPolicy,
    nextIdleSeq,
    skippedCompactionRuns,
    clearSkippedCompaction,
    reclaimSemaphore,
    readHostMemory,
    recordPressureRelease,
    resolveThreadIdleClass,
    updateSessionEntry,
  };
});
