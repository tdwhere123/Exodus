import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  type ProviderInstanceId,
} from "@exodus/contracts/protocol/identity";
import {
  isProviderWorkspaceSnapshotCurrent,
  isProviderWorkspaceSnapshotPending,
  type ServerProvider,
} from "@exodus/contracts/host";
import type { SecretReference } from "@exodus/contracts/access";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Fiber from "effect/Fiber";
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
import { applyProviderCompatibility } from "../installation/providerCompatibility.ts";
import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import { offerDropping } from "../../../platform/observability/boundedQueue.ts";
import {
  refreshPathFromLoginShell,
  refreshWindowsPath,
} from "../../../platform/process/os-jank.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import * as ProviderInstanceRegistryMutator from "./ProviderInstanceRegistryMutator.ts";
import {
  hydrateCachedProvider,
  isCachedProviderCorrelated,
  orderProviderSnapshots,
  readProviderStatusCache,
  resolveProviderStatusCachePath,
  writeProviderStatusCache,
} from "../catalog/providerStatusCache.ts";
import type {
  ProviderInstance,
  ProviderWorkspaceSnapshot,
} from "@exodus/provider-core/server/driver";
import type { ProviderSnapshotSource } from "../catalog/builtInProviderCatalog.ts";

export class ProviderRegistry extends Context.Service<
  ProviderRegistry,
  {
    readonly getProviders: Effect.Effect<ReadonlyArray<ServerProvider>>;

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

const loadProviders = (
  providerSources: ReadonlyArray<ProviderSnapshotSource>,
): Effect.Effect<ReadonlyArray<ServerProvider>> =>
  Effect.forEach(
    providerSources,
    (providerSource) =>
      providerSource.getSnapshot.pipe(
        Effect.flatMap((snapshot) => correlateSnapshotWithSource(providerSource, snapshot)),
      ),
    {
      concurrency: "unbounded",
    },
  );

const hasModelCapabilities = (model: ServerProvider["models"][number]): boolean =>
  (model.capabilities?.optionDescriptors?.length ?? 0) > 0;

const MAX_WORKSPACE_SNAPSHOTS_PER_PROVIDER = 16;

function dropProviderWorkspaceSnapshot(provider: ServerProvider, cwd: string): ServerProvider {
  return provider.workspaceSnapshots?.some((snapshot) => snapshot.cwd === cwd)
    ? {
        ...provider,
        workspaceSnapshots: provider.workspaceSnapshots.filter((snapshot) => snapshot.cwd !== cwd),
      }
    : provider;
}

export function upsertProviderWorkspaceSnapshot(
  provider: ServerProvider,
  cwd: string,
  scopedSnapshot: ProviderWorkspaceSnapshot,
): ServerProvider {
  const previousSnapshot = provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd);
  const optionDescriptors = scopedSnapshot.optionDescriptors ?? previousSnapshot?.optionDescriptors;
  const models = scopedSnapshot.workspaceModelsPending
    ? previousSnapshot?.models
    : scopedSnapshot.workspaceModels;
  const workspaceSnapshot = {
    cwd,
    checkedAt: scopedSnapshot.checkedAt,
    slashCommands: scopedSnapshot.slashCommandsPending
      ? (previousSnapshot?.slashCommands ?? scopedSnapshot.slashCommands)
      : scopedSnapshot.slashCommands,
    ...(scopedSnapshot.slashCommandsPending ? { slashCommandsPending: true } : {}),
    skills: scopedSnapshot.skills,
    ...(optionDescriptors === undefined ? {} : { optionDescriptors }),
    ...(models === undefined ? {} : { models }),
    ...(scopedSnapshot.workspaceModelsPending ? { modelsPending: true } : {}),
  } satisfies NonNullable<ServerProvider["workspaceSnapshots"]>[number];
  return {
    ...provider,
    workspaceSnapshots: [
      ...(provider.workspaceSnapshots ?? []).filter((snapshot) => snapshot.cwd !== cwd),
      workspaceSnapshot,
    ].slice(-MAX_WORKSPACE_SNAPSHOTS_PER_PROVIDER),
  };
}

