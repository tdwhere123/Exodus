import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  type ProviderInstanceId,
} from "@exodus/contracts/protocol/identity";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import type { SecretReference } from "@exodus/contracts/access";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Semaphore from "effect/Semaphore";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@exodus/shared/HostProcess";

import * as ModelManifest from "../catalog/ModelManifest.ts";
import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import { offerDropping } from "../../../platform/observability/boundedQueue.ts";
import {
  refreshPathFromLoginShell,
  refreshWindowsPath,
} from "../../../platform/process/os-jank.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import * as ProviderInstanceRegistryMutator from "./ProviderInstanceRegistryMutator.ts";
import {
  orderProviderSnapshots,
  resolveProviderStatusCachePath,
  writeProviderStatusCache,
} from "../catalog/providerStatusCache.ts";
import type { ProviderInstance } from "@exodus/provider-core/server/driver";
import {
  buildSnapshotSource,
  classifyCompatibility,
  correlateSnapshotWithSource,
  haveProvidersChanged,
  hydrateBootProviders,
  loadProviders,
  mergeProviderSnapshot,
  scanWorkspaceForInstance,
  snapshotInstanceKey,
  upsertProviderWorkspaceSnapshot,
} from "./providerRegistrySnapshots.ts";

export { mergeProviderSnapshot, upsertProviderWorkspaceSnapshot };

export class ProviderRegistry extends Context.Service<
  ProviderRegistry,
  {
    readonly getProviders: Effect.Effect<ReadonlyArray<ServerProvider>>;
    readonly getProvidersAfterFirstCheck: (
      instanceId: ProviderInstanceId,
    ) => Effect.Effect<ReadonlyArray<ServerProvider>>;

    readonly refresh: (
      provider?: ProviderDriverKind,
    ) => Effect.Effect<ReadonlyArray<ServerProvider>>;

    /** Unknown instance ids return the cached list without error. */
    readonly refreshInstance: (
      instanceId: ProviderInstanceId,
    ) => Effect.Effect<ReadonlyArray<ServerProvider>>;

    /** Re-reads secret-backed environments first, so a fixed secret applies without a restart. */
    readonly reloadSecretsAndRefresh: (
      instanceId?: ProviderInstanceId,
    ) => Effect.Effect<ReadonlyArray<ServerProvider>>;

    /** Rebuilds and refreshes only the instances that read a secret, with the value the caller just read. */
    readonly applySecretAndRefresh: (
      reference: SecretReference,
      value: string,
    ) => Effect.Effect<ReadonlyArray<ServerProvider>>;

    readonly refreshWorkspaceSnapshot: (input: {
      readonly instanceId: ProviderInstanceId;
      readonly cwd: string;
      /** Directory the driver scans; the snapshot stays keyed by `cwd`. Defaults to `cwd`. */
      readonly scanCwd?: string;
      readonly fresh?: boolean;
    }) => Effect.Effect<ReadonlyArray<ServerProvider>>;

    /**
     * Drop T3-owned model caches before an explicit model refresh. Pass the
     * target of the refresh that follows. Background and ordinary refreshes
     * keep their cache timers and must not call this.
     */
    readonly invalidateModelCaches: (input: {
      readonly instanceId?: ProviderInstanceId | undefined;
      readonly cwd?: string | undefined;
      readonly fresh?: boolean | undefined;
    }) => Effect.Effect<void>;

    /**
     * For an opened model picker: refetch a model manifest older than a few
     * minutes. When it changed, recheck latest CLI versions and probe providers.
     */
    readonly refreshModelCatalog: Effect.Effect<void>;

    readonly streamChanges: Stream.Stream<ReadonlyArray<ServerProvider>>;
  }
>()("@exodus/server/execution/provider/registry/ProviderRegistry") {}

