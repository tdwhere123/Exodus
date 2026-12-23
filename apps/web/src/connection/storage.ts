import {
  type ConnectionCatalogDocument as ConnectionCatalogDocumentType,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
  putRemoteDpopTokenInCatalog,
  registerConnectionInCatalog,
  removeCatalogValue,
  removeConnectionFromCatalog,
  setConnectionEnabledInCatalog,
  setRoutesInCatalog,
  replaceCatalogValue,
  Persistence,
} from "@exodus/client-runtime/host/connection";
import {
  ORCHESTRATION_CACHE_SCHEMA_VERSION,
  decodeOrDiscardOrchestrationCache,
  makeStoredShellSnapshotEncoder,
  makeStoredThreadSnapshotEncoder,
  makeThreadCacheWriteOrder,
} from "@exodus/client-runtime/execution";
import { TokenStore } from "@exodus/client-runtime/access";
import { msg } from "gt-react";
import {
  ConnectionTransientError,
  ConnectionBlockedError,
  CredentialStore,
  ProfileStore,
  PullRequestRoutingPermissions,
  StoredPullRequestRoutingPermission,
  pullRequestRoutingConnectionKey,
  pullRequestRoutingPermissionFor,
} from "@exodus/client-runtime/host/connection";
import { EnvironmentQueryStore } from "@exodus/client-runtime/transport/rpc";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { m } from "../i18n/messages";
import { projectFaviconCache } from "../assets/projectFaviconCache";
import {
  decodeConnectionCatalogDocument,
  catalogError,
  encodeConnectionCatalogDocument,
  type DatabaseHandle,
  readDatabaseValue,
  CATALOG_STORE_NAME,
  CATALOG_KEY,
  writeDatabaseValue,
  SHELL_STORE_NAME,
  decodeStoredShellSnapshot,
  persistenceError,
  removeDatabaseValue,
  SERVER_CONFIG_STORE_NAME,
  decodeStoredServerConfig,
  encodeStoredServerConfig,
  THREAD_STORE_NAME,
  threadCacheKey,
  decodeStoredThreadSnapshot,
  VCS_REFS_STORE_NAME,
  vcsRefsCacheKey,
  decodeStoredVcsRefs,
  encodeStoredVcsRefs,
  removeDatabaseValuesInRange,
  makeDatabaseHandle,
  QUERY_STORE_NAME,
  makeQueryStore,
} from "./connectionDatabase";
import { getDesktopBridge } from "../platform/platformBridge";

const decodeCatalog = Effect.fn("web.connectionStorage.decodeCatalog")(function* (raw: string) {
  return yield* decodeConnectionCatalogDocument(raw).pipe(
    Effect.mapError((cause) => catalogError("decode", cause)),
  );
});

const encodeCatalog = Effect.fn("web.connectionStorage.encodeCatalog")(function* (
  catalog: ConnectionCatalogDocumentType,
) {
  return yield* encodeConnectionCatalogDocument(catalog).pipe(
    Effect.mapError((cause) => catalogError("encode", cause)),
  );
});

export interface CatalogBackend {
  readonly read: Effect.Effect<string | null, ConnectionTransientError>;
  readonly write: (raw: string) => Effect.Effect<void, ConnectionTransientError>;
  readonly quarantine?: (raw: string) => Effect.Effect<void, ConnectionTransientError>;
}

