import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render, act } from "../render";
import { applyReducedMotionPreference } from "~/appearance/themeRuntime";
import { ActivityShimmer, ThinkingDots } from "~/ui/motion/ActivityShimmer";
import { BREATH_PERIOD_MS } from "~/ui/motion/syncedBreath";
import { ActiveWriterVeil } from "~/domains/files/writer-status/ActiveWriterVeil";
import { ContactsRail } from "~/domains/relations/contacts/ContactsRail";
import { MobileCompanionIslandBar } from "~/mobile/components/MobileNavigationChrome";
import type { BotContact } from "~/domains/relations/contacts/contactsTypes";
import "~/ui/tokens.css";
import "~/mobile/mobileScreens.css";
import "~/mobile/mobileR10.css";
import "~/domains/conversation/header/header.css";

const bot: BotContact = {
  id: "mira",
  displayName: "Mira",
  portraitSrc: "/mira.webp",
  bio: "",
  chatting: false,
  lifecycle: "ready",
  blockingReason: null,
  unreadCount: 0,
  latestMessagePreview: "",
  running: true,
};

function scene(replying: boolean, late: boolean) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ width: 390, position: "relative", minHeight: 300 }}>
        <MobileCompanionIslandBar
          botName="Mira"
          botAvatar={null}
          statusText={replying ? "Replying" : "Ready"}
          presenceState={replying ? "active" : "idle"}
          replying={replying}
          onLeftClick={() => {}}
          onIslandClick={() => {}}
        />
        {late ? (
          <ContactsRail
            bots={[{ ...bot, running: replying }]}
            rooms={[]}
            mainBotId="mira"
            onSelectBot={() => {}}
            onSelectRoom={() => {}}
          />
        ) : null}
        {replying ? (
          <>
            <ActivityShimmer>Reviewing</ActivityShimmer>
            <ThinkingDots label="Thinking" />
          </>
        ) : null}
      </div>
    </GTProvider>
  );
}
const animationFor = (element: Element | null) =>
  element?.getAnimations().find((animation) => animation.id === "exodus-semantic-breath");
const markers = (container: HTMLElement) => [
  ...container.querySelectorAll(
    '[data-slot="activity-breath-line"], [data-relation="contact-running-mark"], [data-slot="thinking-dots"]',
  ),
];

it("synchronizes real header, late contact and thinking marks; truth stops immediately", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  applyReducedMotionPreference(false);
  try {
    await using screen = await render(scene(true, false), { router: false });
    await expect
      .poll(() => markers(screen.container).every((mark) => animationFor(mark)?.startTime === 0))
      .toBe(true);
    const original = animationFor(markers(screen.container)[0]!)!;
    await screen.rerender(scene(true, true));
    await expect.poll(() => markers(screen.container).length).toBe(4);
    await expect
      .poll(() => markers(screen.container).every((mark) => animationFor(mark)?.startTime === 0))
      .toBe(true);
    const animations = markers(screen.container).map((mark) => animationFor(mark)!);
    expect(animations[0]).toBe(original);
    expect(
      animations.every((animation) => animation.effect?.getTiming().duration === BREATH_PERIOD_MS),
    ).toBe(true);
    const phases = animations.map(
      (animation) => animation.effect?.getComputedTiming().progress ?? -1,
    );
    expect(Math.max(...phases) - Math.min(...phases)).toBeLessThan(0.01);
    await screen.rerender(scene(false, true));
    expect(markers(screen.container)).toHaveLength(0);
    expect(original.playState).toBe("idle");
    await expect.element(screen.getByText("Ready", { exact: true }).first()).toBeVisible();
  } finally {
    visibility.mockRestore();
    applyReducedMotionPreference(false);
  }
});

it("cancels breath on document hiding and in-app motion preference and resumes at the shared phase", async () => {
  let state: DocumentVisibilityState = "visible";
  const visibility = vi.spyOn(document, "visibilityState", "get").mockImplementation(() => state);
  applyReducedMotionPreference(false);
  try {
    await using screen = await render(scene(true, true), { router: false });
    const marks = markers(screen.container);
    await expect.poll(() => marks.every((mark) => animationFor(mark)?.startTime === 0)).toBe(true);
    state = "hidden";
    await act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(marks.every((mark) => !animationFor(mark))).toBe(true);
    state = "visible";
    await act(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect.poll(() => marks.every((mark) => animationFor(mark)?.startTime === 0)).toBe(true);
    applyReducedMotionPreference(true);
    await expect.poll(() => marks.every((mark) => !animationFor(mark))).toBe(true);
    await expect.element(screen.getByText("Replying", { exact: true }).first()).toBeVisible();
    expect(getComputedStyle(marks[0]!).opacity).toBe("1");
  } finally {
    visibility.mockRestore();
    applyReducedMotionPreference(false);
  }
});

it("keeps the real writer veil readable and static under reduced motion", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  applyReducedMotionPreference(false);
  const view = (active: boolean) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ position: "relative", height: 280, width: 390 }}>
        <ActiveWriterVeil
          active={active}
          writer={{ kind: "bot", name: "Mira", portraitSrc: "/mira.webp" }}
        />
      </div>
    </GTProvider>
  );
  try {
    await using screen = await render(view(true), { router: false });
    const edge = screen.container.querySelector('[data-slot="writer-edge-progress"]')!;
    const beacon = screen.container.querySelector('[data-slot="writer-beacon"]')!;
    await expect
      .poll(() => [edge, beacon].every((mark) => animationFor(mark)?.startTime === 0))
      .toBe(true);
    applyReducedMotionPreference(true);
    await expect.poll(() => [edge, beacon].every((mark) => !animationFor(mark))).toBe(true);
    await expect.element(screen.getByText("Mira is editing this file")).toBeVisible();
    expect(getComputedStyle(beacon).opacity).toBe("1");
    await screen.rerender(view(false));
    expect(screen.container.querySelector('[data-slot="active-writer-veil"]')).toBeNull();
  } finally {
    visibility.mockRestore();
    applyReducedMotionPreference(false);
  }
});