const syncRegistryLiveSources = Effect.fn("ProviderRegistry.syncLive")(function* (ctx: {
  readonly instanceRegistry: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"];
  readonly liveSubsRef: Ref.Ref<ReadonlyMap<ProviderInstanceId, ProviderInstance>>;
  readonly providersRef: Ref.Ref<ReadonlyArray<ServerProvider>>;
  readonly changesPubSub: PubSub.PubSub<ReadonlyArray<ServerProvider>>;
  readonly workspaceRescans: Queue.Queue<{
    readonly instance: ProviderInstance;
    readonly cwd: string;
  }>;
  readonly awaitingBootInstances: Set<ProviderInstance>;
  readonly syncProvider: (
    p: ServerProvider,
    opts?: { readonly publish?: boolean },
  ) => Effect.Effect<ReadonlyArray<ServerProvider>>;
  readonly upsertProviders: (
    ps: ReadonlyArray<ServerProvider>,
    opts?: { readonly publish?: boolean; readonly persist?: boolean; readonly replace?: boolean },
  ) => Effect.Effect<ReadonlyArray<ServerProvider>>;
  readonly refreshCompatibility: Effect.Effect<void>;
}): Effect.fn.Return<void, never, Scope.Scope> {
  const instances = yield* ctx.instanceRegistry.listInstances;
  const unavailable = yield* ctx.instanceRegistry.listUnavailable;
  const nextByInstance = new Map(instances.map((i) => [i.instanceId, i] as const));
  const knownIds = new Set<ProviderInstanceId>(nextByInstance.keys());
  for (const p of unavailable) knownIds.add(snapshotInstanceKey(p));
  const prevSubs = yield* Ref.get(ctx.liveSubsRef);
  const carried = new Map<ProviderInstanceId, ProviderInstance>();
  const newlyAdded: Array<ProviderInstance> = [];
  for (const [id, inst] of nextByInstance) {
    if (prevSubs.get(id) === inst) carried.set(id, inst);
    else newlyAdded.push(inst);
  }
  const rebuiltIds = new Set(newlyAdded.map((i) => i.instanceId).filter((id) => prevSubs.has(id)));
  if (rebuiltIds.size > 0) {
    const [prev, next] = yield* Ref.modify(ctx.providersRef, (cur) => {
      const updated = cur.map((p) =>
        !rebuiltIds.has(p.instanceId) ? p : (({ workspaceSnapshots: _w, ...m }) => m)(p),
      );
      return [[cur, updated] as const, updated];
    });
    if (haveProvidersChanged(prev, next)) yield* PubSub.publish(ctx.changesPubSub, next);
  }
  for (const inst of newlyAdded) {
    const source = buildSnapshotSource(inst);
    yield* Stream.runForEach(source.streamChanges, (p) =>
      correlateSnapshotWithSource(source, p).pipe(Effect.flatMap(ctx.syncProvider)),
    ).pipe(Effect.forkScoped);
    if (inst.workspaceRescans) {
      yield* Stream.runForEach(inst.workspaceRescans, (cwd) =>
        offerDropping(ctx.workspaceRescans, { instance: inst, cwd }, "provider.workspace-rescan"),
      ).pipe(Effect.forkScoped);
    }
  }
  yield* Effect.yieldNow;
  yield* Effect.forEach(
    newlyAdded,
    (inst) =>
      Effect.gen(function* () {
        const source = buildSnapshotSource(inst);
        const provider = yield* source.getSnapshot;
        if (
          ctx.awaitingBootInstances.has(inst) &&
          (yield* inst.snapshot.isAwaitingFirstCheck ?? Effect.succeed(false))
        ) {
          return yield* ctx.refreshCompatibility;
        }
        yield* correlateSnapshotWithSource(source, provider).pipe(Effect.flatMap(ctx.syncProvider));
      }).pipe(Effect.ignoreCause({ log: true })),
    { concurrency: "unbounded", discard: true },
  );
  yield* ctx.upsertProviders(unavailable, { persist: false, replace: true });
  const nextSubs = new Map(carried);
  for (const inst of newlyAdded) nextSubs.set(inst.instanceId, inst);
  yield* Ref.set(ctx.liveSubsRef, nextSubs);
  const [prev, filtered] = yield* Ref.modify(ctx.providersRef, (cur) => {
    const updated = orderProviderSnapshots(cur.filter((p) => knownIds.has(snapshotInstanceKey(p))));
    return [[cur, updated] as const, updated];
  });
  if (haveProvidersChanged(prev, filtered)) yield* PubSub.publish(ctx.changesPubSub, filtered);
});

