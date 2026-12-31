import { ProviderDriverKind, type ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import {
  isProviderWorkspaceSnapshotCurrent,
  isProviderWorkspaceSnapshotPending,
  type ServerProvider,
} from "@exodus/contracts/host";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";

import * as ModelManifest from "../catalog/ModelManifest.ts";
import { applyProviderCompatibility } from "../installation/providerCompatibility.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import {
  hydrateCachedProvider,
  isCachedProviderCorrelated,
  orderProviderSnapshots,
  readProviderStatusCache,
  resolveProviderStatusCachePath,
} from "../catalog/providerStatusCache.ts";
import type {
  ProviderInstance,
  ProviderWorkspaceSnapshot,
} from "@exodus/provider-core/server/driver";
import type * as Stream from "effect/Stream";
import type { ManagedServerProvider } from "@exodus/provider-core/server/snapshot";

type ProviderSnapshotSource = {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  readonly getSnapshot: ManagedServerProvider["getSnapshot"];
  readonly refresh: ManagedServerProvider["refresh"];
  readonly streamChanges: Stream.Stream<ServerProvider>;
};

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
      subProvider.unavailableKind || subProvider.unavailableReason ? [subProvider.name] : [],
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

export const haveProvidersChanged = (
  previousProviders: ReadonlyArray<ServerProvider>,
  nextProviders: ReadonlyArray<ServerProvider>,
): boolean => !Equal.equals(previousProviders, nextProviders);

export const correlateSnapshotWithSource = (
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

export const loadProviders = (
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

export const snapshotInstanceKey = (provider: ServerProvider): ProviderInstanceId =>
  provider.instanceId;

export const buildSnapshotSource = (instance: ProviderInstance): ProviderSnapshotSource => ({
  instanceId: instance.instanceId,
  driverKind: instance.driverKind,
  getSnapshot: instance.snapshot.getSnapshot,
  refresh: instance.snapshot.refresh,
  streamChanges: instance.snapshot.streamChanges,
});

export const classifyCompatibility = (
  provider: ServerProvider,
  manifest: ModelManifest.ModelManifestData,
) =>
  applyProviderCompatibility(
    provider,
    manifest.compatibility,
    ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
  );

export const hydrateBootProviders = Effect.fn("ProviderRegistry.hydrateBoot")(function* (input: {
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

export const scanWorkspaceForInstance = Effect.fn("ProviderRegistry.scanWorkspace")(
  function* (ctx: {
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
  },
);