export function makeCatalogBackend(database: DatabaseHandle): CatalogBackend {
  const bridge = getDesktopBridge();
  if (bridge !== undefined) {
    return {
      read: Effect.tryPromise({
        try: () => bridge.getConnectionCatalog(),
        catch: (cause) => catalogError("load", cause),
      }),
      write: (raw) =>
        Effect.tryPromise({
          try: () => bridge.setConnectionCatalog(raw),
          catch: (cause) => catalogError("save", cause),
        }).pipe(
          Effect.flatMap((stored) =>
            stored
              ? Effect.void
              : Effect.fail(
                  catalogError(
                    "save",
                    m(msg("Desktop secure storage is unavailable in this system context.")),
                  ),
                ),
          ),
        ),
    };
  }

  return {
    read: readDatabaseValue(database, CATALOG_STORE_NAME, CATALOG_KEY).pipe(
      Effect.map((value) => (typeof value === "string" ? value : null)),
    ),
    write: (raw) => writeDatabaseValue(database, CATALOG_STORE_NAME, CATALOG_KEY, raw),
    quarantine: (raw) =>
      writeDatabaseValue(database, CATALOG_STORE_NAME, `${CATALOG_KEY}:corrupt:${Date.now()}`, raw),
  };
}

interface CatalogStore {
  readonly read: Effect.Effect<ConnectionCatalogDocumentType, ConnectionTransientError>;
  readonly update: (
    transform: (catalog: ConnectionCatalogDocumentType) => ConnectionCatalogDocumentType,
  ) => Effect.Effect<void, ConnectionTransientError>;
}

export const makeCatalogStore = Effect.fn("web.connectionStorage.makeCatalogStore")(function* (
  backend: CatalogBackend,
) {
  const state = yield* Ref.make<Option.Option<ConnectionCatalogDocumentType>>(Option.none());
  const lock = yield* Semaphore.make(1);

  const loadUnlocked = Effect.fn("web.connectionStorage.loadCatalog")(function* () {
    const cached = yield* Ref.get(state);
    if (Option.isSome(cached)) {
      return cached.value;
    }
    const raw = yield* backend.read;
    let catalog = EMPTY_CONNECTION_CATALOG_DOCUMENT;
    if (raw !== null && raw.trim() !== "") {
      catalog = yield* decodeCatalog(raw).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            yield* Effect.logWarning("Discarding a corrupt web connection catalog.", {
              error: error.message,
            });
            if (backend.quarantine !== undefined) {
              yield* backend.quarantine(raw).pipe(
                Effect.catch((cause) =>
                  Effect.logWarning("Could not quarantine the corrupt web connection catalog.", {
                    error: cause.message,
                  }),
                ),
              );
            }
            const encoded = yield* encodeCatalog(EMPTY_CONNECTION_CATALOG_DOCUMENT);
            yield* backend.write(encoded).pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Could not persist the recovered web connection catalog.", {
                  error: cause.message,
                }),
              ),
            );
            return EMPTY_CONNECTION_CATALOG_DOCUMENT;
          }),
        ),
      );
    }
    yield* Ref.set(state, Option.some(catalog));
    return catalog;
  });

  const read = lock.withPermits(1)(loadUnlocked());
  const update: CatalogStore["update"] = Effect.fn("web.connectionStorage.updateCatalog")(
    function* (transform) {
      yield* lock.withPermits(1)(
        Effect.gen(function* () {
          const next = transform(yield* loadUnlocked());
          yield* backend.write(yield* encodeCatalog(next));
          yield* Ref.set(state, Option.some(next));
        }),
      );
    },
  );

  return { read, update } satisfies CatalogStore;
});

const PULL_REQUEST_ROUTING_KEY_PREFIX = "exodus:github-routing:";
const PULL_REQUEST_ROUTING_CHANGED = "exodus:github-routing-changed";
const isStoredPullRequestRoutingPermission = Schema.is(StoredPullRequestRoutingPermission);
const encodeStoredPullRequestRoutingPermission = Schema.encodeSync(
  Schema.fromJsonString(StoredPullRequestRoutingPermission),
);

