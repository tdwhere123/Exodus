import {
  DEFAULT_SERVER_SETTINGS,
  ServerSettings,
  ServerSettingsError,
} from "@exodus/contracts/host";
import * as Cache from "effect/Cache";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { writeFileStringAtomically } from "@exodus/shared/atomicWrite";
import * as ServerConfig from "../../platform/config/ServerConfig.ts";
import * as ServerSecretStore from "../../platform/secrets/ServerSecretStoreTag.ts";
import { SettingsDriverMetadataRef } from "./settingsDriverMetadata.ts";
import { mapSettingsSecrets, type SettingsSecret } from "./settingsSecrets.ts";
import { foldProviderInstanceEnabledFlags } from "./providerInstanceFlags.ts";
import {
  resolveTextGenerationProvider,
  stripDefaultServerSettings,
  encodeServerSettingsJson,
  textEncoder,
  migrateLegacySourceControlSettings,
  decodeSettingsFile,
  type LegacyProjectSettingsRow,
  migrateLegacyProviderSettings,
  foldLegacyProjectSettings,
  textDecoder,
} from "./settingsMigration.ts";

// Untraced setup runs once during service construction.
export const makeSettingsState = Effect.fnUntraced(function* () {
  const { settingsPath } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const secretStore = yield* ServerSecretStore.ServerSecretStore;
  const sql = yield* SqlClient.SqlClient;
  const driverMetadata = yield* SettingsDriverMetadataRef;
  const mapSecrets = (settings: ServerSettings, map: Parameters<typeof mapSettingsSecrets>[1]) =>
    mapSettingsSecrets(settings, map, driverMetadata);
  const toEffective = (settings: ServerSettings) => resolveTextGenerationProvider(settings);
  const writeSemaphore = yield* Semaphore.make(1);
  const cacheKey = "settings" as const;
  const changesPubSub = yield* PubSub.unbounded<ServerSettings>();
  const startedRef = yield* Ref.make(false);
  const startedDeferred = yield* Deferred.make<void, ServerSettingsError>();
  const watcherScope = yield* Scope.make("sequential");
  yield* Effect.addFinalizer(() => Scope.close(watcherScope, Exit.void));

  const emitChange = (settings: ServerSettings) =>
    PubSub.publish(changesPubSub, settings).pipe(Effect.asVoid);

  const readConfigExists = fs.exists(settingsPath).pipe(
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath,
          operation: "check-exists",
          cause,
        }),
    ),
  );

  const readRawConfig = fs.readFileString(settingsPath).pipe(
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath,
          operation: "read-file",
          cause,
        }),
    ),
  );

  // Called within the existing settings load and update operations.
  const writeSettingsAtomically = Effect.fnUntraced(
    function* (settings: ServerSettings) {
      const stripped = stripDefaultServerSettings(settings, DEFAULT_SERVER_SETTINGS) ?? {};
      const sparseSettingsJson = yield* encodeServerSettingsJson(stripped);

      return yield* writeFileStringAtomically({
        filePath: settingsPath,
        contents: `${sparseSettingsJson}\n`,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, pathService),
      );
    },
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath,
          operation: "write-file",
          cause,
        }),
    ),
  );
  return {
    mapSecrets,
    secretStore,
    readConfigExists,
    readRawConfig,
    settingsPath,
    sql,
    writeSettingsAtomically,
    cacheKey,
    toEffective,
    writeSemaphore,
    driverMetadata,
    emitChange,
    pathService,
    fs,
    watcherScope,
    startedRef,
    startedDeferred,
    changesPubSub,
  };
});

export const makeInlineSecrets = ({
  mapSecrets,
  secretStore,
}: Effect.Success<ReturnType<typeof makeSettingsState>>) => {
  const moveInlineSettingsSecrets = Effect.fn("serverSettings.moveInlineSettingsSecrets")(
    function* (settings: ServerSettings) {
      const pending: SettingsSecret[] = [];
      mapSecrets(settings, (secret) => {
        if (secret.kind === "field" && !secret.redacted && secret.value.length > 0) {
          pending.push(secret);
        }
        return secret;
      });
      const moved = new Set<string>();
      for (const secret of pending) {
        const stored = yield* secretStore
          .set(secret.secretName, textEncoder.encode(secret.value))
          .pipe(
            Effect.as(true),
            Effect.catch(() =>
              Effect.logWarning("failed to move a settings secret into the secret store").pipe(
                Effect.as(false),
              ),
            ),
          );
        if (stored) moved.add(secret.secretName);
      }
      if (moved.size === 0) return settings;
      return mapSecrets(settings, (secret) =>
        moved.has(secret.secretName) ? { value: "", redacted: true } : secret,
      );
    },
  );
  return { moveInlineSettingsSecrets };
};

