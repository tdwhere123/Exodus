import type { ResourceRefKind as ResourceRefKindType } from "@exodus/contracts/protocol/resource-ref";

import type { PersistedSpacesPayload } from "../spaceLayout";
import { decodePersistedViewAvailability } from "../spaceLayoutCodec";

export interface SpaceStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface SpacePersistenceController {
  readonly loadSpaces: (validate: (raw: string) => PersistedSpacesPayload | null) => {
    readonly decoded: PersistedSpacesPayload | null;
    readonly corrupted: boolean;
  };
  readonly loadViewOverrides: () => Readonly<Partial<Record<ResourceRefKindType, boolean>>> | null;
  readonly scheduleSpacesSave: (
    getPayload: () => PersistedSpacesPayload,
    validate: (raw: string) => PersistedSpacesPayload | null,
  ) => void;
  readonly saveViewOverrides: (
    overrides: Readonly<Partial<Record<ResourceRefKindType, boolean>>>,
  ) => void;
  readonly unblock: () => void;
  readonly flush: () => void;
  readonly dispose: () => void;
}

export function resolveBrowserSpaceStorage(): SpaceStorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function createSpacePersistence({
  storage,
  spacesKey,
  overridesKey,
  debounceMs,
}: {
  readonly storage: SpaceStorageLike | null;
  readonly spacesKey: string;
  readonly overridesKey: string;
  readonly debounceMs: number;
}): SpacePersistenceController {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingWrite: (() => void) | null = null;
  let blocked = false;

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    const write = pendingWrite;
    pendingWrite = null;
    if (write) write();
  };

  if (typeof window !== "undefined") window.addEventListener("pagehide", flush);

  return {
    loadSpaces: (validate) => {
      if (!storage) return { decoded: null, corrupted: false };
      const raw = storage.getItem(spacesKey);
      if (raw === null) return { decoded: null, corrupted: false };
      const decoded = validate(raw);
      if (!decoded) {
        blocked = true;
        return { decoded: null, corrupted: true };
      }
      return { decoded, corrupted: false };
    },
    loadViewOverrides: () => {
      if (!storage) return null;
      const raw = storage.getItem(overridesKey);
      return raw !== null ? decodePersistedViewAvailability(raw) : null;
    },
    scheduleSpacesSave: (getPayload, validate) => {
      if (!storage || blocked) return;
      const writeNow = () => {
        if (blocked) return;
        try {
          const serialized = JSON.stringify(getPayload());
          if (validate(serialized)) storage.setItem(spacesKey, serialized);
        } catch {
          // Ignore quota or private-browsing storage failures cleanly.
        }
      };
      if (debounceMs <= 0) {
        pendingWrite = null;
        writeNow();
        return;
      }
      pendingWrite = writeNow;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const write = pendingWrite;
        pendingWrite = null;
        if (write) write();
      }, debounceMs);
    },
    saveViewOverrides: (overrides) => {
      if (!storage) return;
      try {
        storage.setItem(overridesKey, JSON.stringify({ version: 1, overrides }));
      } catch {
        // Ignore storage write failures cleanly.
      }
    },
    unblock: () => {
      blocked = false;
    },
    flush,
    dispose: () => {
      flush();
      if (typeof window !== "undefined") window.removeEventListener("pagehide", flush);
    },
  };
}
