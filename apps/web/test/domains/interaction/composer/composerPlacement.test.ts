import { ConversationId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import {
  composerSurfaceVisibility,
  initialComposerFloatingBounds,
  moveComposer,
  setComposerMode,
} from "~/domains/interaction/composer/placement/composerPlacement";
import {
  computeRadialPositions,
  computeRadialSector,
} from "~/domains/interaction/composer/placement/StaggeredRadialBotMenu";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { createSpaceStore } from "~/space/spaceStore";

const conversationId = ConversationId.make("main-alex");

describe("composer placement", () => {
  it("centers the initial floating editor without clipping a narrow viewport", () => {
    expect(initialComposerFloatingBounds(1440)).toMatchObject({ x: 460, width: 520 });
    expect(initialComposerFloatingBounds(400)).toMatchObject({ x: 8, width: 384 });
  });
  it("keeps one editor for the explicit target and hides the other surface", () => {
    expect(
      composerSurfaceVisibility({
        placement: "dock",
        mode: "docked",
        followsExplicitTarget: true,
      }),
    ).toBe("editor");
    expect(
      composerSurfaceVisibility({
        placement: "dock",
        mode: "floating",
        followsExplicitTarget: true,
      }),
    ).toBe("restore");
    expect(
      composerSurfaceVisibility({
        placement: "float",
        mode: "floating",
        followsExplicitTarget: true,
      }),
    ).toBe("editor");
    expect(
      composerSurfaceVisibility({
        placement: "float",
        mode: "docked",
        followsExplicitTarget: true,
      }),
    ).toBe("hidden");
    expect(
      composerSurfaceVisibility({
        placement: "dock",
        mode: "floating",
        followsExplicitTarget: false,
      }),
    ).toBe("editor");
  });

  it("moves the saved slot without touching the target draft", () => {
    const space = createSpaceStore({ storage: null });
    const interaction = createInteractionTargetStore({ storage: null });
    interaction.setExplicitTarget({ conversationId }, "user-select");
    interaction.setDraftText(conversationId, "unsent note");
    interaction.addDraftAttachment(conversationId, {
      id: "notes",
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 12,
    });

    setComposerMode("floating", space);
    expect(space.getSnapshot().effectiveLayout.composer).toMatchObject({ mode: "floating" });
    moveComposer({ x: 20, y: 24, width: 500, height: 300 }, { width: 1200, height: 800 }, space);
    expect(space.getSnapshot().effectiveLayout.composer.floatingBounds).toMatchObject({
      x: 20,
      y: 24,
    });
    setComposerMode("docked", space);
    expect(space.getSnapshot().effectiveLayout.composer.mode).toBe("docked");
    expect(space.getSnapshot().effectiveLayout.composer.floatingBounds).toMatchObject({
      x: 20,
      y: 24,
    });
    expect(interaction.getActiveTarget()).toEqual({ conversationId });
    expect(interaction.getDraft(conversationId)?.text).toBe("unsent note");
    expect(interaction.getDraft(conversationId)?.attachments).toHaveLength(1);
  });

  it("keeps the explicit target when another space uses a different composer mode", () => {
    const interaction = createInteractionTargetStore({ storage: null });
    interaction.setExplicitTarget({ conversationId }, "user-select");
    interaction.setDraftText(conversationId, "unsent note");
    const store = createSpaceStore({ storage: null });
    const research = store.createSpace({ name: "Research", mode: "default" });
    setComposerMode("floating", store);
    const notes = store.createSpace({ name: "Notes", mode: "default" });
    expect(store.getSnapshot().effectiveLayout.composer.mode).toBe("docked");
    store.switchSpace(research.id);
    expect(store.getSnapshot().effectiveLayout.composer.mode).toBe("floating");
    setComposerMode("docked", store);
    store.switchSpace(notes.id);
    setComposerMode("floating", store);
    expect(store.getSnapshot().effectiveLayout.composer.mode).toBe("floating");
    store.switchSpace(research.id);
    expect(store.getSnapshot().effectiveLayout.composer.mode).toBe("docked");
    expect(interaction.getActiveTarget()).toEqual({ conversationId });
    expect(interaction.getDraft(conversationId)?.text).toBe("unsent note");
  });

  it("computes edge-aware staggered radial Bot switcher sectors and arrival offsets", () => {
    expect(computeRadialSector(1100, 680, 1280, 800)).toEqual({ startDeg: 185, endDeg: 280 });
    expect(computeRadialSector(120, 680, 1280, 800)).toEqual({ startDeg: 260, endDeg: 355 });
    expect(computeRadialSector(1100, 120, 1280, 800)).toEqual({ startDeg: 100, endDeg: 195 });
    const positions = computeRadialPositions(4, 185, 280);
    expect(positions).toHaveLength(4);
    // Arrival origin sits outside the target ring so nodes spring inward cleanly.
    for (const pos of positions) {
      expect(Math.hypot(pos.ox, pos.oy)).toBeGreaterThan(Math.hypot(pos.tx, pos.ty));
    }
  });
});
