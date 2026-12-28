import { formatBotLook, parseBotLook } from "@exodus/contracts/bot";
import { MotionConfig } from "motion/react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { NEIGHBOR_AVATARS, getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";
import { PortraitStage } from "~/ui/motion/PortraitStage";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { render } from "../../../render";

function pixel(canvas: HTMLCanvasElement, x: number, y: number) {
  return Array.from(canvas.getContext("2d")!.getImageData(x, y, 1, 1).data);
}

it("decodes all 12 reduced-motion paintings with transparent edges and no video playback", async () => {
  await page.viewport(1040, 720);
  using play = vi.spyOn(HTMLMediaElement.prototype, "play");
  expect(getNeighborAvatarById("ren")?.displayName).toBe("Theo");
  expect(getNeighborAvatarById("look1:clara:1221131")?.displayName).toBe("Clara");
  await using screen = await render(
    <MotionConfig reducedMotion="always">
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 180px)" }}>
        {NEIGHBOR_AVATARS.map(({ id, displayName }) => (
          <NeighborAvatar
            key={id}
            name={displayName}
            variant="half-body"
            avatar={`look1:${id}:1221131`}
            size={190}
          />
        ))}
      </div>
    </MotionConfig>,
    { router: false },
  );
  const ready = () =>
    Array.from(screen.container.querySelectorAll<HTMLCanvasElement>("canvas[data-ready]"));
  await expect.poll(() => ready().length).toBe(12);
  for (const canvas of ready()) {
    expect(pixel(canvas, 0, 0)[3]).toBe(0);
    expect(pixel(canvas, 160, 135)[3]).toBe(255);
    expect(getComputedStyle(canvas.previousElementSibling!).opacity).toBe("0");
  }
  expect(play).not.toHaveBeenCalled();
});

it("carries the same edited hairstyle and pigment into a compact portrait", async () => {
  const view = (color: number) => (
    <MotionConfig reducedMotion="always">
      <NeighborAvatar name="Theo" variant="half-body" avatar={`look1:ren:1${color}01151`} />
      <NeighborAvatar name="Theo" avatar={`look1:ren:1${color}01151`} />
    </MotionConfig>
  );
  await using screen = await render(view(1), { router: false });
  await expect.poll(() => screen.container.querySelectorAll("canvas[data-ready]").length).toBe(2);
  const [body, face] = screen.container.querySelectorAll<HTMLCanvasElement>("canvas");
  const initial = pixel(body!, 129, 42);
  expect(initial).toEqual(pixel(face!, 91, 42));
  await screen.rerender(view(3));
  await expect.poll(() => pixel(body!, 129, 42)).not.toEqual(initial);
  expect(pixel(body!, 129, 42)).toEqual(pixel(face!, 91, 42));
});

it("plays the real turn, recolors it without restarting and releases its decoder on unmount", async () => {
  using play = vi.spyOn(HTMLMediaElement.prototype, "play");
  const view = (avatar: string) => (
    <NeighborAvatar avatar={avatar} variant="half-body" name="Clara" gesture="interactive" />
  );
  await using screen = await render(view("clara"), { router: false });
  await expect.poll(() => play.mock.instances.length).toBeGreaterThan(0);
  const video = play.mock.instances[0]! as HTMLVideoElement;
  await expect.poll(() => video.currentTime).toBeGreaterThan(0.2);
  const canvas = screen.container.querySelector("canvas")!;
  await expect.poll(() => canvas.hasAttribute("data-ready")).toBe(true);
  const initial = canvas.toDataURL();
  await expect.poll(() => canvas.toDataURL() !== initial).toBe(true);
  const elapsed = video.currentTime;
  await screen.rerender(
    view(formatBotLook({ ...parseBotLook("clara")!, hairColor: 2, outfit: 17, color: 1, skin: 1 })),
  );
  expect(video.currentTime).toBeGreaterThanOrEqual(elapsed);
  expect(play.mock.instances.every((instance) => instance === video)).toBe(true);
  await screen.unmount();
  expect(video.hasAttribute("src")).toBe(false);
});

it("retains the selected look when a contact projection only passes the source URL", async () => {
  const entry = getNeighborAvatarById("look1:clara:0210122")!;
  await using screen = await render(
    <PortraitStage src={entry.headshot.src} alt="Clara" size={38} />,
    { router: false },
  );
  await expect.poll(() => screen.container.querySelector("canvas[data-ready]")).not.toBeNull();
  const head = screen.container.querySelector("canvas")!;
  expect(pixel(head, 114, 47)[0]).toBeLessThan(110);
});

