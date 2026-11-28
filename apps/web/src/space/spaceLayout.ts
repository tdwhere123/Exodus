import {
  RESOURCE_REF_KINDS,
  ResourceRef,
  ResourceRefKind,
  type ResourceRef as ResourceRefType,
  type ResourceRefKind as ResourceRefKindType,
} from "@exodus/contracts/protocol/resource-ref";
import { ConversationId } from "@exodus/contracts/protocol/identity";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const DEFAULT_SPACE_ID = "default";
export const CENTER_ACTIVITY_MIN_WIDTH_PX = 420;
export const RESOURCES_MIN_WIDTH_PX = 280;
export const RESOURCES_DEFAULT_WIDTH_PX = 360;
export const PANEL_SEPARATOR_WIDTH_PX = 1;
export const MIN_DOCKED_WORKSPACE_WIDTH_PX =
  CENTER_ACTIVITY_MIN_WIDTH_PX + RESOURCES_MIN_WIDTH_PX + PANEL_SEPARATOR_WIDTH_PX;

const decodeResourceRefOption = Schema.decodeUnknownOption(ResourceRef, {
  onExcessProperty: "error",
});
const decodeResourceRefSync = Schema.decodeUnknownSync(ResourceRef, { onExcessProperty: "error" });
const decodeResourceRefKindOption = Schema.decodeUnknownOption(ResourceRefKind);
const decodeConversationIdSync = Schema.decodeUnknownSync(ConversationId);

const DEFAULT_MAIN_CONVERSATION_ID: ConversationId = decodeConversationIdSync("main");

const ALLOWED_VIEW_REF_KEYS = new Set([
  "identityKey",
  "resource",
  "scrollAnchor",
  "selectedItemId",
]);
const ALLOWED_SCROLL_ANCHOR_KEYS = new Set(["itemId", "offsetPx"]);
const KNOWN_RESOURCE_KINDS = new Set<string>(RESOURCE_REF_KINDS);

export interface ScrollAnchor {
  readonly itemId: string;
  readonly offsetPx?: number;
}

export interface ViewRef {
  readonly identityKey: string;
  readonly resource: ResourceRefType;
  readonly scrollAnchor?: ScrollAnchor;
  readonly selectedItemId?: string;
}

export interface ViewGroup {
  readonly views: readonly ViewRef[];
  readonly activeKey: string | null;
}

export interface NavigationSlotLayout {
  readonly expanded: boolean;
  readonly view: ViewRef | null;
}

export interface ResourcesSlotLayout extends ViewGroup {
  readonly collapsed: boolean;
  readonly preferredWidthPx: number;
}

export interface SpaceLayout {
  readonly version: 1;
  readonly navigation: NavigationSlotLayout;
  readonly activity: ViewGroup;
  readonly resources: ResourcesSlotLayout;
}

export type ResourcePresentation = "dock" | "sheet" | "focus";

export interface LayoutFrame {
  readonly revision: number;
  readonly layout: SpaceLayout;
  readonly resourcePresentation: ResourcePresentation;
}

export type LayoutChange =
  | { readonly kind: "user-commit"; readonly revision: number; readonly preferredWidthPx: number }
  | { readonly kind: "resize"; readonly revision: number; readonly active: boolean };

export type LayoutOutletSlot = "navigation" | "activity" | "resources";
export type LayoutOutletBinder = (slot: LayoutOutletSlot, element: HTMLElement | null) => void;

export interface LayoutEngine {
  mount(host: HTMLElement, bindOutlet: LayoutOutletBinder): () => void;
  apply(frame: LayoutFrame): void;
  read(): SpaceLayout;
  onChange(listener: (change: LayoutChange) => void): () => void;
}

export interface SpaceRecord {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly saved: SpaceLayout;
}

export interface PersistedSpacesPayload {
  readonly version: 1;
  readonly activeSpaceId: string;
  readonly spaces: readonly SpaceRecord[];
}

export function createViewRef(
  resource: ResourceRefType,
  options?: {
    readonly scrollAnchor?: ScrollAnchor;
    readonly selectedItemId?: string;
  },
): ViewRef {
  return buildViewRef(decodeResourceRefSync(resource), options);
}

