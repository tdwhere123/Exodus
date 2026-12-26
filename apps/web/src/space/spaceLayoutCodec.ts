import { EnvironmentId } from "@exodus/contracts/protocol/identity";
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
  createPaneNode,
  DEFAULT_RESOURCES_PANE_ID,
  DEFAULT_SPACE_ID,
  DEFAULT_NAVIGATION_SECTIONS,
  navigationWithSections,
  type NavigationSection,
  FLOAT_MIN_HEIGHT_PX,
  FLOAT_MIN_WIDTH_PX,
  getActiveResourceView,
  MAX_EXTENSION_SECTIONS,
  MAX_FLOATING_PANES,
  MAX_RESOURCE_PANES,
  resourcePanes,
  RESOURCES_MIN_WIDTH_PX,
  sameExtensionSection,
  type ComposerSlotLayout,
  type ContainerKind,
  type ExtensionNavigationRef,
  type FloatingBounds,
  type FloatingPane,
  type LayoutNode,
  type NavigationSlotLayout,
  type PaneNode,
  type PersistedSpacesPayload,
  type ResourcePresentation,
  type ResourcesSplitOrientation,
  type ResourcesSlotLayout,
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

function isSectionIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 128 &&
    value.trim() === value &&
    /^[^\p{Cc}\p{Cf}]+$/u.test(value)
  );
}

export function decodeExtensionSection(raw: unknown): ExtensionNavigationRef | null {
  if (!isPlainRecord(raw) || !hasOnlyKeys(raw, ["environmentId", "extensionId", "sectionId"]))
    return null;
  const { environmentId, extensionId, sectionId } = raw;
  if (
    !isSectionIdentifier(environmentId) ||
    !isSectionIdentifier(extensionId) ||
    !isSectionIdentifier(sectionId)
  )
    return null;
  return { environmentId: EnvironmentId.make(environmentId), extensionId, sectionId };
}

function isDockEdge(value: unknown): value is "left" | "right" | "top" | "bottom" {
  return value === "left" || value === "right" || value === "top" || value === "bottom";
}

function decodeNavigationSlot(raw: unknown, version: number): NavigationSlotLayout | null {
  const keys =
    version === 3
      ? ["expanded", "view", "sections", "extensionSections", "edge"]
      : ["expanded", "view"];
  if (!isPlainRecord(raw) || !hasOnlyKeys(raw, keys)) return null;
  if (typeof raw.expanded !== "boolean") return null;
  const view = raw.view === null ? null : decodeViewRef(raw.view);
  if (raw.view !== null && !view) return null;
  let slot: NavigationSlotLayout = { expanded: raw.expanded, view };
  if ("edge" in raw) {
    if (!isDockEdge(raw.edge)) return null;
    if (raw.edge !== "left") slot = { ...slot, edge: raw.edge };
  }
  if ("sections" in raw) {
    if (!Array.isArray(raw.sections) || raw.sections.length !== DEFAULT_NAVIGATION_SECTIONS.length)
      return null;
    const sections: NavigationSection[] = [];
    for (const item of raw.sections) {
      if (!isPlainRecord(item) || !hasOnlyKeys(item, ["id", "visible", "expanded"])) return null;
      const section = DEFAULT_NAVIGATION_SECTIONS.find((s) => s.id === item.id);
      if (
        !section ||
        sections.some((s) => s.id === section.id) ||
        typeof item.visible !== "boolean" ||
        typeof item.expanded !== "boolean"
      )
        return null;
      sections.push({ id: section.id, visible: item.visible, expanded: item.expanded });
    }
    slot = navigationWithSections(slot, sections);
  }
  if (!("extensionSections" in raw)) return slot;
  if (
    !Array.isArray(raw.extensionSections) ||
    raw.extensionSections.length > MAX_EXTENSION_SECTIONS
  )
    return null;
  const extensionSections: ExtensionNavigationRef[] = [];
  for (const item of raw.extensionSections) {
    const ref = decodeExtensionSection(item);
    if (!ref || extensionSections.some((previous) => sameExtensionSection(previous, ref)))
      return null;
    extensionSections.push(ref);
  }
  return extensionSections.length ? { ...slot, extensionSections } : slot;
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

  return assembleLayout({
    navigation,
    activity: {
      anchor: "interaction-target",
      extras: {
        views: extraViews,
        activeKey:
          activeExtra?.resource.kind === "conversation" ? null : (activeExtra?.identityKey ?? null),
      },
    },
    root: createPaneNode(DEFAULT_RESOURCES_PANE_ID, resourcesGroup),
    collapsed: raw.resources.collapsed,
    preferredWidthPx: Math.max(RESOURCES_MIN_WIDTH_PX, Math.round(raw.resources.preferredWidthPx)),
  });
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

  const decodedPanes: PaneNode[] = [];
  const paneIds = new Set<string>();
  for (const rawPane of raw.resources.panes) {
    if (!isPlainRecord(rawPane) || !hasOnlyKeys(rawPane, ["id", "views", "activeKey"])) return null;
    if (typeof rawPane.id !== "string" || rawPane.id.trim().length === 0) return null;
    const trimmedId = rawPane.id.trim();
    if (paneIds.has(trimmedId)) return null;
    paneIds.add(trimmedId);
    const group = decodeViewGroup(rawPane, seenKeys);
    if (!group) return null;
    decodedPanes.push(createPaneNode(trimmedId, group));
  }
  const root = migrateV2Panes(
    decodedPanes,
    clampSplitRatio(raw.resources.splitRatio),
    raw.resources.splitOrientation === "vertical" ? "vertical" : "horizontal",
  );
  if (!root) return null;

  return assembleLayout({
    navigation,
    activity: { anchor: "interaction-target", extras },
    root,
    collapsed: raw.resources.collapsed,
    preferredWidthPx: Math.max(RESOURCES_MIN_WIDTH_PX, Math.round(raw.resources.preferredWidthPx)),
  });
}

