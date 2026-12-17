import type { ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import type { ComponentType } from "react";

import type { SpaceRecord } from "~/space/spaceLayout";
import {
  type CreateSpaceOptions,
  type SpaceStore,
  type SpaceStoreSnapshot,
} from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";

type ViewSubscriptionCleanup = () => void;

export interface SpacesController {
  getSnapshot(): SpaceStoreSnapshot;
  subscribe(listener: () => void): () => void;
  switchSpace(spaceId: string): boolean;
  createSpace(input: CreateSpaceOptions): SpaceRecord;
  readonly moveSpace: SpaceStore["moveSpace"];
  renameSpace(spaceId: string, name: string): boolean;
  duplicateSpace(spaceId: string, name?: string): SpaceRecord | null;
  deleteSpace(spaceId: string): boolean;
  readonly editNavigation: SpaceStore["editNavigation"];
  resetDefaultSpace(): boolean;
  isViewEnabled(kind: ResourceRefKind): boolean;
  isViewDisableable(kind: ResourceRefKind): boolean;
  setViewEnabled(kind: ResourceRefKind, enabled: boolean): boolean;
  canLoadView(kind: ResourceRefKind): boolean;
  loadView<K extends ResourceRefKind>(kind: K): Promise<ComponentType<ViewProps<K>> | null>;
  registerViewSubscriptionCleanup(
    kind: ResourceRefKind,
    cleanup: ViewSubscriptionCleanup,
  ): () => void;
}

/**
 * Coordinates SpaceStore mutations and view availability toggles.
 * Disabling a view stops lazy view loading and runs active view subscription cleanups
 * without ever mutating Bot project grants or permissions.
 */
export function createSpacesController(spaceStore: SpaceStore): SpacesController {
  const cleanupsByKind = new Map<ResourceRefKind, Set<ViewSubscriptionCleanup>>();

  const runViewCleanups = (kind: ResourceRefKind) => {
    const cleanups = cleanupsByKind.get(kind);
    if (!cleanups || cleanups.size === 0) return;
    const pending = Array.from(cleanups);
    cleanups.clear();
    for (const cleanup of pending) {
      cleanup();
    }
  };

  return {
    getSnapshot: () => spaceStore.getSnapshot(),

    subscribe: (listener) => spaceStore.subscribe(listener),

    switchSpace: (spaceId) => spaceStore.switchSpace(spaceId),

    createSpace: (input) => spaceStore.createSpace(input),

    moveSpace: spaceStore.moveSpace,

    renameSpace: (spaceId, name) => spaceStore.renameSpace(spaceId, name),

    duplicateSpace: (spaceId, name) => spaceStore.duplicateSpace(spaceId, name),

    deleteSpace: (spaceId) => spaceStore.deleteSpace(spaceId),

    editNavigation: spaceStore.editNavigation,

    resetDefaultSpace: () => {
      spaceStore.restoreDefaultSpace();
      return true;
    },

    isViewEnabled: (kind) => spaceStore.registry.isEnabled(kind),

    isViewDisableable: (kind) => spaceStore.registry.get(kind)?.disableable ?? false,

    setViewEnabled: (kind, enabled) => {
      const manifest = spaceStore.registry.get(kind);
      if (!manifest) return false;
      if (!enabled && !manifest.disableable) {
        return false;
      }
      const changed = spaceStore.setViewKindEnabled(kind, enabled);
      if (!enabled && !spaceStore.registry.isEnabled(kind)) {
        runViewCleanups(kind);
      }
      return changed;
    },

    canLoadView: (kind) => spaceStore.registry.isEnabled(kind),

    loadView: (kind) => spaceStore.registry.loadView(kind),

    registerViewSubscriptionCleanup: (kind, cleanup) => {
      let cleanups = cleanupsByKind.get(kind);
      if (!cleanups) {
        cleanups = new Set();
        cleanupsByKind.set(kind, cleanups);
      }
      cleanups.add(cleanup);
      return () => {
        cleanups.delete(cleanup);
        if (cleanups.size === 0) {
          cleanupsByKind.delete(kind);
        }
      };
    },
  };
}