/** Each grant has its own key so stale tabs and unrelated catalog saves cannot restore trust. */
export function makeBrowserPullRequestRoutingPermissions(
  browser: Pick<Window, "localStorage"> & EventTarget = window,
) {
  const read = (key: string): StoredPullRequestRoutingPermission | null => {
    try {
      const raw = browser.localStorage.getItem(key);
      const value: unknown = raw === null ? null : JSON.parse(raw);
      return isStoredPullRequestRoutingPermission(value) &&
        key === `${PULL_REQUEST_ROUTING_KEY_PREFIX}${value.environmentId}`
        ? value
        : null;
    } catch {
      return null;
    }
  };
  const readAll = (): ReadonlyArray<StoredPullRequestRoutingPermission> => {
    try {
      const values: StoredPullRequestRoutingPermission[] = [];
      const storage = browser.localStorage;
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);
        if (key?.startsWith(PULL_REQUEST_ROUTING_KEY_PREFIX)) {
          const value = read(key);
          if (value !== null) values.push(value);
        }
      }
      return values;
    } catch {
      return [];
    }
  };
  const write = (environmentId: EnvironmentId, value: StoredPullRequestRoutingPermission | null) =>
    Effect.try({
      try: () => {
        const key = `${PULL_REQUEST_ROUTING_KEY_PREFIX}${environmentId}`;
        if (value === null) browser.localStorage.removeItem(key);
        else browser.localStorage.setItem(key, encodeStoredPullRequestRoutingPermission(value));
        browser.dispatchEvent(new Event(PULL_REQUEST_ROUTING_CHANGED));
      },
      catch: (cause) => catalogError("save pull request routing permissions in", cause),
    });
  return PullRequestRoutingPermissions.of({
    get: Effect.fn("PullRequestRoutingPermissions.get")(function (entry) {
      return Effect.sync(() => {
        const value = read(`${PULL_REQUEST_ROUTING_KEY_PREFIX}${entry.target.environmentId}`);
        return pullRequestRoutingPermissionFor(entry, value === null ? [] : [value]);
      });
    }),
    changes: Stream.callback<ReadonlyArray<StoredPullRequestRoutingPermission>>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const listener = (event: Event) => {
            if (event.type === "storage") {
              const key = (event as StorageEvent).key;
              if (key !== null && !key?.startsWith(PULL_REQUEST_ROUTING_KEY_PREFIX)) return;
            }
            Queue.offerUnsafe(queue, readAll());
          };
          browser.addEventListener("storage", listener);
          browser.addEventListener(PULL_REQUEST_ROUTING_CHANGED, listener);
          Queue.offerUnsafe(queue, readAll());
          return listener;
        }),
        (listener) =>
          Effect.sync(() => {
            browser.removeEventListener("storage", listener);
            browser.removeEventListener(PULL_REQUEST_ROUTING_CHANGED, listener);
          }),
      ).pipe(Effect.asVoid),
    ),
    set: Effect.fn("PullRequestRoutingPermissions.set")(function* (entry, permission) {
      const connectionKey = pullRequestRoutingConnectionKey(entry);
      if (connectionKey === null)
        return yield* new ConnectionBlockedError({
          reason: "configuration",
          detail: m(msg("This environment does not have a saved connection endpoint.")),
        });
      return yield* write(
        entry.target.environmentId,
        permission === "off"
          ? null
          : {
              environmentId: entry.target.environmentId,
              connectionKey,
              permission,
            },
      );
    }),
    forget: Effect.fn("PullRequestRoutingPermissions.forget")(function (environmentId) {
      return write(environmentId, null);
    }),
  });
}

// MessageChannel yields without nested-timer clamping or background throttling.
const yieldToBrowserTask = Effect.callback<void>((resume) => {
  const { port1, port2 } = new MessageChannel();
  port1.addEventListener(
    "message",
    () => {
      port1.close();
      resume(Effect.void);
    },
    { once: true },
  );
  port1.start();
  port2.postMessage(null);
  // A closed port delivers nothing, so interruption needs no listener bookkeeping.
  return Effect.sync(() => port1.close());
});

