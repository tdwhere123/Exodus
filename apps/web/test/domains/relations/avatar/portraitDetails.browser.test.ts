import { BUILT_IN_BOT_PORTRAIT_IDS, parseBotLook } from "@exodus/contracts/bot";
import { expect, it } from "vite-plus/test";

import { loadActivities, paintActivity } from "~/assets/avatars/portraitActions";
import { paintHeadwear } from "~/assets/avatars/portraitHeadwear";
import { paintJewelry } from "~/assets/avatars/portraitJewelry";
import { paintLife } from "~/assets/avatars/pastimes/portraitLife";
import { armJoints, contact } from "~/assets/avatars/pastimes/portraitRig";
import { drawPortraitDetails } from "~/assets/avatars/portraitDetails";

function portraitCanvas() {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 400;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.scale(0.5, 0.5);
  return ctx;
}

function hasInk(ctx: CanvasRenderingContext2D, x = 0, y = 0, w = 320, h = 400) {
  return ctx.getImageData(x, y, w, h).data.some((v) => v > 0);
}

it("preserves the opening pose when only colour or activity changes", () => {
  const ctx = portraitCanvas();
  for (const id of BUILT_IN_BOT_PORTRAIT_IDS) {
    drawPortraitDetails(
      ctx,
      { ...parseBotLook(id)!, hairColor: 1, color: 2, skin: 1, habit: 3 },
      24,
    );
  }
  expect(hasInk(ctx)).toBe(false);
});

it("registers each independent option on every portrait and restores the caller's crop", () => {
  const ctx = portraitCanvas();
  ctx.translate(-12, -24);
  const transform = ctx.getTransform().toString();
  for (const id of BUILT_IN_BOT_PORTRAIT_IDS) {
    const look = parseBotLook(id)!;
    for (const option of [{ accessories: 1 }, { accessories: 2 }, { accessories: 4 }]) {
      ctx.clearRect(12, 24, 640, 800);
      drawPortraitDetails(ctx, { ...look, ...option }, 96);
      expect(ctx.getTransform().toString()).toBe(transform);
      expect(hasInk(ctx), id).toBe(true);
    }
  }
});

it("moves Mira's spectacles from the book to the viewer independently of her brooch", () => {
  const ctx = portraitCanvas();
  const mira = { ...parseBotLook("mira")!, accessories: 3 };
  drawPortraitDetails(ctx, mira, 1);
  expect(hasInk(ctx, 234, 140, 8, 34)).toBe(true);
  expect(hasInk(ctx, 112, 104, 15, 27)).toBe(false);
  expect(hasInk(ctx, 220, 273, 10, 10)).toBe(true);

  ctx.clearRect(0, 0, 640, 800);
  drawPortraitDetails(ctx, mira, 60);
  expect(hasInk(ctx, 234, 140, 8, 34)).toBe(false);
  expect(hasInk(ctx, 112, 104, 15, 27)).toBe(true);
  expect(hasInk(ctx, 206, 273, 10, 10)).toBe(true);
});

it("fastens Hugo's clip to his lapel and Nila's to her hair", () => {
  const ctx = portraitCanvas();
  drawPortraitDetails(ctx, { ...parseBotLook("hugo")!, accessories: 4 }, 32.5);
  expect(hasInk(ctx, 0, 0, 320, 180)).toBe(false);
  expect(hasInk(ctx, 180, 224, 80, 70)).toBe(true);
  ctx.clearRect(0, 0, 640, 800);
  drawPortraitDetails(ctx, { ...parseBotLook("nila")!, accessories: 4 }, 32.5);
  expect(hasInk(ctx, 0, 0, 320, 180)).toBe(true);
  expect(hasInk(ctx, 0, 180, 320, 220)).toBe(false);
});

it("renders each activity with distinct moving hands and props on the body rig", async () => {
  const sheet = await loadActivities();
  const ctx = portraitCanvas();
  ctx.resetTransform();
  const gestures = new Set<string>();
  for (let habit = 1; habit <= 8; habit++) {
    const look = { ...parseBotLook("mira")!, habit };
    ctx.clearRect(0, 0, 320, 400);
    paintActivity(ctx, look, 1, sheet, true);
    const opening = ctx.canvas.toDataURL();
    ctx.clearRect(0, 0, 320, 400);
    paintActivity(ctx, look, 60, sheet, true);
    expect(hasInk(ctx, 64, 260, 192, 140)).toBe(true);
    const facing = ctx.canvas.toDataURL();
    expect(facing !== opening).toBe(true);
    gestures.add(facing);
  }
  expect(gestures.size).toBe(8);
});

it("retains the individual head contours across all 120 poses and draws a full outfit beneath them", async () => {
  const sheet = await loadActivities();
  const ctx = portraitCanvas();
  ctx.resetTransform();
  for (const id of BUILT_IN_BOT_PORTRAIT_IDS) {
    expect(sheet.limits[id]).toHaveLength(120);
    expect(sheet.limits[id].every((row) => row.length === 320 && row[160]! > 200)).toBe(true);
    for (const outfit of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]) {
      ctx.clearRect(0, 0, 320, 400);
      paintActivity(ctx, { ...parseBotLook(id)!, outfit, habit: 2 }, 60, sheet, false);
      expect(hasInk(ctx, 140, 200, 40, 115), id).toBe(true);
      expect(hasInk(ctx, 120, 0, 80, 110), id).toBe(false);
    }
  }
});