const makeProviderStore = Effect.fn("ProviderRegistry.makeStore")(function* (ctx: {
  readonly bootProviders: ReadonlyArray<ServerProvider>;
  readonly initialManifest: ModelManifest.ModelManifestData;
  readonly manifestService: ModelManifest.ModelManifest["Service"];
  readonly cacheDir: string;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly serviceScope: Scope.Scope;
}) {
  const { manifestService, cacheDir, fileSystem, path, serviceScope } = ctx;
  const changesPubSub = yield* Effect.acquireRelease(
    PubSub.unbounded<ReadonlyArray<ServerProvider>>(),
    PubSub.shutdown,
  );
  const providersRef = yield* Ref.make<ReadonlyArray<ServerProvider>>(
    ctx.bootProviders.map((provider) => classifyCompatibility(provider, ctx.initialManifest)),
  );
  const persistProvider = Effect.fn("ProviderRegistry.persistProvider")(function* (
    provider: ServerProvider,
  ) {
    const filePath = yield* resolveProviderStatusCachePath({
      cacheDir,
      instanceId: snapshotInstanceKey(provider),
    }).pipe(Effect.provideService(Path.Path, path));
    const { workspaceSnapshots: _ws, workspaceRescannedAt: _wr, ...machineProvider } = provider;
    yield* writeProviderStatusCache({ filePath, provider: machineProvider }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.tapError(Effect.logError),
      Effect.ignore,
    );
  });
  const upsertProviders = Effect.fn("upsertProviders")(function* (
    nextProviders: ReadonlyArray<ServerProvider>,
    options?: {
      readonly publish?: boolean;
      readonly persist?: boolean;
      readonly replace?: boolean;
    },
  ) {
    const manifest = yield* manifestService.current;
    const [previousProviders, providers, providersToPersist] = yield* Ref.modify(
      providersRef,
      (prev) => {
        const merged = new Map(prev.map((p) => [snapshotInstanceKey(p), p] as const));
        const updatedKeys = new Set<ProviderInstanceId>();
        for (const provider of nextProviders) {
          const key = snapshotInstanceKey(provider);
          updatedKeys.add(key);
          merged.set(
            key,
            options?.replace === true ? provider : mergeProviderSnapshot(merged.get(key), provider),
          );
        }
        const ordered = orderProviderSnapshots(
          [...merged.values()].map((p) => classifyCompatibility(p, manifest)),
        );
        return [
          [prev, ordered, ordered.filter((p) => updatedKeys.has(snapshotInstanceKey(p)))] as const,
          ordered,
        ];
      },
    );
    if (haveProvidersChanged(previousProviders, providers)) {
      if (options?.persist !== false)
        yield* Effect.forEach(providersToPersist, persistProvider, {
          concurrency: "unbounded",
          discard: true,
        });
      if (options?.publish !== false)
        yield* PubSub.publish(changesPubSub, yield* Ref.get(providersRef));
    }
    return providers;
  });
  const updateProviders = (
    fn: (ps: ReadonlyArray<ServerProvider>) => ReadonlyArray<ServerProvider>,
  ) =>
    Ref.modify(providersRef, (cur) => {
      const next = fn(cur);
      return [[cur, next] as const, next];
    }).pipe(
      Effect.tap(([prev, next]) =>
        haveProvidersChanged(prev, next) ? PubSub.publish(changesPubSub, next) : Effect.void,
      ),
      Effect.map(([, next]) => next),
    );
  const compatRunningRef = yield* Ref.make(false);
  const refreshCompatibility = Effect.gen(function* () {
    if (!(yield* Ref.getAndSet(compatRunningRef, true))) {
      yield* manifestService.refresh.pipe(
        Effect.andThen(upsertProviders([], { persist: false })),
        Effect.ensuring(Ref.set(compatRunningRef, false)),
        Effect.forkIn(serviceScope),
      );
    }
  });
  const syncProvider = (p: ServerProvider, opts?: { readonly publish?: boolean }) =>
    upsertProviders([p], opts).pipe(Effect.tap(() => refreshCompatibility));
  return {
    changesPubSub,
    providersRef,
    upsertProviders,
    updateProviders,
    refreshCompatibility,
    syncProvider,
  };
});