function buildViewRef(
  resource: ResourceRefType,
  options?: Pick<ViewRef, "scrollAnchor" | "selectedItemId">,
): ViewRef {
  const identityKey = resourceRefIdentityKey(resource);
  const selectedItemId =
    options?.selectedItemId && options.selectedItemId.trim().length > 0
      ? options.selectedItemId.trim()
      : undefined;
  const scrollAnchor =
    options?.scrollAnchor && options.scrollAnchor.itemId.trim().length > 0
      ? {
          itemId: options.scrollAnchor.itemId.trim(),
          ...(options.scrollAnchor.offsetPx !== undefined &&
          Number.isFinite(options.scrollAnchor.offsetPx)
            ? { offsetPx: Math.max(0, options.scrollAnchor.offsetPx) }
            : {}),
        }
      : undefined;
  return {
    identityKey,
    resource,
    ...(scrollAnchor ? { scrollAnchor } : {}),
    ...(selectedItemId ? { selectedItemId } : {}),
  };
}

export function createDefaultSpaceLayout(): SpaceLayout {
  const contactsView = createViewRef({ kind: "contacts" });
  const mainConversationView = createViewRef({
    kind: "conversation",
    conversationId: DEFAULT_MAIN_CONVERSATION_ID,
    presentation: "timeline",
  });
  return {
    version: 1,
    navigation: {
      expanded: true,
      view: contactsView,
    },
    activity: {
      views: [mainConversationView],
      activeKey: mainConversationView.identityKey,
    },
    resources: {
      views: [],
      activeKey: null,
      collapsed: true,
      preferredWidthPx: RESOURCES_DEFAULT_WIDTH_PX,
    },
  };
}

export function createBlankSpaceLayout(): SpaceLayout {
  return {
    version: 1,
    navigation: {
      expanded: true,
      view: createViewRef({ kind: "contacts" }),
    },
    activity: {
      views: [],
      activeKey: null,
    },
    resources: {
      views: [],
      activeKey: null,
      collapsed: true,
      preferredWidthPx: RESOURCES_DEFAULT_WIDTH_PX,
    },
  };
}

export function clampResourcesWidth(
  preferredWidthPx: number,
  availableWorkspaceWidthPx: number,
): number {
  const safePreferred = Number.isFinite(preferredWidthPx)
    ? Math.round(preferredWidthPx)
    : RESOURCES_DEFAULT_WIDTH_PX;
  if (!Number.isFinite(availableWorkspaceWidthPx) || availableWorkspaceWidthPx <= 0) {
    return Math.max(RESOURCES_MIN_WIDTH_PX, safePreferred);
  }
  const maxWidth = Math.max(
    RESOURCES_MIN_WIDTH_PX,
    availableWorkspaceWidthPx - CENTER_ACTIVITY_MIN_WIDTH_PX - PANEL_SEPARATOR_WIDTH_PX,
  );
  return Math.min(Math.max(safePreferred, RESOURCES_MIN_WIDTH_PX), maxWidth);
}

export function shouldUseSheetPresentation(
  availableWorkspaceWidthPx: number,
  resourcesOpen: boolean,
): boolean {
  if (!resourcesOpen) return false;
  if (!Number.isFinite(availableWorkspaceWidthPx) || availableWorkspaceWidthPx <= 0) {
    return false;
  }
  return availableWorkspaceWidthPx < MIN_DOCKED_WORKSPACE_WIDTH_PX;
}

export function upsertViewInGroup(
  group: ViewGroup,
  view: ViewRef,
  options?: { readonly activate?: boolean },
): ViewGroup {
  const existingIndex = group.views.findIndex((entry) => entry.identityKey === view.identityKey);
  const views =
    existingIndex === -1
      ? [...group.views, view]
      : group.views.map((entry, index) => (index === existingIndex ? view : entry));
  const activate = options?.activate ?? true;
  const activeKey = activate
    ? view.identityKey
    : group.activeKey && views.some((entry) => entry.identityKey === group.activeKey)
      ? group.activeKey
      : (views[0]?.identityKey ?? null);
  return { views, activeKey };
}