it("tracks the hair variations and suppresses unsupported facial hair", () => {
  const ctx = portraitCanvas();
  ctx.resetTransform();
  for (const id of BUILT_IN_BOT_PORTRAIT_IDS) {
    for (const hair of [1, 2, 3]) {
      ctx.clearRect(0, 0, 320, 400);
      paintHeadwear(ctx, { ...parseBotLook(id)!, hair }, 38);
      expect(hasInk(ctx, 0, 0, 320, 190), id).toBe(true);
    }
  }
  for (const id of ["mira", "ada", "clara", "lan", "nila", "xi"]) {
    ctx.clearRect(0, 0, 320, 400);
    paintJewelry(ctx, { ...parseBotLook(id)!, beard: 1 }, 60);
    expect(hasInk(ctx), id).toBe(false);
  }
});

it("animates nine distinct foregrounds while preserving the three original gestures and older looks", () => {
  const ctx = portraitCanvas();
  ctx.resetTransform();
  const all = new Set<string>();
  for (const id of BUILT_IN_BOT_PORTRAIT_IDS) {
    const look = parseBotLook(id)!;
    ctx.clearRect(0, 0, 320, 400);
    paintLife(ctx, { ...look, habit: 3 }, 28);
    paintLife(ctx, { ...look, outfit: 8 }, 28);
    expect(hasInk(ctx), id).toBe(false);
    paintLife(ctx, look, 10);
    if (["mira", "clara", "xi"].includes(id)) {
      expect(hasInk(ctx), id).toBe(false);
      continue;
    }
    expect(hasInk(ctx), id).toBe(true);
    const first = ctx.canvas.toDataURL();
    all.add(first);
    ctx.clearRect(0, 0, 320, 400);
    paintLife(ctx, look, 60);
    expect(hasInk(ctx), id).toBe(true);
    expect(first !== ctx.canvas.toDataURL(), id).toBe(true);
    expect(ctx.getTransform().isIdentity).toBe(true);
  }
  expect(all.size).toBe(9);
});

it("removes the old hanging sleeves below each bent elbow before drawing the new gesture", () => {
  const ctx = portraitCanvas();
  ctx.resetTransform();
  // Simulate the silhouette baked into the original turn. Leaving a sleeve
  // below a lifted elbow reads as a third arm, even without a second hand.
  for (const id of ["noah", "ren", "ada", "finn", "ellis", "lan", "hugo"]) {
    const look = parseBotLook(id)!;
    const rightOnly = id === "lan" || id === "hugo";
    for (const outfit of [0, 17, 18]) {
      for (const frame of [1, 24, 30, 36, 43, 60, 95, 96]) {
        ctx.clearRect(0, 0, 320, 400);
        ctx.fillRect(28, 255, 270, 145);
        paintLife(ctx, { ...look, outfit }, frame);
        const pose = [id, outfit, frame].join("/");
        expect(hasInk(ctx, 40, 394, 3, 3), pose).toBe(rightOnly);
        if (id !== "noah") expect(hasInk(ctx, 284, 394, 3, 3), pose).toBe(false);
        expect(hasInk(ctx, 148, 378, 16, 16), pose).toBe(true);
      }
    }
  }
});

it("keeps the length of each upper arm through the turn and carries both wrists with it", () => {
  for (const id of ["finn", "ellis", "ren", "ada", "noah", "lan", "hugo"]) {
    const lengths: number[] = [];
    for (const side of ["left", "right"] as const) {
      const first = armJoints(id, 1, side);
      let last = first;
      let maxStep = 0;
      let travel = 0;
      for (let frame = 1; frame <= 96; frame++) {
        const p = armJoints(id, frame, side);
        lengths.push(Math.hypot(p.ex - p.sx, p.ey - p.sy, p.depth));
        travel = Math.max(travel, Math.hypot(first.sx - p.sx, first.sy - p.sy));
        maxStep = Math.max(
          maxStep,
          Math.hypot(last.ex - p.ex, last.ey - p.ey),
          Math.hypot(last.wx - p.wx, last.wy - p.wy),
          Math.hypot(last.hx - p.hx, last.hy - p.hy),
        );
        last = p;
      }
      expect(travel, id).toBeGreaterThan(3);
      expect(maxStep, id).toBeLessThan(20);
    }
    // The track is quantised to quarter-pixels, including the depth component.
    expect(Math.max(...lengths) - Math.min(...lengths), id).toBeLessThan(1);
  }
});

it("carries the kitten and bird smoothly across all 96 frames, including a change of leading fingertip", () => {
  for (const id of ["arun", "nila"] as const) {
    const first = contact(id, 1);
    let last = first;
    let travel = 0;
    for (let frame = 2; frame <= 96; frame++) {
      const perch = contact(id, frame);
      const step = Math.hypot(perch.x - last.x, perch.y - last.y);
      expect(step, `${id} at frame ${frame}`).toBeLessThan(2);
      travel = Math.max(travel, Math.hypot(perch.x - first.x, perch.y - first.y));
      last = perch;
    }
    expect(travel, id).toBeGreaterThan(3);
  }
});