export const makeSettingsLoader = (
  {
    readConfigExists,
    readRawConfig,
    settingsPath,
    sql,
    secretStore,
    writeSettingsAtomically,
  }: Effect.Success<ReturnType<typeof makeSettingsState>>,
  { moveInlineSettingsSecrets }: ReturnType<typeof makeInlineSecrets>,
) => {
  const loadSettingsFromDisk = Effect.gen(function* () {
    let settings = DEFAULT_SERVER_SETTINGS;
    let legacyProviders: Readonly<Record<string, unknown>> | undefined;
    let legacySourceControl: Parameters<typeof migrateLegacySourceControlSettings>[1] = {};
    let parseFailure = Option.none<unknown>();

    if (yield* readConfigExists) {
      const file = decodeSettingsFile(yield* readRawConfig);
      if (file.legacy !== undefined) {
        legacyProviders = file.legacy.providers;
        legacySourceControl = { bitbucket: file.legacy.bitbucket, github: file.legacy.github };
      }
      settings = file.settings;
      if (file.failure !== undefined) {
        parseFailure = Option.some(Cause.squash(file.failure));
        yield* Effect.logWarning("failed to parse settings.json, using defaults", {
          path: settingsPath,
          issues: Cause.pretty(file.failure),
          cause: file.failure,
        });
      }
    }

    // A file that failed to decode must stay on disk for the user to repair.
    const settingsFileTrusted = Option.isNone(parseFailure);

    const legacyProjectRows =
      settings.projectSettingsFolded || !settingsFileTrusted
        ? []
        : yield* sql<LegacyProjectSettingsRow>`
          SELECT
            project_id AS "projectId",
            default_model_selection_json AS "defaultModelSelection",
            default_thread_env_mode AS "defaultThreadEnvMode",
            auto_pull AS "autoPull",
            scripts_json AS "scripts"
          FROM exodus_projects
          WHERE deleted_at IS NULL
        `.pipe(
            NodeSqliteClient.readOnly,
            Effect.mapError(
              (cause) =>
                new ServerSettingsError({
                  settingsPath,
                  operation: "read-project-settings",
                  cause,
                }),
            ),
          );

    const loaded = foldProviderInstanceEnabledFlags(
      legacyProviders === undefined
        ? settings
        : migrateLegacyProviderSettings(settings, legacyProviders),
    );
    const folded = settingsFileTrusted
      ? foldLegacyProjectSettings(loaded, legacyProjectRows)
      : loaded;
    // Remove retired keys only after copying secrets and writing the new file; failures retry on next load.
    const legacySecretsCopied = yield* Effect.forEach(
      settingsFileTrusted
        ? migrateLegacySourceControlSettings(folded, legacySourceControl).secretMoves
        : [],
      (move) =>
        secretStore.get(move.from).pipe(
          Effect.flatMap((secret) =>
            Option.isNone(secret) ? Effect.void : secretStore.set(move.to, secret.value),
          ),
          Effect.as(true),
          Effect.catch(() =>
            Effect.logWarning("failed to copy a source control secret to its new name", {
              secretName: move.to,
            }).pipe(Effect.as(false)),
          ),
        ),
    ).pipe(Effect.map((copied) => copied.every(Boolean)));
    const hasLegacySourceControl =
      settingsFileTrusted &&
      legacySecretsCopied &&
      (legacySourceControl.bitbucket !== undefined || legacySourceControl.github !== undefined);
    const sourceControlMigration = hasLegacySourceControl
      ? migrateLegacySourceControlSettings(folded, legacySourceControl)
      : { settings: folded, secretMoves: [] };
    const migrated = settingsFileTrusted
      ? yield* moveInlineSettingsSecrets(sourceControlMigration.settings)
      : folded;
    if (
      migrated !== loaded ||
      (settingsFileTrusted && legacyProviders !== undefined) ||
      hasLegacySourceControl
    ) {
      yield* writeSettingsAtomically(migrated);
      for (const move of sourceControlMigration.secretMoves) {
        yield* secretStore.remove(move.from).pipe(Effect.ignore);
      }
    }
    return { settings: migrated, parseFailure };
  });
  return { loadSettingsFromDisk };
};

// Untraced setup runs once during service construction.
export const makeSettingsCacheAccess = Effect.fnUntraced(function* (
  { cacheKey }: Effect.Success<ReturnType<typeof makeSettingsState>>,
  { loadSettingsFromDisk }: ReturnType<typeof makeSettingsLoader>,
) {
  const settingsCache = yield* Cache.makeWith((_key: typeof cacheKey) => loadSettingsFromDisk, {
    capacity: 1,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
  });

  const getSettingsFromCache = Cache.get(settingsCache, cacheKey).pipe(
    Effect.map((loaded) => loaded.settings),
  );
  const reloadSettings = Cache.invalidate(settingsCache, cacheKey).pipe(
    Effect.andThen(Cache.get(settingsCache, cacheKey)),
  );
  return { getSettingsFromCache, reloadSettings, settingsCache };
});

