import {
  AuthAccessStreamError,
  authScopeResponse,
  type AuthAccessStreamEvent,
} from "@exodus/contracts/access";
import { AuthSessionId } from "@exodus/contracts/protocol/identity";
import {
  serverProviderDeltas,
  type ServerConfig as ClientServerConfig,
  type ServerConfigStreamEvent,
  type ServerProvider,
} from "@exodus/contracts/host";
import { withUsageLimitsCommands } from "@exodus/shared/usageLimits";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import {
  releaseHeapAttribution,
  retainHeapAttribution,
} from "../../../host/diagnostics/metrics/HeapAttribution.ts";
import { offerDropping } from "../../../platform/observability/boundedQueue.ts";

import type * as EnvironmentAuth from "../../../access/session/EnvironmentAuth.ts";
import type * as PairingGrantStore from "../../../access/session/store/PairingGrantStore.ts";
import type * as SessionStore from "../../../access/session/store/SessionStore.ts";
import type * as DirectEndpoints from "../../../host/connection/endpoints/DirectEndpoints.ts";
import type * as RemoteOpenTargets from "../../../host/connection/endpoints/RemoteOpenTargets.ts";
import type * as EnvironmentTheme from "../../../host/settings/environmentTheme.ts";
import type * as Keybindings from "../../../host/settings/keybindings.ts";
import type * as ExternalLauncher from "../../../platform/process/externalLauncher.ts";
import type * as ProviderInstanceRegistry from "../../../execution/provider/registry/ProviderInstanceRegistry.ts";
import type * as ProviderRegistry from "../../../execution/provider/registry/ProviderRegistry.ts";
import type * as ResourceTelemetry from "../../../host/perception/telemetry/ResourceTelemetry.ts";
import { rpcInitialItems } from "../session/rpcInitialItems.ts";
import type * as ServerLifecycleEvents from "../../../platform/lifecycle/serverLifecycleEvents.ts";
import {
  redactServerSettingsForClient,
  type ServerSettingsService,
} from "../../../host/settings/serverSettings.ts";
import { SettingsDriverMetadataRef } from "../../../host/settings/settingsDriverMetadata.ts";

const PROVIDER_STATUS_DEBOUNCE_MS = 200;

export interface SubscribeServerConfigInput {
  readonly environmentThemes?: boolean | undefined;
  readonly usageLimitsCommand?: boolean | undefined;
  readonly workspaceSnapshotsOnDemand?: boolean | undefined;
  readonly providerCatalogsOnDemand?: boolean | undefined;
  readonly providerCatalogDigests?: boolean | undefined;
  readonly providerStatusDeltas?: boolean | undefined;
}

// Subscription setup shares the enclosing RPC request span.
const bufferStreamsBeforeSnapshot = Effect.fnUntraced(function* <A, E, R>(
  sources: ReadonlyArray<Stream.Stream<A, E, R>>,
) {
  const liveBuffer = yield* Queue.dropping<A>(256);
  for (const source of sources) {
    yield* Effect.forkScoped(
      Stream.runForEach(source, (item) =>
        offerDropping(liveBuffer, item, "ws.subscription-buffer"),
      ),
      { startImmediately: true },
    );
  }
  return liveBuffer;
});

// Deltas are taken from the list this client last received, which a late snapshot replaces.
const withProviderStatusDeltas = (sent: ReadonlyArray<ServerProvider>) =>
  Stream.mapAccum(
    () => sent,
    (
      previous,
      event: ServerConfigStreamEvent,
    ): readonly [ReadonlyArray<ServerProvider>, ReadonlyArray<ServerConfigStreamEvent>] => {
      if (event.type === "snapshot") return [event.config.providers, [event]];
      if (event.type !== "providerStatuses") return [previous, [event]];
      const { providers } = event.payload;
      return [
        providers,
        [
          {
            version: 1,
            type: "providerStatusDeltas",
            payload: { providers: serverProviderDeltas(previous, providers) },
          },
        ],
      ];
    },
  );

