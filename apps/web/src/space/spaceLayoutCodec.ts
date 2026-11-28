import {
  RESOURCE_REF_KINDS,
  ResourceRef,
  ResourceRefKind,
  type ResourceRef as ResourceRefType,
  type ResourceRefKind as ResourceRefKindType,
} from "@exodus/contracts/protocol/resource-ref";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  clampSplitRatio,
  DEFAULT_RESOURCES_PANE_ID,
  DEFAULT_RESOURCES_SPLIT_RATIO,
  DEFAULT_SPACE_ID,
  getActiveResourceView,
  normalizeResourcesPanes,
  RESOURCES_MIN_WIDTH_PX,
  type ContainerKind,
  type NavigationSlotLayout,
  type PersistedSpacesPayload,
  type ResourcesPaneLayout,
  type ResourcePresentation,
  type ScrollAnchor,
  type SpaceLayout,
  type SpaceRecord,
  type ViewGroup,
  type ViewRef,
} from "./spaceLayout";

const PRIMARY_MAIN_CONVERSATION_KEY = "conversation:main:timeline";

const decodeResourceRefOption = Schema.decodeUnknownOption(ResourceRef, {
  onExcessProperty: "error",
});
const decodeResourceRefKindOption = Schema.decodeUnknownOption(ResourceRefKind);

const ALLOWED_VIEW_REF_KEYS = new Set([
  "identityKey",
  "resource",
  "scrollAnchor",
  "selectedItemId",
]);
const ALLOWED_SCROLL_ANCHOR_KEYS = new Set(["itemId", "offsetPx"]);
const KNOWN_RESOURCE_KINDS = new Set<string>(RESOURCE_REF_KINDS);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(record).every((key) => keys.includes(key));
}

function buildDecodedViewRef(
  resource: ResourceRefType,
  scrollAnchor?: ScrollAnchor,
  selectedItemId?: string,
): ViewRef {
  return {
    identityKey: resourceRefIdentityKey(resource),
    resource,
    ...(scrollAnchor ? { scrollAnchor } : {}),
    ...(selectedItemId ? { selectedItemId } : {}),
  };
}

function decodeScrollAnchor(raw: unknown): ScrollAnchor | null | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainRecord(raw)) return null;
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_SCROLL_ANCHOR_KEYS.has(key)) return null;
  }
  if (typeof raw.itemId !== "string" || raw.itemId.trim().length === 0) return null;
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
  if (typeof raw.identityKey !== "string" || raw.identityKey !== canonicalKey) return null;
  const scrollAnchor = decodeScrollAnchor(raw.scrollAnchor);
  if (scrollAnchor === null) return null;
  if (
    raw.selectedItemId !== undefined &&
    (typeof raw.selectedItemId !== "string" || raw.selectedItemId.trim().length === 0)
  ) {
    return null;
  }
  const selectedItemId =
    typeof raw.selectedItemId === "string" ? raw.selectedItemId.trim() : undefined;
  return buildDecodedViewRef(decodedResource.value, scrollAnchor, selectedItemId);
}

function decodeViewGroup(
  raw: Record<string, unknown>,
  seenKeys: Set<string>,
  allowNullActiveKey = false,
): ViewGroup | null {
  if (!Array.isArray(raw.views)) return null;
  if (raw.activeKey !== null && typeof raw.activeKey !== "string") return null;

  const views: ViewRef[] = [];
  for (const item of raw.views) {
    const view = decodeViewRef(item);
    if (!view || seenKeys.has(view.identityKey)) return null;
    seenKeys.add(view.identityKey);
    views.push(view);
  }

  const activeKey =
    typeof raw.activeKey === "string" && views.some((view) => view.identityKey === raw.activeKey)
      ? raw.activeKey
      : allowNullActiveKey
        ? null
        : (views[0]?.identityKey ?? null);

  return { views, activeKey };
}

function decodeNavigationSlot(raw: unknown): NavigationSlotLayout | null {
  if (!isPlainRecord(raw) || !hasOnlyKeys(raw, ["expanded", "view"])) return null;
  if (typeof raw.expanded !== "boolean") return null;
  if (raw.view === null) return { expanded: raw.expanded, view: null };
  const view = decodeViewRef(raw.view);
  return view ? { expanded: raw.expanded, view } : null;
}

function decodeV1SpaceLayout(
  raw: Record<string, unknown>,
  navigation: NavigationSlotLayout,
  seenKeys: Set<string>,
): SpaceLayout | null {
  if (!isPlainRecord(raw.activity) || !hasOnlyKeys(raw.activity, ["views", "activeKey"])) {
    return null;
  }
  const legacyActivity = decodeViewGroup(raw.activity, seenKeys);
  if (!legacyActivity) return null;

  const extraViews = legacyActivity.views.filter(
    (view) => view.identityKey !== PRIMARY_MAIN_CONVERSATION_KEY,
  );
  const activeKey = raw.activity.activeKey;
  const selected = legacyActivity.views.find((view) => view.identityKey === activeKey);
  const hadAnchor = extraViews.length !== legacyActivity.views.length;
  const activeExtra = selected ?? (activeKey !== null && !hadAnchor ? extraViews[0] : undefined);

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
    version: 2,
    navigation,
    activity: {
      anchor: "interaction-target",
      extras: {
        views: extraViews,
        activeKey:
          activeExtra?.resource.kind === "conversation" ? null : (activeExtra?.identityKey ?? null),
      },
    },
    resources: {
      panes: [{ id: DEFAULT_RESOURCES_PANE_ID, ...resourcesGroup }],
      splitRatio: DEFAULT_RESOURCES_SPLIT_RATIO,
      collapsed: raw.resources.collapsed,
      preferredWidthPx: Math.max(
        RESOURCES_MIN_WIDTH_PX,
        Math.round(raw.resources.preferredWidthPx),
      ),
    },
  };
}