function decodeManualWidths(raw: unknown): ResourcesSlotLayout["manualWidthsPx"] | null {
  if (raw === undefined) return undefined;
  if (!isPlainRecord(raw)) return null;
  const widths: Record<string, number> = {};
  for (const [key, width] of Object.entries(raw)) {
    if (key !== "shared" && key !== "split" && !KNOWN_RESOURCE_KINDS.has(key)) return null;
    if (typeof width !== "number" || !Number.isFinite(width) || width <= 0) return null;
    widths[key] = Math.max(RESOURCES_MIN_WIDTH_PX, Math.round(width));
  }
  return widths;
}

function decodeV3SpaceLayout(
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
  if (
    !isPlainRecord(raw.resources) ||
    !hasOnlyKeys(raw.resources, ["root", "collapsed", "preferredWidthPx", "manualWidthsPx"])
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
  const manualWidthsPx = decodeManualWidths(raw.resources.manualWidthsPx);
  if (manualWidthsPx === null) return null;
  const budget = { panes: 0 };
  const root = decodeLayoutNode(raw.resources.root, seenKeys, budget, new Set());
  if (!root || budget.panes < 1 || budget.panes > MAX_RESOURCE_PANES) return null;
  if (!Array.isArray(raw.floating) || raw.floating.length > MAX_FLOATING_PANES) return null;
  const floating: FloatingPane[] = [];
  const floatingIds = new Set<string>();
  for (const entry of raw.floating) {
    const pane = decodeFloatingPane(entry, seenKeys, floatingIds);
    if (!pane) return null;
    floating.push(pane);
  }
  const composer = decodeComposer(raw.composer);
  if (!composer) return null;
  return assembleLayout({
    navigation,
    activity: { anchor: "interaction-target", extras },
    root,
    collapsed: raw.resources.collapsed,
    preferredWidthPx: Math.max(RESOURCES_MIN_WIDTH_PX, Math.round(raw.resources.preferredWidthPx)),
    manualWidthsPx,
    floating,
    composer,
  });
}

function assembleLayout(input: {
  readonly navigation: NavigationSlotLayout;
  readonly activity: SpaceLayout["activity"];
  readonly root: LayoutNode;
  readonly collapsed: boolean;
  readonly preferredWidthPx: number;
  readonly manualWidthsPx?: ResourcesSlotLayout["manualWidthsPx"];
  readonly floating?: readonly FloatingPane[];
  readonly composer?: ComposerSlotLayout;
}): SpaceLayout {
  return {
    version: 3,
    navigation: input.navigation,
    activity: input.activity,
    resources: {
      root: input.root,
      collapsed: input.collapsed,
      preferredWidthPx: input.preferredWidthPx,
      ...(input.manualWidthsPx && { manualWidthsPx: input.manualWidthsPx }),
    },
    floating: input.floating ?? [],
    composer: input.composer ?? { mode: "docked" },
  };
}

function migrateV2Panes(
  panes: readonly PaneNode[],
  ratio: number,
  orientation: ResourcesSplitOrientation,
): LayoutNode | null {
  const first = panes[0];
  if (!first) return null;
  const second = panes[1];
  if (!second || second.views.length === 0) return first;
  if (first.views.length === 0) return createPaneNode(DEFAULT_RESOURCES_PANE_ID, second);
  return {
    kind: "split",
    id: "split-0",
    orientation,
    ratio,
    first,
    second,
  };
}

function decodeLayoutNode(
  raw: unknown,
  seenKeys: Set<string>,
  budget: { panes: number },
  nodeIds: Set<string>,
): LayoutNode | null {
  if (!isPlainRecord(raw) || typeof raw.kind !== "string" || typeof raw.id !== "string")
    return null;
  const id = raw.id.trim();
  if (id.length === 0 || nodeIds.has(id)) return null;
  if (raw.kind === "pane") {
    if (!hasOnlyKeys(raw, ["kind", "id", "views", "activeKey"])) return null;
    if (budget.panes >= MAX_RESOURCE_PANES) return null;
    const group = decodeViewGroup(raw, seenKeys);
    if (!group) return null;
    budget.panes += 1;
    nodeIds.add(id);
    return createPaneNode(id, group);
  }
  if (raw.kind !== "split") return null;
  if (!hasOnlyKeys(raw, ["kind", "id", "orientation", "ratio", "first", "second"])) return null;
  if (raw.orientation !== "horizontal" && raw.orientation !== "vertical") return null;
  if (typeof raw.ratio !== "number" || !Number.isFinite(raw.ratio)) return null;
  nodeIds.add(id);
  const first = decodeLayoutNode(raw.first, seenKeys, budget, nodeIds);
  const second = decodeLayoutNode(raw.second, seenKeys, budget, nodeIds);
  if (!first || !second) return null;
  return {
    kind: "split",
    id,
    orientation: raw.orientation,
    ratio: clampSplitRatio(raw.ratio),
    first,
    second,
  };
}

function decodeBounds(raw: unknown): FloatingBounds | null {
  if (!isPlainRecord(raw) || !hasOnlyKeys(raw, ["x", "y", "width", "height"])) return null;
  const values = [raw.x, raw.y, raw.width, raw.height];
  if (values.some((value) => typeof value !== "number" || !Number.isFinite(value))) return null;
  if ((raw.width as number) < FLOAT_MIN_WIDTH_PX || (raw.height as number) < FLOAT_MIN_HEIGHT_PX) {
    return null;
  }
  return {
    x: raw.x as number,
    y: raw.y as number,
    width: raw.width as number,
    height: raw.height as number,
  };
}

function decodeFloatingPane(
  raw: unknown,
  seenKeys: Set<string>,
  ids: Set<string>,
): FloatingPane | null {
  if (
    !isPlainRecord(raw) ||
    !hasOnlyKeys(raw, ["paneId", "viewGroup", "bounds", "zIndex", "pinned", "minimized"])
  ) {
    return null;
  }
  if (
    typeof raw.paneId !== "string" ||
    raw.paneId.trim().length === 0 ||
    ids.has(raw.paneId.trim())
  ) {
    return null;
  }
  if (!isPlainRecord(raw.viewGroup) || !hasOnlyKeys(raw.viewGroup, ["views", "activeKey"]))
    return null;
  const viewGroup = decodeViewGroup(raw.viewGroup, seenKeys);
  const bounds = decodeBounds(raw.bounds);
  if (!viewGroup || viewGroup.views.length === 0 || !bounds) return null;
  if (typeof raw.zIndex !== "number" || !Number.isFinite(raw.zIndex)) return null;
  if (typeof raw.pinned !== "boolean" || typeof raw.minimized !== "boolean") return null;
  const paneId = raw.paneId.trim();
  ids.add(paneId);
  return {
    paneId,
    viewGroup,
    bounds,
    zIndex: raw.zIndex,
    pinned: raw.pinned,
    minimized: raw.minimized,
  };
}

export function decodeComposer(raw: unknown): ComposerSlotLayout | null {
  if (!isPlainRecord(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.some((key) => key !== "mode" && key !== "floatingBounds")) return null;
  if (raw.mode !== "docked" && raw.mode !== "floating") return null;
  if (raw.floatingBounds === undefined) return { mode: raw.mode };
  const floatingBounds = decodeBounds(raw.floatingBounds);
  return floatingBounds ? { mode: raw.mode, floatingBounds } : null;
}

export function decodeSpaceLayout(raw: unknown): SpaceLayout | null {
  if (!isPlainRecord(raw)) return null;
  const versionKeys =
    raw.version === 3
      ? ["version", "navigation", "activity", "resources", "floating", "composer"]
      : ["version", "navigation", "activity", "resources"];
  if (!hasOnlyKeys(raw, versionKeys)) return null;
  if (raw.version !== 1 && raw.version !== 2 && raw.version !== 3) return null;

  const navigation = decodeNavigationSlot(raw.navigation, raw.version);
  if (!navigation) return null;

  const seenKeys = new Set(navigation.view ? [navigation.view.identityKey] : []);
  if (raw.version === 1) return decodeV1SpaceLayout(raw, navigation, seenKeys);
  if (raw.version === 2) return decodeV2SpaceLayout(raw, navigation, seenKeys);
  return decodeV3SpaceLayout(raw, navigation, seenKeys);
}

export function decodePersistedSpaces(rawJson: string): PersistedSpacesPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (
    !isPlainRecord(parsed) ||
    (parsed.version !== 1 && parsed.version !== 2 && parsed.version !== 3)
  ) {
    return null;
  }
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
  return { version: 3, activeSpaceId, spaces };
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
    resourcePanes(layout.resources).every((pane) =>
      pane.views.every((view) => allowsContainer(view, "resources")),
    ) &&
    layout.floating.every((pane) =>
      pane.viewGroup.views.every(
        (view) => allowsContainer(view, "resources") || allowsContainer(view, "activity"),
      ),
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