const shouldRetainMissingProviderModels = (provider: ServerProvider): boolean => {
  if (provider.driver === ProviderDriverKind.make("pi")) {
    // Pi auth becomes known only after inventory discovery: empty means unauthenticated; failed/interactive discovery preserves unknown auth and cached models.
    return !(
      provider.installed &&
      (provider.status === "ready" || provider.status === "warning") &&
      provider.auth.status !== "unknown"
    );
  }

  // A ready list is authoritative, and warning/error probes keep the old models.
  return !(provider.installed && provider.status === "ready");
};

const mergeProviderModels = (
  provider: ServerProvider,
  previousModels: ReadonlyArray<ServerProvider["models"][number]>,
  nextModels: ReadonlyArray<ServerProvider["models"][number]>,
): ReadonlyArray<ServerProvider["models"][number]> => {
  const shouldRetainMissingModels = shouldRetainMissingProviderModels(provider);
  const updateRequiredSlugs = new Set(provider.updateRequiredModels?.map((model) => model.slug));
  const unavailableSubProviders = new Set(
    provider.subProviders?.flatMap((subProvider) =>
      subProvider.unavailableReason === undefined ? [] : [subProvider.name],
    ),
  );
  const retainablePreviousModels = previousModels.filter(
    (model) =>
      !model.isCustom &&
      !updateRequiredSlugs.has(model.slug) &&
      !unavailableSubProviders.has(model.subProvider ?? ""),
  );

  if (shouldRetainMissingModels && nextModels.length === 0 && retainablePreviousModels.length > 0) {
    return retainablePreviousModels;
  }

  const previousBySlug = new Map(previousModels.map((model) => [model.slug, model] as const));
  const mergedModels = nextModels.map((model) => {
    const previousModel = previousBySlug.get(model.slug);
    if (!previousModel || hasModelCapabilities(model) || !hasModelCapabilities(previousModel)) {
      return model;
    }
    return {
      ...model,
      capabilities: previousModel.capabilities,
    };
  });
  const nextSlugs = new Set(nextModels.map((model) => model.slug));
  return shouldRetainMissingModels
    ? [...mergedModels, ...retainablePreviousModels.filter((model) => !nextSlugs.has(model.slug))]
    : mergedModels;
};

/** One failed check after a ready one is often transient, so its retained catalog stays offered. */
const retainsReadyCatalog = (
  previousProvider: ServerProvider,
  nextProvider: ServerProvider,
  status: ServerProvider["status"],
  models: ServerProvider["models"],
): boolean =>
  nextProvider.enabled &&
  nextProvider.installed &&
  (status === "error" || status === "warning") &&
  nextProvider.auth.status !== "unauthenticated" &&
  models.length > 0 &&
  (previousProvider.status === "ready" ||
    // Usage and metadata updates republish the same check.
    (previousProvider.modelsRetained === true &&
      previousProvider.checkedAt === nextProvider.checkedAt));

export const mergeProviderSnapshot = (
  previousProvider: ServerProvider | undefined,
  nextProvider: ServerProvider,
): ServerProvider => {
  if (
    !previousProvider ||
    (nextProvider.driver === ProviderDriverKind.make("pi") &&
      previousProvider.version !== null &&
      nextProvider.version !== null &&
      previousProvider.version !== nextProvider.version)
  ) {
    return nextProvider;
  }
  const models = mergeProviderModels(nextProvider, previousProvider.models, nextProvider.models);
  // Folder catalogs were compared with the old machine catalog, so every folder rescans.
  const previousWorkspaceSnapshots = Equal.equals(models, previousProvider.models)
    ? previousProvider.workspaceSnapshots
    : previousProvider.workspaceSnapshots?.map((snapshot) => ({
        ...snapshot,
        modelsPending: true,
      }));
  const nextWorkspaceSnapshots = nextProvider.workspaceSnapshots;
  // A provider reports only folders its own sessions saw, so registry scans of other folders stay.
  const workspaceSnapshots =
    nextWorkspaceSnapshots === undefined ||
    !nextProvider.enabled ||
    nextProvider.auth.status === "unauthenticated" ||
    (!nextProvider.installed && nextProvider.status === "error")
      ? (nextWorkspaceSnapshots ?? previousWorkspaceSnapshots)
      : [
          ...(previousWorkspaceSnapshots ?? []).filter(
            ({ cwd }) => !nextWorkspaceSnapshots.some((snapshot) => snapshot.cwd === cwd),
          ),
          ...nextWorkspaceSnapshots,
        ].slice(-MAX_WORKSPACE_SNAPSHOTS_PER_PROVIDER);
  return {
    ...nextProvider,
    models,
    ...(retainsReadyCatalog(previousProvider, nextProvider, nextProvider.status, models)
      ? { modelsRetained: true }
      : {}),
    ...(workspaceSnapshots === undefined ? {} : { workspaceSnapshots }),
    ...(nextProvider.workspaceRescannedAt === undefined &&
    previousProvider.workspaceRescannedAt !== undefined
      ? { workspaceRescannedAt: previousProvider.workspaceRescannedAt }
      : {}),
  };
};

