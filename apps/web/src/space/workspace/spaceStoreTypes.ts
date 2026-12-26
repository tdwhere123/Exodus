import type { ConversationId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef, ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";

import type { DockCommand } from "../dock/dockCommands";
import type {
  SpaceLayout,
  ComposerSlotLayout,
  SpaceRecord,
  ViewRef,
  FloatingBounds,
  ResourcePresentation,
  MergeableSpaceDocument,
} from "../spaceLayout";
import type { NavigationActions } from "../layout/navigation";
import type { PaneDestination } from "../layout/viewPlacement";
import type { SpaceStorageLike } from "../persistence/spacePersistence";
import type { SpaceLayoutServerPort, SpaceLayoutSync } from "../persistence/spaceLayoutSync";
import type {
  LocalLayoutRecoveryCopy,
  SpaceLayoutConflict,
} from "../persistence/spaceLayoutRecovery";
import type { AnyViewManifest, ViewRegistry } from "../viewRegistry";

export type StorageLike = SpaceStorageLike;
export interface CreateSpaceOptions {
  readonly name: string;
  readonly mode: "default" | "blank" | "duplicate" | "current";
  readonly sourceSpaceId?: string;
  readonly activate?: boolean;
}

export interface TemporaryLayerEntry {
  readonly layout: SpaceLayout;
  readonly presentation: ResourcePresentation;
  /** A temporary timeline can move out of activity without changing which layer owns Back. */
  readonly openedTimelineKey?: string;
  readonly openedResourceKey?: string;
  readonly returnFocusKey?: string;
  readonly sourceConversationId?: ConversationId;
}

export interface SpaceStoreSnapshot {
  readonly spaces: readonly SpaceRecord[];
  readonly activeSpaceId: string;
  readonly activeSpace: SpaceRecord;
  readonly temporaryStack: readonly TemporaryLayerEntry[];
  readonly temporaryStacksBySpaceId: ReadonlyMap<string, readonly TemporaryLayerEntry[]>;
  readonly effectiveLayout: SpaceLayout;
  readonly effectivePresentation: ResourcePresentation;
  /** Explicit reveal intent also applies to an already active view. Never serialized. */
  readonly resourceOpenRequest?: number;
  /** An active view can ask for room without changing any saved or temporary arrangement. */
  readonly requestedResourcesWidthPx?: number | undefined;
  /** View-local command context. The explicit interaction target stays outside Space. */
  readonly viewConversationId: ConversationId | null;
  readonly viewAvailabilityOverrides: Readonly<Partial<Record<ResourceRefKind, boolean>>>;
  readonly revision: number;
  readonly layoutConflict: SpaceLayoutConflict | null;
  readonly localRecovery: MergeableSpaceDocument | null;
  readonly localRecoveries: readonly LocalLayoutRecoveryCopy[];
  readonly heldRecoveryId: string | null;
  readonly layoutRecoveryFeedback: "saved" | "failed" | "checking" | null;
  readonly layoutSync: SpaceLayoutSync;
  readonly layoutSaveError?: "local" | "server" | null;
}

export interface SpaceStoreOptions {
  readonly storage?: StorageLike | null;
  readonly windowStorage?: StorageLike | null;
  readonly persistDebounceMs?: number;
  readonly viewManifests?: readonly AnyViewManifest[];
}

export interface SpaceStore extends NavigationActions {
  readonly registry: ViewRegistry;
  getSnapshot(): SpaceStoreSnapshot;
  subscribe(listener: () => void): () => void;
  switchSpace(spaceId: string): boolean;
  focusConversationView(identityKey: string | null): void;
  releaseResourceFocus(): void;
  createSpace(options: CreateSpaceOptions): SpaceRecord;
  moveSpace(spaceId: string, direction: -1 | 1): boolean;
  renameSpace(spaceId: string, name: string): boolean;
  duplicateSpace(spaceId: string, name?: string): SpaceRecord | null;
  deleteSpace(spaceId: string): boolean;
  restoreDefaultSpace(): void;
  updateSavedLayout(updater: (layout: SpaceLayout) => SpaceLayout): void;
  setComposerSlot(composer: ComposerSlotLayout): void;
  applyDockCommand(command: DockCommand, expectedRevision?: number): boolean;
  addViewToResources(resource: ResourceRef, paneIndex?: number): boolean;
  openViewInPane(resource: ResourceRef, target: PaneDestination): boolean;
  setSplitRatio(splitId: string, ratio: number, expectedRevision?: number): void;
  updateFloatingBounds(paneId: string, bounds: FloatingBounds): void;
  setFloatingMinimized(paneId: string, minimized: boolean): void;
  setFloatingPinned(paneId: string, pinned: boolean): void;
  focusFloating(paneId: string): void;
  commitResourcesWidth(revision: number, preferredWidthPx: number): boolean;
  resetResourcesWidth(revision: number): boolean;
  requestResourcesWidth(
    revision: number,
    resource: ResourceRef,
    minWidthPx: number | null,
  ): boolean;
  pushTemporaryLayer(layout: SpaceLayout, presentation?: ResourcePresentation): void;
  openResourceInTemporaryLayer(
    resource: ResourceRef,
    options?: {
      readonly container?: "activity" | "resources";
      readonly presentation?: ResourcePresentation;
      readonly paneIndex?: number;
    },
  ): boolean;
  openFocusMode(resource?: ResourceRef): boolean;
  popTemporaryLayer(): boolean;
  clearTemporaryLayers(): void;
  saveCurrentLayout(): boolean;
  activateView(
    group: "activity" | "resources",
    identityKey: string | null,
    paneIndex?: number,
  ): void;
  closeView(
    group: "activity" | "resources",
    keys: string | readonly string[],
    paneIndex?: number,
  ): void;
  onViewsClosed(listener: (views: readonly ViewRef[]) => void): () => void;
  setResourcesCollapsed(collapsed: boolean): void;
  setViewKindEnabled(kind: ResourceRefKind, enabled: boolean): boolean;
  flushPersistence(): void;
  keepLocalLayout(): boolean;
  chooseSavedLayout(): boolean;
  openLocalRecovery(id?: string): boolean;
  confirmOpenLocalRecovery(): boolean;
  replaceSharedLayout(): boolean;
  attachServer(port: SpaceLayoutServerPort | null): () => void;
  dispose(): void;
}
