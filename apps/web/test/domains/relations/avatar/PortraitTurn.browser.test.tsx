import { formatBotLook, normalizeBotLook, parseBotLook } from "@exodus/contracts/bot";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { act, render } from "../../../render";
import {
  resolvePaintedPortrait,
  portraitManifest,
} from "~/assets/avatars/painted/portraitFramePack";
import { loadPortraitImage, paintPortrait } from "~/assets/avatars/painted/paintPortrait";
import { motionManifest, motionClipUrl } from "~/assets/avatars/painted/portraitMotion";

it("renders a static authored portrait for all ten characters without playing animation", async () => {
  await page.viewport(1000, 900);
  using play = vi.spyOn(HTMLMediaElement.prototype, "play");
  await using screen = await render(
    <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
      {Object.keys(portraitManifest.characters).map((id) => (
        <NeighborAvatar key={id} avatar={id} name={id} size={120} gesture="interactive" />
      ))}
    </div>,
    { router: false },
  );
  await expect
    .poll(() => screen.container.querySelectorAll('[data-portrait-pack="painted-static"]').length)
    .toBe(10);
  const posters = Array.from(
    screen.container.querySelectorAll<HTMLImageElement>('[data-slot="painted-portrait-poster"]'),
  );
  await expect.poll(() => posters.every((img) => img.complete && img.naturalWidth > 0)).toBe(true);
  expect(screen.container.querySelectorAll("canvas, video").length).toBe(0);
  expect(play).not.toHaveBeenCalled();
});

it("keeps the selected combination in both compact and expanded views, and updates pigment and accessories", async () => {
  const base = normalizeBotLook(parseBotLook("mira")!);
  const look = {
    ...base,
    hair: 3,
    outfit: 23,
    skin: 2,
    hairColor: 1,
    color: 12,
    accessories: 1,
    frames: 1,
    ear: 3,
    hat: 1,
  };
  const view = (color: number) => (
    <div>
      <NeighborAvatar avatar={formatBotLook({ ...look, color })} name="Mira" size={38} />
      <NeighborAvatar
        avatar={formatBotLook({ ...look, color })}
        name="Mira"
        variant="half-body"
        size={160}
      />
    </div>
  );
  await using screen = await render(view(12), { router: false });
  await expect.poll(() => screen.container.querySelectorAll("canvas[data-ready]").length).toBe(2);
  const canvases = Array.from(screen.container.querySelectorAll<HTMLCanvasElement>("canvas"));
  expect(canvases[0]!.toDataURL()).toBe(canvases[1]!.toDataURL());
  const before = canvases[0]!.toDataURL();
  expect(canvases[0]!.getContext("2d")!.getImageData(0, 0, 1, 1).data[3]).toBe(0);
  await screen.rerender(view(11));
  await expect
    .poll(
      () =>
        canvases[0]!.toDataURL() !== before &&
        canvases[0]!.toDataURL() === canvases[1]!.toDataURL(),
    )
    .toBe(true);
  const exported = document.createElement("canvas");
  exported.width = exported.height = 512;
  await paintPortrait(resolvePaintedPortrait({ ...look, color: 11 })!, exported);
  expect(exported.toDataURL()).toBe(canvases[0]!.toDataURL());
});

it("plays the authored state in the island and cancels when the hairstyle or surface changes", async () => {
  const base = normalizeBotLook(parseBotLook("mira")!);
  const view = (hair: number, outfit: number) => (
    <NeighborAvatar
      avatar={formatBotLook({ ...base, hair, outfit })}
      name="Mira"
      size={160}
      surface="island"
      gesture="interactive"
      activity="thinking"
    />
  );
  await using screen = await render(view(0, 19), { router: false });
  const motion = () =>
    screen.container.querySelector<HTMLCanvasElement>('[data-slot="painted-portrait-motion"]');
  await expect
    .poll(() => motion()?.dataset.motionClip, { timeout: 10_000 })
    .toBe("mira-thinking.webp");
  await screen.rerender(view(3, 23));
  await expect.poll(() => motion()?.dataset.motionClip, { timeout: 10_000 }).toBe("blink");
  expect(motion()?.dataset.motionClip).not.toBe("mira-thinking.webp");
  // A passive location must not mount the playback canvas.
  await screen.rerender(
    <NeighborAvatar
      avatar={formatBotLook({ ...base, hair: 3, outfit: 23 })}
      name="Mira"
      size={160}
    />,
  );
  expect(motion()).toBeNull();
});

