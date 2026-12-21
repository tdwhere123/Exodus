import {
  DEFAULT_SERVER_SETTINGS,
  isUnconfiguredDefaultInstanceEnabled,
  ServerSettings,
  ServerSettingsError,
  isSecretReference,
  type ServerSettingsPatch,
} from "@exodus/contracts/host";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import {
  ProviderInstanceId,
  type ProviderInstanceMutation,
} from "@exodus/contracts/protocol/identity";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { resolveSymlinkTarget } from "@exodus/shared/symlink";
import { type DeepPartial, deepMerge } from "@exodus/shared/Struct";
import { applyServerSettingsPatch } from "@exodus/shared/serverSettings";
import { watchDirectoryReplacements } from "../../platform/filesystem/watchDirectoryReplacements.ts";
import {
  getDefaultSettingsDriverMetadata,
  type SettingsDriverMetadata,
} from "./settingsDriverMetadata.ts";
import {
  mapSettingsSecrets,
  mapSettingsSecretValues,
  withEchoedSecretReferences,
  withoutRemovedSecretProviderReferences,
  withoutRedirectedSimlockTokens,
  SECRET_REDACTED,
} from "./settingsSecrets.ts";
import {
  makeSettingsState,
  makeSettingsCacheAccess,
  makeMaterializedSettings,
  makeSecretWrites,
  makeSecretRollback,
  makeInlineSecrets,
  makeSettingsLoader,
} from "./settingsPersistence.ts";
import { normalizeServerSettings, resolveTextGenerationProvider } from "./settingsMigration.ts";

export {
  resolveReviewGuideModelSelection,
  resolveSourceControlWriterModelSelection,
} from "@exodus/shared/serverSettings";

export function redactServerSettingsForClient(
  settings: ServerSettings,
  client: { readonly secretReferences: boolean },
  metadata: SettingsDriverMetadata = getDefaultSettingsDriverMetadata(),
): ServerSettings {
  const redacted = mapSettingsSecrets(
    settings,
    (secret) =>
      secret.sensitive
        ? { value: "", redacted: secret.redacted || secret.value.length > 0 }
        : { value: secret.value, redacted: false },
    metadata,
  );
  // Older clients decode secret fields as strings and fail on a reference, so they see a saved secret.
  const shaped = client.secretReferences
    ? redacted
    : mapSettingsSecretValues(
        redacted,
        (value) => (isSecretReference(value) ? SECRET_REDACTED : value),
        metadata,
      );
  return { ...shaped, secretProviders: withoutUnknownSecretProviderConfigs(shaped, metadata) };
}

// A newer kind's config may hold credentials this build cannot recognize, so it never leaves the server.
function withoutUnknownSecretProviderConfigs(
  settings: ServerSettings,
  metadata: SettingsDriverMetadata,
): ServerSettings["secretProviders"] {
  return Object.fromEntries(
    Object.entries(settings.secretProviders).map(([id, entry]) => {
      if (metadata.secretProviderConfigGuards.has(entry.kind)) return [id, entry];
      const { config: _config, ...envelope } = entry;
      return [id, envelope];
    }),
  ) as ServerSettings["secretProviders"];
}

export function applyProviderInstanceMutation(
  settings: ServerSettings,
  mutation: ProviderInstanceMutation,
): ServerSettings {
  const providerInstances = { ...settings.providerInstances };
  if (mutation.operation === "upsert" || mutation.operation === "create") {
    providerInstances[mutation.instanceId] = mutation.instance;
  } else {
    delete providerInstances[mutation.instanceId];
  }
  return { ...settings, providerInstances };
}

