import { formatBotLook, normalizeBotLook, parseBotLook } from "@exodus/contracts/bot";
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
      expect([image.naturalWidth, image.naturalHeight]).toEqual([192, 192]);
      const size = sizes[index % sizes.length]!;
      const box = image.closest('[data-slot="portrait-stage"]')!.getBoundingClientRect();
      expect([box.width, box.height]).toEqual([size, size]);
    }
  }
  expect(play).not.toHaveBeenCalled();
});

it("keeps passive posters static and composites a customized portrait only when visible", async () => {
  using play = vi.spyOn(HTMLMediaElement.prototype, "play");
  await page.viewport(920, 620);
  const look = formatBotLook({ ...normalizeBotLook(parseBotLook("mira")!), skin: 1 });
  await using screen = await render(
    <div data-testid="scroll" style={{ height: 180, overflow: "auto" }}>
      <NeighborAvatar avatar="ren" name="Theo" size={50} gesture />
      <div style={{ height: 420 }} />
      <NeighborAvatar avatar={look} name="Mira" variant="half-body" size={156} />
    </div>,
    { router: false },
  );
  const panel = screen.getByTestId("scroll").element();
  await decodePosters(panel);
  const portrait = panel.querySelector('[data-catalog-id="mira"]')!;
  expect(portrait.querySelector("canvas")).not.toBeNull();
  expect(portrait.querySelector("canvas[data-ready]")).toBeNull();
  panel.scrollTop = panel.scrollHeight;
  await expect.poll(() => portrait.querySelector("canvas[data-ready]")).not.toBeNull();
  expect(panel.querySelector("video")).toBeNull();
  expect(play).not.toHaveBeenCalled();
});

it("keeps keyboard and pointer contact portraits static until the separate motion review", async () => {
  using play = vi.spyOn(HTMLMediaElement.prototype, "play");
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
  expect(buttons).toHaveLength(10);
  await userEvent.tab();
  for (const button of buttons) {
    button.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
  }
  expect(rail.querySelector("canvas, video")).toBeNull();
  expect(play).not.toHaveBeenCalled();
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
    [192, 192],
    [192, 192],
    [192, 192],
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

it("uses one welcome full motion, micro feedback in the header and no unknown activity", async () => {
  await using screen = await render(
    <>
      <NeighborAvatar avatar="mira" name="Mira" variant="half-body" surface="welcome" />
      <NeighborAvatar
        avatar="mira"
        name="Mira"
        size={66}
        surface="island"
        activity="thinking"
        gesture
      />
      <NeighborAvatar
        avatar="xi"
        name="Xi"
        size={28}
        surface="island"
        activity="static"
        gesture="interactive"
      />
    </>,
    { router: false },
  );
  expect(screen.container.querySelectorAll('[data-painted-motion="full"]')).toHaveLength(1);
  expect(screen.container.querySelectorAll('[data-painted-motion="micro"]')).toHaveLength(1);
  const unknown = screen.container.querySelector('[data-portrait-activity="static"]');
  expect(unknown?.querySelector('[data-slot="painted-portrait-motion"]')).toBeNull();
});
