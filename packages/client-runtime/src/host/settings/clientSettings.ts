import * as Effect from "effect/Effect";
import {
  DEFAULT_CLIENT_SETTINGS,
  type ClientSettings,
  type ClientSettingsPatch,
} from "@exodus/contracts/host/settings";
import { safeErrorLogAttributes } from "../diagnostics/safeLog.ts";

function logPersistenceFailure(operation: "hydrate" | "refresh" | "persist", error: unknown) {
  Effect.runSync(
    Effect.logError(`[CLIENT_SETTINGS] ${operation} failed`, {
      operation,
      ...safeErrorLogAttributes(error),
    }),
  );
}

export type ClientSettingsHydrationStatus = "pending" | "ready" | "failed" | "retrying";

export function createClientSettingsStore(storage: {
  getClientSettings(): Promise<ClientSettings | null>;
  setClientSettings(value: ClientSettings): Promise<void>;
  subscribe(listener: () => void): () => void;
}) {
  const clientSettingsListeners = new Set<() => void>();
  const clientSettingsHydrationListeners = new Set<() => void>();

  let clientSettingsSnapshot = DEFAULT_CLIENT_SETTINGS;
  let clientSettingsHydrationStatus: ClientSettingsHydrationStatus = "pending";
  let clientSettingsHydrationPromise: Promise<void> | null = null;
  let clientSettingsHydrationGeneration = 0;
  let clientSettingsPersistenceQueue: Promise<void> = Promise.resolve();
  let deferredClientSettingsPatchCount = 0;
  let unsubscribeOtherTabClientSettings: (() => void) | null = null;

  function emitClientSettingsChange() {
    for (const listener of clientSettingsListeners) {
      listener();
    }
  }

  function emitClientSettingsHydrationChange() {
    for (const listener of clientSettingsHydrationListeners) {
      listener();
    }
  }

  function getClientSettingsSnapshot(): ClientSettings {
    return clientSettingsSnapshot;
  }

  function replaceClientSettingsSnapshot(settings: ClientSettings): void {
    clientSettingsSnapshot = settings;
    emitClientSettingsChange();
  }

  function setClientSettingsHydrationStatus(nextStatus: ClientSettingsHydrationStatus): void {
    if (clientSettingsHydrationStatus === nextStatus) {
      return;
    }
    clientSettingsHydrationStatus = nextStatus;
    emitClientSettingsHydrationChange();
  }

  function subscribeClientSettings(listener: () => void): () => void {
    clientSettingsListeners.add(listener);
    void hydrateClientSettings().catch(() => undefined);
    return () => {
      clientSettingsListeners.delete(listener);
    };
  }

  function getClientSettingsHydratedSnapshot(): boolean {
    return clientSettingsHydrationStatus === "ready";
  }

  function getClientSettingsHydrationStatusSnapshot(): ClientSettingsHydrationStatus {
    return clientSettingsHydrationStatus;
  }

  function subscribeClientSettingsHydration(listener: () => void): () => void {
    clientSettingsHydrationListeners.add(listener);
    void hydrateClientSettings().catch(() => undefined);
    return () => {
      clientSettingsHydrationListeners.delete(listener);
    };
  }

  async function hydrateClientSettings(): Promise<void> {
    if (clientSettingsHydrationStatus === "ready") {
      return;
    }
    if (clientSettingsHydrationPromise) {
      return clientSettingsHydrationPromise;
    }

    const hydrationGeneration = clientSettingsHydrationGeneration;
    setClientSettingsHydrationStatus(
      clientSettingsHydrationStatus === "failed" || clientSettingsHydrationStatus === "retrying"
        ? "retrying"
        : "pending",
    );
    const nextHydration = (async () => {
      try {
        const persistedSettings = await storage.getClientSettings();
        if (hydrationGeneration !== clientSettingsHydrationGeneration) {
          return;
        }
        if (persistedSettings) {
          replaceClientSettingsSnapshot({ ...DEFAULT_CLIENT_SETTINGS, ...persistedSettings });
        }
        unsubscribeOtherTabClientSettings ??= storage.subscribe(refreshClientSettingsFromOtherTab);
        setClientSettingsHydrationStatus("ready");
      } catch (error) {
        if (hydrationGeneration === clientSettingsHydrationGeneration) {
          setClientSettingsHydrationStatus("failed");
        }
        logPersistenceFailure("hydrate", error);
        throw error;
      }
    })();

    const hydrationPromise = nextHydration.finally(() => {
      if (clientSettingsHydrationPromise === hydrationPromise) {
        clientSettingsHydrationPromise = null;
      }
    });
    clientSettingsHydrationPromise = hydrationPromise;

    return clientSettingsHydrationPromise;
  }

  function refreshClientSettingsFromOtherTab(): void {
    void enqueueClientSettingsPersistence(async () => {
      const persistedSettings = await storage.getClientSettings();
      if (persistedSettings) {
        replaceClientSettingsSnapshot({ ...DEFAULT_CLIENT_SETTINGS, ...persistedSettings });
      }
    }).catch((error) => {
      logPersistenceFailure("refresh", error);
    });
  }

  const defaultClientSettingsPersistence = (settings: ClientSettings): Promise<void> =>
    storage.setClientSettings(settings);

  function enqueueClientSettingsPersistence<A>(work: () => Promise<A>): Promise<A> {
    const result = clientSettingsPersistenceQueue.then(work);
    clientSettingsPersistenceQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  function persistClientSettingsPatch(
    patch: ClientSettingsPatch,
    persist: (settings: ClientSettings) => Promise<void> = defaultClientSettingsPersistence,
  ): Promise<void> {
    // Patches queued before hydration must publish before newer optimistic patches.
    const deferPatch =
      clientSettingsHydrationStatus !== "ready" || deferredClientSettingsPatchCount > 0;
    if (deferPatch) {
      deferredClientSettingsPatchCount += 1;
    } else {
      replaceClientSettingsSnapshot({ ...getClientSettingsSnapshot(), ...patch });
    }
    return enqueueClientSettingsPersistence(async () => {
      if (deferPatch) {
        try {
          if (clientSettingsHydrationStatus !== "ready") {
            await hydrateClientSettings();
          }
        } finally {
          deferredClientSettingsPatchCount -= 1;
        }
      }
      // Also reapplies an optimistic patch that a refresh from another tab replaced.
      const current = getClientSettingsSnapshot();
      if (
        !Object.entries(patch).every(
          ([key, value]) => current[key as keyof ClientSettings] === value,
        )
      ) {
        replaceClientSettingsSnapshot({ ...current, ...patch });
      }
      await persist(getClientSettingsSnapshot());
    }).catch((error) => {
      logPersistenceFailure("persist", error);
    });
  }

  /** Reapply to newer snapshots after pending writes to avoid losing concurrent changes. */
  async function persistClientSettingsUpdate(
    update: (current: ClientSettings) => ClientSettings,
    persist: (settings: ClientSettings) => Promise<void> = defaultClientSettingsPersistence,
  ): Promise<ClientSettings> {
    return enqueueClientSettingsPersistence(async () => {
      if (clientSettingsHydrationStatus !== "ready") {
        await hydrateClientSettings();
      }
      for (;;) {
        const current = getClientSettingsSnapshot();
        const next = update(current);
        await persist(next);
        if (getClientSettingsSnapshot() === current) {
          replaceClientSettingsSnapshot(next);
          return next;
        }
      }
    });
  }

  function getClientSettings(): ClientSettings {
    return getClientSettingsSnapshot();
  }

  /** Failed reads reject and remain retryable so defaults cannot overwrite saved preferences. */
  function ensureClientSettingsHydrated(): Promise<void> {
    return hydrateClientSettings();
  }

  function __resetClientSettingsPersistenceForTests(): void {
    clientSettingsHydrationGeneration += 1;
    clientSettingsSnapshot = DEFAULT_CLIENT_SETTINGS;
    clientSettingsHydrationStatus = "pending";
    clientSettingsHydrationPromise = null;
    clientSettingsPersistenceQueue = Promise.resolve();
    deferredClientSettingsPatchCount = 0;
    unsubscribeOtherTabClientSettings?.();
    unsubscribeOtherTabClientSettings = null;
    clientSettingsListeners.clear();
    clientSettingsHydrationListeners.clear();
  }

  function __setClientSettingsForTests(settings: ClientSettings): void {
    clientSettingsHydrationGeneration += 1;
    clientSettingsSnapshot = settings;
    clientSettingsHydrationStatus = "ready";
    clientSettingsHydrationPromise = null;
  }

  return {
    subscribeClientSettings,
    getClientSettingsHydratedSnapshot,
    getClientSettingsHydrationStatusSnapshot,
    subscribeClientSettingsHydration,
    persistClientSettingsPatch,
    persistClientSettingsUpdate,
    getClientSettings,
    ensureClientSettingsHydrated,
    __resetClientSettingsPersistenceForTests,
    __setClientSettingsForTests,
  };
}