// Rejects a kind this server has not loaded rather than storing a config it cannot check.
function ensureSecretProviderWritesAllowed(
  patch: ServerSettingsPatch,
  settingsPath: string,
  metadata: SettingsDriverMetadata,
): Effect.Effect<void, ServerSettingsError> {
  for (const [id, entry] of Object.entries(patch.secretProviders ?? {})) {
    if (entry === null) continue;
    const isConfig = metadata.secretProviderConfigGuards.get(entry.kind);
    const problem =
      isConfig === undefined
        ? `Unsupported secret provider kind: ${entry.kind}.`
        : isConfig(entry.config)
          ? undefined
          : `Invalid ${entry.kind} config for secret provider ${id}.`;
    if (problem !== undefined) {
      return Effect.fail(
        new ServerSettingsError({
          settingsPath,
          operation: "write-secret-provider",
          cause: new Error(problem),
        }),
      );
    }
  }
  return Effect.void;
}

const nonPiProviderInstanceError = (
  settingsPath: string,
  instanceId: string,
): ServerSettingsError =>
  new ServerSettingsError({
    settingsPath,
    operation: "write-provider-instance",
    providerInstanceId: instanceId,
    cause: new Error("Only the Pi runtime can be enabled."),
  });

function ensureProviderInstancesArePi(
  instances: ServerSettings["providerInstances"] | undefined,
  settingsPath: string,
): Effect.Effect<void, ServerSettingsError> {
  if (instances === undefined) return Effect.void;
  for (const [instanceId, instance] of Object.entries(instances)) {
    if (instance.driver !== PI_DRIVER_KIND) {
      return Effect.fail(nonPiProviderInstanceError(settingsPath, instanceId));
    }
  }
  return Effect.void;
}

function ensureProjectProviderInstanceWritesAllowed(
  current: ServerSettings,
  patch: ServerSettingsPatch,
  settingsPath: string,
): Effect.Effect<void, ServerSettingsError> {
  const overrides = patch.projectSettingsOverrides;
  if (overrides === undefined) return Effect.void;
  const instances = patch.providerInstances ?? current.providerInstances;
  for (const project of Object.values(overrides)) {
    if (project == null) continue;
    for (const [rawInstanceId, override] of Object.entries(project.providerInstances ?? {})) {
      if (override?.enabled !== true) continue;
      const instanceId = ProviderInstanceId.make(rawInstanceId);
      const instance = Object.hasOwn(instances, instanceId) ? instances[instanceId] : undefined;
      const isPi =
        instance !== undefined
          ? instance.driver === PI_DRIVER_KIND
          : isUnconfiguredDefaultInstanceEnabled(instanceId);
      if (!isPi) {
        return Effect.fail(nonPiProviderInstanceError(settingsPath, instanceId));
      }
    }
  }
  return Effect.void;
}

function ensureProviderInstanceWritesAllowed(
  current: ServerSettings,
  patch: ServerSettingsPatch,
  settingsPath: string,
): Effect.Effect<void, ServerSettingsError> {
  return ensureProviderInstancesArePi(patch.providerInstances, settingsPath).pipe(
    Effect.andThen(ensureProjectProviderInstanceWritesAllowed(current, patch, settingsPath)),
  );
}

function ensureProviderInstanceMutationAllowed(
  settings: ServerSettings,
  mutation: ProviderInstanceMutation,
  settingsPath: string,
): Effect.Effect<void, ServerSettingsError> {
  if (mutation.operation === "remove") return Effect.void;
  if (mutation.instance.driver !== PI_DRIVER_KIND) {
    return Effect.fail(nonPiProviderInstanceError(settingsPath, mutation.instanceId));
  }
  if (
    mutation.operation === "create" &&
    Object.hasOwn(settings.providerInstances, mutation.instanceId)
  ) {
    return Effect.fail(
      new ServerSettingsError({
        settingsPath,
        operation: "create-provider-instance",
        providerInstanceId: mutation.instanceId,
      }),
    );
  }
  return Effect.void;
}