export const makeMaterializedSettings = (
  {
    mapSecrets,
    secretStore,
    settingsPath,
    toEffective,
  }: Effect.Success<ReturnType<typeof makeSettingsState>>,
  { getSettingsFromCache }: Effect.Success<ReturnType<typeof makeSettingsCacheAccess>>,
) => {
  const materializeSettingsSecrets = Effect.fn("serverSettings.materializeSettingsSecrets")(
    function* (settings: ServerSettings): Effect.fn.Return<ServerSettings, ServerSettingsError> {
      const storedSecrets = new Map<string, string>();
      const pending = new Map<string, SettingsSecret>();
      mapSecrets(settings, (secret) => {
        if (secret.sensitive && secret.redacted) pending.set(secret.secretName, secret);
        return secret;
      });
      for (const secret of pending.values()) {
        const value = yield* secretStore.get(secret.secretName).pipe(
          Effect.mapError(
            (cause) =>
              new ServerSettingsError({
                settingsPath,
                operation: "read-secret",
                providerInstanceId: secret.providerInstanceId,
                environmentVariable: secret.environmentVariable,
                cause,
              }),
          ),
        );
        storedSecrets.set(
          secret.secretName,
          Option.isSome(value) ? textDecoder.decode(value.value) : "",
        );
      }
      return mapSecrets(settings, (secret) => ({
        value:
          secret.sensitive && secret.redacted
            ? (storedSecrets.get(secret.secretName) ?? "")
            : secret.value,
        redacted: secret.sensitive && secret.kind === "environment" && secret.redacted,
      }));
    },
  );

  // Background sweeps read settings every few seconds; reading secret files each time is wasted.
  // Every secret write rewrites the settings file, so a new cached object implies fresh secrets.
  // A read that overlaps a secret write may see files a rollback then restores, so it is not kept.
  let materialized: { readonly source: ServerSettings; readonly value: ServerSettings } | null =
    null;
  let secretWriteGeneration = 0;
  const invalidateMaterialized = Effect.sync(() => {
    secretWriteGeneration++;
    materialized = null;
  });
  const getMaterializedSettings = getSettingsFromCache.pipe(
    Effect.flatMap((source) => {
      if (materialized?.source === source) return Effect.succeed(materialized.value);
      const generation = secretWriteGeneration;
      return materializeSettingsSecrets(source).pipe(
        Effect.map(toEffective),
        Effect.tap((value) =>
          Effect.sync(() => {
            if (generation === secretWriteGeneration) materialized = { source, value };
          }),
        ),
      );
    }),
  );

  const materializeChanges = (changes: Stream.Stream<ServerSettings>) =>
    changes.pipe(
      Stream.mapEffect((settings) =>
        materializeSettingsSecrets(settings).pipe(
          Effect.catch((error: ServerSettingsError) =>
            Effect.logWarning("failed to materialize settings secrets", {
              operation: error.operation,
              providerInstanceId: error.providerInstanceId,
              environmentVariable: error.environmentVariable,
              cause: error.cause,
            }).pipe(Effect.as(settings)),
          ),
        ),
      ),
      Stream.map(toEffective),
    );
  return {
    invalidateMaterialized,
    materializeSettingsSecrets,
    cacheMaterialized: (source: ServerSettings, value: ServerSettings) => {
      materialized = { source, value };
    },
    getMaterializedSettings,
    materializeChanges,
  };
};