function buildProviderStatusesStream(input: {
  readonly providerRegistry: Pick<
    ProviderRegistry.ProviderRegistry["Service"],
    "getProviders" | "streamChanges"
  >;
  readonly initialProviders: ReadonlyArray<ServerProvider>;
  readonly usageLimitsCommand: boolean;
  readonly workspaceSnapshotsOnDemand: boolean;
  readonly currentCatalogsPerCwd: Effect.Effect<ReadonlySet<string>>;
  readonly catalogDigests: boolean;
  readonly withoutWorkspaceSnapshots: (
    providers: ReadonlyArray<ServerProvider>,
    catalogsPerCwd?: ReadonlySet<string>,
    catalogDigests?: boolean,
  ) => ServerProvider[];
}) {
  return Stream.concat(
    Stream.fromEffect(input.providerRegistry.getProviders),
    input.providerRegistry.streamChanges,
  ).pipe(
    Stream.map((providers) =>
      input.usageLimitsCommand ? withUsageLimitsCommands(providers) : providers,
    ),
    // Stripped before the de-dupe below, so snapshot-only changes send nothing.
    Stream.mapEffect((commandProviders) =>
      input.workspaceSnapshotsOnDemand
        ? input.currentCatalogsPerCwd.pipe(
            Effect.map((catalogsPerCwd) =>
              input.withoutWorkspaceSnapshots(
                commandProviders,
                catalogsPerCwd,
                input.catalogDigests,
              ),
            ),
          )
        : Effect.succeed(commandProviders),
    ),
    // Compare initial paired values with the snapshot; blindly dropping them loses changes between snapshot and subscription.
    (updates) => Stream.concat(rpcInitialItems([input.initialProviders]), updates),
    Stream.changesWith((previous, next) => JSON.stringify(previous) === JSON.stringify(next)),
    Stream.drop(1),
    Stream.map((providers) => ({
      version: 1 as const,
      type: "providerStatuses" as const,
      payload: { providers },
    })),
    Stream.debounce(Duration.millis(PROVIDER_STATUS_DEBOUNCE_MS)),
  );
}

interface SubscribeServerConfigDeps<EConfig, RConfig> {
  readonly providerInstances: Pick<
    ProviderInstanceRegistry.ProviderInstanceRegistry["Service"],
    "listInstances"
  >;
  readonly keybindings: Pick<Keybindings.Keybindings["Service"], "subscribeChanges">;
  readonly serverSettings: Pick<ServerSettingsService["Service"], "subscribeChanges">;
  readonly remoteOpenTargets: RemoteOpenTargets.RemoteOpenTargets["Service"];
  readonly directEndpoints: Pick<
    DirectEndpoints.DirectEndpoints["Service"],
    "resolve" | "resolveAvailable"
  >;
  readonly providerRegistry: Pick<
    ProviderRegistry.ProviderRegistry["Service"],
    "getProviders" | "streamChanges"
  >;
  readonly environmentTheme: Pick<
    EnvironmentTheme.EnvironmentThemeService["Service"],
    "streamChanges"
  >;
  readonly externalLauncher: Pick<
    ExternalLauncher.ExternalLauncher["Service"],
    "resolveAvailableEditors" | "resolveFileManagerRevealKind"
  >;
  readonly settingsClient: { readonly secretReferences: boolean };
  readonly loadServerConfig: (options: {
    readonly usageLimitsCommand: boolean;
    readonly workspaceSnapshotsOnDemand: boolean;
    readonly deferNetworkDiscovery: boolean;
    readonly catalogsPerCwd?: ReadonlySet<string>;
    readonly catalogDigests?: boolean;
  }) => Effect.Effect<ClientServerConfig, EConfig, RConfig>;
  readonly withLateConfigDiscovery: <E, R>(
    config: ClientServerConfig,
    liveUpdates: Stream.Stream<ServerConfigStreamEvent, E, R>,
    launcher: Pick<
      ExternalLauncher.ExternalLauncher["Service"],
      "resolveAvailableEditors" | "resolveFileManagerRevealKind"
    >,
    remoteOpenTargets: RemoteOpenTargets.RemoteOpenTargets["Service"],
    directEndpoints: Pick<DirectEndpoints.DirectEndpoints["Service"], "resolve">,
  ) => Stream.Stream<ServerConfigStreamEvent, E, R>;
  readonly withoutWorkspaceSnapshots: (
    providers: ReadonlyArray<ServerProvider>,
    catalogsPerCwd?: ReadonlySet<string>,
    catalogDigests?: boolean,
  ) => ServerProvider[];
}

