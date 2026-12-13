import { ProjectId } from "@exodus/contracts/protocol/identity";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_KEEP_ALIVE_WARM_LRU_LIMIT,
  KEEP_ALIVE_IDLE_TTL_MS,
  KEEP_ALIVE_WARM_LRU_LIMITS,
  resolveKeepAlivePlacements,
  resolveViewLifecycleState,
  useRetainedKeepAliveKeys,
} from "~/space/KeepAliveViewHost";
import {
  createDefaultSpaceLayout,
  createPaneNode,
  createViewRef,
  DEFAULT_FLOATING_BOUNDS,
  floatingOutletSlot,
  resourceOutletSlot,
  type LayoutNode,
  type SpaceLayout,
} from "~/space/spaceLayout";
import type { SpaceStoreSnapshot } from "~/space/spaceStore";
import { createViewRegistry, defineViewManifest } from "~/space/viewRegistry";
import { File } from "~/ui/icons";

const file = (path: string) =>
  createViewRef({ kind: "file", projectId: ProjectId.make("project:test"), path });
const anchor = file("anchor.md");
const inactiveActivity = file("inactive-activity.md");
const firstTab = file("first-tab.md");
const selectedTab = file("selected-tab.md");
const floatingTab = file("floating-tab.md");
const floatingOtherTab = file("floating-other.md");
const siblingViews = Array.from({ length: 4 }, (_, index) => file("sibling-" + index + ".md"));

function inputFixture(minimized = false) {
  const panes = [
    createPaneNode("empty-pane"),
    createPaneNode("selected-pane", {
      views: [firstTab, selectedTab],
      activeKey: selectedTab.identityKey,
    }),
    ...siblingViews.map((view, index) =>
      createPaneNode("sibling-" + index, { views: [view], activeKey: null }),
    ),
  ];
  const resourcesRoot = panes.slice(1).reduce<LayoutNode>(
    (first, second, index) => ({
      kind: "split",
      id: "split-" + index,
      orientation: "horizontal",
      ratio: 0.5,
      first,
      second,
    }),
    panes[0]!,
  );
  let rootReads = 0;
  const base = createDefaultSpaceLayout();
  const layout: SpaceLayout = {
    ...base,
    activity: {
      ...base.activity,
      extras: { views: [inactiveActivity], activeKey: null },
    },
    resources: {
      collapsed: true,
      preferredWidthPx: 480,
      get root() {
        rootReads++;
        return resourcesRoot;
      },
    },
    floating: [
      {
        paneId: "floating",
        viewGroup: { views: [floatingOtherTab, floatingTab], activeKey: floatingTab.identityKey },
        bounds: DEFAULT_FLOATING_BOUNDS,
        zIndex: 1,
        pinned: false,
        minimized,
      },
    ],
  };
  const activeSpace = { id: "default", name: "Default", isDefault: true, saved: layout };
  const snapshot: SpaceStoreSnapshot = {
    spaces: [activeSpace],
    activeSpaceId: activeSpace.id,
    activeSpace,
    temporaryStack: [],
    temporaryStacksBySpaceId: new Map(),
    effectiveLayout: layout,
    effectivePresentation: "focus",
    viewConversationId: null,
    viewAvailabilityOverrides: {},
    revision: 1,
    layoutConflict: null,
    localRecovery: null,
    localRecoveries: [],
    heldRecoveryId: null,
    layoutRecoveryFeedback: null,
    layoutSync: "synced",
  };
  return { snapshot, rootReads: () => rootReads };
}

