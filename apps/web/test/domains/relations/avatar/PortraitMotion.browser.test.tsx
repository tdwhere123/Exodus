import { MotionConfig } from "motion/react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { NEIGHBOR_AVATARS } from "~/assets/avatars/avatarCatalog";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { resolveExodusThemeAttributes } from "~/ui/theme";

import { act, render } from "../../../render";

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
  using consoleError = vi.spyOn(console, "error");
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
  expect(consoleError.mock.calls.map(([message]) => String(message))).not.toContainEqual(
    expect.stringContaining("Encountered two children with the same key"),
  );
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

it("plays one targeted gesture per contact without starting a wall of animations", async () => {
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
  // The sprite is an image, not an SVG. Waiting for the eleven ink layers alone
  // can race Mira's load event and the effect that attaches the input handlers.
  await act(async () => {
    await Promise.all([...rail.querySelectorAll("img")].map((image) => image.decode()));
  });
  await expect.poll(() => artLayers(rail).length).toBe(11);
  expect(eyeAnimations(rail)).toHaveLength(0);
  const buttons = [...rail.querySelectorAll("button")];
  const gestures = new Set<string>();
  for (const [index, button] of buttons.entries()) {
    const stage = button.querySelector('[data-slot="portrait-stage"]')!;
    const image = button.querySelector("img")!;
    expect(getComputedStyle(stage).overflow).toBe("visible");
    expect(stage.getBoundingClientRect().width).toBe(32);
    button.dispatchEvent(new PointerEvent("pointerenter", { pointerType: "touch" }));
    expect(button.getAnimations({ subtree: true })).toHaveLength(0);
    // Record the actual local animation on the event turn. A slow automation
    // roundtrip can outlast the entire 202 ms blink, even though it really ran.
    const keyboard = index === 0;
    const motion: Animation[] = [];
    button.addEventListener(
      keyboard ? "focus" : "pointerenter",
      () => {
        const animations = image.hasAttribute("data-blink-strip")
          ? image.getAnimations()
          : eyeAnimations(button);
        for (const animation of animations) {
          animation.pause();
          motion.push(animation);
        }
      },
      { once: true },
    );
    if (keyboard) await userEvent.tab();
    else await userEvent.hover(page.elementLocator(button));
    expect(
      motion,
      button.querySelector("[data-catalog-id]")?.getAttribute("data-catalog-id") ?? "unknown",
    ).toHaveLength(1);
    const effect = motion[0]!.effect as KeyframeEffect;
    expect(effect.getTiming().iterations).toBe(1);
    gestures.add(JSON.stringify(effect.getKeyframes()));
    if (image.hasAttribute("data-blink-strip")) {
      expect(image.naturalHeight).toBe(3 * image.naturalWidth);
      expect(getComputedStyle(image).objectFit).toBe("cover");
      motion[0]!.currentTime = 96;
      expect(getComputedStyle(image).objectPosition).toBe("50% 100%");
      motion[0]!.finish();
      expect(getComputedStyle(image).objectPosition).toBe("50% 0%");
    }
  }
  expect(gestures.size).toBe(12);
});

it("keeps reduced-motion Mira still, with her own poses and no substitutions for Xi", async () => {
  await using screen = await render(
    <MotionConfig reducedMotion="always">
      <div data-testid="poses">
        <button type="button">
          <NeighborAvatar avatar="mira" name="Mira" size={24} gesture="interactive" />
        </button>
        {(["rest", "read", "work"] as const).map((pose) => (
          <NeighborAvatar key={pose} variant="half-body" avatar="Mira" name="Mira" pose={pose} />
        ))}
        <NeighborAvatar variant="half-body" avatar="xi" name="15" pose="read" />
      </div>
    </MotionConfig>,
    { router: false },
  );
  const host = screen.getByTestId("poses").element();
  await expect.poll(() => artLayers(host).length).toBe(4);
  const poses = [...host.querySelectorAll("[data-pose]")];
  expect(poses.map((el) => el.getAttribute("data-pose"))).toEqual(["rest", "read", "work"]);
  expect(new Set(poses.map((el) => el.querySelector("img")!.src)).size).toBe(3);
  expect(host.querySelector('[data-catalog-id="xi"] img')!.getAttribute("src")).toBe(
    NEIGHBOR_AVATARS[0]!.halfBody.src,
  );
  host
    .querySelector("button")!
    .dispatchEvent(new PointerEvent("pointerenter", { pointerType: "mouse" }));
  expect(host.querySelector("[data-blink-strip]")!.getAnimations()).toHaveLength(0);
  expect(eyeAnimations(host)).toHaveLength(0);
});
