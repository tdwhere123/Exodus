import {
  createInteractionTargetStore as createRuntimeInteractionTargetStore,
  draftOwnerKey,
  type DraftAttachmentRef,
  type DraftSession,
  type InteractionTargetStore,
  type KeyValueStoragePort,
  type SelectionReference,
} from "@exodus/client-runtime/conversation/composer";

export { draftOwnerKey };
export type {
  DraftAttachmentRef,
  DraftSession,
  InteractionTargetStore,
  KeyValueStoragePort,
  SelectionReference,
};

interface BrowserInteractionTargetStoreOptions {
  readonly storage?:
    | KeyValueStoragePort
    | Pick<Storage, "getItem" | "setItem" | "removeItem">
    | null;
  readonly session?: DraftSession;
  readonly persistDebounceMs?: number;
}

function createBrowserKeyValueStorage(area: Storage): KeyValueStoragePort {
  return {
    getItem: (key) => area.getItem(key),
    setItem: (key, value) => area.setItem(key, value),
    removeItem: (key) => area.removeItem(key),
    subscribe: (listener) => {
      if (typeof window === "undefined") return () => {};
      const onStorage = (event: StorageEvent) => {
        if (event.storageArea !== area) return;
        listener(event.key);
      };
      window.addEventListener("storage", onStorage);
      return () => window.removeEventListener("storage", onStorage);
    },
  };
}

function resolveBrowserStorage(): KeyValueStoragePort | "unavailable" | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ? createBrowserKeyValueStorage(window.localStorage) : "unavailable";
  } catch {
    return "unavailable";
  }
}

export function createInteractionTargetStore(
  options?: BrowserInteractionTargetStoreOptions,
): InteractionTargetStore {
  const storage = options?.storage === undefined ? resolveBrowserStorage() : options.storage;
  const session =
    options?.storage === undefined || options.session !== undefined
      ? (options?.session ?? "unknown")
      : undefined;
  return createRuntimeInteractionTargetStore({
    storage,
    ...(session === undefined ? {} : { session }),
    ...(options?.persistDebounceMs === undefined
      ? {}
      : { persistDebounceMs: options.persistDebounceMs }),
  });
}

export const defaultInteractionTargetStore = createInteractionTargetStore();

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", defaultInteractionTargetStore.flushPersistence);
}
