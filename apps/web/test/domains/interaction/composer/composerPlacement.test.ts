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
import {
  createDefaultSpaceLayout,
  DEFAULT_COMPOSER_FLOATING_BOUNDS,
  withComposerSlot,
  type ComposerSlotLayout,
  type SpaceLayout,
} from "~/space/spaceLayout";
import type { SpaceStore } from "~/space/spaceStore";

const conversationId = ConversationId.make("main-alex");

function memorySpace(initial: ComposerSlotLayout) {
  let composer = initial;
  const listeners = new Set<() => void>();
  const layout = (): SpaceLayout => withComposerSlot(createDefaultSpaceLayout(), composer);
  const store = {
    getSnapshot: () => ({ activeSpace: { saved: layout() } }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    updateSavedLayout: (updater: (current: SpaceLayout) => SpaceLayout) => {
      const next = updater(layout());
      composer = next.composer;
      for (const listener of listeners) listener();
    },
  };
  return { store: store as unknown as SpaceStore, read: () => composer };
}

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
    const space = memorySpace({ mode: "docked" });
    const interaction = createInteractionTargetStore({ storage: null });
    interaction.setExplicitTarget({ conversationId }, "user-select");
    interaction.setDraftText(conversationId, "unsent note");
    interaction.addDraftAttachment(conversationId, {
      id: "notes",
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 12,
    });

    setComposerMode("floating", space.store);
    expect(space.read()).toMatchObject({ mode: "floating" });
    moveComposer(
      { x: 20, y: 24, width: 500, height: 300 },
      { width: 1200, height: 800 },
      space.store,
    );
    expect(space.read().floatingBounds).toMatchObject({ x: 20, y: 24 });
    setComposerMode("docked", space.store);
    expect(space.read().mode).toBe("docked");
    expect(space.read().floatingBounds).toMatchObject({ x: 20, y: 24 });
    expect(interaction.getActiveTarget()).toEqual({ conversationId });
    expect(interaction.getDraft(conversationId)?.text).toBe("unsent note");
    expect(interaction.getDraft(conversationId)?.attachments).toHaveLength(1);
  });

  it("keeps the explicit target when another space uses a different composer mode", () => {
    const interaction = createInteractionTargetStore({ storage: null });
    interaction.setExplicitTarget({ conversationId }, "user-select");
    interaction.setDraftText(conversationId, "unsent note");
    const layouts = {
      research: withComposerSlot(createDefaultSpaceLayout(), {
        mode: "floating",
        floatingBounds: DEFAULT_COMPOSER_FLOATING_BOUNDS,
      }),
      notes: withComposerSlot(createDefaultSpaceLayout(), { mode: "docked" }),
    };
    let active: keyof typeof layouts = "research";
    const listeners = new Set<() => void>();
    const store = {
      getSnapshot: () => ({ activeSpace: { saved: layouts[active] } }),
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      updateSavedLayout: (updater: (current: SpaceLayout) => SpaceLayout) => {
        layouts[active] = updater(layouts[active]);
        for (const listener of listeners) listener();
      },
    } as unknown as SpaceStore;

    setComposerMode("docked", store);
    expect(layouts.research.composer.mode).toBe("docked");
    expect(layouts.notes.composer.mode).toBe("docked");
    active = "notes";
    setComposerMode("floating", store);
    expect(layouts.notes.composer.mode).toBe("floating");
    expect(layouts.research.composer.mode).toBe("docked");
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
