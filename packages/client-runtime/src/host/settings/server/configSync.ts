import type { EnvironmentId, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import type {
  ServerConfig,
  ServerConfigStreamEvent,
  ServerFeatureFlags,
  ServerProviderWorkspaceSnapshot,
} from "@exodus/contracts/host";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Equal from "effect/Equal";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as EnvironmentSupervisor from "../../connection/supervisor/supervisor.ts";
import { safeErrorLogAttributes } from "../../diagnostics/safeLog.ts";
import * as Persistence from "../../connection/storage/persistence.ts";
import { runCachePersistence } from "../../../execution/shell/cache/cachePersistence.ts";
import { subscribe } from "../../../transport/rpc/client.ts";
import { followStreamInEnvironment } from "../../../transport/rpc/runtime.ts";
import {
  applyServerConfigProjection,
  type ServerConfigProjection,
} from "./serverConfigProjection.ts";

// A previous connection cannot attest to the current Host's build or skill runtime.
// Keep the same boundary on cache load and save; live RPC replay is a separate path.
function cacheableServerConfig(config: ServerConfig): ServerConfig {
  if (
    config.bundledApps === undefined &&
    config.managedSkillsSupported === undefined &&
    config.managedPiPackagesSupported === undefined &&
    config.environmentThemes === undefined &&
    config.lastEventLoopStall === undefined &&
    config.serverTime === undefined
  )
    return config;
  const {
    bundledApps: _bundledApps,
    managedSkillsSupported: _managedSkillsSupported,
    managedPiPackagesSupported: _managedPiPackagesSupported,
    environmentThemes: _themes,
    lastEventLoopStall: _stall,
    serverTime: _serverTime,
    ...cacheable
  } = config;
  return cacheable;
}

const cachedConfigSnapshotEvent = (config: ServerConfig): ServerConfigStreamEvent => ({
  version: 1,
  type: "snapshot",
  config,
});

export interface ServerConfigSubscriptionOptions {
  readonly environmentThemes?: boolean;
  readonly usageLimitsCommand?: boolean;
  readonly providerCatalogsOnDemand?: boolean;
  readonly providerCatalogDigests?: boolean;
  readonly providerStatusDeltas?: boolean;
}

type ServerProviderEntry = ServerConfig["providers"][number];

/** Machine slash commands and skills a cwd snapshot reply carried, with the digest they belong to. */
export interface FetchedMachineCatalog {
  readonly instanceId: ProviderInstanceId;
  readonly digest: string;
  readonly slashCommands: ServerProviderEntry["slashCommands"];
  readonly skills: ServerProviderEntry["skills"];
}

function withFetchedMachineCatalogs(
  projection: ServerConfigProjection,
  catalogs: ReadonlyArray<FetchedMachineCatalog>,
): ServerConfigProjection {
  let changed = false;
  const providers = projection.config.providers.map((provider) => {
    const catalog = catalogs.find((entry) => entry.instanceId === provider.instanceId);
    // Only the lists of the live catalog apply. A reply for an older one is dropped, and a
    // reply that lands before the config names its digest applies when the config does.
    if (
      catalog === undefined ||
      catalog.digest !== provider.catalogDigest ||
      provider.loadedCatalogDigest === catalog.digest
    ) {
      return provider;
    }
    changed = true;
    return {
      ...provider,
      slashCommands: catalog.slashCommands,
      skills: catalog.skills,
      loadedCatalogDigest: catalog.digest,
    };
  });
  return changed ? { ...projection, config: { ...projection.config, providers } } : projection;
}

// Configs are JSON-shaped. Missing and undefined object fields persist identically.
function sameCacheValue(previous: unknown, next: unknown): boolean {
  if (previous === next) return true;
  if (
    previous === null ||
    next === null ||
    typeof previous !== "object" ||
    typeof next !== "object"
  ) {
    return false;
  }
  if (Array.isArray(previous) || Array.isArray(next)) {
    if (!Array.isArray(previous) || !Array.isArray(next) || previous.length !== next.length) {
      return false;
    }
    for (let index = 0; index < previous.length; index += 1) {
      if (!sameCacheValue(previous[index], next[index])) return false;
    }
    return true;
  }
  if (
    Object.getPrototypeOf(previous) !== Object.prototype ||
    Object.getPrototypeOf(next) !== Object.prototype
  ) {
    return false;
  }
  const before = previous as Record<string, unknown>;
  const after = next as Record<string, unknown>;
  return (
    Object.keys(before).every((key) =>
      sameCacheValue(before[key], Object.hasOwn(after, key) ? after[key] : undefined),
    ) && Object.keys(after).every((key) => Object.hasOwn(before, key) || after[key] === undefined)
  );
}

export const makeEnvironmentServerConfigState = Effect.fn("EnvironmentServerConfigState.make")(
  function* (
    subscription: ServerConfigSubscriptionOptions,
    // Merged into the state, so the cache keeps the lists for the next launch and for offline.
    machineCatalogs: Stream.Stream<ReadonlyArray<FetchedMachineCatalog>> = Stream.empty,
  ) {
    const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
    const cache = yield* Persistence.EnvironmentCacheStore;
    const environmentId = supervisor.target.environmentId;
    const cachedConfig = yield* cache.loadServerConfig(environmentId).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not load cached server configuration.").pipe(
          Effect.annotateLogs({
            environmentId,
            ...safeErrorLogAttributes(error),
          }),
          Effect.as(Option.none<ServerConfig>()),
        ),
      ),
    );
    const state = yield* SubscriptionRef.make<Option.Option<ServerConfigProjection>>(
      Option.map(cachedConfig, (cached) => {
        const config = cacheableServerConfig(cached);
        return { config, latestEvent: cachedConfigSnapshotEvent(config), source: "cache" as const };
      }),
    );
    const persistence = yield* Queue.sliding<ServerConfig>(1);
    const pendingPersistence = yield* Ref.make<Option.Option<ServerConfig>>(Option.none());
    let lastPersisted: ServerConfig | undefined;

    const persist = Effect.fn("EnvironmentServerConfigState.persist")(function* (
      config: ServerConfig,
    ) {
      // A cached stall would read as a fresh freeze on the next launch, and
      // serverTime changes every connect, which would rewrite the cache each time.
      const cacheable = cacheableServerConfig(config);
      if (lastPersisted !== undefined && sameCacheValue(lastPersisted, cacheable)) {
        return true;
      }
      const saved = yield* cache.saveServerConfig(environmentId, cacheable).pipe(
        Effect.as(true),
        Effect.catch((error) =>
          Effect.logWarning("Could not persist cached server configuration.").pipe(
            Effect.annotateLogs({
              environmentId,
              ...safeErrorLogAttributes(error),
            }),
            Effect.as(false),
          ),
        ),
      );
      if (saved) lastPersisted = cacheable;
      return saved;
    });

    const persistPending = Effect.fn("EnvironmentServerConfigState.persistPending")(function* (
      config: ServerConfig,
    ) {
      if (!(yield* persist(config))) {
        return;
      }
      yield* Ref.update(pendingPersistence, (pending) =>
        Option.isSome(pending) && pending.value === config ? Option.none() : pending,
      );
    });

    yield* Effect.addFinalizer(() =>
      Ref.get(pendingPersistence).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.void,
            onSome: (config) => persist(config).pipe(Effect.asVoid),
          }),
        ),
      ),
    );

    yield* runCachePersistence(persistence, persistPending).pipe(Effect.forkScoped);

    type Update = (
      current: Option.Option<ServerConfigProjection>,
    ) => Option.Option<ServerConfigProjection>;
    // Written and read inside the one update loop below.
    let fetchedCatalogs: ReadonlyArray<FetchedMachineCatalog> = [];
    const configUpdates = subscribe(WS_METHODS.subscribeServerConfig, {
      ...(subscription.environmentThemes === true ? { environmentThemes: true } : {}),
      ...(subscription.usageLimitsCommand === true ? { usageLimitsCommand: true } : {}),
      ...(subscription.providerCatalogsOnDemand === true ? { providerCatalogsOnDemand: true } : {}),
      ...(subscription.providerCatalogDigests === true ? { providerCatalogDigests: true } : {}),
      ...(subscription.providerStatusDeltas === true ? { providerStatusDeltas: true } : {}),
    }).pipe(
      Stream.map((event): Update => (current) => {
        const next = applyServerConfigProjection(current, event);
        return fetchedCatalogs.length === 0
          ? next
          : Option.map(next, (projection) =>
              withFetchedMachineCatalogs(projection, fetchedCatalogs),
            );
      }),
    );
    const catalogUpdates = machineCatalogs.pipe(
      Stream.map((catalogs): Update => (current) => {
        fetchedCatalogs = catalogs;
        return Option.map(current, (projection) =>
          withFetchedMachineCatalogs(projection, catalogs),
        );
      }),
    );

    // One loop for both sources, so a fetched catalog never overwrites a newer config event.
    yield* Stream.merge(configUpdates, catalogUpdates).pipe(
      Stream.runForEach((update) =>
        Effect.gen(function* () {
          const current = yield* SubscriptionRef.get(state);
          const next = update(current);
          if (Option.isNone(next) || next.value === Option.getOrUndefined(current)) {
            return;
          }
          yield* Ref.set(pendingPersistence, Option.some(next.value.config));
          yield* SubscriptionRef.set(state, next);
          yield* Queue.offer(persistence, next.value.config);
        }),
      ),
      Effect.forkScoped,
    );

    return state;
  },
);