export class ServerSettingsService extends Context.Service<
  ServerSettingsService,
  {
    readonly start: Effect.Effect<void, ServerSettingsError>;

    readonly ready: Effect.Effect<void, ServerSettingsError>;

    readonly getSettings: Effect.Effect<ServerSettings, ServerSettingsError>;

    readonly updateSettings: (
      patch: ServerSettingsPatch,
    ) => Effect.Effect<ServerSettings, ServerSettingsError>;

    readonly updateProviderInstance: (
      mutation: ProviderInstanceMutation,
      patch?: ServerSettingsPatch,
    ) => Effect.Effect<ServerSettings, ServerSettingsError>;

    readonly withSettingsSnapshot: <A, E, R>(
      use: (settings: ServerSettings) => Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | ServerSettingsError, R>;

    readonly streamChanges: Stream.Stream<ServerSettings>;

    /** Subscribe before reading a snapshot to retain changes before lazy stream startup. */
    readonly subscribeChanges: Effect.Effect<Stream.Stream<ServerSettings>, never, Scope.Scope>;
  }
>()("@exodus/server/host/settings/serverSettings/ServerSettingsService") {
  static readonly layerTest = (overrides: DeepPartial<ServerSettings> = {}) => layerTest(overrides);
}

const makeTest = Effect.fn("serverSettings.makeTest")(function* (
  overrides: DeepPartial<ServerSettings> = {},
) {
  const { automaticGitFetchInterval, providerHealthRefreshInterval, ...overridesForMerge } =
    overrides;
  const merged = deepMerge(DEFAULT_SERVER_SETTINGS, overridesForMerge);
  const initialSettings = yield* normalizeServerSettings({
    ...merged,
    ...(automaticGitFetchInterval !== undefined
      ? { automaticGitFetchInterval: automaticGitFetchInterval as Duration.Duration }
      : {}),
    ...(providerHealthRefreshInterval !== undefined
      ? { providerHealthRefreshInterval: providerHealthRefreshInterval as Duration.Duration }
      : {}),
  });
  const currentSettingsRef = yield* Ref.make<ServerSettings>(initialSettings);
  const writeSemaphore = yield* Semaphore.make(1);
  const getSettings = Ref.get(currentSettingsRef).pipe(Effect.map(resolveTextGenerationProvider));

  const updateTestSettings = (
    update: (current: ServerSettings) => Effect.Effect<ServerSettings, ServerSettingsError>,
  ): Effect.Effect<ServerSettings, ServerSettingsError> =>
    writeSemaphore.withPermits(1)(
      Ref.get(currentSettingsRef).pipe(
        Effect.flatMap(update),
        Effect.flatMap(normalizeServerSettings),
        Effect.tap((nextSettings) => Ref.set(currentSettingsRef, nextSettings)),
        Effect.map(resolveTextGenerationProvider),
      ),
    );

  return {
    start: Effect.void,
    ready: Effect.void,
    getSettings,
    updateSettings: (patch) =>
      updateTestSettings((currentSettings) =>
        ensureProviderInstanceWritesAllowed(currentSettings, patch, "test settings").pipe(
          Effect.as(applyServerSettingsPatch(currentSettings, patch)),
        ),
      ),
    updateProviderInstance: (mutation, patch = {}) =>
      updateTestSettings((currentSettings) =>
        Effect.gen(function* () {
          yield* ensureProviderInstanceWritesAllowed(currentSettings, patch, "test settings");
          yield* ensureProviderInstanceMutationAllowed(currentSettings, mutation, "test settings");
          const patched = applyServerSettingsPatch(currentSettings, patch);
          return applyProviderInstanceMutation(patched, mutation);
        }),
      ),
    withSettingsSnapshot: (use) =>
      writeSemaphore.withPermits(1)(getSettings.pipe(Effect.flatMap(use))),
    streamChanges: Stream.empty,
    subscribeChanges: Effect.succeed(Stream.empty),
  } satisfies ServerSettingsService["Service"];
});

export const layerTest = (overrides: DeepPartial<ServerSettings> = {}) =>
  Layer.effect(ServerSettingsService, makeTest(overrides));

const makeSettingsUpdates = (
  {
    writeSemaphore,
    settingsPath,
    driverMetadata,
    writeSettingsAtomically,
    cacheKey,
    toEffective,
    emitChange,
  }: Effect.Success<ReturnType<typeof makeSettingsState>>,
  { reloadSettings, settingsCache }: Effect.Success<ReturnType<typeof makeSettingsCacheAccess>>,
  {
    invalidateMaterialized,
    materializeSettingsSecrets,
    cacheMaterialized,
    getMaterializedSettings,
  }: ReturnType<typeof makeMaterializedSettings>,
  { persistSettingsSecrets }: ReturnType<typeof makeSecretWrites>,
  { applySettingsSecretChanges }: ReturnType<typeof makeSecretRollback>,
) => {
  const updateAndPersistSettings = (
    update: (current: ServerSettings) => Effect.Effect<ServerSettings, ServerSettingsError>,
  ): Effect.Effect<ServerSettings, ServerSettingsError> =>
    writeSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const { settings: current, parseFailure } = yield* reloadSettings;
        if (Option.isSome(parseFailure)) {
          return yield* new ServerSettingsError({
            settingsPath,
            operation: "read-file",
            cause: parseFailure.value,
          });
        }
        // An older client echoes a reference as the redacted marker; restore it so a removed
        // provider's reference is cleared below rather than restored by persistence.
        const updated = withoutRedirectedSimlockTokens(
          current,
          withEchoedSecretReferences(current, yield* update(current), driverMetadata),
        );
        const normalized = yield* normalizeServerSettings(updated);
        const persisted = yield* persistSettingsSecrets(
          current,
          withoutRemovedSecretProviderReferences(current, normalized, driverMetadata),
        );
        const next = yield* normalizeServerSettings(persisted.settings);
        const materializedNext = yield* Effect.uninterruptibleMask(() =>
          Effect.gen(function* () {
            yield* invalidateMaterialized;
            const rollbackSecretChanges = yield* applySettingsSecretChanges(persisted.changes);
            const materializedExit = yield* Effect.exit(materializeSettingsSecrets(next));
            if (Exit.isFailure(materializedExit)) {
              yield* rollbackSecretChanges;
              return yield* Effect.failCause(materializedExit.cause);
            }
            const writeExit = yield* Effect.exit(writeSettingsAtomically(next));
            if (Exit.isFailure(writeExit)) {
              yield* rollbackSecretChanges;
              return yield* Effect.failCause(writeExit.cause);
            }
            return materializedExit.value;
          }).pipe(Effect.ensuring(invalidateMaterialized)),
        );
        yield* Cache.set(settingsCache, cacheKey, { settings: next, parseFailure: Option.none() });
        const resolved = toEffective(materializedNext);
        cacheMaterialized(next, resolved);
        yield* emitChange(next);
        return resolved;
      }),
    );

  const withSettingsSnapshot: ServerSettingsService["Service"]["withSettingsSnapshot"] = (use) =>
    writeSemaphore.withPermits(1)(getMaterializedSettings.pipe(Effect.flatMap(use)));

  const revalidateAndEmit = writeSemaphore.withPermits(1)(
    Effect.gen(function* () {
      const { settings } = yield* reloadSettings;
      yield* emitChange(settings);
    }),
  );
  return { revalidateAndEmit, updateAndPersistSettings, withSettingsSnapshot };
};

