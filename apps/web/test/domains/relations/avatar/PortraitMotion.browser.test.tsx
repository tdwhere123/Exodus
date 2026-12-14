import { MotionConfig } from "motion/react";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { NEIGHBOR_AVATARS } from "~/assets/avatars/avatarCatalog";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { resolveExodusThemeAttributes } from "~/ui/theme";

import { render } from "../../../render";

function artLayers(container: ParentNode) {
  return Array.from(container.querySelectorAll<SVGSVGElement>('[data-slot="portrait-eye-art"]'));
}

function eyeAnimations(container: ParentNode) {
  return Array.from(container.querySelectorAll('[data-slot="portrait-eye-ink"]')).flatMap((ink) =>
    ink.getAnimations(),
  );
}

function assertEyeRegistration(layer: SVGSVGElement) {
  const image = layer.parentElement?.querySelector("img");
  if (!image) throw new Error("Portrait artwork has no base image");
  const imageBox = image.getBoundingClientRect();
  const eyeBox = layer.getBoundingClientRect();
  const scale = Math.min(
    imageBox.width / image.naturalWidth,
    imageBox.height / image.naturalHeight,
  );
  const [x, y] = getComputedStyle(image)
    .objectPosition.split(" ")
    .map((axis) => Number.parseFloat(axis) / 100);
  const width = scale * image.naturalWidth;
  const height = scale * image.naturalHeight;
  expect(eyeBox.width).toBeCloseTo(width, 0);
  expect(eyeBox.height).toBeCloseTo(height, 0);
  expect(eyeBox.left).toBeCloseTo(imageBox.left + (imageBox.width - width) * x!, 0);
  expect(eyeBox.top).toBeCloseTo(imageBox.top + (imageBox.height - height) * y!, 0);
}

it("retains the compact face at its actual 24 and 38px sizes and registers static eye detail to the art in both themes", async () => {
  await page.viewport(920, 620);
  await using screen = await render(
    <>
      {(["ember", "dark"] as const).map((theme) => (
        <div key={theme} data-testid={theme} {...resolveExodusThemeAttributes(theme)}>
          {NEIGHBOR_AVATARS.map(({ id, displayName }) => (
            <span key={id}>
              <NeighborAvatar avatar={id} name={displayName} gesture={false} size={24} />
              <NeighborAvatar avatar={id} name={displayName} gesture={false} size={38} />
            </span>
          ))}
        </div>
      ))}
    </>,
    { router: false },
  );
  for (const theme of ["ember", "dark"] as const) {
    const host = screen.getByTestId(theme).element();
    await expect.poll(() => artLayers(host).length).toBe(8);
    expect(eyeAnimations(host)).toHaveLength(0);
    const stages = [...host.querySelectorAll('[data-slot="portrait-stage"]')];
    expect(stages.map((stage) => stage.getBoundingClientRect().width)).toEqual(
      NEIGHBOR_AVATARS.flatMap(() => [24, 38]),
    );
    artLayers(host).forEach(assertEyeRegistration);
  }
});

it("gives every prominent neighbor a distinct local one-shot gesture and keeps the offscreen portrait still", async () => {
  await page.viewport(1040, 640);
  await using screen = await render(
    <>
      <div data-testid="cast">
        {NEIGHBOR_AVATARS.map(({ id, displayName }) => (
          <NeighborAvatar key={id} avatar={id} name={displayName} size={64} gesture />
        ))}
      </div>
      <div style={{ blockSize: 900 }} />
      <div data-testid="outside">
        <NeighborAvatar avatar="xi" name="Outside" size={64} gesture />
      </div>
    </>,
    { router: false },
  );
  const cast = screen.getByTestId("cast").element();
  await expect.poll(() => eyeAnimations(cast).length).toBe(12);
  const animations = eyeAnimations(cast);
  const gestures = animations.map((animation) => {
    const effect = animation.effect as KeyframeEffect;
    const timing = effect.getTiming();
    expect(timing.iterations).toBe(1);
    expect(Number(timing.duration) + (timing.delay ?? 0)).toBeLessThan(2100);
    return JSON.stringify(effect.getKeyframes().map(({ transform }) => transform));
  });
  expect(new Set(gestures).size).toBe(12);
  expect(eyeAnimations(screen.getByTestId("outside").element())).toHaveLength(0);
  for (const layer of artLayers(cast)) {
    assertEyeRegistration(layer);
    expect(layer.closest('[data-slot="portrait-stage"]')?.getAnimations()).toHaveLength(0);
  }
});

it("keeps the open resting detail with reduced motion and does not animate a custom or failed portrait", async () => {
  await using screen = await render(
    <MotionConfig reducedMotion="always">
      <div data-testid="reduced">
        <NeighborAvatar avatar="noah" name="Noah" variant="half-body" size={156} />
        <NeighborAvatar avatar="xi" name="Xi" size={52} gesture />
        <NeighborAvatar
          avatar="/missing-artwork-for-gesture"
          name="Custom"
          size={52}
          gesture
          decorative={false}
        />
      </div>
    </MotionConfig>,
    { router: false },
  );
  const host = screen.getByTestId("reduced").element();
  await expect.poll(() => artLayers(host).length).toBe(2);
  await expect.element(screen.getByRole("img", { name: "Custom" })).toHaveTextContent("C");
  expect(host.querySelector('[data-person="noah"][data-ink-lid="true"]')).not.toBeNull();
  expect(eyeAnimations(host)).toHaveLength(0);
  artLayers(host).forEach(assertEyeRegistration);
});