export function serverConfigStateChanges(
  environmentId: EnvironmentId,
  subscription: ServerConfigSubscriptionOptions,
  machineCatalogs: Stream.Stream<ReadonlyArray<FetchedMachineCatalog>>,
) {
  return followStreamInEnvironment(
    environmentId,
    Stream.unwrap(
      makeEnvironmentServerConfigState(subscription, machineCatalogs).pipe(
        Effect.map((state) =>
          SubscriptionRef.changes(state).pipe(
            Stream.filterMap((projection) =>
              Option.match(projection, {
                onNone: () => Result.failVoid,
                onSome: (value) => Result.succeed(value),
              }),
            ),
          ),
        ),
      ),
    ),
  );
}

/** Whether an environment's server turned on a feature flag; unset flags and unloaded configs are off. */
export function hasFeatureFlag(
  config: Pick<ServerConfig, "featureFlags"> | null | undefined,
  flag: keyof ServerFeatureFlags,
): boolean {
  return config?.featureFlags?.[flag] === true;
}

export function resolveServerConfigValue(
  projection: ServerConfigProjection | null,
  initialConfig: ServerConfig | null,
): ServerConfig | null {
  if (
    projection?.source === "live" &&
    (initialConfig === null ||
      projection.config.environment.serverVersion === initialConfig.environment.serverVersion)
  ) {
    return projection.config;
  }
  return initialConfig ?? projection?.config ?? null;
}

