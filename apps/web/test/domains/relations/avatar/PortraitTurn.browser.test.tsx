import { formatBotLook, normalizeBotLook, parseBotLook } from "@exodus/contracts/bot";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { render } from "../../../render";
import {
  resolvePaintedPortrait,
  portraitManifest,
} from "~/assets/avatars/painted/portraitFramePack";
import { paintPortrait } from "~/assets/avatars/painted/paintPortrait";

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
