import { ConversationId, EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  applyInlineSelection,
  fileLabel,
  fileResourceAtSelection,
  fileResourceForPath,
  lineRangeForOffsets,
  locateExcerpt,
  selectionFromOffer,
  selectionTarget,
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
const space = { activeSpaceId: "reading", viewConversationId: null };
const captured = { spaceId: space.activeSpaceId, conversationId, session: undefined };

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
    expect(
      selection &&
        applyInlineSelection(store, selection, { ...space, activeSpaceId: "other" }, captured),
    ).toBe(false);
    expect(store.getDraft(conversationId)?.selection ?? null).toBeNull();
    expect(selection && applyInlineSelection(store, selection, space, captured)).toBe(true);
    expect(setTarget).not.toHaveBeenCalled();
    expect(store.getActiveTarget()).toEqual({ conversationId });
    expect(store.getDraft(conversationId)?.text).toBe("unsent note");
    expect(store.getDraft(conversationId)?.selection?.excerpt).toBe("export const value = 1;");
    const owner = {
      environmentId: EnvironmentId.make("host"),
      localSubjectId: "owner",
      canSend: true,
    };
    store.setSession(owner);
    const origin = selectionTarget(space, store)!;
    store.setSession({ ...owner, localSubjectId: "other" });
    store.setExplicitTarget({ conversationId }, "user-select");
    expect(selection && applyInlineSelection(store, selection, space, origin)).toBe(false);
    expect(store.getDraft(conversationId)).toBeUndefined();
  });

  it("stamps project B when the same path is open in two projects", () => {
    const projectA = ProjectId.make("alpha");
    const projectB = ProjectId.make("beta");
    const viewA = createViewRef({ kind: "file", projectId: projectA, path: "src/app.ts" });
    const viewB = createViewRef({ kind: "file", projectId: projectB, path: "src/app.ts" });
    const base = createDefaultSpaceLayout();
    const layout = {
      ...base,
      resources: {
        ...base.resources,
        root: {
          kind: "split" as const,
          id: "split-projects",
          orientation: "horizontal" as const,
          ratio: 0.5,
          first: createPaneNode("pane-a", { views: [viewA], activeKey: viewA.identityKey }),
          second: createPaneNode("pane-b", { views: [viewB], activeKey: viewB.identityKey }),
        },
      },
    };

    expect(fileResourceForPath(layout, "src/app.ts")).toBeNull();
    expect(fileResourceAtSelection(layout, "src/app.ts", "pane-a")?.projectId).toBe(projectA);
    expect(fileResourceAtSelection(layout, "src/app.ts", "pane-b")).toMatchObject({
      kind: "file",
      projectId: projectB,
      path: "src/app.ts",
    });
    expect(
      selectionFromOffer(
        {
          kind: "file",
          path: "src/app.ts",
          label: "app.ts",
          excerpt: "beta excerpt",
          startLine: 3,
          endLine: 3,
        },
        layout,
      ),
    ).toBeNull();

    const selection = selectionFromOffer(
      {
        kind: "file",
        path: "src/app.ts",
        projectId: projectB,
        paneId: "pane-b",
        label: "app.ts",
        excerpt: "beta excerpt",
        startLine: 3,
        endLine: 3,
      },
      layout,
    );
    expect(selection).toMatchObject({
      excerpt: "beta excerpt",
      range: { startLine: 3, endLine: 3 },
      resource: { kind: "file", projectId: projectB, path: "src/app.ts" },
    });

    const store = createInteractionTargetStore({ storage: null });
    store.setExplicitTarget({ conversationId }, "user-select");
    expect(selection && applyInlineSelection(store, selection, space, captured)).toBe(true);
    expect(store.getActiveTarget()).toEqual({ conversationId });
    expect(store.getDraft(conversationId)?.selection).toMatchObject({
      excerpt: "beta excerpt",
      resource: { kind: "file", projectId: projectB, path: "src/app.ts" },
    });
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
    expect(selection?.messageAnchor).toBe("turn-9");
    const store = createInteractionTargetStore({ storage: null });
    expect(selection && applyInlineSelection(store, selection, space, captured)).toBe(false);
    expect(store.getDraft(conversationId)).toBeUndefined();
  });

  it("keeps the message anchor without inventing a range for transformed text", () => {
    const selection = selectionFromOffer(
      {
        kind: "message",
        conversationId,
        anchor: "turn-12",
        label: "Assistant message",
        excerpt: "Rendered quotation",
      },
      createDefaultSpaceLayout(),
    );
    expect(selection?.messageAnchor).toBe("turn-12");
    expect(selection?.excerpt).toBe("Rendered quotation");
    expect(selection?.range).toBeUndefined();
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