describe("Space KeepAlive group selection", () => {
  it("resolves six resource panes once per placement, preserving focus and minimized visibility", () => {
    const focusOutlet = {} as HTMLElement;
    const floatOutlet = {} as HTMLElement;
    for (const minimized of [false, true]) {
      const { snapshot, rootReads } = inputFixture(minimized);
      const placements = resolveKeepAlivePlacements({
        snapshot,
        anchorViewRef: anchor,
        activeActivityView: anchor,
        outlets: new Map([
          [resourceOutletSlot(1, "selected-pane"), focusOutlet],
          [floatingOutletSlot("floating"), floatOutlet],
        ]),
        effectivePresentation: "focus",
        retainedKeepAliveKeys: new Set([firstTab.identityKey, floatingOtherTab.identityKey]),
        onFloatView: () => {},
      });
      const read = (key: string) => placements.find((entry) => entry.viewRef.identityKey === key);
      expect(read(anchor.identityKey)).toMatchObject({ visible: false, outlet: null });
      expect(read(inactiveActivity.identityKey)).toBeUndefined();
      expect(read(selectedTab.identityKey)).toMatchObject({
        visible: true,
        outlet: focusOutlet,
        container: "focus",
        onFloat: expect.any(Function),
      });
      expect(read(firstTab.identityKey)).toMatchObject({
        visible: false,
        outlet: null,
        container: "focus",
      });
      expect(read(siblingViews[0]!.identityKey)).toMatchObject({ visible: false, outlet: null });
      expect(read(floatingTab.identityKey)).toMatchObject({
        visible: !minimized,
        outlet: minimized ? null : floatOutlet,
        container: "resources",
      });
      expect(read(floatingTab.identityKey)?.viewRef).toBe(floatingTab);
      expect(read(floatingTab.identityKey)?.onFloat).toBeUndefined();
      expect(read(floatingOtherTab.identityKey)).toMatchObject({ visible: false, outlet: null });
      // Reading the root is what initiates a traversal; this is not a timing assertion.
      expect(rootReads()).toBe(1);
    }
  });

  it("walks resource panes once while retaining exact active selections and the primary anchor", () => {
    const { snapshot, rootReads } = inputFixture();
    const registry = createViewRegistry([
      defineViewManifest({
        kind: "file",
        domain: "files",
        title: (ref) => ref.path,
        icon: File,
        containers: ["activity", "resources", "focus"],
        identityKey: resourceRefIdentityKey,
        persistenceKey: resourceRefIdentityKey,
        keepAlive: true,
        load: async () => ({ default: () => null }),
        defaultEnabled: true,
        disableable: true,
      }),
    ]);
    function Probe() {
      const retained = useRetainedKeepAliveKeys(snapshot, registry, anchor);
      return encodeURIComponent(JSON.stringify([...retained]));
    }
    const markup = renderToStaticMarkup(createElement(Probe));
    expect(JSON.parse(decodeURIComponent(markup))).toEqual([
      anchor.identityKey,
      selectedTab.identityKey,
      ...siblingViews.map((view) => view.identityKey),
      floatingTab.identityKey,
    ]);
    expect(rootReads()).toBe(1);
  });

  it("drops disabled keepAlive views from retained keys and models all 5 lifecycle states", () => {
    const { snapshot } = inputFixture();
    const disabledSnapshot: SpaceStoreSnapshot = {
      ...snapshot,
      viewAvailabilityOverrides: { file: false },
    };
    const registry = createViewRegistry([
      defineViewManifest({
        kind: "file",
        domain: "files",
        title: (ref) => ref.path,
        icon: File,
        containers: ["activity", "resources", "focus"],
        identityKey: resourceRefIdentityKey,
        persistenceKey: resourceRefIdentityKey,
        keepAlive: true,
        load: async () => ({ default: () => null }),
        defaultEnabled: true,
        disableable: true,
      }),
    ]);
    function DisabledProbe() {
      const retained = useRetainedKeepAliveKeys(disabledSnapshot, registry, anchor);
      return encodeURIComponent(JSON.stringify([...retained]));
    }
    const markup = renderToStaticMarkup(createElement(DisabledProbe));
    expect(JSON.parse(decodeURIComponent(markup))).toEqual([]);

    expect(KEEP_ALIVE_WARM_LRU_LIMITS).toEqual({ conversation: 3, terminal: 2, preview: 1 });
    expect(DEFAULT_KEEP_ALIVE_WARM_LRU_LIMIT).toBe(2);
    expect(KEEP_ALIVE_IDLE_TTL_MS).toBe(5 * 60 * 1000);
    expect(
      resolveViewLifecycleState({
        disabled: true,
        mounted: true,
        visible: true,
        backgroundAlive: true,
      }),
    ).toBe("disabled");
    expect(
      resolveViewLifecycleState({
        disabled: false,
        mounted: true,
        visible: true,
        backgroundAlive: false,
      }),
    ).toBe("visible");
    expect(
      resolveViewLifecycleState({
        disabled: false,
        mounted: true,
        visible: false,
        backgroundAlive: false,
      }),
    ).toBe("hidden-warm");
    expect(
      resolveViewLifecycleState({
        disabled: false,
        mounted: false,
        visible: false,
        backgroundAlive: true,
      }),
    ).toBe("background-alive");
    expect(
      resolveViewLifecycleState({
        disabled: false,
        mounted: false,
        visible: false,
        backgroundAlive: false,
      }),
    ).toBe("unmounted-snapshotted");
  });
});