/**
 * The provider-wide fields a workspace snapshot builds on. A live session, a sign-out, a
 * /usage-limits change, or a server rescan that changed the skills shows up here, so a snapshot
 * fetched before it no longer applies.
 */
const snapshotBasis = (provider: ServerProviderEntry | undefined) =>
  provider && {
    enabled: provider.enabled,
    models: provider.models,
    // The digest stands for the lists, which load with a snapshot and must not unseat it.
    ...(provider.catalogDigest === undefined
      ? { slashCommands: provider.slashCommands, skills: provider.skills }
      : { catalogDigest: provider.catalogDigest }),
    ...(provider.workspaceRescannedAt === undefined
      ? {}
      : { workspaceRescannedAt: provider.workspaceRescannedAt }),
  };

export interface FetchedWorkspaceSnapshot {
  readonly instanceId: ProviderInstanceId;
  readonly snapshot: ServerProviderWorkspaceSnapshot;
  readonly basis: ReturnType<typeof snapshotBasis>;
}

const MAX_FETCHED_WORKSPACE_SNAPSHOTS = 32;

/**
 * Servers with `providerWorkspaceSnapshotsOnDemand` leave per-cwd snapshots out of the config,
 * so the ones this client fetched are merged back in. Older servers send every snapshot and
 * their drops, so their config is used as is.
 */
export function withFetchedWorkspaceSnapshots(
  config: ServerConfig,
  fetched: ReadonlyArray<FetchedWorkspaceSnapshot>,
): ServerConfig {
  if (
    fetched.length === 0 ||
    config.environment.capabilities.providerWorkspaceSnapshotsOnDemand !== true
  ) {
    return config;
  }
  return {
    ...config,
    providers: config.providers.map((provider) => {
      // A dropped snapshot reads as lost, and the composer fetches it again.
      const own = fetched.filter(
        (entry) =>
          entry.instanceId === provider.instanceId &&
          Equal.equals(entry.basis, snapshotBasis(provider)),
      );
      return own.length === 0
        ? provider
        : { ...provider, workspaceSnapshots: own.map((entry) => entry.snapshot) };
    }),
  };
}

export function recordFetchedWorkspaceSnapshot(
  current: ReadonlyArray<FetchedWorkspaceSnapshot>,
  input: { readonly instanceId: ProviderInstanceId; readonly cwd: string; readonly fresh: boolean },
  providers: ServerConfig["providers"],
  configProvider: ServerProviderEntry | undefined,
): ReadonlyArray<FetchedWorkspaceSnapshot> {
  const basis = snapshotBasis(configProvider);
  const snapshot = providers
    .find((provider) => provider.instanceId === input.instanceId)
    ?.workspaceSnapshots?.find((candidate) => candidate.cwd === input.cwd);
  const stored = current.find(
    (entry) => entry.instanceId === input.instanceId && entry.snapshot.cwd === input.cwd,
  );
  // A cached answer from the server would otherwise re-render every config reader.
  if (
    !input.fresh &&
    snapshot &&
    stored &&
    Equal.equals(stored.snapshot, snapshot) &&
    Equal.equals(stored.basis, basis)
  ) {
    return current;
  }
  // A fresh scan drops the cwd's snapshots for every provider, as the server does.
  const kept = current.filter(
    (entry) =>
      entry.snapshot.cwd !== input.cwd || (!input.fresh && entry.instanceId !== input.instanceId),
  );
  if (!snapshot) return kept.length === current.length ? current : kept;
  return [...kept, { instanceId: input.instanceId, snapshot, basis }].slice(
    -MAX_FETCHED_WORKSPACE_SNAPSHOTS,
  );
}