const makeCatalogsPerCwdReader = <EConfig, RConfig>(
  input: SubscribeServerConfigInput,
  providerInstances: SubscribeServerConfigDeps<EConfig, RConfig>["providerInstances"],
) =>
  input.workspaceSnapshotsOnDemand === true && input.providerCatalogsOnDemand === true
    ? // Only providers that can scan a cwd answer the client's on-demand catalog fetch.
      // Read per update, since a replaced instance can change that.
      providerInstances.listInstances.pipe(
        Effect.map(
          (instances) =>
            new Set(
              instances
                .filter((instance) => instance.snapshotForCwd !== undefined)
                .map((instance) => instance.instanceId),
            ),
        ),
      )
    : Effect.succeed(new Set<string>());

const buildServerConfigLiveUpdates = <EConfig, RConfig>(options: {
  readonly input: SubscribeServerConfigInput;
  readonly deps: SubscribeServerConfigDeps<EConfig, RConfig>;
  readonly config: ClientServerConfig;
  readonly currentCatalogsPerCwd: Effect.Effect<ReadonlySet<string>>;
  readonly keybindingsChanges: Effect.Success<
    SubscribeServerConfigDeps<EConfig, RConfig>["keybindings"]["subscribeChanges"]
  >;
  readonly settingsChanges: Effect.Success<
    SubscribeServerConfigDeps<EConfig, RConfig>["serverSettings"]["subscribeChanges"]
  >;
  readonly driverMetadata: Effect.Success<typeof SettingsDriverMetadataRef>;
}) => {
  const keybindingsUpdates = options.keybindingsChanges.pipe(
    Stream.map((event) => ({
      version: 1 as const,
      type: "keybindingsUpdated" as const,
      payload: {
        keybindings: event.keybindings,
        issues: event.issues,
      },
    })),
  );
  const providerStatuses = buildProviderStatusesStream({
    providerRegistry: options.deps.providerRegistry,
    initialProviders: options.config.providers,
    usageLimitsCommand: options.input.usageLimitsCommand === true,
    workspaceSnapshotsOnDemand: options.input.workspaceSnapshotsOnDemand === true,
    currentCatalogsPerCwd: options.currentCatalogsPerCwd,
    catalogDigests: options.input.providerCatalogDigests === true,
    withoutWorkspaceSnapshots: options.deps.withoutWorkspaceSnapshots,
  });
  // Gate capability-specific events; older clients reject them and lose their config subscription.
  const environmentThemeUpdates =
    options.input.environmentThemes === true
      ? options.deps.environmentTheme.streamChanges.pipe(
          Stream.map((themes) => ({
            version: 1 as const,
            type: "environmentThemesUpdated" as const,
            payload: { themes },
          })),
        )
      : Stream.empty;
  const settingsUpdates = Stream.map(options.settingsChanges, (settings) => ({
    version: 1 as const,
    type: "settingsUpdated" as const,
    payload: {
      settings: redactServerSettingsForClient(
        settings,
        options.deps.settingsClient,
        options.driverMetadata,
      ),
    },
  }));
  return Stream.merge(
    keybindingsUpdates,
    Stream.merge(providerStatuses, Stream.merge(settingsUpdates, environmentThemeUpdates)),
  );
};