it("keeps Xi's original palm on the right cheek when switching back from a drawing", async () => {
  const portrait = (habit: number) => (
    <MotionConfig reducedMotion="always">
      <NeighborAvatar
        name="Xi"
        variant="half-body"
        avatar={formatBotLook({ ...parseBotLook("xi")!, habit })}
      />
    </MotionConfig>
  );
  await using screen = await render(portrait(7), { router: false });
  const canvas = screen.container.querySelector("canvas")!;
  const ready = () => canvas.hasAttribute("data-ready");
  await expect.poll(ready).toBe(true);
  const cheek = pixel(canvas, 195, 190);
  expect(cheek[3]).toBe(255);
  expect(cheek[0]).toBeGreaterThan(195);
  const initial = canvas.toDataURL();
  await screen.rerender(portrait(4));
  await expect.poll(() => ready() && canvas.toDataURL() !== initial).toBe(true);
  expect(pixel(canvas, 195, 190)[3]).toBe(0);
  expect(pixel(canvas, 160, 268)[3]).toBe(255);
  await screen.rerender(portrait(7));
  await expect.poll(() => ready() && canvas.toDataURL() === initial).toBe(true);
});

it("changes the fabric while retaining each character's own face and full silhouette", async () => {
  await page.viewport(1040, 900);
  await using screen = await render(
    <MotionConfig reducedMotion="always">
      <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 100px)" }}>
        {NEIGHBOR_AVATARS.flatMap(({ id, displayName }) =>
          [0, 17, 18].map((outfit) => {
            const avatar = formatBotLook({ ...parseBotLook(id)!, outfit });
            return (
              <NeighborAvatar
                key={avatar}
                name={displayName}
                variant="half-body"
                avatar={avatar}
                gesture="interactive"
                size={94}
              />
            );
          }),
        )}
      </div>
    </MotionConfig>,
    { router: false },
  );
  const ready = () =>
    Array.from(screen.container.querySelectorAll<HTMLCanvasElement>("canvas[data-ready]"));
  await expect.poll(() => ready().length, { timeout: 5000 }).toBe(NEIGHBOR_AVATARS.length * 3);
  const frames = ready().map((canvas) => {
    const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
    return new Uint32Array(data.buffer);
  });
  for (const [i, { id }] of NEIGHBOR_AVATARS.entries()) {
    const original = frames[3 * i]!;
    for (const variant of frames.slice(3 * i + 1, 3 * i + 3)) {
      let changes = 0;
      let stray = 0;
      for (let p = 0; p < original.length; p++) {
        const difference = original[p]! ^ variant[p]!;
        if (!difference) continue;
        if (p < 160 * 320 || difference >>> 24) stray++;
        changes++;
      }
      expect(stray, id).toBe(0);
      expect(changes, id).toBeGreaterThan(700);
    }
  }
});

it("plays the 96-frame sketch on the targeted contact and keeps the other face still", async () => {
  using play = vi.spyOn(HTMLMediaElement.prototype, "play");
  await using screen = await render(
    <div>
      {["ren", "lan"].map((id) => (
        <button key={id} type="button">
          <NeighborAvatar avatar={id} name={id} size={32} surface="rail" gesture="interactive" />
        </button>
      ))}
    </div>,
    { router: false },
  );
  await expect.poll(() => screen.container.querySelectorAll("canvas[data-ready]").length).toBe(2);
  expect(play).not.toHaveBeenCalled();
  const [drawing, waiting] = screen.container.querySelectorAll("canvas");
  const first = drawing!.toDataURL();
  const neighbour = waiting!.toDataURL();
  screen.container.querySelector("button")!.focus();
  await expect.poll(() => drawing!.toDataURL()).not.toBe(first);
  expect(waiting!.toDataURL()).toBe(neighbour);
  expect(play).toHaveBeenCalledTimes(1);
  const video = play.mock.instances[0]! as HTMLVideoElement;
  expect(video.duration).toBeCloseTo(4, 1);
});

it("switches between a retired activity and the new daily gesture without mixing their frames", async () => {
  const view = (avatar: string) => (
    <MotionConfig reducedMotion="always">
      <NeighborAvatar avatar={avatar} variant="half-body" name="Clara" gesture="interactive" />
    </MotionConfig>
  );
  await using screen = await render(view("clara"), { router: false });
  const ready = () => screen.container.querySelector<HTMLCanvasElement>("canvas[data-ready]");
  await expect.poll(ready).not.toBeNull();
  const first = ready()!.toDataURL();
  await screen.rerender(view("look1:clara:1211151"));
  await expect.poll(() => !!ready() && ready()!.toDataURL() !== first).toBe(true);
  await screen.rerender(view("clara"));
  await expect.poll(() => ready()?.toDataURL() === first).toBe(true);
});

it("redraws the 32px preview at contact and picker sizes without playing a clip", async () => {
  using play = vi.spyOn(HTMLMediaElement.prototype, "play");
  const view = (size: number) => (
    <MotionConfig reducedMotion="always">
      <NeighborAvatar avatar="lan" name="Lan" size={size} surface="picker" />
    </MotionConfig>
  );
  await using screen = await render(view(32), { router: false });
  const preview = () => screen.container.querySelector<HTMLCanvasElement>("canvas[data-ready]");
  for (const size of [32, 44, 38]) {
    await screen.rerender(view(size));
    await expect.poll(() => preview()?.width).toBe(2 * size);
    const canvas = preview()!;
    expect(canvas.width).toBe(canvas.height);
    expect(pixel(canvas, size, size)[3]).toBe(255);
    expect(pixel(canvas, 0, 0)[3]).toBe(0);
  }
  expect(play).not.toHaveBeenCalled();
});
