import { ConversationId, ProjectId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  applyInlineSelection,
  fileLabel,
  fileResourceForPath,
  lineRangeForOffsets,
  locateExcerpt,
  selectionFromOffer,
  spanFromOffsets,
  spanFromPlainText,
} from "~/domains/interaction/selection/inlineSelection";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import {
  createDefaultSpaceLayout,
  createPaneNode,
  createViewRef,
  DEFAULT_RESOURCES_PANE_ID,
  withComposerSlot,
} from "~/space/spaceLayout";

const conversationId = ConversationId.make("main-alex");
const projectId = ProjectId.make("research");

describe("inline selection", () => {
  it("counts source lines for a real excerpt", () => {
    const text = "alpha\r\nbeta\r\ngamma";
    expect(lineRangeForOffsets(text, 7, 11)).toEqual({ startLine: 2, endLine: 2 });
    expect(spanFromOffsets(text, 7, 11)).toEqual({
      excerpt: "beta",
      startLine: 2,
      endLine: 2,
    });
    expect(spanFromOffsets(text, 0, 0)).toBeNull();
    expect(spanFromOffsets("  \n", 0, 2)).toBeNull();
  });

  it("locates a rendered excerpt back in the source", () => {
    const source = "intro\nexport const value = 1;\ntrailing";
    expect(locateExcerpt(source, "export const value = 1;")).toEqual({
      excerpt: "export const value = 1;",
      startLine: 2,
      endLine: 2,
    });
    expect(locateExcerpt(source, "   ")).toBeNull();
    expect(spanFromPlainText("one\ntwo", 4)).toEqual({
      excerpt: "one\ntwo",
      startLine: 4,
      endLine: 5,
    });
  });

  it("builds a file chip from the open project file and keeps the explicit target", () => {
    const layout = createDefaultSpaceLayout();
    const view = createViewRef({ kind: "file", projectId, path: "src/app.ts" });
    const withFile = {
      ...layout,
      resources: {
        ...layout.resources,
        root: createPaneNode(DEFAULT_RESOURCES_PANE_ID, {
          views: [view],
          activeKey: view.identityKey,
        }),
      },
    };
    expect(fileLabel("src/app.ts")).toBe("app.ts");
    expect(fileResourceForPath(withFile, "src/app.ts")?.path).toBe("src/app.ts");
    const selection = selectionFromOffer(
      {
        kind: "file",
        path: "src/app.ts",
        label: "app.ts",
        excerpt: "export const value = 1;",
        startLine: 2,
        endLine: 2,
      },
      withFile,
    );
    expect(selection).toMatchObject({
      label: "app.ts",
      excerpt: "export const value = 1;",
      range: { startLine: 2, endLine: 2 },
      resource: { kind: "file", path: "src/app.ts" },
    });

    const store = createInteractionTargetStore({ storage: null });
    store.setExplicitTarget({ conversationId }, "user-select");
    store.setDraftText(conversationId, "unsent note");
    const setTarget = vi.spyOn(store, "setExplicitTarget");
    expect(selection && applyInlineSelection(store, selection)).toBe(true);
    expect(setTarget).not.toHaveBeenCalled();
    expect(store.getActiveTarget()).toEqual({ conversationId });
    expect(store.getDraft(conversationId)?.text).toBe("unsent note");
    expect(store.getDraft(conversationId)?.selection?.excerpt).toBe("export const value = 1;");
  });

  it("builds a message chip without a file project and refuses when no target is selected", () => {
    const selection = selectionFromOffer(
      {
        kind: "message",
        conversationId,
        anchor: "turn-9",
        label: "Message turn-9",
        excerpt: "hello from the timeline",
        startLine: 1,
        endLine: 1,
      },
      createDefaultSpaceLayout(),
    );
    expect(selection?.resource).toEqual({ kind: "conversation", conversationId });
    const store = createInteractionTargetStore({ storage: null });
    expect(selection && applyInlineSelection(store, selection)).toBe(false);
    expect(store.getDraft(conversationId)).toBeUndefined();
  });

  it("leaves composer placement off the draft record", () => {
    const layout = withComposerSlot(createDefaultSpaceLayout(), {
      mode: "floating",
      floatingBounds: { x: 12, y: 16, width: 480, height: 280 },
    });
    expect(layout.composer.mode).toBe("floating");
    expect(createDefaultSpaceLayout().composer).toEqual({ mode: "docked" });
  });
});
