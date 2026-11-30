import type { ConversationId, ProjectId } from "@exodus/contracts/protocol/identity";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { describe, expect, it } from "vite-plus/test";

import { ChatCircle, File, GitBranch, TerminalWindow } from "~/ui/icons";
import {
  createDefaultSpaceLayout,
  createViewRef,
  DEFAULT_RESOURCES_PANE_ID,
  SECONDARY_RESOURCES_PANE_ID,
  type SpaceLayout,
} from "~/space/spaceLayout";
import { createViewRegistry, defineViewManifest } from "~/space/viewRegistry";
import {
  applyDockCommandToLayout,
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

function layoutWithResources(
  pane0Views: readonly (typeof FILE_A)[],
  pane1Views?: readonly (typeof FILE_A)[],
): SpaceLayout {
  const base = createDefaultSpaceLayout();
  return {
    ...base,
    resources: {
      ...base.resources,
      collapsed: false,
      panes: pane1Views
        ? [
            {
              id: DEFAULT_RESOURCES_PANE_ID,
              views: pane0Views,
              activeKey: pane0Views[0]?.identityKey ?? null,
            },
            {
              id: SECONDARY_RESOURCES_PANE_ID,
              views: pane1Views,
              activeKey: pane1Views[0]?.identityKey ?? null,
            },
          ]
        : [
            {
              id: DEFAULT_RESOURCES_PANE_ID,
              views: pane0Views,
              activeKey: pane0Views[0]?.identityKey ?? null,
            },
          ],
    },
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
      kind: "resources-pane-0-tabs",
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
    expect(entered?.kind).toBe("resources-pane-0-tabs");
    expect(entered?.insertIndex).toBe(1);

    // Drifting out to 38px stays magnetically locked (<= 44px release threshold).
    const held = hitTestDockZones({ x: 590, y: 110 }, [zone], entered);
    expect(held?.kind).toBe("resources-pane-0-tabs");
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
          kind: "resources-pane-0-tabs",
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
  it("keeps the visual file group together when it moves past an unrelated tab", () => {
    const registry = createTestRegistry();
    const layout = layoutWithResources([FILE_A, GIT_VIEW, FILE_B]);
    const source = { container: "resources", paneIndex: 0 } as const;
    const rect = { left: 0, top: 0, width: 300, height: 32 };
    const command = resolveDockCommandFromHit(
      FILE_B,
      source,
      {
        kind: "resources-pane-0-tabs",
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
    expect(reordered?.resources.panes[0].views).toEqual([GIT_VIEW, FILE_A, FILE_B]);
    expect(
      getDockMoveActions(FILE_B, source, layout, registry).find(
        (action) => action.id === "move-tab-later",
      )?.command,
    ).toEqual(command);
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
    expect(reordered?.resources.panes[0].views.map((view) => view.identityKey)).toEqual([
      FILE_B.identityKey,
      FILE_C.identityKey,
      FILE_A.identityKey,
    ]);

    const hitCommand = resolveDockCommandFromHit(
      FILE_A,
      { container: "resources", paneIndex: 0 },
      {
        kind: "resources-pane-0-tabs",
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
    expect(moved?.resources.panes[0].views.map((v) => v.identityKey)).toEqual([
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

  it("caps resources at 2 panes and auto-collapses the 2nd pane back to 1 when emptied", () => {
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
    expect(split?.resources.panes).toHaveLength(2);
    expect(split?.resources.splitOrientation).toBe("vertical");
    expect(split?.resources.panes[0].views.map((v) => v.identityKey)).toEqual([FILE_A.identityKey]);
    expect(split?.resources.panes[1]?.views.map((v) => v.identityKey)).toEqual([
      GIT_VIEW.identityKey,
    ]);

    // Attempting to split pane 1 into a 3rd pane is rejected (capped at 2 panes).
    expect(
      applyDockCommandToLayout(
        split!,
        { kind: "split-resources", identityKey: GIT_VIEW.identityKey, orientation: "horizontal" },
        registry,
      ),
    ).toBeNull();
    expect(
      applyDockCommandToLayout(
        layoutWithResources([FILE_A, FILE_B], [GIT_VIEW]),
        { kind: "split-resources", identityKey: FILE_B.identityKey, orientation: "horizontal" },
        registry,
      ),
    ).toBeNull();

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
    expect(merged?.resources.panes).toHaveLength(1);
    expect(merged?.resources.panes[0].views.map((v) => v.identityKey)).toEqual([
      FILE_A.identityKey,
    ]);
    expect(merged?.resources.collapsed).toBe(false);
  });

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
      "close",
    ]);
  });
});