const makeSettingsWatcher = (
  context: Effect.Success<ReturnType<typeof makeSettingsState>>,
  { revalidateAndEmit }: ReturnType<typeof makeSettingsUpdates>,
) => {
  const { pathService, fs, settingsPath, watcherScope } = context;
  // `ready` completes once the watch is registered, or once it fails to be.
  const watchFileChanges = (filePath: string, ready: Deferred.Deferred<void>) => {
    const directory = pathService.dirname(filePath);
    const fileName = pathService.basename(filePath);
    const resolvedFilePath = pathService.resolve(filePath);
    const markReady = () => Deferred.doneUnsafe(ready, Exit.void);
    return fs.watch(directory, { onReady: markReady }).pipe(
      Stream.filter(
        (event) =>
          event.path === fileName ||
          event.path === filePath ||
          pathService.resolve(directory, event.path) === resolvedFilePath,
      ),
      Stream.as(undefined),
      Stream.ensuring(Effect.sync(markReady)),
    );
  };

  // A directory watch follows the directory's inode, so when the target's
  // directory is renamed away and another takes its path, watch the new one.
  const watchLinkTargetChanges = (linkTargetPath: string, ready: Deferred.Deferred<void>) =>
    watchDirectoryReplacements(
      (parentReady) => watchFileChanges(pathService.dirname(linkTargetPath), parentReady),
      Stream.unwrap(
        Effect.gen(function* () {
          const registered = yield* Deferred.make<void>();
          return Stream.merge(
            watchFileChanges(linkTargetPath, registered).pipe(Stream.ignoreCause({ log: true })),
            // Startup reloads once ready. Later watches trigger their own reload.
            Stream.fromEffect(
              Deferred.await(registered).pipe(Effect.andThen(Deferred.succeed(ready, undefined))),
            ).pipe(
              Stream.filter((completedStartup) => !completedStartup),
              Stream.as(undefined),
            ),
          );
        }),
      ),
    );

  const startWatcher = Effect.gen(function* () {
    const settingsDir = pathService.dirname(settingsPath);

    yield* fs.makeDirectory(settingsDir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new ServerSettingsError({
            settingsPath,
            operation: "prepare-directory",
            cause,
          }),
      ),
    );

    const revalidateAndEmitSafely = revalidateAndEmit.pipe(Effect.ignoreCause({ log: true }));

    // Watch symlink targets' directories for rewrites; re-resolve link changes to follow repointing.
    const watchLinkTarget = Effect.gen(function* () {
      const linkTargetPath = yield* resolveSymlinkTarget(settingsPath).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, pathService),
      );
      if (linkTargetPath === pathService.resolve(settingsPath)) {
        return Option.none<string>();
      }
      yield* fs
        .makeDirectory(pathService.dirname(linkTargetPath), { recursive: true })
        .pipe(Effect.ignore({ log: true }));
      return Option.some(linkTargetPath);
    }).pipe(Effect.orElseSucceed(() => Option.none<string>()));

    const settingsReady = yield* Deferred.make<void>();
    const linkTargetReady = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const [settingsEvents, resolveEvents] = yield* watchFileChanges(
        settingsPath,
        settingsReady,
      ).pipe(
        Stream.ignoreCause({ log: true }),
        Stream.broadcastN({ n: 2, capacity: 1, strategy: "sliding" }),
      );
      // Buffer settings path changes while resolving the first target.
      const linkTargetEvents = Stream.fromEffect(
        Deferred.await(settingsReady).pipe(Effect.andThen(watchLinkTarget)),
      ).pipe(
        Stream.concat(resolveEvents.pipe(Stream.mapEffect(() => watchLinkTarget))),
        Stream.changes,
        Stream.switchMap(
          Option.match({
            onNone: () =>
              Stream.fromEffect(Deferred.succeed(linkTargetReady, undefined)).pipe(Stream.drain),
            onSome: (linkTargetPath) => watchLinkTargetChanges(linkTargetPath, linkTargetReady),
          }),
        ),
      );

      // Saves emit multiple events; fs.watch may fire before content is flushed.
      yield* Stream.merge(settingsEvents, linkTargetEvents).pipe(
        Stream.debounce(Duration.millis(100)),
        Stream.runForEach(() => revalidateAndEmitSafely),
      );
    }).pipe(
      Effect.scoped,
      Effect.ignoreCause({ log: true }),
      Effect.ensuring(Deferred.succeed(linkTargetReady, undefined)),
      Effect.forkIn(watcherScope),
    );
    // Edits made once `start` returns must reach a registered watch.
    yield* Deferred.await(linkTargetReady);
  });
  return { startWatcher };
};

