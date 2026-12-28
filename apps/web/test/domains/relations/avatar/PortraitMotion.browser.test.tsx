import { MotionConfig } from "motion/react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { NEIGHBOR_AVATARS } from "~/assets/avatars/avatarCatalog";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { resolveExodusThemeAttributes } from "~/ui/theme";

import { render } from "../../../render";

async function decodePosters(host: ParentNode) {
  const posters = [...host.querySelectorAll("img")];
  await Promise.all(posters.map((poster) => poster.decode()));
  expect(host.querySelector('[data-slot="portrait-eye-art"], [data-blink-strip]')).toBeNull();
  return posters;
}

it("uses the same square poster at compact and prominent sizes in both themes", async () => {
  using play = vi.spyOn(HTMLMediaElement.prototype, "play");
  await page.viewport(920, 620);
  const sizes = [24, 38, 64];
  await using screen = await render(
    <>
      {(["ember", "dark"] as const).map((theme) => (
        <div key={theme} data-testid={theme} {...resolveExodusThemeAttributes(theme)}>
          {NEIGHBOR_AVATARS.map(({ id, displayName }) => (
            <span key={id}>
              {sizes.map((size) => (
                <NeighborAvatar key={size} avatar={id} name={displayName} size={size} />
              ))}
            </span>
          ))}
        </div>
      ))}
    </>,
    { router: false },
  );
  for (const theme of ["ember", "dark"] as const) {
    const host = screen.getByTestId(theme).element();
    const posters = await decodePosters(host);
    expect(posters.map((image) => image.getAttribute("src"))).toEqual(
      NEIGHBOR_AVATARS.flatMap(({ headshot }) => sizes.map(() => headshot.src)),
    );
    expect(host.querySelector("canvas, video")).toBeNull();
    for (const [index, image] of posters.entries()) {
      expect([image.naturalWidth, image.naturalHeight]).toEqual([244, 244]);
      const size = sizes[index % sizes.length]!;
      const box = image.closest('[data-slot="portrait-stage"]')!.getBoundingClientRect();
      expect([box.width, box.height]).toEqual([size, size]);
    }
  }
  expect(play).not.toHaveBeenCalled();
});

it("plays a prominent face once on arrival, pauses offscreen and starts the next half-body when visible", async () => {
  using play = vi.spyOn(HTMLMediaElement.prototype, "play");
  await page.viewport(920, 620);
  await using screen = await render(
    <div data-testid="scroll" style={{ height: 180, overflow: "auto" }}>
      <NeighborAvatar avatar="ren" name="Theo" size={50} gesture />
      <NeighborAvatar avatar="mira" name="Mira" size={38} gesture />
      <div style={{ height: 420 }} />
      <NeighborAvatar avatar="lan" name="Lan" variant="half-body" size={156} />
    </div>,
    { router: false },
  );
  const panel = screen.getByTestId("scroll").element();
  await decodePosters(panel);
  await expect.poll(() => play.mock.instances.length).toBe(1);
  const first = play.mock.instances[0]! as HTMLVideoElement;
  await expect.poll(() => first.currentTime).toBeGreaterThan(0);
  expect(first.loop).toBe(false);
  expect(panel.querySelector('[data-catalog-id="lan"] canvas[data-ready]')).toBeNull();
  panel.scrollTop = panel.scrollHeight;
  await expect.poll(() => first.paused).toBe(true);
  await expect.poll(() => play.mock.instances.length).toBe(2);
  const second = play.mock.instances[1]! as HTMLVideoElement;
  await expect.poll(() => second.currentTime).toBeGreaterThan(0);
  expect(second.src).not.toBe(first.src);
  expect(second.loop).toBe(false);
  await expect
    .poll(() => panel.querySelector('[data-catalog-id="lan"] canvas[data-ready]'))
    .not.toBeNull();
});

it("waits for a keyboard or pointer request before playing each interactive contact", async () => {
  // Exercise event routing for all twelve without running twelve decoders together.
  using play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  await page.viewport(920, 620);
  await using screen = await render(
    <div data-testid="rail">
      {NEIGHBOR_AVATARS.map(({ id, displayName }) => (
        <button key={id} type="button">
          <NeighborAvatar avatar={id} name={displayName} size={32} gesture="interactive" />
        </button>
      ))}
    </div>,
    { router: false },
  );
  const rail = screen.getByTestId("rail").element();
  await decodePosters(rail);
  const buttons = [...rail.querySelectorAll("button")];
  await expect.poll(() => rail.querySelectorAll("canvas[data-ready]").length).toBe(buttons.length);
  expect(play).not.toHaveBeenCalled();
  buttons[0]!.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "touch" }));
  expect(play).not.toHaveBeenCalled();
  await userEvent.tab();
  expect(play).toHaveBeenCalledTimes(1);
  for (const [index, button] of buttons.entries()) {
    button.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
    expect(play).toHaveBeenCalledTimes(index + 1);
  }
  const clips = play.mock.instances.map((media) => (media as HTMLVideoElement).src);
  expect(new Set(clips).size).toBe(NEIGHBOR_AVATARS.length);
});

it("keeps the daily posters still when motion is reduced, including focused Mira", async () => {
  using play = vi.spyOn(HTMLMediaElement.prototype, "play");
  await using screen = await render(
    <MotionConfig reducedMotion="always">
      <button type="button">
        <NeighborAvatar avatar="mira" name="Mira" size={24} gesture="interactive" />
      </button>
      <NeighborAvatar avatar="noah" name="Noah" variant="half-body" size={156} />
      <NeighborAvatar avatar="xi" name="Xi" size={52} gesture />
    </MotionConfig>,
    { router: false },
  );
  const posters = await decodePosters(screen.container);
  expect(posters.map((image) => [image.naturalWidth, image.naturalHeight])).toEqual([
    [244, 244],
    [320, 400],
    [244, 244],
  ]);
  const button = screen.container.querySelector("button")!;
  button.focus();
  button.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
  expect(play).not.toHaveBeenCalled();
  expect(
    screen.container
      .getAnimations({ subtree: true })
      .filter((animation) => animation instanceof CSSAnimation),
  ).toHaveLength(0);
});

it("respects activity art from a supplied media pack and retains the custom image fallback", async () => {
  using play = vi.spyOn(HTMLMediaElement.prototype, "play");
  const [rest, work] = NEIGHBOR_AVATARS;
  await using screen = await render(
    <>
      <NeighborAvatar
        avatar="mira"
        name="Mira"
        variant="half-body"
        activity="working"
        mediaPack={{
          kind: "static",
          posterSrc: rest!.halfBody.src,
          activitySrc: { working: work!.halfBody.src },
        }}
      />
      <NeighborAvatar
        avatar="/missing-artwork-for-gesture"
        name="Custom"
        size={52}
        gesture
        decorative={false}
      />
    </>,
    { router: false },
  );
  await expect.element(screen.getByRole("img", { name: "Custom" })).toHaveTextContent("C");
  const posters = await decodePosters(screen.container);
  expect(posters.map((image) => image.getAttribute("src"))).toEqual([work!.halfBody.src]);
  expect(screen.container.querySelector("canvas, video")).toBeNull();
  expect(play).not.toHaveBeenCalled();
});
