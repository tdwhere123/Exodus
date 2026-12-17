import type { ConversationId, ProjectId } from "@exodus/contracts/protocol/identity";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { describe, expect, it } from "vite-plus/test";

import { ChatCircle, File, GitBranch, TerminalWindow } from "~/ui/icons";
import {
  createDefaultSpaceLayout,
  createViewRef,
  DEFAULT_RESOURCES_PANE_ID,
  resourcePanes,
  SECONDARY_RESOURCES_PANE_ID,
  type LayoutNode,
  type PaneNode,
  type SpaceLayout,
  type ViewRef,
} from "~/space/spaceLayout";
import { createViewRegistry, defineViewManifest } from "~/space/viewRegistry";
import {
  applyDockCommandToLayout,
  canTargetDockZone,
  getDockMoveActions,
  resolveDockCommandFromHit,
} from "~/space/dock/dockCommands";
import {
  computeTabInsertIndex,
  distanceToRect,
  DOCK_ENTER_THRESHOLD_PX,
  DOCK_RELEASE_THRESHOLD_PX,
  type DockZoneRegistration,
  hitTestDockZones,
  resourcePaneEdgeZone,
  resourcePaneTabsZone,
} from "~/space/dock/dockZones";

const PROJ = "proj-dock" as ProjectId;
const FILE_A = createViewRef({ kind: "file", projectId: PROJ, path: "src/a.ts" });
const FILE_B = createViewRef({ kind: "file", projectId: PROJ, path: "src/b.ts" });
const FILE_C = createViewRef({ kind: "file", projectId: PROJ, path: "src/c.ts" });
const GIT_VIEW = createViewRef({ kind: "git", projectId: PROJ });
const TERM_VIEW = createViewRef({ kind: "terminal", terminalId: "term-1" });
const CONV_VIEW = createViewRef({
  kind: "conversation",
  conversationId: "side-chat" as ConversationId,
  presentation: "timeline",
});

function createTestRegistry() {
  return createViewRegistry([
    defineViewManifest({
      kind: "file",
      domain: "files",
      title: (ref) => ref.path,
      icon: File,
      containers: ["activity", "resources", "sheet", "focus"],
      identityKey: resourceRefIdentityKey,
      persistenceKey: resourceRefIdentityKey,
      load: async () => ({ default: () => null }),
      defaultEnabled: true,
      disableable: true,
    }),
    defineViewManifest({
      kind: "git",
      domain: "git",
      title: () => "Git",
      icon: GitBranch,
      containers: ["resources", "sheet"],
      identityKey: resourceRefIdentityKey,
      persistenceKey: resourceRefIdentityKey,
      load: async () => ({ default: () => null }),
      defaultEnabled: true,
      disableable: true,
    }),
    defineViewManifest({
      kind: "terminal",
      domain: "environment",
      title: (ref) => ref.terminalId,
      icon: TerminalWindow,
      containers: ["resources", "sheet", "focus"],
      identityKey: resourceRefIdentityKey,
      persistenceKey: resourceRefIdentityKey,
      load: async () => ({ default: () => null }),
      defaultEnabled: true,
      disableable: true,
    }),
    defineViewManifest({
      kind: "conversation",
      domain: "conversation",
      title: (ref) => ref.conversationId,
      icon: ChatCircle,
      containers: ["activity"],
      identityKey: resourceRefIdentityKey,
      persistenceKey: resourceRefIdentityKey,
      load: async () => ({ default: () => null }),
      defaultEnabled: true,
      disableable: false,
    }),
  ]);
}

function paneNode(id: string, views: readonly ViewRef[]): PaneNode {
  return { kind: "pane", id, views, activeKey: views[0]?.identityKey ?? null };
}

function layoutWithResources(
  pane0Views: readonly ViewRef[],
  pane1Views?: readonly ViewRef[],
): SpaceLayout {
  const base = createDefaultSpaceLayout();
  const first = paneNode(DEFAULT_RESOURCES_PANE_ID, pane0Views);
  const root = pane1Views
    ? {
        kind: "split" as const,
        id: "split-0",
        orientation: "horizontal" as const,
        ratio: 0.5,
        first,
        second: paneNode(SECONDARY_RESOURCES_PANE_ID, pane1Views),
      }
    : first;
  return {
    ...base,
    resources: { ...base.resources, collapsed: false, root },
  };
}