export function removeViewFromGroup(group: ViewGroup, identityKey: string): ViewGroup {
  const index = group.views.findIndex((entry) => entry.identityKey === identityKey);
  if (index === -1) return group;
  const views = group.views.filter((entry) => entry.identityKey !== identityKey);
  if (views.length === 0) {
    return { views: [], activeKey: null };
  }
  if (group.activeKey !== identityKey) {
    const activeKey =
      group.activeKey && views.some((entry) => entry.identityKey === group.activeKey)
        ? group.activeKey
        : (views[0]?.identityKey ?? null);
    return { views, activeKey };
  }
  const fallbackIndex = Math.min(index, views.length - 1);
  return {
    views,
    activeKey: views[fallbackIndex]?.identityKey ?? null,
  };
}

export function activateViewInGroup(group: ViewGroup, identityKey: string): ViewGroup {
  if (!group.views.some((entry) => entry.identityKey === identityKey)) {
    return group;
  }
  if (group.activeKey === identityKey) return group;
  return { ...group, activeKey: identityKey };
}

export function collectSpaceIdentityKeys(layout: SpaceLayout): Set<string> {
  const keys = new Set<string>();
  if (layout.navigation.view) keys.add(layout.navigation.view.identityKey);
  for (const view of layout.activity.views) keys.add(view.identityKey);
  for (const view of layout.resources.views) keys.add(view.identityKey);
  return keys;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeScrollAnchor(raw: unknown): ScrollAnchor | null | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainRecord(raw)) return null;
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_SCROLL_ANCHOR_KEYS.has(key)) return null;
  }
  if (typeof raw.itemId !== "string" || raw.itemId.trim().length === 0) {
    return null;
  }
  if (
    raw.offsetPx !== undefined &&
    (typeof raw.offsetPx !== "number" || !Number.isFinite(raw.offsetPx) || raw.offsetPx < 0)
  ) {
    return null;
  }
  return {
    itemId: raw.itemId.trim(),
    ...(raw.offsetPx !== undefined ? { offsetPx: raw.offsetPx } : {}),
  };
}

function decodeViewRef(raw: unknown): ViewRef | null {
  if (!isPlainRecord(raw)) return null;
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_VIEW_REF_KEYS.has(key)) return null;
  }
  const decodedResource = decodeResourceRefOption(raw.resource);
  if (Option.isNone(decodedResource)) return null;
  const canonicalKey = resourceRefIdentityKey(decodedResource.value);
  if (typeof raw.identityKey !== "string" || raw.identityKey !== canonicalKey) {
    return null;
  }
  const scrollAnchor = decodeScrollAnchor(raw.scrollAnchor);
  if (scrollAnchor === null) return null;
  if (
    raw.selectedItemId !== undefined &&
    (typeof raw.selectedItemId !== "string" || raw.selectedItemId.trim().length === 0)
  ) {
    return null;
  }
  return buildViewRef(decodedResource.value, {
    ...(scrollAnchor ? { scrollAnchor } : {}),
    ...(typeof raw.selectedItemId === "string" ? { selectedItemId: raw.selectedItemId } : {}),
  });
}

function decodeViewGroup(raw: Record<string, unknown>, seenKeys: Set<string>): ViewGroup | null {
  if (!Array.isArray(raw.views)) return null;
  if (raw.activeKey !== null && typeof raw.activeKey !== "string") return null;

  const views: ViewRef[] = [];
  for (const item of raw.views) {
    const view = decodeViewRef(item);
    if (!view) return null;
    if (seenKeys.has(view.identityKey)) return null;
    seenKeys.add(view.identityKey);
    views.push(view);
  }

  const activeKey =
    typeof raw.activeKey === "string" && views.some((view) => view.identityKey === raw.activeKey)
      ? raw.activeKey
      : (views[0]?.identityKey ?? null);

  return { views, activeKey };
}