type Cache = typeof Persistence.EnvironmentCacheStore.Service;
function makeSnapshotCache(
  database: DatabaseHandle,
): Pick<Cache, "loadShell" | "saveShell" | "loadServerConfig" | "saveServerConfig"> {
  const encodeStoredShellSnapshot = makeStoredShellSnapshotEncoder({
    yieldToHost: yieldToBrowserTask,
  });

  return {
    loadShell: Effect.fn("Persistence.EnvironmentCacheStore.loadShell")(function (environmentId) {
      return readDatabaseValue(database, SHELL_STORE_NAME, environmentId).pipe(
        Effect.tap(() => Effect.promise(() => projectFaviconCache.hydrate())),
        Effect.flatMap((raw) => {
          if (typeof raw !== "string") {
            return Effect.succeedNone;
          }
          return decodeOrDiscardOrchestrationCache(
            decodeStoredShellSnapshot(raw).pipe(
              Effect.mapError((cause) => persistenceError("load-shell", cause)),
              Effect.map((stored) =>
                stored.environmentId === environmentId
                  ? Option.some(
                      stored.origin === undefined
                        ? stored.snapshot
                        : { ...stored.snapshot, origin: stored.origin },
                    )
                  : Option.none(),
              ),
            ),
            removeDatabaseValue(database, SHELL_STORE_NAME, environmentId),
          );
        }),
        Effect.mapError((cause) => persistenceError("load-shell", cause)),
      );
    }),
    saveShell: Effect.fn("storage.saveShell")(
      function* (environmentId, snapshot, origin) {
        const encoded = yield* encodeStoredShellSnapshot({
          schemaVersion: ORCHESTRATION_CACHE_SCHEMA_VERSION,
          environmentId,
          snapshot,
          ...(origin === undefined ? {} : { origin }),
        }).pipe(Effect.mapError((cause) => persistenceError("save-shell", cause)));
        yield* writeDatabaseValue(database, SHELL_STORE_NAME, environmentId, encoded);
      },
      Effect.mapError((cause) =>
        cause._tag === "ConnectionPersistenceError" ? cause : persistenceError("save-shell", cause),
      ),
    ),
    loadServerConfig: Effect.fn("Persistence.EnvironmentCacheStore.loadServerConfig")(
      function (environmentId) {
        return readDatabaseValue(database, SERVER_CONFIG_STORE_NAME, environmentId).pipe(
          Effect.flatMap((raw) => {
            if (typeof raw !== "string") {
              return Effect.succeedNone;
            }
            return decodeStoredServerConfig(raw).pipe(
              Effect.mapError((cause) => persistenceError("load-server-config", cause)),
              Effect.map((stored) =>
                stored.environmentId === environmentId ? Option.some(stored.config) : Option.none(),
              ),
            );
          }),
          Effect.mapError((cause) =>
            cause._tag === "ConnectionPersistenceError"
              ? cause
              : persistenceError("load-server-config", cause),
          ),
        );
      },
    ),
    saveServerConfig: Effect.fn("storage.saveServerConfig")(
      function* (environmentId, config) {
        const encoded = yield* encodeStoredServerConfig({
          schemaVersion: 1,
          environmentId,
          config,
        }).pipe(Effect.mapError((cause) => persistenceError("save-server-config", cause)));
        yield* writeDatabaseValue(database, SERVER_CONFIG_STORE_NAME, environmentId, encoded);
      },
      Effect.mapError((cause) =>
        cause._tag === "ConnectionPersistenceError"
          ? cause
          : persistenceError("save-server-config", cause),
      ),
    ),
  };
}

