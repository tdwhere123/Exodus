import type {
  ResourceRef,
  ResourceRefKind,
  ResourceRefOf,
} from "@exodus/contracts/protocol/resource-ref";
import type { ComponentType } from "react";

import type { MessageResolver } from "~/i18n/messages";
import type { Icon } from "~/ui/icons";
import {
  FILE_GROUP_TAB_ID,
  isIssueBrowserResource,
  isProjectFilesRootPath,
  isPullRequestBrowserResource,
  makeIssueBrowserResource,
  makePullRequestBrowserResource,
  PROJECT_FILES_ROOT_PATH,
  RESOURCE_VIEW_METADATA,
  WORKFLOW_WORKBENCH_RUN_ID,
  type ResourceViewMetadata,
  type ViewAddMenuCategory,
  type ViewCloseConfirmContext,
  type ViewDefaultResourceContext,
  type ViewSubtitleContext,
  type ViewTabGroupingPolicy,
} from "./layout/resourceViewMetadata";
import {
  clampResourcesWidth,
  type LayoutNode,
  PANEL_SEPARATOR_WIDTH_PX,
  type ContainerKind,
  getActivePaneView,
  resourcePanes,
  type ResourcesSlotLayout,
  type ResourcesWidthKey,
  RESOURCES_DEFAULT_WIDTH_PX,
  RESOURCES_MIN_WIDTH_PX,
  type ViewRef,
} from "./spaceLayout";

export type {
  ContainerKind,
  ResourceViewMetadata,
  ViewAddMenuCategory,
  ViewCloseConfirmContext,
  ViewDefaultResourceContext,
  ViewSubtitleContext,
  ViewTabGroupingPolicy,
};
export {
  FILE_GROUP_TAB_ID,
  isIssueBrowserResource,
  isProjectFilesRootPath,
  isPullRequestBrowserResource,
  makeIssueBrowserResource,
  makePullRequestBrowserResource,
  PROJECT_FILES_ROOT_PATH,
  RESOURCE_VIEW_METADATA,
  WORKFLOW_WORKBENCH_RUN_ID,
};

export type CapabilityDomain =
  | "relations"
  | "conversation"
  | "interaction"
  | "work"
  | "files"
  | "editing"
  | "git"
  | "environment"
  | "settings";

export function allowsViewContainer(
  view: Pick<ViewRef, "resource">,
  container: ContainerKind,
  registry?: Pick<ViewRegistry, "get">,
): boolean {
  return registry?.get(view.resource.kind)?.containers.includes(container) ?? true;
}

export interface ViewWidthHint {
  readonly preferredPx?: number;
  readonly minPx?: number;
  readonly maxPx?: number;
}

export interface ViewProps<K extends ResourceRefKind = ResourceRefKind> {
  readonly resource: ResourceRefOf<K>;
  readonly tabs?: readonly ViewRef[] | undefined;
  readonly container: ContainerKind;
  readonly visible: boolean;
  readonly onFloat?: () => void;
  readonly compact?: { readonly expand: () => void } | undefined;
}

export interface ViewManifest<K extends ResourceRefKind = ResourceRefKind> {
  readonly kind: K;
  readonly domain: CapabilityDomain;
  readonly kindLabel?: string;
  readonly category?: ViewAddMenuCategory;
  readonly categoryOrder?: number;
  readonly requiresProject?: boolean;
  readonly workbenchToggleOrder?: number;
  readonly title: (ref: ResourceRefOf<K>, translate: MessageResolver) => string;
  readonly describeSubtitle?: (
    ref: ResourceRefOf<K>,
    context: ViewSubtitleContext,
  ) => string | undefined;
  readonly describeSummary?: (ref: ResourceRefOf<K>) => string;
  readonly createDefaultResource?: (
    context: ViewDefaultResourceContext,
  ) => ResourceRefOf<K> | undefined;
  readonly tabGroupingPolicy?: ViewTabGroupingPolicy;
  readonly splitAction?: "spawn-terminal";
  readonly confirmClose?: (ref: ResourceRefOf<K>, context: ViewCloseConfirmContext) => boolean;
  readonly icon: Icon;
  readonly containers: readonly ContainerKind[];
  readonly identityKey: (ref: ResourceRefOf<K>) => string;
  readonly persistenceKey: (ref: ResourceRefOf<K>) => string;
  readonly widthHint?: ViewWidthHint;
  readonly compactSize?: { readonly width: number; readonly height: number };
  readonly singleton?: boolean;
  readonly keepAlive?: boolean;
  readonly load: () => Promise<{ readonly default: ComponentType<ViewProps<K>> }>;
  readonly defaultEnabled: boolean;
  readonly disableable: boolean;
}

export type AnyViewManifest = {
  [K in ResourceRefKind]: ViewManifest<K>;
}[ResourceRefKind];

export function defineViewManifest<K extends ResourceRefKind>(
  manifest: ViewManifest<K>,
): ViewManifest<K> {
  return manifest;
}