const haveProvidersChanged = (
  previousProviders: ReadonlyArray<ServerProvider>,
  nextProviders: ReadonlyArray<ServerProvider>,
): boolean => !Equal.equals(previousProviders, nextProviders);

const correlateSnapshotWithSource = (
  source: ProviderSnapshotSource,
  snapshot: ServerProvider,
): Effect.Effect<ServerProvider> => {
  if (snapshot.instanceId !== source.instanceId) {
    return Effect.die(
      new Error(
        `Provider snapshot instance mismatch: source '${source.instanceId}' emitted '${snapshot.instanceId}'.`,
      ),
    );
  }
  if (snapshot.driver !== source.driverKind) {
    return Effect.die(
      new Error(
        `Provider snapshot driver mismatch for instance '${source.instanceId}': source '${source.driverKind}' emitted '${snapshot.driver}'.`,
      ),
    );
  }
  return Effect.succeed(snapshot);
};

const snapshotInstanceKey = (provider: ServerProvider): ProviderInstanceId => {
  return provider.instanceId;
};

const buildSnapshotSource = (instance: ProviderInstance): ProviderSnapshotSource => ({
  instanceId: instance.instanceId,
  driverKind: instance.driverKind,
  getSnapshot: instance.snapshot.getSnapshot,
  refresh: instance.snapshot.refresh,
  streamChanges: instance.snapshot.streamChanges,
});

const classifyCompatibility = (
  provider: ServerProvider,
  manifest: ModelManifest.ModelManifestData,
) =>
  applyProviderCompatibility(
    provider,
    manifest.compatibility,
    ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
  );

const hydrateBootProviders = Effect.fn("ProviderRegistry.hydrateBoot")(function* (input: {
  readonly bootInstances: ReadonlyArray<ProviderInstance>;
  readonly bootSources: ReadonlyArray<ProviderSnapshotSource>;
  readonly fallbackProviders: ReadonlyArray<ServerProvider>;
  readonly awaitingBootInstances: Set<ProviderInstance>;
  readonly cacheDir: string;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
}) {
  return yield* Effect.forEach(
    input.bootSources,
    (source, index) =>
      Effect.gen(function* () {
        const fallbackProvider = input.fallbackProviders[index];
        if (fallbackProvider === undefined) return undefined;
        const instance = input.bootInstances[index]!;
        const placeholder = input.awaitingBootInstances.has(instance)
          ? fallbackProvider
          : undefined;
        if (instance.snapshot.hydrateCachedStatus === false) return placeholder;
        const filePath = yield* resolveProviderStatusCachePath({
          cacheDir: input.cacheDir,
          instanceId: source.instanceId,
        }).pipe(Effect.provideService(Path.Path, input.path));
        return yield* readProviderStatusCache(filePath).pipe(
          Effect.provideService(FileSystem.FileSystem, input.fileSystem),
          Effect.flatMap((cachedProvider) => {
            if (cachedProvider === undefined) return Effect.succeed(placeholder);
            const correlation = { cachedProvider, fallbackProvider } as const;
            if (!isCachedProviderCorrelated(correlation)) {
              return Effect.logWarning("provider status cache identity mismatch, ignoring", {
                path: filePath,
                instanceId: source.instanceId,
              }).pipe(Effect.as(placeholder));
            }
            return Effect.succeed(hydrateCachedProvider(correlation));
          }),
        );
      }),
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map((list) =>
      orderProviderSnapshots(list.filter((p): p is ServerProvider => p !== undefined)),
    ),
  );
});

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