// Subscription setup shares the enclosing RPC request span.
const buildServerConfigStream = Effect.fnUntraced(function* <EConfig, RConfig>(
  input: SubscribeServerConfigInput,
  deps: SubscribeServerConfigDeps<EConfig, RConfig>,
) {
  const usageLimitsCommand = input.usageLimitsCommand === true;
  const workspaceSnapshotsOnDemand = input.workspaceSnapshotsOnDemand === true;
  const currentCatalogsPerCwd = makeCatalogsPerCwdReader(input, deps.providerInstances);
  const catalogDigests = input.providerCatalogDigests === true;
  // Buffer changes through discovery and the initial snapshot's send.
  const keybindingsChanges = yield* deps.keybindings.subscribeChanges;
  const settingsChanges = yield* deps.serverSettings.subscribeChanges;
  const driverMetadata = yield* SettingsDriverMetadataRef;
  const remoteTargets = yield* Effect.forkScoped(deps.remoteOpenTargets.resolveTargets(), {
    startImmediately: true,
  });
  const directResult = yield* Effect.forkScoped(
    deps.directEndpoints
      .resolve()
      .pipe(Effect.catchCause(() => deps.directEndpoints.resolveAvailable())),
    { startImmediately: true },
  );
  const config = yield* deps.loadServerConfig({
    usageLimitsCommand,
    workspaceSnapshotsOnDemand,
    deferNetworkDiscovery: true,
    catalogsPerCwd: yield* currentCatalogsPerCwd,
    catalogDigests,
  });
  const liveUpdates = buildServerConfigLiveUpdates({
    input,
    deps,
    config,
    currentCatalogsPerCwd,
    keybindingsChanges,
    settingsChanges,
    driverMetadata,
  });
  const remoteResult = yield* Effect.sync(() => remoteTargets.pollUnsafe());
  const initialConfig =
    remoteResult?._tag === "Success"
      ? { ...config, remoteOpenTargets: remoteResult.value }
      : config;
  const updates = deps.withLateConfigDiscovery(
    initialConfig,
    liveUpdates,
    deps.externalLauncher,
    { resolveTargets: () => Fiber.join(remoteTargets) },
    { resolve: () => Fiber.join(directResult) },
  );
  return Stream.concat(
    rpcInitialItems([{ version: 1 as const, type: "snapshot" as const, config: initialConfig }]),
    input.providerStatusDeltas === true
      ? updates.pipe(withProviderStatusDeltas(initialConfig.providers))
      : updates,
  );
});

export function subscribeServerConfigStream<EConfig, RConfig>(
  input: SubscribeServerConfigInput,
  deps: SubscribeServerConfigDeps<EConfig, RConfig>,
) {
  return Stream.unwrap(buildServerConfigStream(input, deps));
}

export function subscribeServerLifecycleStream(
  lifecycleEvents: Pick<
    ServerLifecycleEvents.ServerLifecycleEvents["Service"],
    "stream" | "snapshot"
  >,
) {
  return Stream.unwrap(
    Effect.gen(function* () {
      const liveBuffer = yield* bufferStreamsBeforeSnapshot([lifecycleEvents.stream]);
      const snapshot = yield* lifecycleEvents.snapshot;
      const snapshotEvents = Array.from(snapshot.events).toSorted(
        (left, right) => left.sequence - right.sequence,
      );
      const liveEvents = Stream.fromQueue(liveBuffer).pipe(
        Stream.filter((event) => event.sequence > snapshot.sequence),
      );
      return Stream.concat(rpcInitialItems(snapshotEvents), liveEvents);
    }),
  );
}

function toAuthAccessStreamEvent(
  change: Exclude<
    PairingGrantStore.BootstrapCredentialChange | SessionStore.SessionCredentialChange,
    { readonly type: "connectDevicesChanged" }
  >,
  revision: number,
  currentSessionId: AuthSessionId,
): AuthAccessStreamEvent {
  switch (change.type) {
    case "pairingLinkUpserted":
      return {
        version: 1,
        revision,
        type: "pairingLinkUpserted",
        payload: { ...change.pairingLink, ...authScopeResponse(change.pairingLink.scopes) },
      };
    case "pairingLinkRemoved":
      return {
        version: 1,
        revision,
        type: "pairingLinkRemoved",
        payload: { id: change.id },
      };
    case "clientUpserted":
      return {
        version: 1,
        revision,
        type: "clientUpserted",
        payload: {
          ...change.clientSession,
          ...authScopeResponse(change.clientSession.scopes),
          current: change.clientSession.sessionId === currentSessionId,
        },
      };
    case "clientRemoved":
      return {
        version: 1,
        revision,
        type: "clientRemoved",
        payload: { sessionId: change.sessionId },
      };
  }
}