const makeRefreshOperations = Effect.fn("ProviderRegistry.makeRefreshOps")(function* (ctx: {
  readonly instanceRegistry: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"];
  readonly instanceRegistryMutator: ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator["Service"];
  readonly manifestService: ModelManifest.ModelManifest["Service"];
  readonly providersRef: Ref.Ref<ReadonlyArray<ServerProvider>>;
  readonly liveSubsRef: Ref.Ref<ReadonlyMap<ProviderInstanceId, ProviderInstance>>;
  readonly initialManifestUpdatedAt: string | undefined;
  readonly syncProvider: (
    p: ServerProvider,
    opts?: { readonly publish?: boolean },
  ) => Effect.Effect<ReadonlyArray<ServerProvider>>;
  readonly syncLiveSourcesAndContinue: Effect.Effect<void>;
}) {
  const {
    instanceRegistry,
    instanceRegistryMutator,
    manifestService,
    providersRef,
    liveSubsRef,
    syncProvider,
    syncLiveSourcesAndContinue,
  } = ctx;
  const hostEnv = yield* HostProcess.Environment;
  const readHostPath = () => hostEnv.PATH ?? hostEnv.Path ?? hostEnv.path;
  const lastHostPathRef = yield* Ref.make(readHostPath());
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const refreshHostPath = yield* refreshWindowsPath().pipe(
    Effect.andThen(refreshPathFromLoginShell()),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    Effect.andThen(
      Effect.suspend(() =>
        Ref.getAndSet(lastHostPathRef, readHostPath()).pipe(
          Effect.map((last) => last !== readHostPath()),
        ),
      ),
    ),
    Effect.flatMap((changed) =>
      changed
        ? Ref.get(providersRef).pipe(
            Effect.flatMap((ps) =>
              instanceRegistryMutator.rebuild(
                ps.filter((p) => p.enabled && !p.installed).map((p) => p.instanceId),
              ),
            ),
          )
        : Effect.void,
    ),
    Effect.cachedWithTTL(Duration.seconds(10)),
  );
  const refreshOneSource = Effect.fn("refreshOneSource")(function* (instance: ProviderInstance) {
    const source = buildSnapshotSource(instance);
    const probe = yield* source.refresh.pipe(Effect.andThen(source.getSnapshot), Effect.exit);
    return (yield* instanceRegistry.getInstance(instance.instanceId)) !== instance
      ? yield* Ref.get(providersRef)
      : yield* correlateSnapshotWithSource(source, yield* probe).pipe(Effect.flatMap(syncProvider));
  });
  const refreshAllInFlightRef = yield* Ref.make<
    Option.Option<Deferred.Deferred<ReadonlyArray<ServerProvider>>>
  >(Option.none());
  const probedManifestUpdatedAt = yield* Ref.make(ctx.initialManifestUpdatedAt);
  type ClaimedRefresh = {
    readonly owner: boolean;
    readonly completion: Deferred.Deferred<ReadonlyArray<ServerProvider>>;
  };
  const refreshAll = Effect.fn("refreshAll")(function* () {
    yield* refreshHostPath;
    const claimed = yield* Ref.modify<
      Option.Option<Deferred.Deferred<ReadonlyArray<ServerProvider>>>,
      ClaimedRefresh
    >(refreshAllInFlightRef, (inFlight) => {
      if (Option.isSome(inFlight)) {
        return [{ owner: false, completion: inFlight.value }, inFlight];
      }
      const completion = Deferred.makeUnsafe<ReadonlyArray<ServerProvider>>();
      return [{ owner: true, completion }, Option.some(completion)];
    });
    if (claimed.owner) {
      yield* manifestService.current.pipe(
        Effect.flatMap(({ updatedAt }) =>
          syncLiveSourcesAndContinue.pipe(
            Effect.andThen(Ref.get(liveSubsRef)),
            Effect.flatMap((map) =>
              Effect.forEach(map.values(), refreshOneSource, {
                concurrency: "unbounded",
                discard: true,
              }),
            ),
            Effect.andThen(Ref.get(providersRef)),
            Effect.tap(() => Ref.set(probedManifestUpdatedAt, updatedAt)),
          ),
        ),
        Effect.onExit((exit) =>
          Ref.set(refreshAllInFlightRef, Option.none()).pipe(
            Effect.andThen(Deferred.done(claimed.completion, exit)),
          ),
        ),
        Effect.forkDetach,
      );
    }
    return yield* Deferred.await(claimed.completion);
  });
  const refreshInstance = Effect.fn("refreshInstance")(function* (instanceId: ProviderInstanceId) {
    yield* refreshHostPath;
    yield* syncLiveSourcesAndContinue;
    const instance = (yield* Ref.get(liveSubsRef)).get(instanceId);
    return instance ? yield* refreshOneSource(instance) : yield* Ref.get(providersRef);
  });
  const refresh = (provider?: ProviderDriverKind) =>
    provider === undefined ? refreshAll() : refreshInstance(defaultInstanceIdForDriver(provider));
  return { probedManifestUpdatedAt, refreshAll, refreshInstance, refresh };
});