function makeThreadCache(
  database: DatabaseHandle,
  threadWriteOrder: ReturnType<typeof makeThreadCacheWriteOrder>,
): Pick<Cache, "loadThread" | "saveThread"> {
  const encodeStoredThreadSnapshot = makeStoredThreadSnapshotEncoder({
    format: "full",
    yieldToHost: yieldToBrowserTask,
  });

  return {
    loadThread: Effect.fn("Persistence.EnvironmentCacheStore.loadThread")(
      function (environmentId, threadId) {
        return readDatabaseValue(
          database,
          THREAD_STORE_NAME,
          threadCacheKey(environmentId, threadId),
        ).pipe(
          Effect.flatMap((raw) => {
            if (typeof raw !== "string") {
              return Effect.succeedNone;
            }
            return decodeOrDiscardOrchestrationCache(
              decodeStoredThreadSnapshot(raw).pipe(
                Effect.mapError((cause) => persistenceError("load-thread", cause)),
                Effect.map((stored) =>
                  stored.environmentId === environmentId && stored.threadId === threadId
                    ? Option.some(stored.snapshot)
                    : Option.none(),
                ),
              ),
              removeDatabaseValue(
                database,
                THREAD_STORE_NAME,
                threadCacheKey(environmentId, threadId),
              ),
            );
          }),
          Effect.mapError((cause) => persistenceError("load-thread", cause)),
        );
      },
    ),
    saveThread: Effect.fn("storage.saveThread")(
      function* (environmentId, snapshot) {
        const key = threadCacheKey(environmentId, snapshot.projection.thread.id);
        const isLatest = threadWriteOrder.beginSave(environmentId, snapshot.projection.thread.id);
        const encoded = yield* encodeStoredThreadSnapshot({
          environmentId,
          threadId: snapshot.projection.thread.id,
          snapshot,
        }).pipe(Effect.mapError((cause) => persistenceError("save-thread", cause)));
        if (!isLatest()) return;
        // An older copy of a thread now too large to keep would paint stale on reopen.
        yield* Option.match(encoded, {
          onNone: () => removeDatabaseValue(database, THREAD_STORE_NAME, key),
          onSome: (payload) => writeDatabaseValue(database, THREAD_STORE_NAME, key, payload),
        });
      },
      Effect.mapError((cause) =>
        cause._tag === "ConnectionPersistenceError"
          ? cause
          : persistenceError("save-thread", cause),
      ),
    ),
  };
}

function makeVcsCache(
  database: DatabaseHandle,
): Pick<Cache, "loadVcsRefs" | "saveVcsRefs" | "removeVcsRefs" | "clearVcsRefs"> {
  return {
    loadVcsRefs: Effect.fn("Persistence.EnvironmentCacheStore.loadVcsRefs")(
      function (environmentId, cwd) {
        return readDatabaseValue(
          database,
          VCS_REFS_STORE_NAME,
          vcsRefsCacheKey(environmentId, cwd),
        ).pipe(
          Effect.flatMap((raw) => {
            if (typeof raw !== "string") {
              return Effect.succeedNone;
            }
            return decodeStoredVcsRefs(raw).pipe(
              Effect.mapError((cause) => persistenceError("load-vcs-refs", cause)),
              Effect.map((stored) =>
                stored.environmentId === environmentId && stored.cwd === cwd
                  ? Option.some(stored.refs)
                  : Option.none(),
              ),
            );
          }),
          Effect.mapError((cause) =>
            cause._tag === "ConnectionPersistenceError"
              ? cause
              : persistenceError("load-vcs-refs", cause),
          ),
        );
      },
    ),
    saveVcsRefs: Effect.fn("storage.saveVcsRefs")(
      function* (environmentId, cwd, refs) {
        const encoded = yield* encodeStoredVcsRefs({
          schemaVersion: 1,
          environmentId,
          cwd,
          refs,
        }).pipe(Effect.mapError((cause) => persistenceError("save-vcs-refs", cause)));
        yield* writeDatabaseValue(
          database,
          VCS_REFS_STORE_NAME,
          vcsRefsCacheKey(environmentId, cwd),
          encoded,
        );
      },
      Effect.mapError((cause) =>
        cause._tag === "ConnectionPersistenceError"
          ? cause
          : persistenceError("save-vcs-refs", cause),
      ),
    ),
    removeVcsRefs: Effect.fn("Persistence.EnvironmentCacheStore.removeVcsRefs")(
      function (environmentId, cwd) {
        return removeDatabaseValue(
          database,
          VCS_REFS_STORE_NAME,
          vcsRefsCacheKey(environmentId, cwd),
        ).pipe(Effect.mapError((cause) => persistenceError("remove-vcs-refs", cause)));
      },
    ),
    clearVcsRefs: Effect.fn("Persistence.EnvironmentCacheStore.clearVcsRefs")(
      function (environmentId) {
        return removeDatabaseValuesInRange(
          database,
          VCS_REFS_STORE_NAME,
          IDBKeyRange.bound(`${environmentId}:`, `${environmentId}:\uffff`),
        ).pipe(Effect.mapError((cause) => persistenceError("clear-vcs-refs", cause)));
      },
    ),
  };
}