describe("dockZones geometry and magnetic hysteresis", () => {
  it("computes Euclidean distance to a rectangle and tab insertion indices by midpoints", () => {
    const rect = { left: 100, top: 200, width: 200, height: 40 };
    expect(distanceToRect({ x: 150, y: 220 }, rect)).toBe(0);
    expect(distanceToRect({ x: 80, y: 220 }, rect)).toBe(20);
    expect(distanceToRect({ x: 303, y: 244 }, rect)).toBe(5);

    const tabs = [
      { left: 100, top: 0, width: 80, height: 32 }, // midpoint 140
      { left: 180, top: 0, width: 80, height: 32 }, // midpoint 220
      { left: 260, top: 0, width: 80, height: 32 }, // midpoint 300
    ];
    expect(computeTabInsertIndex(110, tabs)).toBe(0);
    expect(computeTabInsertIndex(145, tabs)).toBe(1);
    expect(computeTabInsertIndex(250, tabs)).toBe(2);
    expect(computeTabInsertIndex(310, tabs)).toBe(3);
    expect(computeTabInsertIndex(50, [])).toBe(0);
  });

  it("enforces 28px enter and 44px release magnetic hysteresis without border flicker", () => {
    const zone: DockZoneRegistration = {
      kind: resourcePaneTabsZone(DEFAULT_RESOURCES_PANE_ID),
      rect: { left: 400, top: 40, width: 300, height: 32 },
      tabRects: [
        { left: 420, top: 40, width: 100, height: 32 },
        { left: 520, top: 40, width: 100, height: 32 },
      ],
    };

    expect(DOCK_ENTER_THRESHOLD_PX).toBe(28);
    expect(DOCK_RELEASE_THRESHOLD_PX).toBe(44);

    // 32px away with no prior lock does not enter (> 28px).
    expect(hitTestDockZones({ x: 500, y: 104 }, [zone], null)).toBeNull();

    // 24px away enters (<= 28px).
    const entered = hitTestDockZones({ x: 500, y: 96 }, [zone], null);
    expect(entered?.kind).toBe(zone.kind);
    expect(entered?.insertIndex).toBe(1);

    // Drifting out to 38px stays magnetically locked (<= 44px release threshold).
    const held = hitTestDockZones({ x: 590, y: 110 }, [zone], entered);
    expect(held?.kind).toBe(zone.kind);
    expect(held?.insertIndex).toBe(2);

    // Past 44px releases cleanly.
    expect(hitTestDockZones({ x: 590, y: 117 }, [zone], held)).toBeNull();
  });

  it("prefers specific tab strips over overlapping container drop zones", () => {
    const zones: readonly DockZoneRegistration[] = [
      { kind: "activity-drop", rect: { left: 0, top: 0, width: 500, height: 600 } },
      {
        kind: "activity-tabs",
        rect: { left: 0, top: 0, width: 500, height: 34 },
        tabRects: [{ left: 10, top: 0, width: 100, height: 34 }],
      },
    ];
    const inDrop = hitTestDockZones({ x: 200, y: 200 }, zones, null);
    expect(inDrop?.kind).toBe("activity-drop");
    expect(inDrop?.insertIndex).toBeNull();

    const movedToStrip = hitTestDockZones({ x: 20, y: 16 }, zones, inDrop);
    expect(movedToStrip?.kind).toBe("activity-tabs");
    expect(movedToStrip?.insertIndex).toBe(0);
  });

  it("maps the visible insertion slot to the current tab identity in an RTL scroller", () => {
    const rect = { left: 0, top: 0, width: 200, height: 32 };
    const hit = hitTestDockZones(
      { x: 85, y: 16 },
      [
        {
          kind: resourcePaneTabsZone(DEFAULT_RESOURCES_PANE_ID),
          rect,
          direction: "rtl",
          tabRects: [
            { ...rect, left: 105, width: 80 },
            { ...rect, left: 20, width: 80 },
          ],
          tabKeys: [FILE_A.identityKey, GIT_VIEW.identityKey],
        },
      ],
      null,
    );
    expect(hit).toMatchObject({ insertIndex: 1, insertBeforeKey: GIT_VIEW.identityKey });
  });
});

