import { useSyncExternalStore } from "react";

import { defaultSpaceStore, type SpaceStore } from "~/space/spaceStore";
import {
  clampFloatingBounds,
  DEFAULT_COMPOSER_FLOATING_BOUNDS,
  withComposerSlot,
  type ComposerSlotLayout,
  type FloatingBounds,
} from "~/space/spaceLayout";

export type ComposerPlacement = "dock" | "float";
export type ComposerSurfaceVisibility = "editor" | "restore" | "hidden";

export function composerSurfaceVisibility(input: {
  readonly placement: ComposerPlacement;
  readonly mode: ComposerSlotLayout["mode"];
  readonly followsExplicitTarget: boolean;
}): ComposerSurfaceVisibility {
  if (input.placement === "float") return input.mode === "floating" ? "editor" : "hidden";
  if (input.mode === "floating" && input.followsExplicitTarget) return "restore";
  return "editor";
}

const SERVER_COMPOSER: ComposerSlotLayout = { mode: "docked" };

export function readSavedComposer(store: SpaceStore = defaultSpaceStore): ComposerSlotLayout {
  return store.getSnapshot().activeSpace.saved.composer;
}

export function useSavedComposer(store: SpaceStore = defaultSpaceStore): ComposerSlotLayout {
  return useSyncExternalStore(
    store.subscribe,
    () => readSavedComposer(store),
    () => SERVER_COMPOSER,
  );
}

export function useComposerMode(store: SpaceStore = defaultSpaceStore) {
  return useSavedComposer(store).mode;
}

function commitComposerSlot(composer: ComposerSlotLayout, store: SpaceStore = defaultSpaceStore) {
  store.updateSavedLayout((layout) => withComposerSlot(layout, composer));
}

/** The first floating editor belongs over the conversation, not over navigation. */
export function initialComposerFloatingBounds(viewportWidth: number): FloatingBounds {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return DEFAULT_COMPOSER_FLOATING_BOUNDS;
  }
  const width = Math.min(DEFAULT_COMPOSER_FLOATING_BOUNDS.width, Math.max(1, viewportWidth - 16));
  return {
    ...DEFAULT_COMPOSER_FLOATING_BOUNDS,
    width,
    x: Math.max(8, Math.round((viewportWidth - width) / 2)),
  };
}

export function initialFullscreenComposerBounds(
  viewportWidth: number,
  viewportHeight: number,
): FloatingBounds {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return DEFAULT_COMPOSER_FLOATING_BOUNDS;
  }
  const width = Math.min(DEFAULT_COMPOSER_FLOATING_BOUNDS.width, Math.max(1, viewportWidth - 32));
  const height = DEFAULT_COMPOSER_FLOATING_BOUNDS.height;
  const x = Math.max(16, Math.round(viewportWidth - width - 24));
  const y =
    Number.isFinite(viewportHeight) && viewportHeight > 0
      ? Math.max(24, Math.round(viewportHeight - Math.min(260, height) - 24))
      : DEFAULT_COMPOSER_FLOATING_BOUNDS.y;
  return { x, y, width, height };
}

export function setComposerMode(
  mode: ComposerSlotLayout["mode"],
  store: SpaceStore = defaultSpaceStore,
  initialBounds?: FloatingBounds,
) {
  const current = readSavedComposer(store);
  if (current.mode === mode && !initialBounds) return;
  const floatingBounds =
    initialBounds ??
    current.floatingBounds ??
    (mode === "floating"
      ? initialComposerFloatingBounds(typeof window === "undefined" ? 0 : window.innerWidth)
      : undefined);
  commitComposerSlot(
    {
      mode,
      ...(floatingBounds ? { floatingBounds } : {}),
    },
    store,
  );
}

export function moveComposer(
  bounds: FloatingBounds,
  viewport: { readonly width: number; readonly height: number },
  store: SpaceStore = defaultSpaceStore,
) {
  commitComposerSlot(
    {
      mode: "floating",
      floatingBounds: clampFloatingBounds(bounds, viewport),
    },
    store,
  );
}