function makeCatalogStores(catalog: Effect.Success<ReturnType<typeof makeCatalogStore>>) {
  const targetStore = Persistence.ConnectionTargetStore.of({
    list: catalog.read.pipe(
      Effect.map((document) => document.targets),
      Effect.mapError((cause) => persistenceError("list-targets", cause)),
    ),
    listDisabled: catalog.read.pipe(
      Effect.map((document) => document.disabledEnvironmentIds),
      Effect.mapError((cause) => persistenceError("list-disabled-targets", cause)),
    ),
  });
  const registrationStore = Persistence.ConnectionRegistrationStore.of({
    register: Effect.fn("Persistence.ConnectionRegistrationStore.register")(
      function (registration, routes) {
        return catalog
          .update((document) => registerConnectionInCatalog(document, registration, routes))
          .pipe(Effect.mapError((cause) => persistenceError("register-connection", cause)));
      },
    ),
    setRoutes: Effect.fn("Persistence.ConnectionRegistrationStore.setRoutes")(
      function (environmentId, routes) {
        return catalog
          .update((document) => setRoutesInCatalog(document, environmentId, routes))
          .pipe(Effect.mapError((cause) => persistenceError("set-connection-routes", cause)));
      },
    ),
    remove: Effect.fn("Persistence.ConnectionRegistrationStore.remove")(function (environmentId) {
      return catalog
        .update((document) => removeConnectionFromCatalog(document, environmentId))
        .pipe(Effect.mapError((cause) => persistenceError("remove-connection", cause)));
    }),
    setEnabled: Effect.fn("Persistence.ConnectionRegistrationStore.setEnabled")(
      function (environmentId, enabled) {
        return catalog
          .update((document) => setConnectionEnabledInCatalog(document, environmentId, enabled))
          .pipe(Effect.mapError((cause) => persistenceError("set-connection-enabled", cause)));
      },
    ),
  });
  const profileStore = ProfileStore.make({
    get: (connectionId) =>
      catalog.read.pipe(
        Effect.map((document) =>
          Option.fromUndefinedOr(
            document.profiles.find((profile) => profile.connectionId === connectionId),
          ),
        ),
      ),
    put: (profile) =>
      catalog.update((document) => ({
        ...document,
        profiles: replaceCatalogValue(document.profiles, (value) => value.connectionId, profile),
      })),
    remove: (connectionId) =>
      catalog.update((document) => ({
        ...document,
        profiles: removeCatalogValue(
          document.profiles,
          (value) => value.connectionId,
          connectionId,
        ),
      })),
  });

  return { targetStore, registrationStore, profileStore };
}