function loadAuthAccessSnapshot(
  serverAuth: Pick<
    EnvironmentAuth.EnvironmentAuth["Service"],
    "listPairingLinks" | "listClientSessions" | "listConnectDevices"
  >,
  currentSessionId: AuthSessionId,
) {
  return Effect.all({
    pairingLinks: serverAuth.listPairingLinks(),
    clientSessions: serverAuth.listClientSessions(currentSessionId),
    connectDevices: serverAuth.listConnectDevices(),
  }).pipe(
    Effect.mapError(
      (error) =>
        new AuthAccessStreamError({
          message: error.message,
        }),
    ),
  );
}

export function subscribeAuthAccessStream(deps: {
  readonly serverAuth: Pick<
    EnvironmentAuth.EnvironmentAuth["Service"],
    "listPairingLinks" | "listClientSessions" | "listConnectDevices"
  >;
  readonly bootstrapCredentials: Pick<
    PairingGrantStore.PairingGrantStore["Service"],
    "streamChanges"
  >;
  readonly sessions: Pick<SessionStore.SessionStore["Service"], "streamChanges">;
  readonly currentSessionId: AuthSessionId;
}) {
  return Stream.unwrap(
    Effect.gen(function* () {
      // Each store subscribes only when consumed, so start both before the snapshot read.
      const liveBuffer = yield* bufferStreamsBeforeSnapshot<
        PairingGrantStore.BootstrapCredentialChange | SessionStore.SessionCredentialChange,
        never,
        never
      >([deps.bootstrapCredentials.streamChanges, deps.sessions.streamChanges]);
      const initialSnapshot = yield* loadAuthAccessSnapshot(deps.serverAuth, deps.currentSessionId);
      const revisionRef = yield* Ref.make(1);

      const liveEvents: Stream.Stream<AuthAccessStreamEvent, AuthAccessStreamError> =
        Stream.fromQueue(liveBuffer).pipe(
          Stream.mapEffect((change) =>
            Ref.updateAndGet(revisionRef, (revision) => revision + 1).pipe(
              Effect.flatMap((revision) =>
                // Device trust has no incremental event older clients could decode.
                change.type === "connectDevicesChanged"
                  ? loadAuthAccessSnapshot(deps.serverAuth, deps.currentSessionId).pipe(
                      Effect.map((payload): AuthAccessStreamEvent => ({
                        version: 1,
                        revision,
                        type: "snapshot",
                        payload,
                      })),
                    )
                  : Effect.succeed(
                      toAuthAccessStreamEvent(change, revision, deps.currentSessionId),
                    ),
              ),
            ),
          ),
        );

      return Stream.concat(
        rpcInitialItems([
          {
            version: 1 as const,
            revision: 1,
            type: "snapshot" as const,
            payload: initialSnapshot,
          },
        ]),
        liveEvents,
      );
    }),
  );
}

export function subscribeResourceTelemetryStream(
  resourceTelemetry: Pick<ResourceTelemetry.ResourceTelemetry["Service"], "subscribe">,
) {
  return Stream.unwrap(
    Effect.gen(function* () {
      // `Stream.unwrap` supplies the scope, so the sampler lives until this stream ends.
      yield* retainHeapAttribution;
      yield* Effect.addFinalizer(() => releaseHeapAttribution);
      const { latest, changes } = yield* resourceTelemetry.subscribe;
      return Stream.concat(Stream.make(latest), changes);
    }),
  );
}
