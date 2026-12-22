import type { ConversationId, ProjectId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import {
  CENTER_ACTIVITY_MIN_WIDTH_PX,
  clampResourcesWidth,
  createDefaultSpaceLayout,
  createViewRef,
  DEFAULT_NAVIGATION_SECTIONS,
  DEFAULT_RESOURCES_PANE_ID,
  DEFAULT_SPACE_ID,
  MAX_EXTENSION_SECTIONS,
  MIN_DOCKED_WORKSPACE_WIDTH_PX,
  navigationWithEdge,
  navigationWithSections,
  PANEL_SEPARATOR_WIDTH_PX,
  resolveNavigationEdge,
  RESOURCES_DEFAULT_WIDTH_PX,
  resourcePanes,
  RESOURCES_MIN_WIDTH_PX,
  shouldUseSheetPresentation,
} from "~/space/spaceLayout";
import { decodePersistedSpaces, decodeSpaceLayout } from "~/space/spaceLayoutCodec";
import {
  computeNavigationGhostRect,
  resolveNavigationDropEdge,
} from "~/space/navigation/useNavigationEdgeDrag";

const FILE_REF = { kind: "file", projectId: "proj-1" as ProjectId, path: "README.md" } as const;
const FILE_TWO_REF = {
  kind: "file",
  projectId: "proj-1" as ProjectId,
  path: "src/app.ts",
} as const;

describe("spaceLayout v2 and v1 migration", () => {
  it("keeps old navigation intact and rejects partial, duplicate or malformed section sets", () => {
    const layout = createDefaultSpaceLayout();
    const neighbors = { id: "neighbors", visible: false, expanded: true };
    const rooms = { id: "rooms", visible: true, expanded: false };
    const withSections = (sections: unknown) => ({
      ...layout,
      navigation: { ...layout.navigation, sections },
    });
    expect(decodeSpaceLayout(layout)).toEqual(layout);
    const custom = withSections([rooms, neighbors]);
    expect(decodeSpaceLayout(custom)).toEqual(custom);
    for (const invalid of [
      null,
      [],
      [rooms],
      [rooms, rooms],
      [rooms, { ...neighbors, visible: 0 }],
      [rooms, { ...neighbors, id: "missing" }],
      [rooms, { ...neighbors, other: true }],
      [rooms, neighbors, rooms],
    ]) {
      expect(decodeSpaceLayout(withSections(invalid))).toBeNull();
    }
  });
  it("keeps optional extension sections independent of live providers and rejects invalid references", () => {
    const layout = createDefaultSpaceLayout();
    const ref = {
      environmentId: "local",
      extensionId: "personal.notes",
      sectionId: "document.extract",
    };
    const decode = (extensionSections: unknown) =>
      decodeSpaceLayout({ ...layout, navigation: { ...layout.navigation, extensionSections } });
    const remote = { ...ref, environmentId: "other" };
    expect(decode([])).toEqual(layout);
    expect(decode([ref, remote])?.navigation.extensionSections).toEqual([ref, remote]);
    const full = Array.from({ length: MAX_EXTENSION_SECTIONS }, (_, i) => ({
      ...ref,
      sectionId: `section-${i}`,
    }));
    expect(decode(full)?.navigation.extensionSections).toEqual(full);
    for (const invalid of [
      null,
      [ref, { ...ref }],
      [{ ...ref, extensionId: "" }],
      [{ ...ref, environmentId: " local" }],
      [{ ...ref, sectionId: "bad\nname" }],
      [{ ...ref, sectionId: "x".repeat(129) }],
      [{ ...ref, enabled: true }],
      [...full, ref],
    ]) {
      expect(decode(invalid)).toBeNull();
    }
  });

  it("canonicalizes a resource independently of subsequent caller mutation", () => {
    const resource = { ...FILE_REF, path: "README.md" };
    const view = createViewRef(resource);
    resource.path = "changed.md";
    Object.assign(resource, { contents: "do not retain" });
    expect(view.resource).toEqual(FILE_REF);
  });

  it("enforces center floor and Sheet threshold while reserving separator width", () => {
    expect(MIN_DOCKED_WORKSPACE_WIDTH_PX).toBe(
      CENTER_ACTIVITY_MIN_WIDTH_PX + RESOURCES_MIN_WIDTH_PX + PANEL_SEPARATOR_WIDTH_PX,
    );
    expect(shouldUseSheetPresentation(700, true)).toBe(true);
    expect(shouldUseSheetPresentation(701, true)).toBe(false);
    expect(shouldUseSheetPresentation(500, false)).toBe(false);

    expect(clampResourcesWidth(600, 900)).toBe(
      900 - CENTER_ACTIVITY_MIN_WIDTH_PX - PANEL_SEPARATOR_WIDTH_PX,
    );
    expect(clampResourcesWidth(120, 1200)).toBe(RESOURCES_MIN_WIDTH_PX);
  });

  it("admits only finite positive manual widths for known layout roles", () => {
    const layout = createDefaultSpaceLayout();
    const decode = (manualWidthsPx: unknown) =>
      decodeSpaceLayout({ ...layout, resources: { ...layout.resources, manualWidthsPx } });
    expect(decode({ split: 701, shared: 1, git: 604.7 })?.resources.manualWidthsPx).toEqual({
      split: 701,
      shared: RESOURCES_MIN_WIDTH_PX,
      git: 605,
    });
    for (const invalid of [
      null,
      [],
      { unknown: 480 },
      { file: -1 },
      { git: NaN },
      { shared: "auto" },
    ])
      expect(decode(invalid)).toBeNull();
  });

  it("migrates version 1 layouts and persisted collections seamlessly to version 2", () => {
    const mainConv = createViewRef({
      kind: "conversation",
      conversationId: "main" as ConversationId,
      presentation: "timeline",
    });
    const extraFile = createViewRef(FILE_TWO_REF);
    const resourceFile = createViewRef(FILE_REF);

    const migrated = decodeSpaceLayout({
      version: 1,
      navigation: { expanded: true, view: createViewRef({ kind: "contacts" }) },
      activity: {
        views: [mainConv, extraFile],
        activeKey: mainConv.identityKey,
      },
      resources: {
        views: [resourceFile],
        activeKey: resourceFile.identityKey,
        collapsed: false,
        preferredWidthPx: 420,
      },
    });

    expect(migrated).not.toBeNull();
    expect(migrated?.version).toBe(3);
    expect(migrated?.activity.anchor).toBe("interaction-target");
    expect(migrated?.activity.extras.views).toEqual([extraFile]);
    expect(migrated?.activity.extras.activeKey).toBeNull();
    expect(migrated?.resources.root.kind).toBe("pane");
    expect(resourcePanes(migrated!.resources)).toHaveLength(1);
    expect(resourcePanes(migrated!.resources)[0]?.id).toBe(DEFAULT_RESOURCES_PANE_ID);
    expect(resourcePanes(migrated!.resources)[0]?.views).toEqual([resourceFile]);
    expect(migrated?.floating).toEqual([]);
    expect(migrated?.composer).toEqual({ mode: "docked" });

    const v1Collection = JSON.stringify({
      version: 1,
      activeSpaceId: DEFAULT_SPACE_ID,
      spaces: [
        {
          id: DEFAULT_SPACE_ID,
          name: "Default",
          isDefault: true,
          saved: {
            version: 1,
            navigation: { expanded: true, view: null },
            activity: { views: [mainConv], activeKey: mainConv.identityKey },
            resources: {
              views: [resourceFile],
              activeKey: resourceFile.identityKey,
              collapsed: false,
              preferredWidthPx: 400,
            },
          },
        },
      ],
    });
    const decodedCollection = decodePersistedSpaces(v1Collection);
    expect(decodedCollection?.version).toBe(3);
    expect(decodedCollection?.spaces[0]?.saved.version).toBe(3);
    expect(decodedCollection?.spaces[0]?.saved.activity.extras.views).toEqual([]);
    const migratedSaved = decodedCollection?.spaces[0]?.saved;
    expect(migratedSaved ? resourcePanes(migratedSaved.resources)[0]?.views : []).toEqual([
      resourceFile,
    ]);
  });

  it("rejects corrupt payloads, payload leaks, and mismatched identity keys", () => {
    expect(decodePersistedSpaces("not-json")).toBeNull();
    expect(
      decodePersistedSpaces(JSON.stringify({ version: 2, activeSpaceId: "default", spaces: [] })),
    ).toBeNull();
    expect(
      decodePersistedSpaces(JSON.stringify({ version: 99, activeSpaceId: "default", spaces: [] })),
    ).toBeNull();

    const validView = createViewRef(FILE_TWO_REF);

    expect(
      decodeSpaceLayout({
        version: 2,
        navigation: { expanded: true, view: null },
        activity: {
          anchor: "interaction-target",
          extras: {
            views: [{ ...validView, identityKey: "wrong-key" }],
            activeKey: validView.identityKey,
          },
        },
        resources: {
          panes: [{ id: DEFAULT_RESOURCES_PANE_ID, views: [], activeKey: null }],
          splitRatio: 0.5,
          collapsed: true,
          preferredWidthPx: RESOURCES_DEFAULT_WIDTH_PX,
        },
      }),
    ).toBeNull();

    expect(
      decodeSpaceLayout({
        version: 2,
        navigation: { expanded: true, view: null },
        activity: {
          anchor: "interaction-target",
          extras: {
            views: [{ ...validView, messages: ["leaked-payload"] }],
            activeKey: validView.identityKey,
          },
        },
        resources: {
          panes: [{ id: DEFAULT_RESOURCES_PANE_ID, views: [], activeKey: null }],
          splitRatio: 0.5,
          collapsed: true,
          preferredWidthPx: RESOURCES_DEFAULT_WIDTH_PX,
        },
      }),
    ).toBeNull();

    const normalized = decodeSpaceLayout({
      version: 1,
      navigation: { expanded: true, view: null },
      activity: {
        views: [validView],
        activeKey: "nonexistent-key",
      },
      resources: {
        views: [],
        activeKey: "stale-key",
        collapsed: true,
        preferredWidthPx: 100,
      },
    });
    expect(normalized).not.toBeNull();
    expect(normalized?.activity.extras.activeKey).toBe(validView.identityKey);
    expect(normalized ? resourcePanes(normalized.resources)[0]?.activeKey : "missing").toBeNull();
    expect(normalized?.resources.preferredWidthPx).toBe(RESOURCES_MIN_WIDTH_PX);
  });

  it("restores the runtime anchor when a legacy Space selected a different conversation", () => {
    const legacyConversation = createViewRef({
      kind: "conversation",
      conversationId: "old-target" as ConversationId,
      presentation: "timeline",
    });
    const migrated = decodeSpaceLayout({
      version: 1,
      navigation: { expanded: true, view: null },
      activity: { views: [legacyConversation], activeKey: legacyConversation.identityKey },
      resources: { views: [], activeKey: null, collapsed: true, preferredWidthPx: 360 },
    });
    expect(migrated?.activity).toEqual({
      anchor: "interaction-target",
      extras: { views: [legacyConversation], activeKey: null },
    });
  });

  it("migrates a two-pane v2 layout into a v3 split and drops an empty sibling", () => {
    const left = createViewRef(FILE_REF);
    const right = createViewRef(FILE_TWO_REF);
    const migrated = decodeSpaceLayout({
      version: 2,
      navigation: { expanded: false, view: null },
      activity: { anchor: "interaction-target", extras: { views: [], activeKey: null } },
      resources: {
        panes: [
          { id: "pane-0", views: [left], activeKey: left.identityKey },
          { id: "pane-1", views: [right], activeKey: right.identityKey },
        ],
        splitRatio: 0.4,
        splitOrientation: "vertical",
        collapsed: false,
        preferredWidthPx: 480,
      },
    });
    expect(migrated?.version).toBe(3);
    expect(migrated?.resources.root).toMatchObject({
      kind: "split",
      orientation: "vertical",
      ratio: 0.4,
    });
    expect(resourcePanes(migrated!.resources).map((pane) => pane.id)).toEqual(["pane-0", "pane-1"]);

    const dropped = decodeSpaceLayout({
      version: 2,
      navigation: { expanded: true, view: null },
      activity: { anchor: "interaction-target", extras: { views: [], activeKey: null } },
      resources: {
        panes: [
          { id: "pane-0", views: [left], activeKey: left.identityKey },
          { id: "pane-1", views: [], activeKey: null },
        ],
        splitRatio: 0.5,
        collapsed: false,
        preferredWidthPx: 480,
      },
    });
    expect(dropped?.resources.root).toMatchObject({ kind: "pane", id: "pane-0" });
    expect(resourcePanes(dropped!.resources)).toHaveLength(1);
  });

  it("normalizes navigation edge values and preserves edge across section edits", () => {
    const layout = createDefaultSpaceLayout();
    expect(resolveNavigationEdge(layout.navigation)).toBe("left");
    expect("edge" in navigationWithEdge(layout.navigation, "left")).toBe(false);

    const topNav = navigationWithEdge(layout.navigation, "top");
    expect(topNav.edge).toBe("top");
    const edited = navigationWithSections(topNav, [...DEFAULT_NAVIGATION_SECTIONS].reverse());
    expect(edited.edge).toBe("top");

    for (const edge of ["right", "top", "bottom"] as const) {
      const decoded = decodeSpaceLayout({
        ...layout,
        navigation: { ...layout.navigation, edge },
      });
      expect(decoded?.navigation.edge).toBe(edge);
    }
    const decodedLeft = decodeSpaceLayout({
      ...layout,
      navigation: { ...layout.navigation, edge: "left" },
    });
    expect(decodedLeft).toEqual(layout);
    expect(
      decodeSpaceLayout({ ...layout, navigation: { ...layout.navigation, edge: "center" } }),
    ).toBeNull();
  });

  it("resolves four navigation drop edges and centered island ghost geometry", () => {
    const rect = { left: 100, top: 50, right: 1100, bottom: 750, width: 1000, height: 700 };
    expect(resolveNavigationDropEdge(150, 400, rect, "right")).toBe("left");
    expect(resolveNavigationDropEdge(1050, 400, rect, "left")).toBe("right");
    expect(resolveNavigationDropEdge(600, 90, rect, "left")).toBe("top");
    expect(resolveNavigationDropEdge(600, 710, rect, "left")).toBe("bottom");
    // Neutral center preserves current edge
    expect(resolveNavigationDropEdge(600, 400, rect, "top")).toBe("top");

    const topGhost = computeNavigationGhostRect("top", rect, true);
    expect(topGhost.height).toBe(30);
    expect(topGhost.left).toBeGreaterThan(rect.left);
    expect(topGhost.left + topGhost.width).toBeLessThan(rect.right);
    const bottomGhost = computeNavigationGhostRect("bottom", rect, true);
    expect(bottomGhost.height).toBe(52);
  });
});