it("keeps the passive poster under reduced motion and suspends offscreen playback", async () => {
  const prior = document.documentElement.getAttribute("data-ex-reduced-motion");
  const view = (offscreen: boolean) => (
    <div style={{ position: "absolute", top: offscreen ? -1000 : 0 }}>
      <NeighborAvatar
        avatar="mira"
        name="Mira"
        size={160}
        surface="island"
        gesture="interactive"
        activity="thinking"
      />
    </div>
  );
  try {
    document.documentElement.setAttribute("data-ex-reduced-motion", "true");
    await using screen = await render(view(false), { router: false });
    const canvas = () =>
      screen.container.querySelector<HTMLCanvasElement>('[data-slot="painted-portrait-motion"]');
    expect(canvas()).toBeNull();
    await act(() => document.documentElement.removeAttribute("data-ex-reduced-motion"));
    await expect
      .poll(() => canvas()?.dataset.motionClip, { timeout: 10_000 })
      .toBe("mira-thinking.webp");
    await screen.rerender(view(true));
    await expect.poll(() => canvas()?.hasAttribute("data-motion-active")).toBe(false);
    await act(() => document.documentElement.setAttribute("data-ex-reduced-motion", "true"));
    await expect.poll(() => canvas()).toBeNull();
  } finally {
    if (prior === null) document.documentElement.removeAttribute("data-ex-reduced-motion");
    else document.documentElement.setAttribute("data-ex-reduced-motion", prior);
  }
});

it.each(Object.entries(portraitManifest.characters))(
  "fits a local authored blink for %s across every geometry and pigment/accessory variant",
  async (id, character) => {
    const cv = () => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 512;
      return canvas;
    };
    let count = 0;
    const base = normalizeBotLook(parseBotLook(id)!);
    for (const pose of character.poses) {
      for (const variant of [
        {},
        { skin: 2, hairColor: 1, color: 12, accessories: 1, frames: 1, ear: 3, hat: 1 },
        { skin: 1, hairColor: 3, color: 7, ear: 2, hat: 8 },
      ]) {
        const pack = resolvePaintedPortrait({
          ...base,
          hair: pose.hair,
          outfit: pose.outfit + 19,
          ...variant,
        })!;
        const a = cv(),
          b = cv();
        await paintPortrait(pack, a);
        await paintPortrait(pack, b, false, "blink");
        const first = a.getContext("2d")!.getImageData(0, 0, 512, 512).data;
        const second = b.getContext("2d")!.getImageData(0, 0, 512, 512).data;
        let changed = 0,
          escaped = 0,
          alpha = 0;
        for (let i = 0; i < first.length; i += 4) {
          if (first[i + 3] !== second[i + 3]) alpha++;
          const diff = Math.max(
            Math.abs(first[i]! - second[i]!),
            Math.abs(first[i + 1]! - second[i + 1]!),
            Math.abs(first[i + 2]! - second[i + 2]!),
          );
          if (diff <= 1) continue;
          changed++;
          const x = (i / 4) % 512,
            y = Math.floor(i / 4 / 512);
          if (!pose.eyes.some(([ex, ey]) => Math.abs(x - ex) <= 38 && Math.abs(y - ey) <= 40))
            escaped++;
        }
        expect(alpha, `${id}/${pose.hair}/${pose.outfit}`).toBe(0);
        expect(escaped, `${id}/${pose.hair}/${pose.outfit}`).toBe(0);
        expect(changed, `${id}/${pose.hair}/${pose.outfit}`).toBeGreaterThan(50);
        count++;
        // Release GPU backing storage rather than keeping hundreds of canvases alive.
        a.width = b.width = 1;
      }
    }
    expect(count).toBe(character.poses.length * 3);
  },
);

it.each(Object.entries(motionManifest.actors))(
  "decodes every authored atlas for %s",
  async (id, actor) => {
    const clips = [
      ...Object.values(actor.clips),
      ...motionManifest.fits.filter((fit) => fit.actor === id),
    ];
    for (const clip of clips) {
      const img = await loadPortraitImage(motionClipUrl(clip)!);
      expect(img.naturalWidth).toBe(motionManifest.columns * motionManifest.tileSize);
      expect(img.naturalHeight).toBe(
        Math.ceil(clip.times.length / motionManifest.columns) * motionManifest.tileSize,
      );
    }
  },
);