function makeCredentialStores(catalog: Effect.Success<ReturnType<typeof makeCatalogStore>>) {
  const credentialStore = CredentialStore.make({
    get: (connectionId) =>
      catalog.read.pipe(
        Effect.map((document) =>
          Option.fromUndefinedOr(
            document.credentials.find((entry) => entry.connectionId === connectionId)?.credential,
          ),
        ),
      ),
    put: (connectionId, credential) =>
      catalog.update((document) => ({
        ...document,
        credentials: replaceCatalogValue(document.credentials, (value) => value.connectionId, {
          connectionId,
          credential,
        }),
      })),
    remove: (connectionId) =>
      catalog.update((document) => ({
        ...document,
        credentials: removeCatalogValue(
          document.credentials,
          (value) => value.connectionId,
          connectionId,
        ),
      })),
  });
  const remoteTokenStore = TokenStore.make({
    get: (environmentId) =>
      catalog.read.pipe(
        Effect.map((document) =>
          Option.fromUndefinedOr(
            document.remoteDpopTokens.find((token) => token.environmentId === environmentId),
          ),
        ),
      ),
    put: (token) => catalog.update((document) => putRemoteDpopTokenInCatalog(document, token)),
    remove: (environmentId) =>
      catalog.update((document) => ({
        ...document,
        remoteDpopTokens: removeCatalogValue(
          document.remoteDpopTokens,
          (value) => value.environmentId,
          environmentId,
        ),
      })),
  });

  return { credentialStore, remoteTokenStore };
}

export const layer = Layer.effectContext(
  Effect.gen(function* () {
    const { handle: database } = yield* Effect.acquireRelease(
      makeDatabaseHandle(),
      (owned) => owned.close,
    );
    const catalog = yield* makeCatalogStore(makeCatalogBackend(database));
    const pullRequestRoutingPermissions = makeBrowserPullRequestRoutingPermissions();

    const { targetStore, registrationStore, profileStore } = makeCatalogStores(catalog);
    const { credentialStore, remoteTokenStore } = makeCredentialStores(catalog);
    const threadWriteOrder = makeThreadCacheWriteOrder();

    const cacheStore = Persistence.EnvironmentCacheStore.of({
      ...makeSnapshotCache(database),
      ...makeThreadCache(database, threadWriteOrder),
      ...makeVcsCache(database),
      removeThread: Effect.fn("Persistence.EnvironmentCacheStore.removeThread")(
        function (environmentId, threadId) {
          threadWriteOrder.removeThread(environmentId, threadId);
          return removeDatabaseValue(
            database,
            THREAD_STORE_NAME,
            threadCacheKey(environmentId, threadId),
          ).pipe(Effect.mapError((cause) => persistenceError("remove-thread", cause)));
        },
      ),
      clear: Effect.fn("Persistence.EnvironmentCacheStore.clear")(function (environmentId) {
        threadWriteOrder.clearEnvironment(environmentId);
        return Effect.all(
          [
            Effect.promise(() => projectFaviconCache.clearEnvironment(environmentId)),
            removeDatabaseValue(database, SHELL_STORE_NAME, environmentId),
            removeDatabaseValuesInRange(
              database,
              THREAD_STORE_NAME,
              IDBKeyRange.bound(`${environmentId}:`, `${environmentId}:\uffff`),
            ),
            removeDatabaseValue(database, SERVER_CONFIG_STORE_NAME, environmentId),
            removeDatabaseValuesInRange(
              database,
              VCS_REFS_STORE_NAME,
              IDBKeyRange.bound(`${environmentId}:`, `${environmentId}:\uffff`),
            ),
            removeDatabaseValuesInRange(
              database,
              QUERY_STORE_NAME,
              IDBKeyRange.bound(`${environmentId}:`, `${environmentId}:\uffff`),
            ),
          ],
          { concurrency: "unbounded", discard: true },
        ).pipe(Effect.mapError((cause) => persistenceError("clear-environment", cause)));
      }),
    });

    const queryStore = makeQueryStore(database);
    return Context.make(Persistence.ConnectionTargetStore, targetStore).pipe(
      Context.add(PullRequestRoutingPermissions, pullRequestRoutingPermissions),
      Context.add(Persistence.ConnectionRegistrationStore, registrationStore),
      Context.add(ProfileStore.ConnectionProfileStore, profileStore),
      Context.add(CredentialStore.ConnectionCredentialStore, credentialStore),
      Context.add(TokenStore.RemoteDpopAccessTokenStore, remoteTokenStore),
      Context.add(Persistence.EnvironmentCacheStore, cacheStore),
      Context.add(EnvironmentQueryStore, queryStore),
    );
  }),
);