// Admission may await the selected live probe, but never trigger an additional probe.
// Keep request cancellation responsive; a failed or slow check leaves the existing verdict in force.
const FIRST_PROVIDER_CHECK_WAIT = Duration.seconds(10);

const getProvidersAfterFirstCheck = (ctx: {
  readonly instanceRegistry: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"];
  readonly providersRef: Ref.Ref<ReadonlyArray<ServerProvider>>;
  readonly manifestService: ModelManifest.ModelManifest["Service"];
}) =>
  Effect.fn("ProviderRegistry.getProvidersAfterFirstCheck")(function* (id: ProviderInstanceId) {
    const instance = yield* ctx.instanceRegistry.getInstance(id);
    const probe = instance?.snapshot;
    if (
      instance?.enabled !== true ||
      instance.driverKind !== PI_DRIVER_KIND ||
      probe?.awaitFirstCheck === undefined
    ) {
      const providers = yield* Ref.get(ctx.providersRef);
      return instance?.enabled === false || instance === undefined
        ? providers.filter((provider) => provider.instanceId !== id)
        : providers;
    }

    const settled = yield* probe.awaitFirstCheck.pipe(
      Effect.timeoutOption(FIRST_PROVIDER_CHECK_WAIT),
    );
    const stillAwaiting = yield* probe.isAwaitingFirstCheck ?? Effect.succeed(false);
    const withoutSelected = (providers: ReadonlyArray<ServerProvider>) =>
      providers.filter((provider) => provider.instanceId !== id);
    const providers = yield* Ref.get(ctx.providersRef);
    if ((yield* ctx.instanceRegistry.getInstance(id)) !== instance) {
      // A replacement may have different credentials/models even with the same ID.
      return withoutSelected(yield* Ref.get(ctx.providersRef));
    }
    if (Option.isNone(settled) || stillAwaiting) return yield* Ref.get(ctx.providersRef);

    // Observe the same source as the stream; never publish from a command waiter.
    const source = buildSnapshotSource(instance);
    const snapshot = yield* source.getSnapshot.pipe(
      Effect.flatMap((provider) => correlateSnapshotWithSource(source, provider)),
    );
    const manifest = yield* ctx.manifestService.current;
    const currentInstance = yield* ctx.instanceRegistry.getInstance(id);
    const latest = yield* Ref.get(ctx.providersRef);
    if (currentInstance !== instance) return withoutSelected(latest);
    // A stream publication during the direct read owns the current registry view.
    const previous = providers.find((provider) => provider.instanceId === id);
    const published = latest.find((provider) => provider.instanceId === id);
    if (!Equal.equals(published, previous)) return latest;

    // Even without a concurrent publication, keep the normal retained-catalog and
    // compatibility semantics if the source has advanced ahead of the publisher.
    const resolved = classifyCompatibility(mergeProviderSnapshot(published, snapshot), manifest);
    return orderProviderSnapshots([...withoutSelected(latest), resolved]);
  });