function decodeV2SpaceLayout(
  raw: Record<string, unknown>,
  navigation: NavigationSlotLayout,
  seenKeys: Set<string>,
): SpaceLayout | null {
  if (!isPlainRecord(raw.activity) || !hasOnlyKeys(raw.activity, ["anchor", "extras"])) return null;
  if (raw.activity.anchor !== "interaction-target") return null;
  if (
    !isPlainRecord(raw.activity.extras) ||
    !hasOnlyKeys(raw.activity.extras, ["views", "activeKey"])
  ) {
    return null;
  }
  const extras = decodeViewGroup(raw.activity.extras, seenKeys, true);
  if (!extras) return null;

  if (!isPlainRecord(raw.resources)) return null;
  if (
    !hasOnlyKeys(raw.resources, [
      "panes",
      "splitRatio",
      "splitOrientation",
      "collapsed",
      "preferredWidthPx",
    ])
  ) {
    return null;
  }
  if (!Array.isArray(raw.resources.panes)) return null;
  if (raw.resources.panes.length < 1 || raw.resources.panes.length > 2) return null;
  if (
    typeof raw.resources.splitRatio !== "number" ||
    !Number.isFinite(raw.resources.splitRatio) ||
    raw.resources.splitRatio <= 0 ||
    raw.resources.splitRatio >= 1
  ) {
    return null;
  }
  if (
    raw.resources.splitOrientation !== undefined &&
    raw.resources.splitOrientation !== "horizontal" &&
    raw.resources.splitOrientation !== "vertical"
  ) {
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

  const decodedPanes: ResourcesPaneLayout[] = [];
  const paneIds = new Set<string>();
  for (const rawPane of raw.resources.panes) {
    if (!isPlainRecord(rawPane) || !hasOnlyKeys(rawPane, ["id", "views", "activeKey"])) return null;
    if (typeof rawPane.id !== "string" || rawPane.id.trim().length === 0) return null;
    const trimmedId = rawPane.id.trim();
    if (paneIds.has(trimmedId)) return null;
    paneIds.add(trimmedId);
    const group = decodeViewGroup(rawPane, seenKeys);
    if (!group) return null;
    decodedPanes.push({ id: trimmedId, ...group });
  }

  return {
    version: 2,
    navigation,
    activity: { anchor: "interaction-target", extras },
    resources: {
      panes: normalizeResourcesPanes(decodedPanes),
      splitRatio: clampSplitRatio(raw.resources.splitRatio),
      ...(raw.resources.splitOrientation
        ? { splitOrientation: raw.resources.splitOrientation }
        : {}),
      collapsed: raw.resources.collapsed,
      preferredWidthPx: Math.max(
        RESOURCES_MIN_WIDTH_PX,
        Math.round(raw.resources.preferredWidthPx),
      ),
    },
  };
}

export function decodeSpaceLayout(raw: unknown): SpaceLayout | null {
  if (!isPlainRecord(raw)) return null;
  if (!hasOnlyKeys(raw, ["version", "navigation", "activity", "resources"])) return null;
  if (raw.version !== 1 && raw.version !== 2) return null;

  const navigation = decodeNavigationSlot(raw.navigation);
  if (!navigation) return null;

  const seenKeys = new Set(navigation.view ? [navigation.view.identityKey] : []);
  return raw.version === 1
    ? decodeV1SpaceLayout(raw, navigation, seenKeys)
    : decodeV2SpaceLayout(raw, navigation, seenKeys);
}

export function decodePersistedSpaces(rawJson: string): PersistedSpacesPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!isPlainRecord(parsed) || (parsed.version !== 1 && parsed.version !== 2)) return null;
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
    if (!saved || seenIds.has(candidate.id)) return null;
    seenIds.add(candidate.id);
    spaces.push({
      id: candidate.id,
      name: candidate.name.trim(),
      isDefault: candidate.isDefault,
      saved,
    });
  }

  if (!spaces.some((space) => space.id === DEFAULT_SPACE_ID && space.isDefault)) return null;
  const activeSpaceId = seenIds.has(parsed.activeSpaceId) ? parsed.activeSpaceId : DEFAULT_SPACE_ID;
  return { version: 2, activeSpaceId, spaces };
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
    if (Option.isSome(kind)) overrides[kind.value] = value;
  }
  return overrides;
}

export function createSpaceLayoutAdmission(
  allowsContainer: (view: ViewRef, container: ContainerKind) => boolean,
) {
  const hasAllowedContainers = (layout: SpaceLayout) =>
    (!layout.navigation.view || allowsContainer(layout.navigation.view, "navigation")) &&
    layout.activity.extras.views.every((view) => allowsContainer(view, "activity")) &&
    layout.resources.panes.every((pane) =>
      pane.views.every((view) => allowsContainer(view, "resources")),
    );

  return {
    decodeCollection: (raw: string) => {
      const decoded = decodePersistedSpaces(raw);
      return decoded?.spaces.every((space) => hasAllowedContainers(space.saved)) ? decoded : null;
    },
    requireLayout: (candidate: SpaceLayout, presentation: ResourcePresentation = "dock") => {
      const layout = decodeSpaceLayout(candidate);
      if (!layout || !hasAllowedContainers(layout)) throw new Error("Invalid Space layout");
      const activeResource = getActiveResourceView(layout.resources);
      if (
        activeResource &&
        presentation !== "dock" &&
        !allowsContainer(activeResource, presentation)
      ) {
        throw new Error("View does not support the requested presentation");
      }
      return layout;
    },
  };
}