export interface ViewLoadRecord<K extends ResourceRefKind = ResourceRefKind> {
  readonly status: "idle" | "loading" | "ready" | "error";
  readonly component: ComponentType<ViewProps<K>> | null;
  readonly error: unknown;
}

export interface ViewRegistry {
  register<K extends ResourceRefKind>(manifest: ViewManifest<K>): void;
  registerAll(manifests: readonly AnyViewManifest[]): void;
  unregister(kind: ResourceRefKind): void;
  get<K extends ResourceRefKind>(kind: K): ViewManifest<K> | undefined;
  list(): readonly AnyViewManifest[];
  isEnabled(kind: ResourceRefKind): boolean;
  getLoadState<K extends ResourceRefKind>(kind: K): ViewLoadRecord<K>;
  subscribe(listener: () => void): () => void;
  loadView<K extends ResourceRefKind>(kind: K): Promise<ComponentType<ViewProps<K>> | null>;
}

const DEFAULT_LOAD_RECORD: ViewLoadRecord = {
  status: "idle",
  component: null,
  error: null,
};

export function isViewEnabled(
  manifest: Pick<ViewManifest, "disableable" | "defaultEnabled"> | undefined,
  override: boolean | undefined,
): boolean {
  if (!manifest) return false;
  return manifest.disableable ? (override ?? manifest.defaultEnabled) : manifest.defaultEnabled;
}

export function resourcesWidthKey(
  resources: ResourcesSlotLayout,
  registry: Pick<ViewRegistry, "get">,
): ResourcesWidthKey {
  if (resources.root.kind === "split") return "split";
  const kind = getActivePaneView(resources.root)?.resource.kind;
  return kind && registry.get(kind)?.widthHint ? kind : "shared";
}

/** A hint describes this surface, not a minimum to accumulate across successive tabs. */
export function resolvePreferredResourcesWidth(
  resources: ResourcesSlotLayout,
  registry: Pick<ViewRegistry, "get">,
): number {
  const manual = resources.manualWidthsPx?.[resourcesWidthKey(resources, registry)];
  if (manual !== undefined) return manual;
  const widths = resourcePanes(resources).map((pane) => {
    const kind = getActivePaneView(pane)?.resource.kind;
    const hint = kind && registry.get(kind)?.widthHint;
    if (!hint) return RESOURCES_DEFAULT_WIDTH_PX;
    const min = clampResourcesWidth(hint.minPx ?? RESOURCES_MIN_WIDTH_PX, 0);
    const max =
      hint.maxPx !== undefined && Number.isFinite(hint.maxPx)
        ? Math.max(min, hint.maxPx)
        : Infinity;
    return Math.min(
      max,
      Math.max(min, clampResourcesWidth(hint.preferredPx ?? RESOURCES_DEFAULT_WIDTH_PX, 0)),
    );
  });
  return Math.max(...widths);
}

export function createViewRegistry(
  initialManifests?: readonly AnyViewManifest[],
  getAvailabilityOverride?: (kind: ResourceRefKind) => boolean | undefined,
): ViewRegistry {
  const manifests = new Map<ResourceRefKind, AnyViewManifest>();
  const records = new Map<ResourceRefKind, ViewLoadRecord>();
  const inFlight = new Map<ResourceRefKind, Promise<ComponentType<ViewProps> | null>>();
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  const registerManifest = (manifest: AnyViewManifest) => {
    manifests.set(manifest.kind, manifest);
    records.delete(manifest.kind);
    inFlight.delete(manifest.kind);
    notify();
  };

  const register = <K extends ResourceRefKind>(manifest: ViewManifest<K>) => {
    registerManifest(manifest as unknown as AnyViewManifest);
  };

  if (initialManifests) {
    for (const manifest of initialManifests) {
      registerManifest(manifest);
    }
  }

  const isEnabled = (kind: ResourceRefKind) =>
    isViewEnabled(manifests.get(kind), getAvailabilityOverride?.(kind));

  return {
    register,
    registerAll: (items) => {
      for (const item of items) {
        registerManifest(item);
      }
    },
    unregister: (kind) => {
      manifests.delete(kind);
      records.delete(kind);
      inFlight.delete(kind);
      notify();
    },
    get: <K extends ResourceRefKind>(kind: K) => manifests.get(kind) as ViewManifest<K> | undefined,
    list: () => [...manifests.values()],
    isEnabled,
    getLoadState: <K extends ResourceRefKind>(kind: K) =>
      (records.get(kind) ?? DEFAULT_LOAD_RECORD) as ViewLoadRecord<K>,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    loadView: async <K extends ResourceRefKind>(kind: K) => {
      if (!isEnabled(kind)) return null;
      const manifest = manifests.get(kind);
      if (!manifest) {
        return null;
      }
      const existing = records.get(kind);
      if (existing?.status === "ready" && existing.component) {
        return existing.component as unknown as ComponentType<ViewProps<K>>;
      }
      const pending = inFlight.get(kind);
      if (pending) {
        return (await pending) as unknown as ComponentType<ViewProps<K>> | null;
      }
      records.set(kind, { status: "loading", component: null, error: null });
      notify();

      const promise = (
        manifest.load as () => Promise<{ readonly default: ComponentType<ViewProps> }>
      )()
        .then((loaded) => {
          const component = loaded.default;
          records.set(kind, { status: "ready", component, error: null });
          inFlight.delete(kind);
          notify();
          return component;
        })
        .catch((error: unknown) => {
          records.set(kind, { status: "error", component: null, error });
          inFlight.delete(kind);
          notify();
          return null;
        });

      inFlight.set(kind, promise);
      return (await promise) as unknown as ComponentType<ViewProps<K>> | null;
    },
  };
}