const buildProviderRegistryApi = <E>(ctx: {
  readonly instanceRegistry: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"];
  readonly instanceRegistryMutator: ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator["Service"];
  readonly manifestService: ModelManifest.ModelManifest["Service"];
  readonly providersRef: Ref.Ref<ReadonlyArray<ServerProvider>>;
  readonly changesPubSub: PubSub.PubSub<ReadonlyArray<ServerProvider>>;
  readonly probedManifestUpdatedAt: Ref.Ref<string | undefined>;
  readonly refreshAll: () => Effect.Effect<ReadonlyArray<ServerProvider>>;
  readonly refreshInstance: (
    id: ProviderInstanceId,
  ) => Effect.Effect<ReadonlyArray<ServerProvider>>;
  readonly refresh: (provider?: ProviderDriverKind) => Effect.Effect<ReadonlyArray<ServerProvider>>;
  readonly refreshWorkspaceSnapshot: (
    input: Parameters<ProviderRegistry["Service"]["refreshWorkspaceSnapshot"]>[0],
  ) => Effect.Effect<ReadonlyArray<ServerProvider>, E>;
}): ProviderRegistry["Service"] => {
  const {
    instanceRegistry,
    instanceRegistryMutator,
    manifestService,
    providersRef,
    changesPubSub,
    probedManifestUpdatedAt,
    refreshAll,
    refreshInstance,
    refresh,
    refreshWorkspaceSnapshot,
  } = ctx;
  const recoverRefreshFailure = Effect.fn("recoverRefreshFailure")(function* (
    cause: Cause.Cause<unknown>,
  ) {
    if (Cause.hasInterruptsOnly(cause)) return yield* Effect.interrupt;
    yield* Effect.logError("provider registry refresh failed; preserving cached providers", {
      cause: Cause.pretty(cause),
    });
    return yield* Ref.get(providersRef);
  });
  return {
    getProviders: Ref.get(providersRef),
    getProvidersAfterFirstCheck: getProvidersAfterFirstCheck(ctx),
    refresh: (p) => refresh(p).pipe(Effect.catchCause(recoverRefreshFailure)),
    refreshInstance: (id) => refreshInstance(id).pipe(Effect.catchCause(recoverRefreshFailure)),
    reloadSecretsAndRefresh: (id) =>
      instanceRegistryMutator
        .reloadSecrets(id)
        .pipe(
          Effect.andThen(id ? refreshInstance(id) : refresh()),
          Effect.catchCause(recoverRefreshFailure),
        ),
    applySecretAndRefresh: (ref, val) =>
      instanceRegistryMutator.applySecret(ref, val).pipe(
        Effect.flatMap((ids) => Effect.forEach(ids, refreshInstance, { discard: true })),
        Effect.andThen(Ref.get(providersRef)),
        Effect.catchCause(recoverRefreshFailure),
      ),
    refreshWorkspaceSnapshot: (input) =>
      refreshWorkspaceSnapshot(input).pipe(Effect.catchCause(recoverRefreshFailure)),
    invalidateModelCaches: Effect.fn("ProviderRegistry.invalidateModelCaches")(function* (input) {
      yield* manifestService.forceRefresh;
      const instances = yield* instanceRegistry.listInstances;
      yield* Effect.forEach(
        instances.filter(
          (i) => input.instanceId === undefined || input.instanceId === i.instanceId,
        ),
        (i) => i.invalidateCaches ?? Effect.void,
        { concurrency: "unbounded", discard: true },
      );
    }),
    refreshModelCatalog: Effect.gen(function* () {
      const { updatedAt } = yield* manifestService.refreshOnDemand;
      for (let pass = 0; pass < 2; pass++) {
        if ((yield* Ref.get(probedManifestUpdatedAt)) === updatedAt) return;
        yield* refreshAll();
      }
    }).pipe(Effect.catchCause(recoverRefreshFailure), Effect.asVoid),
    get streamChanges() {
      return Stream.fromPubSub(changesPubSub);
    },
  };
};

const makeSyncLiveSources = Effect.fn("ProviderRegistry.makeSyncLiveSources")(function* (ctx: {
  readonly instanceRegistry: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"];
  readonly liveSubsRef: Ref.Ref<ReadonlyMap<ProviderInstanceId, ProviderInstance>>;
  readonly providersRef: Ref.Ref<ReadonlyArray<ServerProvider>>;
  readonly changesPubSub: PubSub.PubSub<ReadonlyArray<ServerProvider>>;
  readonly workspaceRescans: Queue.Queue<{
    readonly instance: ProviderInstance;
    readonly cwd: string;
  }>;
  readonly awaitingBootInstances: Set<ProviderInstance>;
  readonly syncProvider: (
    p: ServerProvider,
    opts?: { readonly publish?: boolean },
  ) => Effect.Effect<ReadonlyArray<ServerProvider>>;
  readonly upsertProviders: (
    ps: ReadonlyArray<ServerProvider>,
    opts?: { readonly publish?: boolean; readonly persist?: boolean; readonly replace?: boolean },
  ) => Effect.Effect<ReadonlyArray<ServerProvider>>;
  readonly refreshCompatibility: Effect.Effect<void>;
  readonly serviceScope: Scope.Scope;
}) {
  return (yield* Semaphore.make(1))
    .withPermits(1)(syncRegistryLiveSources(ctx))
    .pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logError("provider registry instance sync failed", {
              cause: Cause.pretty(cause),
            }),
      ),
      Scope.provide(ctx.serviceScope),
    );
});