describe("dockCommands layout reducer and keyboard actions", () => {
  it("uses pane identity for source validation even when an old index now points elsewhere", () => {
    const layout = layoutWithResources([FILE_A, FILE_B], [FILE_C]);
    const registry = createTestRegistry();
    const rect = { left: 0, top: 0, width: 300, height: 32 };
    const hit = {
      kind: resourcePaneTabsZone(SECONDARY_RESOURCES_PANE_ID),
      rect,
      previewRect: rect,
      insertIndex: 0,
      distancePx: 0,
    };
    const staleSource = {
      container: "resources",
      paneIndex: 0,
      paneId: "removed-pane",
    } as const;
    expect(canTargetDockZone(FILE_A, staleSource, hit.kind, layout, registry)).toBe(false);
    expect(resolveDockCommandFromHit(FILE_A, staleSource, hit, layout, registry)).toBeNull();
    expect(
      applyDockCommandToLayout(layout, {
        kind: "reorder-tab",
        location: staleSource,
        identityKey: FILE_A.identityKey,
        targetIndex: 1,
      }),
    ).toBeNull();

    const command = resolveDockCommandFromHit(
      FILE_C,
      { container: "resources", paneIndex: 0, paneId: SECONDARY_RESOURCES_PANE_ID },
      { ...hit, kind: resourcePaneTabsZone(DEFAULT_RESOURCES_PANE_ID) },
      layout,
      registry,
    );
    expect(command).toMatchObject({ kind: "move-to-resources", paneId: DEFAULT_RESOURCES_PANE_ID });
    const next = applyDockCommandToLayout(layout, command!, registry)!;
    expect(resourcePanes(next.resources).map((pane) => pane.views)).toEqual([
      [FILE_C, FILE_A, FILE_B],
    ]);
  });

  it("keeps the visual file group together when it moves past an unrelated tab", () => {
    const registry = createTestRegistry();
    const layout = layoutWithResources([FILE_A, GIT_VIEW, FILE_B]);
    const source = { container: "resources", paneIndex: 0 } as const;
    const rect = { left: 0, top: 0, width: 300, height: 32 };
    const command = resolveDockCommandFromHit(
      FILE_B,
      source,
      {
        kind: resourcePaneTabsZone(DEFAULT_RESOURCES_PANE_ID),
        rect,
        previewRect: rect,
        insertIndex: 2,
        insertBeforeKey: undefined,
        distancePx: 0,
      },
      layout,
      registry,
      true,
    );

    expect(command).toBeTruthy();
    const reordered = applyDockCommandToLayout(layout, command!, registry);
    expect(resourcePanes(reordered!.resources)[0]?.views).toEqual([GIT_VIEW, FILE_A, FILE_B]);
    expect(
      getDockMoveActions(FILE_B, source, layout, registry).find(
        (action) => action.id === "move-tab-later",
      )?.command,
    ).toEqual(command);
  });

  it("offers single-tab reordering in the menu when files have independent tabs", () => {
    const layout = layoutWithResources([FILE_A, FILE_B, FILE_C]);
    const registry = createTestRegistry();
    const actions = getDockMoveActions(
      FILE_B,
      { container: "resources", paneIndex: 0, foldFiles: false },
      layout,
      registry,
    );
    const later = actions.find((action) => action.id === "move-tab-later")!;
    const next = applyDockCommandToLayout(layout, later.command, registry)!;
    expect(resourcePanes(next.resources)[0]?.views).toEqual([FILE_A, FILE_C, FILE_B]);
  });

  it("reorders scattered files as a stable group without changing the active tab", () => {
    const views = [GIT_VIEW, FILE_A, TERM_VIEW, FILE_B, FILE_C];
    const layout = layoutWithResources(views);
    const location = { container: "resources", paneIndex: 0 } as const;
    const command = {
      kind: "reorder-tab",
      location,
      identityKey: FILE_B.identityKey,
      targetIndex: 0,
      includeFiles: true,
    } as const;
    const next = applyDockCommandToLayout(layout, command);
    const pane = resourcePanes(next!.resources)[0]!;
    expect(pane.views).toEqual([FILE_A, FILE_B, FILE_C, GIT_VIEW, TERM_VIEW]);
    expect(pane.activeKey).toBe(GIT_VIEW.identityKey);
    expect(applyDockCommandToLayout(layout, { ...command, targetIndex: 1 })).toBe(layout);

    // A regular tab never becomes part of the file group, even from that strip.
    const single = applyDockCommandToLayout(layout, {
      ...command,
      identityKey: TERM_VIEW.identityKey,
    });
    expect(resourcePanes(single!.resources)[0]!.views).toEqual([
      TERM_VIEW,
      GIT_VIEW,
      FILE_A,
      FILE_B,
      FILE_C,
    ]);
  });

  it("does not count the runtime anchor as a saved Activity tab", () => {
    const layout = {
      ...layoutWithResources([FILE_A]),
      activity: {
        anchor: "interaction-target",
        extras: { views: [FILE_B, FILE_C], activeKey: null },
      },
    } as const;
    const rect = { left: 0, top: 0, width: 250, height: 32 };
    const command = resolveDockCommandFromHit(
      FILE_A,
      { container: "resources", paneIndex: 0 },
      {
        kind: "activity-tabs",
        rect,
        previewRect: rect,
        insertIndex: 1,
        insertBeforeKey: FILE_B.identityKey,
        distancePx: 0,
      },
      layout,
      createTestRegistry(),
    );
    expect(command).toEqual({
      kind: "move-to-activity",
      identityKey: FILE_A.identityKey,
      targetIndex: 0,
    });
  });

  it("reorders tabs within a pane and resolves adjusted insertion indices from drag hits", () => {
    const registry = createTestRegistry();
    const layout = layoutWithResources([FILE_A, FILE_B, FILE_C]);

    const reordered = applyDockCommandToLayout(
      layout,
      {
        kind: "reorder-tab",
        location: { container: "resources", paneIndex: 0 },
        identityKey: FILE_A.identityKey,
        targetIndex: 2,
      },
      registry,
    );
    expect(resourcePanes(reordered!.resources)[0]?.views.map((view) => view.identityKey)).toEqual([
      FILE_B.identityKey,
      FILE_C.identityKey,
      FILE_A.identityKey,
    ]);

    const hitCommand = resolveDockCommandFromHit(
      FILE_A,
      { container: "resources", paneIndex: 0 },
      {
        kind: resourcePaneTabsZone(DEFAULT_RESOURCES_PANE_ID),
        rect: { left: 0, top: 0, width: 300, height: 32 },
        previewRect: { left: 0, top: 0, width: 300, height: 32 },
        insertIndex: 3,
        distancePx: 0,
      },
      layout,
      registry,
    );
    expect(hitCommand).toEqual({
      kind: "reorder-tab",
      location: { container: "resources", paneIndex: 0 },
      identityKey: FILE_A.identityKey,
      targetIndex: 2,
    });
  });

  it("enforces ViewManifest container permissions and moves views atomically without duplication", () => {
    const registry = createTestRegistry();
    const layout = layoutWithResources([FILE_A, TERM_VIEW]);

    // Terminal only allows resources/sheet/focus, never activity.
    expect(
      applyDockCommandToLayout(
        layout,
        { kind: "move-to-activity", identityKey: TERM_VIEW.identityKey },
        registry,
      ),
    ).toBeNull();

    // File allows activity and moves cleanly without duplicating its identityKey.
    const moved = applyDockCommandToLayout(
      layout,
      { kind: "move-to-activity", identityKey: FILE_A.identityKey },
      registry,
    );
    expect(moved).not.toBeNull();
    expect(moved?.activity.extras.views.map((v) => v.identityKey)).toEqual([FILE_A.identityKey]);
    expect(moved?.activity.extras.activeKey).toBe(FILE_A.identityKey);
    expect(resourcePanes(moved!.resources)[0]?.views.map((v) => v.identityKey)).toEqual([
      TERM_VIEW.identityKey,
    ]);

    // Conversation in activity.extras cannot move to resources when manifest restricts it.
    const withConv: SpaceLayout = {
      ...moved!,
      activity: {
        anchor: "interaction-target",
        extras: { views: [CONV_VIEW], activeKey: CONV_VIEW.identityKey },
      },
    };
    expect(
      applyDockCommandToLayout(
        withConv,
        { kind: "move-to-resources", identityKey: CONV_VIEW.identityKey, paneIndex: 0 },
        registry,
      ),
    ).toBeNull();
  });

  it("splits until the pane cap and auto-collapses an emptied pane", () => {
    const registry = createTestRegistry();
    const singleViewLayout = layoutWithResources([FILE_A]);

    // Cannot split when only 1 view exists in pane 0.
    expect(
      applyDockCommandToLayout(
        singleViewLayout,
        { kind: "split-resources", identityKey: FILE_A.identityKey, orientation: "horizontal" },
        registry,
      ),
    ).toBeNull();

    // Splitting a 2-view pane creates pane 1.
    const twoViewLayout = layoutWithResources([FILE_A, GIT_VIEW]);
    const split = applyDockCommandToLayout(
      twoViewLayout,
      { kind: "split-resources", identityKey: GIT_VIEW.identityKey, orientation: "vertical" },
      registry,
    );
    expect(resourcePanes(split!.resources)).toHaveLength(2);
    expect(split?.resources.root).toMatchObject({ kind: "split", orientation: "vertical" });
    expect(resourcePanes(split!.resources)[0]?.views.map((v) => v.identityKey)).toEqual([
      FILE_A.identityKey,
    ]);
    expect(resourcePanes(split!.resources)[1]?.views.map((v) => v.identityKey)).toEqual([
      GIT_VIEW.identityKey,
    ]);

    // A pane with one view cannot split further, even when another pane exists.
    expect(
      applyDockCommandToLayout(
        split!,
        { kind: "split-resources", identityKey: GIT_VIEW.identityKey, orientation: "horizontal" },
        registry,
      ),
    ).toBeNull();
    const nested = applyDockCommandToLayout(
      layoutWithResources([FILE_A, FILE_B], [GIT_VIEW]),
      { kind: "split-resources", identityKey: FILE_B.identityKey, orientation: "horizontal" },
      registry,
    );
    expect(resourcePanes(nested!.resources)).toHaveLength(3);

    // Closing the last view in pane 1 automatically merges back to 1 pane.
    const merged = applyDockCommandToLayout(
      split!,
      {
        kind: "close-tab",
        location: { container: "resources", paneIndex: 1 },
        identityKey: GIT_VIEW.identityKey,
      },
      registry,
    );
    expect(resourcePanes(merged!.resources)).toHaveLength(1);
    expect(resourcePanes(merged!.resources)[0]?.views.map((v) => v.identityKey)).toEqual([
      FILE_A.identityKey,
    ]);
    expect(merged?.resources.collapsed).toBe(false);
  });

  it("opens a new view only on a permitted drop and rejects a repeat or a stale source", () => {
    const layout = layoutWithResources([FILE_A]);
    const registry = createTestRegistry();
    const rect = { left: 100, top: 200, width: 100, height: 100 };
    const hit = {
      kind: resourcePaneEdgeZone(DEFAULT_RESOURCES_PANE_ID, "bottom"),
      rect,
      previewRect: rect,
      insertIndex: null,
      distancePx: 0,
    };
    const source = { container: "new" } as const;
    expect(resolveDockCommandFromHit(CONV_VIEW, source, hit, layout, registry)).toBeNull();
    expect(resolveDockCommandFromHit(FILE_A, source, hit, layout, registry)).toBeNull();
    expect(
      resolveDockCommandFromHit(FILE_B, { container: "activity" }, hit, layout, registry),
    ).toBeNull();
    const open = resolveDockCommandFromHit(FILE_B, source, hit, layout, registry)!;
    expect(layout.resources.root.kind).toBe("pane");
    const next = applyDockCommandToLayout(layout, open, registry)!;
    expect(resourcePanes(next.resources).map((p) => p.views)).toEqual([[FILE_A], [FILE_B]]);
    expect(applyDockCommandToLayout(next, open, registry)).toBeNull();
    expect(
      applyDockCommandToLayout(layout, { ...open, identityKey: FILE_C.identityKey }, registry),
    ).toBeNull();
  });

  it("preserves the aimed-at pane for a cross-pane edge hit", () => {
    const layout = layoutWithResources([FILE_A, FILE_B], [FILE_C]);
    const registry = createTestRegistry();
    const rect = { left: 100, top: 200, width: 100, height: 100 };
    const command = resolveDockCommandFromHit(
      FILE_B,
      { container: "resources", paneIndex: 0, paneId: DEFAULT_RESOURCES_PANE_ID },
      {
        kind: resourcePaneEdgeZone(SECONDARY_RESOURCES_PANE_ID, "bottom"),
        rect,
        previewRect: rect,
        insertIndex: null,
        distancePx: 0,
      },
      layout,
      registry,
    );
    expect(command).not.toBeNull();
    expect(applyDockCommandToLayout(layout, command!, registry)?.resources.root).toMatchObject({
      kind: "split",
      orientation: "horizontal",
      first: { id: DEFAULT_RESOURCES_PANE_ID, views: [FILE_A] },
      second: {
        kind: "split",
        orientation: "vertical",
        first: { id: SECONDARY_RESOURCES_PANE_ID, views: [FILE_C] },
        second: { views: [FILE_B] },
      },
    });
  });

  it("lets a last tab split a different pane without leaving an empty pane behind", () => {
    const layout = layoutWithResources([FILE_A], [FILE_C]);
    const registry = createTestRegistry();
    const source = { container: "resources" as const, paneIndex: 0 };
    const zone = resourcePaneEdgeZone(SECONDARY_RESOURCES_PANE_ID, "top");
    expect(canTargetDockZone(FILE_A, source, zone, layout, registry)).toBe(true);
    expect(
      canTargetDockZone(
        FILE_A,
        source,
        resourcePaneEdgeZone("missing-pane", "top"),
        layout,
        registry,
      ),
    ).toBe(false);
    expect(
      canTargetDockZone(
        FILE_A,
        source,
        resourcePaneEdgeZone(DEFAULT_RESOURCES_PANE_ID, "top"),
        layout,
        registry,
      ),
    ).toBe(false);
    const command = {
      kind: "split-resources" as const,
      identityKey: FILE_A.identityKey,
      edge: "top" as const,
      targetPaneId: SECONDARY_RESOURCES_PANE_ID,
    };
    expect(applyDockCommandToLayout(layout, command, registry)?.resources.root).toMatchObject({
      kind: "split",
      orientation: "vertical",
      first: { views: [FILE_A] },
      second: { id: SECONDARY_RESOURCES_PANE_ID, views: [FILE_C] },
    });
    expect(
      applyDockCommandToLayout(layout, { ...command, targetPaneId: "missing-pane" }, registry),
    ).toBeNull();
  });

  it.each([
    ["right", "horizontal"],
    ["bottom", "vertical"],
  ] as const)(
    "splits a lone terminal to the %s without moving or mirroring its session",
    (edge, orientation) => {
      const registry = createTestRegistry();
      const layout = layoutWithResources([TERM_VIEW]);
      const command = getDockMoveActions(
        TERM_VIEW,
        { container: "resources", paneIndex: 0 },
        layout,
        registry,
      ).find(({ command }) => command.kind === "split-terminal" && command.edge === edge)!.command;
      const next = applyDockCommandToLayout(layout, command, registry, "fresh")!;
      expect(next.resources.root).toMatchObject({ kind: "split", orientation });
      const panes = resourcePanes(next.resources);
      expect(panes[0]?.views).toEqual([TERM_VIEW]);
      expect(panes[1]?.views[0]?.resource).toEqual({
        kind: "terminal",
        terminalId: "term-2-fresh",
      });
      expect(applyDockCommandToLayout(layoutWithResources([FILE_A]), command, registry)).toBeNull();
    },
  );

  it("produces accessible keyboard and context-menu move actions matching manifest constraints", () => {
    const registry = createTestRegistry();
    const singlePane = layoutWithResources([FILE_A, TERM_VIEW]);

    const fileActions = getDockMoveActions(
      FILE_A,
      { container: "resources", paneIndex: 0 },
      singlePane,
      registry,
    );
    expect(fileActions.map((action) => action.id)).toEqual([
      "move-to-activity",
      "split-resources",
      "split-resources-below",
      "float-view",
      "move-tab-later",
      "close",
    ]);

    // Terminal cannot move to activity, so Move to Activity is omitted.
    const terminalActions = getDockMoveActions(
      TERM_VIEW,
      { container: "resources", paneIndex: 0 },
      singlePane,
      registry,
    );
    expect(terminalActions.map((action) => action.id)).toEqual([
      "split-resources",
      "split-resources-below",
      "float-view",
      "move-tab-earlier",
      "close",
    ]);

    // In a 2-pane layout, Split pane becomes Move to other pane.
    const splitPane = layoutWithResources([FILE_A], [GIT_VIEW]);
    const splitActions = getDockMoveActions(
      FILE_A,
      { container: "resources", paneIndex: 0 },
      splitPane,
      registry,
    );
    expect(splitActions.map((action) => action.id)).toEqual([
      "move-to-activity",
      "move-to-other-pane",
      "float-view",
      "close",
    ]);
  });

  it("gives each move-menu destination a stable key and selects the exact pane after reordering", () => {
    const registry = createTestRegistry();
    const base = layoutWithResources([FILE_A, FILE_B]);
    const destinations = [
      paneNode("pane-two", [FILE_C]),
      paneNode("pane-three", [GIT_VIEW]),
      paneNode("pane-four", [TERM_VIEW]),
    ] as const;

    const checkMenu = (targetPanes: readonly PaneNode[]) => {
      const root = targetPanes.reduce<LayoutNode>(
        (first, second) => ({
          kind: "split",
          id: `split-${second.id}`,
          orientation: "horizontal",
          ratio: 0.5,
          first,
          second,
        }),
        base.resources.root,
      );
      const layout = { ...base, resources: { ...base.resources, root } };
      const actions = getDockMoveActions(
        FILE_A,
        { container: "resources", paneIndex: 0, paneId: DEFAULT_RESOURCES_PANE_ID },
        layout,
        registry,
      );
      expect(new Set(actions.map((action) => action.key)).size).toBe(actions.length);

      const moves = actions.filter((action) => action.id === "move-to-other-pane");
      expect(moves).toHaveLength(targetPanes.length);
      return moves.map(({ key, command }, index) => {
        const paneId = targetPanes[index]!.id;
        expect(command).toMatchObject({ kind: "move-to-resources", paneId });

        const moved = applyDockCommandToLayout(layout, command, registry);
        expect(moved).not.toBeNull();
        expect(
          resourcePanes(moved!.resources)
            .filter((pane) => pane.views.some((view) => view.identityKey === FILE_A.identityKey))
            .map((pane) => pane.id),
        ).toEqual([paneId]);
        return key;
      });
    };

    const [secondKey, , fourthKey] = checkMenu(destinations);
    expect(checkMenu([destinations[2], destinations[0]])).toEqual([fourthKey, secondKey]);
  });

  it("keeps a floating view under the pointer and lets it split an occupied pane", () => {
    const registry = createTestRegistry();
    const layout = layoutWithResources([FILE_A, FILE_B]);
    const identityKey = FILE_B.identityKey;
    const bounds = { x: 210, y: 130, width: 340, height: 320 };
    const floated = applyDockCommandToLayout(
      layout,
      { kind: "float-view", identityKey, bounds },
      registry,
    )!;
    expect(floated.floating[0]?.bounds).toEqual(bounds);
    const moved = applyDockCommandToLayout(
      floated,
      { kind: "float-view", identityKey, bounds: { ...bounds, x: 80 } },
      registry,
    )!;
    expect(moved.floating).toMatchObject([
      { paneId: floated.floating[0]!.paneId, bounds: { x: 80 } },
    ]);
    const split = {
      kind: "split-resources",
      identityKey,
      edge: "bottom",
      targetPaneId: DEFAULT_RESOURCES_PANE_ID,
    } as const;
    expect(
      applyDockCommandToLayout(moved, { ...split, targetPaneId: "missing" }, registry),
    ).toBeNull();
    const docked = applyDockCommandToLayout(moved, split, registry)!;
    expect(docked.floating).toEqual([]);
    expect(docked.resources.root).toMatchObject({
      kind: "split",
      orientation: "vertical",
      first: { views: [FILE_A] },
      second: { views: [FILE_B] },
    });
  });

  it("floats a view out of a pane and docks it back without duplicating it", () => {
    const registry = createTestRegistry();
    const layout = layoutWithResources([FILE_A, FILE_B]);
    const floated = applyDockCommandToLayout(
      layout,
      { kind: "float-view", identityKey: FILE_B.identityKey },
      registry,
    );
    expect(resourcePanes(floated!.resources)[0]?.views.map((view) => view.identityKey)).toEqual([
      FILE_A.identityKey,
    ]);
    expect(floated?.floating.map((pane) => pane.viewGroup.views[0]?.identityKey)).toEqual([
      FILE_B.identityKey,
    ]);
    const docked = applyDockCommandToLayout(
      floated!,
      { kind: "dock-back", identityKey: FILE_B.identityKey },
      registry,
    );
    expect(docked?.floating).toEqual([]);
    expect(resourcePanes(docked!.resources)[0]?.views.map((view) => view.identityKey)).toEqual([
      FILE_A.identityKey,
      FILE_B.identityKey,
    ]);
  });
});