export function resolveViewMetadata<K extends ResourceRefKind>(
  kind: K,
  registry?: Pick<ViewRegistry, "get">,
): ResourceViewMetadata<K> {
  const defaults = RESOURCE_VIEW_METADATA[kind];
  const manifest = registry?.get(kind);
  if (!manifest) return defaults;
  return {
    ...defaults,
    ...(manifest.kindLabel !== undefined ? { kindLabel: manifest.kindLabel } : {}),
    icon: manifest.icon,
    ...(manifest.category !== undefined ? { category: manifest.category } : {}),
    ...(manifest.categoryOrder !== undefined ? { categoryOrder: manifest.categoryOrder } : {}),
    ...(manifest.requiresProject !== undefined
      ? { requiresProject: manifest.requiresProject }
      : {}),
    ...(manifest.workbenchToggleOrder !== undefined
      ? { workbenchToggleOrder: manifest.workbenchToggleOrder }
      : {}),
    ...(manifest.describeSubtitle !== undefined
      ? { describeSubtitle: manifest.describeSubtitle }
      : {}),
    ...(manifest.describeSummary !== undefined
      ? { describeSummary: manifest.describeSummary }
      : {}),
    ...(manifest.createDefaultResource !== undefined
      ? { createDefaultResource: manifest.createDefaultResource }
      : {}),
    ...(manifest.tabGroupingPolicy !== undefined
      ? { tabGroupingPolicy: manifest.tabGroupingPolicy }
      : {}),
    ...(manifest.splitAction !== undefined ? { splitAction: manifest.splitAction } : {}),
    ...(manifest.confirmClose !== undefined ? { confirmClose: manifest.confirmClose } : {}),
  };
}

export function describeResourceKind(
  kind: ResourceRefKind,
  registry?: Pick<ViewRegistry, "get">,
): {
  readonly label: string;
  readonly icon: Icon;
} {
  const metadata = resolveViewMetadata(kind, registry);
  return { label: metadata.kindLabel, icon: metadata.icon };
}

export function describeResourceTitle(
  ref: ResourceRef,
  translate: MessageResolver,
  registry?: Pick<ViewRegistry, "get">,
): string {
  const manifest = registry?.get(ref.kind);
  if (manifest) return manifest.title(ref as never, translate);
  return RESOURCE_VIEW_METADATA[ref.kind].describeTitle(ref as never, translate);
}

export function describeResourceSubtitle(
  ref: ResourceRef,
  projectTitles: ReadonlyMap<string, string>,
  registry?: Pick<ViewRegistry, "get">,
): string | undefined {
  const metadata = resolveViewMetadata(ref.kind, registry);
  return metadata.describeSubtitle?.(ref as never, { projectTitles });
}

export function describeResourceSummary(
  ref: ResourceRef,
  registry?: Pick<ViewRegistry, "get">,
): string {
  const metadata = resolveViewMetadata(ref.kind, registry);
  return metadata.describeSummary?.(ref as never) ?? "";
}

export function createDefaultResourceForKind<K extends ResourceRefKind>(
  kind: K,
  context: ViewDefaultResourceContext,
  registry?: Pick<ViewRegistry, "get">,
): ResourceRefOf<K> | undefined {
  return resolveViewMetadata(kind, registry).createDefaultResource?.(context);
}

// Neither side of a horizontal split can take more than 75% of its usable width.
export function minimumDockWidth(node: LayoutNode, registry?: Pick<ViewRegistry, "get">): number {
  if (node.kind === "pane") {
    const view = getActivePaneView(node);
    const hint = view && registry?.get(view.resource.kind)?.widthHint;
    return Math.max(RESOURCES_MIN_WIDTH_PX, hint?.minPx ?? 0);
  }
  const first = minimumDockWidth(node.first, registry);
  const second = minimumDockWidth(node.second, registry);
  return node.orientation === "horizontal"
    ? Math.max(first + second, Math.ceil(Math.max(first, second) / 0.75)) + PANEL_SEPARATOR_WIDTH_PX
    : Math.max(first, second);
}