type SecretChange = {
  readonly secretName: string;
  readonly providerInstanceId?: string;
  readonly environmentVariable?: string;
} & (
  | { readonly kind: "write"; readonly value: Uint8Array }
  | { readonly kind: "remove"; readonly operation: "remove-secret" | "remove-stale-secret" }
);
export const makeSecretWrites = ({
  mapSecrets,
}: Effect.Success<ReturnType<typeof makeSettingsState>>) => {
  const persistSettingsSecrets = (current: ServerSettings, next: ServerSettings) =>
    Effect.sync(() => {
      // Only sensitive rows own a stored secret; a plain duplicate must not hide one from cleanup.
      const previous = new Map<string, SettingsSecret>();
      const inlineValues = new Map<string, string>();
      mapSecrets(current, (secret) => {
        if (!secret.sensitive) return secret;
        previous.set(secret.secretName, secret);
        if (!secret.redacted && secret.value.length > 0) {
          inlineValues.set(secret.secretName, secret.value);
        }
        return secret;
      });
      const changes: SecretChange[] = [];
      const nextSecretNames = new Set<string>();
      const keptSecretNames = new Set<string>();
      const writtenSecretNames = new Set<string>();
      const inlineWrites = new Map<string, SecretChange>();
      const settings = mapSecrets(next, (secret) => {
        const metadata = {
          secretName: secret.secretName,
          ...(secret.providerInstanceId !== undefined
            ? { providerInstanceId: secret.providerInstanceId }
            : {}),
          ...(secret.environmentVariable !== undefined
            ? { environmentVariable: secret.environmentVariable }
            : {}),
        };
        if (!secret.sensitive) {
          changes.push({ ...metadata, kind: "remove", operation: "remove-secret" });
          return { value: secret.value, redacted: false };
        }
        if (secret.redacted) {
          keptSecretNames.add(secret.secretName);
          nextSecretNames.add(secret.secretName);
          const inlineValue = inlineValues.get(secret.secretName);
          if (inlineValue !== undefined) {
            inlineWrites.set(secret.secretName, {
              ...metadata,
              kind: "write",
              value: textEncoder.encode(inlineValue),
            });
          }
          return { value: "", redacted: true };
        }
        if (secret.value.length === 0) {
          changes.push({ ...metadata, kind: "remove", operation: "remove-secret" });
          return { value: "", redacted: false };
        }
        nextSecretNames.add(secret.secretName);
        writtenSecretNames.add(secret.secretName);
        changes.push({ ...metadata, kind: "write", value: textEncoder.encode(secret.value) });
        return { value: "", redacted: true };
      });
      // A legacy inline value only moves to the store when no row in this save replaces it.
      for (const [secretName, change] of inlineWrites) {
        if (!writtenSecretNames.has(secretName)) changes.push(change);
      }
      for (const secret of previous.values()) {
        if (nextSecretNames.has(secret.secretName)) continue;
        if (changes.some((change) => change.secretName === secret.secretName)) continue;
        changes.push({
          kind: "remove",
          secretName: secret.secretName,
          operation: "remove-stale-secret",
          ...(secret.providerInstanceId !== undefined
            ? { providerInstanceId: secret.providerInstanceId }
            : {}),
          ...(secret.environmentVariable !== undefined
            ? { environmentVariable: secret.environmentVariable }
            : {}),
        });
      }
      return {
        settings,
        // A redacted row still claims its stored secret, so a duplicate row must not remove it.
        changes: changes.filter(
          (change) => change.kind === "write" || !keptSecretNames.has(change.secretName),
        ),
      };
    });
  return { persistSettingsSecrets };
};

export const makeSecretRollback = ({
  secretStore,
  settingsPath,
}: Effect.Success<ReturnType<typeof makeSettingsState>>) => {
  const rollbackSettingsSecretWrites = (
    writes: ReadonlyArray<{
      readonly secretName: string;
      readonly previousValue: Option.Option<Uint8Array>;
      readonly providerInstanceId?: string;
      readonly environmentVariable?: string;
    }>,
  ) =>
    Effect.forEach(
      writes.toReversed(),
      (write) =>
        (Option.isSome(write.previousValue)
          ? secretStore.set(write.secretName, write.previousValue.value)
          : secretStore.remove(write.secretName)
        ).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("failed to roll back settings secret", {
              providerInstanceId: write.providerInstanceId,
              environmentVariable: write.environmentVariable,
              cause,
            }),
          ),
        ),
      { discard: true },
    );

  const applySettingsSecretChanges = (changes: ReadonlyArray<SecretChange>) => {
    const applied: Array<{
      readonly secretName: string;
      readonly previousValue: Option.Option<Uint8Array>;
      readonly providerInstanceId?: string;
      readonly environmentVariable?: string;
    }> = [];
    const rollback = Effect.suspend(() => rollbackSettingsSecretWrites(applied));
    return Effect.forEach(
      changes,
      (change) =>
        Effect.gen(function* () {
          const previousValue = yield* secretStore.get(change.secretName).pipe(
            Effect.mapError(
              (cause) =>
                new ServerSettingsError({
                  settingsPath,
                  operation: "read-secret",
                  providerInstanceId: change.providerInstanceId,
                  environmentVariable: change.environmentVariable,
                  cause,
                }),
            ),
          );
          // A store operation may mutate before reporting an error (for example chmod after rename).
          applied.push({ ...change, previousValue });
          yield* (
            change.kind === "write"
              ? secretStore.set(change.secretName, change.value)
              : secretStore.remove(change.secretName)
          ).pipe(
            Effect.mapError(
              (cause) =>
                new ServerSettingsError({
                  settingsPath,
                  operation: change.kind === "write" ? "write-secret" : change.operation,
                  providerInstanceId: change.providerInstanceId,
                  environmentVariable: change.environmentVariable,
                  cause,
                }),
            ),
          );
        }),
      { discard: true },
    ).pipe(
      Effect.tapError(() => rollback),
      Effect.as(rollback),
    );
  };
  return { applySettingsSecretChanges };
};
