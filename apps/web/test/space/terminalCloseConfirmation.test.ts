import { describe, expect, it } from "vite-plus/test";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { predictRemovedViewsForClose } from "~/space/connected-panel/terminalCloseConfirmation";
import { createViewRef } from "~/space/spaceLayout";
import { createSpaceStore } from "~/space/spaceStore";

describe("predictRemovedViewsForClose", () => {
  it("reports the terminal when closing its last remaining view", () => {
    const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
    try {
      const terminal = { kind: "terminal" as const, terminalId: "term-last" };
      store.addViewToResources(terminal);
      const ref = createViewRef(terminal);
      const removed = predictRemovedViewsForClose(
        store.getSnapshot(),
        "resources",
        ref.identityKey,
        0,
      );
      expect(removed.map((v) => v.identityKey)).toEqual([ref.identityKey]);
    } finally {
      store.dispose();
    }
  });

  it("reports only the closed terminal when sibling terminals exist in another pane", () => {
    const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
    try {
      const term1 = createViewRef({ kind: "terminal", terminalId: "term-1" });
      const term2 = createViewRef({ kind: "terminal", terminalId: "term-2" });
      store.updateSavedLayout((layout) => ({
        ...layout,
        resources: {
          ...layout.resources,
          collapsed: false,
          root: {
            kind: "split",
            id: "split-sibling",
            orientation: "horizontal",
            ratio: 0.5,
            first: { kind: "pane", id: "p1", views: [term1], activeKey: term1.identityKey },
            second: { kind: "pane", id: "p2", views: [term2], activeKey: term2.identityKey },
          },
        },
      }));
      const removed = predictRemovedViewsForClose(
        store.getSnapshot(),
        "resources",
        term1.identityKey,
        0,
      );
      expect(removed.map((v) => v.identityKey)).toEqual([term1.identityKey]);
    } finally {
      store.dispose();
    }
  });

  it("reports nothing when closing a temporary focus layer reveals the same terminal underneath", () => {
    const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
    try {
      const terminal = { kind: "terminal" as const, terminalId: "term-focus" };
      store.addViewToResources(terminal);
      store.openFocusMode(terminal);
      const ref = createViewRef(terminal);
      const removed = predictRemovedViewsForClose(
        store.getSnapshot(),
        "resources",
        ref.identityKey,
        0,
      );
      expect(removed).toEqual([]);
    } finally {
      store.dispose();
    }
  });
});