const makeProviderRegistryService = Effect.fn("ProviderRegistry.make")(function* () {
  const instanceRegistry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const instanceRegistryMutator =
    yield* ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator;
  const manifestService = yield* ModelManifest.ModelManifest;
  const serviceScope = yield* Effect.scope;
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const bootInstances = yield* instanceRegistry.listInstances;
  const bootSources = bootInstances.map(buildSnapshotSource);
  const fallbackProviders = yield* loadProviders(bootSources);
  const awaitingBootInstances = new Set<ProviderInstance>();
  for (const inst of bootInstances) {
    if (yield* inst.snapshot.isAwaitingFirstCheck ?? Effect.succeed(false))
      awaitingBootInstances.add(inst);
  }
  const bootProviders = yield* hydrateBootProviders({
    bootInstances,
    bootSources,
    fallbackProviders,
    awaitingBootInstances,
    cacheDir: config.providerStatusCacheDir,
    fileSystem,
    path,
  });
  const initialManifest = yield* manifestService.current;
  const {
    changesPubSub,
    providersRef,
    upsertProviders,
    updateProviders,
    refreshCompatibility,
    syncProvider,
  } = yield* makeProviderStore({
    bootProviders,
    initialManifest,
    manifestService,
    cacheDir: config.providerStatusCacheDir,
    fileSystem,
    path,
    serviceScope,
  });
  const workspaceRefreshesRef = yield* Ref.make<
    ReadonlyMap<ProviderInstance, ReadonlyMap<string, Deferred.Deferred<void>>>
  >(new Map());
  const workspaceRescans = yield* Queue.dropping<{
    readonly instance: ProviderInstance;
    readonly cwd: string;
  }>(64);
  const liveSubsRef = yield* Ref.make<ReadonlyMap<ProviderInstanceId, ProviderInstance>>(new Map());
  const syncLiveSourcesAndContinue = yield* makeSyncLiveSources({
    instanceRegistry,
    liveSubsRef,
    providersRef,
    changesPubSub,
    workspaceRescans,
    awaitingBootInstances,
    syncProvider,
    upsertProviders,
    refreshCompatibility,
    serviceScope,
  });
  yield* upsertProviders(
    fallbackProviders.filter((_, i) => !awaitingBootInstances.has(bootInstances[i]!)),
    { publish: false },
  );
  yield* syncLiveSourcesAndContinue;
  yield* Stream.runForEach(
    Stream.fromSubscription(yield* instanceRegistry.subscribeChanges),
    () => syncLiveSourcesAndContinue,
  ).pipe(Effect.forkScoped);
  const { probedManifestUpdatedAt, refreshAll, refreshInstance, refresh } =
    yield* makeRefreshOperations({
      instanceRegistry,
      instanceRegistryMutator,
      manifestService,
      providersRef,
      liveSubsRef,
      initialManifestUpdatedAt: initialManifest.updatedAt,
      syncProvider,
      syncLiveSourcesAndContinue,
    });
  const refreshWorkspaceSnapshot = (
    input: Parameters<ProviderRegistry["Service"]["refreshWorkspaceSnapshot"]>[0] & {
      readonly rescan?: ProviderInstance;
    },
  ) =>
    scanWorkspaceForInstance({
      input,
      instanceRegistry,
      providersRef,
      workspaceRefreshesRef,
      serviceScope,
      updateProviders,
      refreshInstance,
    });
  yield* Stream.runForEach(Stream.fromQueue(workspaceRescans), ({ instance, cwd }) =>
    refreshWorkspaceSnapshot({ instanceId: instance.instanceId, cwd, rescan: instance }).pipe(
      Effect.ignoreCause({ log: true }),
    ),
  ).pipe(Effect.forkScoped);
  return buildProviderRegistryApi({
    instanceRegistry,
    instanceRegistryMutator,
    manifestService,
    providersRef,
    changesPubSub,
    probedManifestUpdatedAt,
    refreshAll,
    refreshInstance,
    refresh,
    refreshWorkspaceSnapshot,
  });
});

export const layer = Layer.effect(ProviderRegistry, makeProviderRegistryService());