const runWorkspaceScanEffect = (ctx: {
  readonly input: {
    readonly instanceId: ProviderInstanceId;
    readonly cwd: string;
    readonly scanCwd?: string;
    readonly fresh?: boolean;
    readonly rescan?: ProviderInstance;
  };
  readonly instance: ProviderInstance;
  readonly snapshotForCwd: NonNullable<ProviderInstance["snapshotForCwd"]>;
  readonly scannedFrom: ServerProvider["workspaceSnapshots"] extends
    | ReadonlyArray<infer S>
    | undefined
    ? S | undefined
    : never;
  readonly heldBefore: ServerProvider["workspaceSnapshots"] extends
    | ReadonlyArray<infer S>
    | undefined
    ? S | undefined
    : never;
  readonly scannedAt: string;
  readonly token: Deferred.Deferred<void>;
  readonly instanceRegistry: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"];
  readonly providersRef: Ref.Ref<ReadonlyArray<ServerProvider>>;
  readonly workspaceRefreshesRef: Ref.Ref<
    ReadonlyMap<ProviderInstance, ReadonlyMap<string, Deferred.Deferred<void>>>
  >;
  readonly updateProviders: (
    fn: (ps: ReadonlyArray<ServerProvider>) => ReadonlyArray<ServerProvider>,
  ) => Effect.Effect<ReadonlyArray<ServerProvider>>;
  readonly refreshInstance: (
    id: ProviderInstanceId,
  ) => Effect.Effect<ReadonlyArray<ServerProvider>>;
}) => {
  const {
    input,
    instance,
    snapshotForCwd,
    scannedFrom,
    heldBefore,
    scannedAt,
    token,
    instanceRegistry,
    providersRef,
    workspaceRefreshesRef,
    updateProviders,
    refreshInstance,
  } = ctx;
  const wsOf = (c: ServerProvider | undefined) =>
    c?.workspaceSnapshots?.find((s) => s.cwd === input.cwd);
  const baseEffect = input.fresh
    ? (instance.invalidateCaches ?? Effect.void).pipe(
        Effect.andThen(refreshInstance(input.instanceId)),
        Effect.andThen(Ref.get(providersRef)),
        Effect.map((cur) => wsOf(cur.find((c) => c.instanceId === input.instanceId))),
      )
    : Effect.succeed(scannedFrom);
  return baseEffect.pipe(
    Effect.flatMap((scanBase) =>
      Effect.map(snapshotForCwd(input.scanCwd ?? input.cwd), (scoped) => ({ scanBase, scoped })),
    ),
    Effect.flatMap(({ scanBase, scoped }) =>
      instanceRegistry.getInstance(input.instanceId).pipe(
        Effect.flatMap((curInst) =>
          curInst !== instance
            ? Ref.get(providersRef)
            : updateProviders((curList) =>
                Ref.getUnsafe(workspaceRefreshesRef).get(instance)?.get(input.cwd) !== token
                  ? curList
                  : curList.map((c) => {
                      if (c.instanceId !== input.instanceId || !Equal.equals(wsOf(c), scanBase))
                        return c;
                      const scanned = upsertProviderWorkspaceSnapshot(c, input.cwd, {
                        ...scoped,
                        checkedAt: scannedAt,
                        slashCommandsPending:
                          scoped.slashCommandsPending ?? scoped.status === "error",
                      });
                      const rescanned = wsOf(scanned);
                      const held = heldBefore ?? scanBase;
                      return input.rescan &&
                        !(
                          Equal.equals(rescanned?.skills, held?.skills) &&
                          Equal.equals(rescanned?.slashCommands, held?.slashCommands)
                        )
                        ? { ...scanned, workspaceRescannedAt: scannedAt }
                        : scanned;
                    }),
              ),
        ),
      ),
    ),
    Effect.ensuring(
      Ref.update(workspaceRefreshesRef, (refreshes) => {
        const cur = refreshes.get(instance);
        if (cur?.get(input.cwd) !== token) return refreshes;
        const next = new Map(refreshes);
        const cwds = new Map(cur);
        cwds.delete(input.cwd);
        if (cwds.size) next.set(instance, cwds);
        else next.delete(instance);
        return next;
      }).pipe(Effect.andThen(Deferred.succeed(token, undefined))),
    ),
  );
};