export function decodeSpaceLayout(raw: unknown): SpaceLayout | null {
  if (!isPlainRecord(raw)) return null;
  if (!hasOnlyKeys(raw, ["version", "navigation", "activity", "resources"])) return null;
  if (raw.version !== 1) return null;
  if (!isPlainRecord(raw.navigation)) return null;
  if (!hasOnlyKeys(raw.navigation, ["expanded", "view"])) return null;
  if (typeof raw.navigation.expanded !== "boolean") return null;

  let navigationView: ViewRef | null = null;
  if (raw.navigation.view !== null) {
    navigationView = decodeViewRef(raw.navigation.view);
    if (!navigationView) return null;
  }

  const seenKeys = new Set(navigationView ? [navigationView.identityKey] : []);
  if (!isPlainRecord(raw.activity) || !hasOnlyKeys(raw.activity, ["views", "activeKey"])) {
    return null;
  }
  const activity = decodeViewGroup(raw.activity, seenKeys);
  if (!activity) return null;

  if (!isPlainRecord(raw.resources)) return null;
  if (!hasOnlyKeys(raw.resources, ["views", "activeKey", "collapsed", "preferredWidthPx"])) {
    return null;
  }
  if (typeof raw.resources.collapsed !== "boolean") return null;
  if (
    typeof raw.resources.preferredWidthPx !== "number" ||
    !Number.isFinite(raw.resources.preferredWidthPx) ||
    raw.resources.preferredWidthPx <= 0
  ) {
    return null;
  }
  const resourcesGroup = decodeViewGroup(raw.resources, seenKeys);
  if (!resourcesGroup) return null;

  return {
    version: 1,
    navigation: {
      expanded: raw.navigation.expanded,
      view: navigationView,
    },
    activity,
    resources: {
      ...resourcesGroup,
      collapsed: raw.resources.collapsed,
      preferredWidthPx: Math.max(
        RESOURCES_MIN_WIDTH_PX,
        Math.round(raw.resources.preferredWidthPx),
      ),
    },
  };
}

function hasOnlyKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(record).every((key) => keys.includes(key));
}

export function decodePersistedSpaces(rawJson: string): PersistedSpacesPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!isPlainRecord(parsed) || parsed.version !== 1) return null;
  if (!hasOnlyKeys(parsed, ["version", "activeSpaceId", "spaces"])) return null;
  if (typeof parsed.activeSpaceId !== "string" || parsed.activeSpaceId.trim().length === 0) {
    return null;
  }
  if (!Array.isArray(parsed.spaces)) return null;

  const spaces: SpaceRecord[] = [];
  const seenIds = new Set<string>();
  for (const candidate of parsed.spaces) {
    if (!isPlainRecord(candidate)) return null;
    if (!hasOnlyKeys(candidate, ["id", "name", "isDefault", "saved"])) return null;
    if (typeof candidate.id !== "string" || candidate.id.trim().length === 0) return null;
    if (typeof candidate.name !== "string" || candidate.name.trim().length === 0) return null;
    if (typeof candidate.isDefault !== "boolean") return null;
    if (candidate.isDefault !== (candidate.id === DEFAULT_SPACE_ID)) return null;
    const saved = decodeSpaceLayout(candidate.saved);
    if (!saved) return null;
    if (seenIds.has(candidate.id)) return null;
    seenIds.add(candidate.id);
    spaces.push({
      id: candidate.id,
      name: candidate.name.trim(),
      isDefault: candidate.isDefault,
      saved,
    });
  }

  const defaultSpace = spaces.find((space) => space.id === DEFAULT_SPACE_ID && space.isDefault);
  if (!defaultSpace) return null;

  const activeSpaceId = seenIds.has(parsed.activeSpaceId) ? parsed.activeSpaceId : DEFAULT_SPACE_ID;

  return {
    version: 1,
    activeSpaceId,
    spaces,
  };
}

export function decodePersistedViewAvailability(
  rawJson: string,
): Readonly<Partial<Record<ResourceRefKindType, boolean>>> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!isPlainRecord(parsed) || parsed.version !== 1 || !isPlainRecord(parsed.overrides)) {
    return null;
  }
  const overrides: Partial<Record<ResourceRefKindType, boolean>> = {};
  for (const [key, value] of Object.entries(parsed.overrides)) {
    if (!KNOWN_RESOURCE_KINDS.has(key) || typeof value !== "boolean") continue;
    const kind = decodeResourceRefKindOption(key);
    if (Option.isSome(kind)) {
      overrides[kind.value] = value;
    }
  }
  return overrides;
}
