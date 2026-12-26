import type { ResourceRefKind as ResourceRefKindType } from "@exodus/contracts/protocol/resource-ref";

import {
  DEFAULT_SPACE_ID,
  RESOURCES_DEFAULT_WIDTH_PX,
  resourcePanes,
  withComposerSlot,
  type LayoutNode,
  type PersistedSpacesPayload,
  type SpaceRecord,
} from "../spaceLayout";
import { resolvePreferredResourcesWidth, type ViewRegistry } from "../viewRegistry";
import { decodeComposer, decodePersistedViewAvailability } from "../spaceLayoutCodec";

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

export function resolveBrowserSpaceStorage(
  area: "localStorage" | "sessionStorage" = "localStorage",
): SpaceStorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window[area];
  } catch {
    return null;
  }
}

function selection({ saved }: SpaceRecord) {
  return {
    composer: saved.composer,
    activity: saved.activity.extras.activeKey,
    panes: Object.fromEntries(
      resourcePanes(saved.resources).map((pane) => [pane.id, pane.activeKey]),
    ),
  };
}

// A saved tab list is shared. Each renderer selects only keys still present in that list.
function applySelection(
  space: SpaceRecord,
  selected?: Partial<ReturnType<typeof selection>>,
  registry?: ViewRegistry,
): SpaceRecord {
  const layout = withComposerSlot(
    space.saved,
    decodeComposer(selected?.composer) ?? { mode: "docked" },
  );
  const extras = layout.activity.extras;
  const activeKey =
    extras.views.find((view) => view.identityKey === selected?.activity)?.identityKey ?? null;
  const activity =
    activeKey === extras.activeKey
      ? layout.activity
      : { ...layout.activity, extras: { ...extras, activeKey } };
  let multiple = false;
  function select(node: LayoutNode): LayoutNode {
    if (node.kind === "split") {
      const first = select(node.first);
      const second = select(node.second);
      return first === node.first && second === node.second ? node : { ...node, first, second };
    }
    if (node.views.length < 2) return node;
    multiple = true;
    const key = selected?.panes?.[node.id];
    const activeKey =
      node.views.find((view) => view.identityKey === key)?.identityKey ??
      node.views[0]!.identityKey;
    return activeKey === node.activeKey ? node : { ...node, activeKey };
  }
  const root = select(layout.resources.root);
  const resources = { ...layout.resources, root };
  if (multiple) {
    resources.preferredWidthPx = registry
      ? resolvePreferredResourcesWidth(resources, registry)
      : RESOURCES_DEFAULT_WIDTH_PX;
  }
  return { ...space, saved: { ...layout, activity, resources } };
}

// Version 3 requires selection fields. Only neutral defaults belong in a shared document.
export function sharedSpaceLayout(spaces: readonly SpaceRecord[]): PersistedSpacesPayload {
  return {
    version: 3,
    activeSpaceId: DEFAULT_SPACE_ID,
    spaces: spaces.map((space) => applySelection(space)),
  };
}

const WINDOW_LAYOUT_KEY = "exodus:window-layout:v1";

export function restoreWindowSelections(
  spaces: readonly SpaceRecord[],
  previous: readonly SpaceRecord[],
  registry: ViewRegistry,
) {
  const bySpace = new Map(previous.map((space) => [space.id, selection(space)]));
  return spaces.map((space) => applySelection(space, bySpace.get(space.id), registry));
}

export function readWindowLayout(
  storage: SpaceStorageLike | null,
  spaces: readonly SpaceRecord[],
  registry: ViewRegistry,
) {
  let parsed: {
    activeSpaceId?: unknown;
    selections?: Record<string, ReturnType<typeof selection>>;
  } | null = null;
  try {
    const raw = storage?.getItem(WINDOW_LAYOUT_KEY);
    if (raw) parsed = JSON.parse(raw);
  } catch {
    // A damaged session must not invalidate the shared resource history.
  }
  return {
    activeSpaceId:
      typeof parsed?.activeSpaceId === "string" ? parsed.activeSpaceId : DEFAULT_SPACE_ID,
    spaces: spaces.map((space) => applySelection(space, parsed?.selections?.[space.id], registry)),
  };
}

export function writeWindowLayout(
  storage: SpaceStorageLike | null,
  activeSpaceId: string,
  spaces: readonly SpaceRecord[],
) {
  if (!storage) return;
  const selections = Object.fromEntries(spaces.map((space) => [space.id, selection(space)]));
  storage.setItem(WINDOW_LAYOUT_KEY, JSON.stringify({ activeSpaceId, selections }));
}

export function createSpacePersistence({
  storage,
  spacesKey,
  overridesKey,
  debounceMs,
  onFailure,
}: {
  readonly storage: SpaceStorageLike | null;
  readonly spacesKey: string;
  readonly overridesKey: string;
  readonly debounceMs: number;
  readonly onFailure: () => void;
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
      if (!storage) return;
      if (blocked) return onFailure();
      const writeNow = () => {
        if (blocked) return;
        try {
          const serialized = JSON.stringify(getPayload());
          if (validate(serialized)) storage.setItem(spacesKey, serialized);
          else onFailure();
        } catch {
          onFailure();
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
        onFailure();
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
