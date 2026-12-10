// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vite-plus/test";

import { createKeepAliveController } from "~/space/KeepAliveViewHost";
import { resetKeepAliveScroll } from "~/space/layout/keepAliveScroll";

const VIEW = "scrollers";

function setup() {
  const controller = createKeepAliveController();
  const outlet = document.createElement("div");
  const parking = document.createElement("div");
  const portal = document.createElement("div");
  document.body.append(outlet, parking);
  vi.spyOn(outlet, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 320, 240));
  controller.setParkingHost(parking);
  const mount = (el: HTMLDivElement) => {
    controller.registerPortal(VIEW, el);
    controller.moveToOutlet(VIEW, outlet);
  };
  return { controller, portal, outlet, mount };
}

function makeScroller(key?: string) {
  const el = document.createElement("div");
  el.dataset.slot = "scroll-area-viewport";
  el.dataset.testid = "repeated";
  if (key !== undefined) el.dataset.exScrollKey = key;
  let height = 500;
  Object.defineProperties(el, {
    scrollHeight: { get: () => height },
    clientHeight: { value: 100 },
    scrollWidth: { value: 100 },
    clientWidth: { value: 100 },
  });
  return {
    el,
    resizeTo: (next: number) => {
      height = next;
      el.append(document.createElement("span"));
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("retains ambiguous scrollers by element while warm but does not persist them across a reorder", () => {
  const { controller, portal, outlet, mount } = setup();
  const first = makeScroller().el;
  const second = makeScroller().el;
  portal.append(first, second);
  mount(portal);
  first.scrollTop = 75;
  second.scrollTop = 150;
  controller.moveToOutlet(VIEW, null);
  first.scrollTop = 0;
  second.scrollTop = 0;
  portal.prepend(second);
  controller.moveToOutlet(VIEW, outlet);
  expect(first.scrollTop).toBe(75);
  expect(second.scrollTop).toBe(150);

  controller.unregisterPortal(VIEW);
  expect(controller.getScrollSnapshot?.(VIEW)).toEqual([]);
  const remountedPortal = document.createElement("div");
  const replacements = [makeScroller().el, makeScroller().el];
  remountedPortal.append(...replacements);
  mount(remountedPortal);
  expect(replacements.map((element) => element.scrollTop)).toEqual([0, 0]);
  controller.unregisterPortal(VIEW);
});

it("restores keyed scrollers in a different order and retains a pending layout-clamped zero", async () => {
  const { controller, portal, mount } = setup();
  const left = makeScroller("left").el;
  const right = makeScroller("right").el;
  portal.append(left, right);
  mount(portal);
  left.scrollTop = 75;
  right.scrollTop = 150;
  controller.unregisterPortal(VIEW);

  const newLeft = makeScroller("left");
  const newRight = makeScroller("right");
  newRight.resizeTo(100);
  const remountedPortal = document.createElement("div");
  remountedPortal.append(newRight.el, newLeft.el);
  mount(remountedPortal);
  expect(newLeft.el.scrollTop).toBe(75);
  expect(newRight.el.scrollTop).toBe(0);
  newRight.el.dispatchEvent(new Event("scroll"));
  newRight.resizeTo(500);
  await vi.waitFor(() => expect(newRight.el.scrollTop).toBe(150));
  controller.unregisterPortal(VIEW);
});

it("explicit zero reset or scrolling input supersedes only its own pending restore", async () => {
  const { controller, portal, mount } = setup();
  const keys = ["reset", "wheel", "untouched"];
  const scrollers = keys.map(makeScroller);
  portal.append(...scrollers.map(({ el }) => el));
  mount(portal);
  for (const { el } of scrollers) el.scrollTop = 120;
  controller.unregisterPortal(VIEW);
  const newScrollers = keys.map(makeScroller);
  for (const scroller of newScrollers) scroller.resizeTo(100);
  const remountedPortal = document.createElement("div");
  remountedPortal.append(...newScrollers.map(({ el }) => el));
  mount(remountedPortal);
  resetKeepAliveScroll(newScrollers[0]!.el);
  newScrollers[1]!.el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -20 }));
  for (const scroller of newScrollers) scroller.resizeTo(500);
  await vi.waitFor(() => expect(newScrollers.map(({ el }) => el.scrollTop)).toEqual([0, 0, 120]));
  controller.unregisterPortal(VIEW);
});