const scanWorkspaceForInstance = Effect.fn("ProviderRegistry.scanWorkspace")(function* (ctx: {
  readonly input: {
    readonly instanceId: ProviderInstanceId;
    readonly cwd: string;
    readonly scanCwd?: string;
    readonly fresh?: boolean;
    readonly rescan?: ProviderInstance;
  };
  readonly instanceRegistry: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"];
  readonly providersRef: Ref.Ref<ReadonlyArray<ServerProvider>>;
  readonly workspaceRefreshesRef: Ref.Ref<
    ReadonlyMap<ProviderInstance, ReadonlyMap<string, Deferred.Deferred<void>>>
  >;
  readonly serviceScope: Scope.Scope;
  readonly updateProviders: (
    fn: (ps: ReadonlyArray<ServerProvider>) => ReadonlyArray<ServerProvider>,
  ) => Effect.Effect<ReadonlyArray<ServerProvider>>;
  readonly refreshInstance: (
    id: ProviderInstanceId,
  ) => Effect.Effect<ReadonlyArray<ServerProvider>>;
}) {
  const {
    input,
    instanceRegistry,
    providersRef,
    workspaceRefreshesRef,
    serviceScope,
    updateProviders,
    refreshInstance,
  } = ctx;
  const wsOf = (c: ServerProvider | undefined) =>
    c?.workspaceSnapshots?.find((s) => s.cwd === input.cwd);
  const heldBefore = input.rescan
    ? wsOf((yield* Ref.get(providersRef)).find((p) => p.instanceId === input.instanceId))
    : undefined;
  const runningScan = input.rescan
    ? (yield* Ref.get(workspaceRefreshesRef)).get(input.rescan)?.get(input.cwd)
    : undefined;
  if (runningScan) yield* Deferred.await(runningScan);
  if (input.fresh) {
    yield* updateProviders((list) =>
      list.map((c) =>
        c.instanceId === input.instanceId ? c : dropProviderWorkspaceSnapshot(c, input.cwd),
      ),
    );
  }
  const providers = yield* Ref.get(providersRef);
  const provider = providers.find((c) => c.instanceId === input.instanceId);
  const scannedFrom = wsOf(provider);
  const now = yield* DateTime.now;
  if (
    !provider ||
    !provider.enabled ||
    (!input.fresh &&
      !input.rescan &&
      scannedFrom &&
      !isProviderWorkspaceSnapshotPending(scannedFrom) &&
      isProviderWorkspaceSnapshotCurrent(scannedFrom, DateTime.toEpochMillis(now)))
  ) {
    return providers;
  }
  const instance = yield* instanceRegistry.getInstance(input.instanceId);
  const snapshotForCwd = instance?.snapshotForCwd;
  if (
    !instance ||
    !snapshotForCwd ||
    (input.rescan && (input.rescan !== instance || (!runningScan && !scannedFrom)))
  ) {
    return providers;
  }
  const token = yield* Deferred.make<void>();
  const runScan = runWorkspaceScanEffect({
    input,
    instance,
    snapshotForCwd,
    scannedFrom,
    heldBefore,
    scannedAt: DateTime.formatIso(now),
    token,
    instanceRegistry,
    providersRef,
    workspaceRefreshesRef,
    updateProviders,
    refreshInstance,
  });
  const claim = yield* Effect.uninterruptible(
    Effect.gen(function* () {
      const existing = yield* Ref.modify(workspaceRefreshesRef, (refreshes) => {
        const cur = refreshes.get(instance);
        const running = cur?.get(input.cwd);
        if (!input.fresh && running) return [running, refreshes] as const;
        return [
          undefined,
          new Map(refreshes).set(instance, new Map(cur).set(input.cwd, token)),
        ] as const;
      });
      return existing
        ? ({ inFlight: existing } as const)
        : ({
            scan: yield* Effect.forkIn(runScan, serviceScope, { startImmediately: true }),
          } as const);
    }),
  );
  return "inFlight" in claim
    ? yield* Deferred.await(claim.inFlight).pipe(Effect.andThen(Ref.get(providersRef)))
    : yield* Fiber.join(claim.scan);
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
  const syncLiveSourcesAndContinue = (yield* Semaphore.make(1))
    .withPermits(1)(
      syncRegistryLiveSources({
        instanceRegistry,
        liveSubsRef,
        providersRef,
        changesPubSub,
        workspaceRescans,
        awaitingBootInstances,
        syncProvider,
        upsertProviders,
        refreshCompatibility,
      }),
    )
    .pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logError("provider registry instance sync failed", {
              cause: Cause.pretty(cause),
            }),
      ),
      Scope.provide(serviceScope),
    );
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
  } satisfies ProviderRegistry["Service"];
});

export const layer = Layer.effect(ProviderRegistry, makeProviderRegistryService());