const makeSettingsStartup = (
  { startedRef, startedDeferred }: Effect.Success<ReturnType<typeof makeSettingsState>>,
  { reloadSettings }: Effect.Success<ReturnType<typeof makeSettingsCacheAccess>>,
  { startWatcher }: ReturnType<typeof makeSettingsWatcher>,
) => {
  const start = Effect.gen(function* () {
    const shouldStart = yield* Ref.modify(startedRef, (started) => [!started, true]);
    if (!shouldStart) {
      return yield* Deferred.await(startedDeferred);
    }

    const startup = Effect.gen(function* () {
      yield* startWatcher;
      yield* reloadSettings;
    });

    const startupExit = yield* Effect.exit(startup);
    if (startupExit._tag === "Failure") {
      yield* Deferred.failCause(startedDeferred, startupExit.cause).pipe(Effect.orDie);
      return yield* Effect.failCause(startupExit.cause);
    }

    yield* Deferred.succeed(startedDeferred, undefined).pipe(Effect.orDie);
  });
  return { start };
};

const make = Effect.gen(function* () {
  const settingsState = yield* makeSettingsState();
  const inlineSecrets = makeInlineSecrets(settingsState);
  const settingsLoader = makeSettingsLoader(settingsState, inlineSecrets);
  const settingsCacheAccess = yield* makeSettingsCacheAccess(settingsState, settingsLoader);
  const materializedSettings = makeMaterializedSettings(settingsState, settingsCacheAccess);
  const secretWrites = makeSecretWrites(settingsState);
  const secretRollback = makeSecretRollback(settingsState);
  const settingsUpdates = makeSettingsUpdates(
    settingsState,
    settingsCacheAccess,
    materializedSettings,
    secretWrites,
    secretRollback,
  );
  const settingsWatcher = makeSettingsWatcher(settingsState, settingsUpdates);
  const settingsStartup = makeSettingsStartup(settingsState, settingsCacheAccess, settingsWatcher);
  const { startedDeferred, settingsPath, driverMetadata, changesPubSub } = settingsState;
  const { getMaterializedSettings, materializeChanges } = materializedSettings;
  const { updateAndPersistSettings, withSettingsSnapshot } = settingsUpdates;
  const { start } = settingsStartup;

  return {
    start,
    ready: Deferred.await(startedDeferred),
    getSettings: getMaterializedSettings,
    updateSettings: Effect.fn("ServerSettings.updateSettings")(function* (patch) {
      return yield* updateAndPersistSettings((current) =>
        ensureSecretProviderWritesAllowed(patch, settingsPath, driverMetadata).pipe(
          Effect.andThen(ensureProviderInstanceWritesAllowed(current, patch, settingsPath)),
          Effect.as(applyServerSettingsPatch(current, patch)),
        ),
      );
    }),
    updateProviderInstance: Effect.fn("ServerSettings.updateProviderInstance")(function* (
      mutation,
      patch = {},
    ) {
      return yield* updateAndPersistSettings((current) =>
        Effect.gen(function* () {
          yield* ensureSecretProviderWritesAllowed(patch, settingsPath, driverMetadata);
          yield* ensureProviderInstanceWritesAllowed(current, patch, settingsPath);
          yield* ensureProviderInstanceMutationAllowed(current, mutation, settingsPath);
          const patched = applyServerSettingsPatch(current, patch);
          return applyProviderInstanceMutation(patched, mutation);
        }),
      );
    }),
    withSettingsSnapshot,
    get streamChanges() {
      return materializeChanges(Stream.fromPubSub(changesPubSub));
    },
    get subscribeChanges() {
      return PubSub.subscribe(changesPubSub).pipe(
        Effect.map((subscription) => materializeChanges(Stream.fromSubscription(subscription))),
      );
    },
  } satisfies ServerSettingsService["Service"];
});

export const layer = Layer.effect(ServerSettingsService, make);
