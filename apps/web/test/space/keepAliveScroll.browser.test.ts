import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { createTimelineScrollHandoff } from "~/domains/conversation/timeline/viewport/timelineScrollHandoff";
import { retainedScrollViewport } from "~/ui/dom/retainedScrollViewport";

import { createKeepAliveController } from "~/space/KeepAliveViewHost";
import { resetKeepAliveScroll } from "~/space/layout/keepAliveScroll";

const VIEW = "scrollers";

function setup() {
  const controller = createKeepAliveController();
  const host = document.createElement("div");
  const outlet = document.createElement("div");
  const parking = document.createElement("div");
  const portal = document.createElement("div");
  outlet.style.cssText = "width: 320px; height: 240px;";
  host.append(outlet, parking);
  document.body.append(host);
  controller.setParkingHost(parking);
  const mount = (el: HTMLDivElement) => {
    controller.registerPortal(VIEW, el);
    controller.moveToOutlet(VIEW, outlet);
  };
  return {
    controller,
    host,
    portal,
    outlet,
    mount,
    [Symbol.dispose]() {
      controller.unregisterPortal(VIEW);
      host.remove();
    },
  };
}

function makeScroller(key?: string) {
  const el = document.createElement("div");
  el.dataset.slot = "scroll-area-viewport";
  el.dataset.testid = "repeated";
  if (key !== undefined) el.dataset.exScrollKey = key;
  el.style.cssText = "width: 100px; height: 100px; overflow: auto; overflow-anchor: none;";
  const content = document.createElement("div");
  content.style.height = "500px";
  el.append(content);
  return {
    el,
    resizeTo: (next: number) => {
      content.style.height = `${next}px`;
    },
  };
}

it("retains ambiguous scrollers by element while warm but does not persist them across a reorder", () => {
  using fixture = setup();
  const { controller, portal, outlet, mount } = fixture;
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
  using fixture = setup();
  const { controller, portal, mount } = fixture;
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
  using fixture = setup();
  const { controller, portal, mount } = fixture;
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

function retainedTimelineFixture() {
  const fixture = setup();
  const { controller, portal, outlet, mount } = fixture;
  const { el } = makeScroller("timeline");
  portal.style.height = "100%";
  el.style.height = "100%";
  el.tabIndex = 0;
  portal.append(el);
  const scrollHandoff = createTimelineScrollHandoff();
  let detach = scrollHandoff.attach({ getScrollableNode: () => el });
  mount(portal);
  return {
    el,
    controller,
    outlet,
    scrollHandoff,
    refreshHandle() {
      detach?.();
      detach = scrollHandoff.attach({ getScrollableNode: () => el });
    },
    changeOutletHeight(height: number) {
      el.scrollTop = 120;
      controller.moveToOutlet(VIEW, null);
      outlet.style.height = `${height}px`;
      controller.moveToOutlet(VIEW, outlet);
    },
    [Symbol.dispose]() {
      detach?.();
      fixture[Symbol.dispose]();
    },
  };
}

it("restores non-zero intermediate positions across repeated same-height and resized Timeline reattachments", async () => {
  using fixture = retainedTimelineFixture();
  const { el, scrollHandoff, controller, outlet } = fixture;
  const owner = retainedScrollViewport(el)!;

  fixture.changeOutletHeight(240);
  expect(el.scrollTop).toBe(120);
  expect(owner.pendingTop()).toBe(120);
  el.scrollTop = 80; // native virtualizer's intermediate non-zero correction
  expect(scrollHandoff.isClamped(el)).toBe(true);
  controller.moveToOutlet(VIEW, null); // park before handoff settles
  controller.moveToOutlet(VIEW, outlet);
  expect(el.scrollTop).toBe(120);
  expect(owner.pendingTop()).toBe(120);

  fixture.changeOutletHeight(270);
  expect(el.clientHeight).toBe(270);
  expect(el.scrollTop).toBe(120);
  fixture.refreshHandle();
  await Promise.resolve();
  expect(retainedScrollViewport(el)).toBe(owner);
  expect(owner.pendingTop()).toBe(120);

  el.scrollTop = 47;
  scrollHandoff.onLayout();
  expect(el.scrollTop).toBe(120);
  await vi.waitFor(() => expect(owner.pendingTop()).toBeUndefined());
  expect(scrollHandoff.isClamped(el)).toBe(false);

  // An ordinary later scroll to the top must not be corrected.
  el.scrollTop = 0;
  scrollHandoff.onLayout();
  expect(el.scrollTop).toBe(0);

  fixture.changeOutletHeight(300);
  expect(owner.pendingTop()).toBe(120);
  resetKeepAliveScroll(el);
  scrollHandoff.onLayout();
  expect(el.scrollTop).toBe(0);
  expect(owner.pendingTop()).toBeUndefined();
});

it("keeps the same visible row offset when a preceding row changes height while parked", async () => {
  using fixture = retainedTimelineFixture();
  const { el, controller, outlet, scrollHandoff } = fixture;
  const content = el.firstElementChild as HTMLElement;
  const rows = Array.from({ length: 5 }, (_, i) => {
    const row = document.createElement("div");
    row.dataset.timelineRowKey = "row-" + i;
    row.style.height = "100px";
    row.textContent = "Row " + i;
    return row;
  });
  content.style.height = "auto";
  content.append(...rows);
  el.scrollTop = 120;
  const owner = retainedScrollViewport(el)!;
  const anchor = owner.captureAnchor?.();
  expect(anchor?.key).toBe("row-1");
  expect(anchor?.offset).toBe(-20);
  controller.moveToOutlet(VIEW, null);
  rows[0]!.style.height = "160px";
  controller.moveToOutlet(VIEW, outlet);
  scrollHandoff.onLayout();
  expect(el.scrollTop).toBe(180);
  await vi.waitFor(() => expect(owner.pendingTop()).toBeUndefined());
  expect(owner.captureAnchor?.()).toEqual(anchor);
});

it("a focused native Home cancels a pending Timeline correction even when already clamped to zero", async () => {
  using fixture = retainedTimelineFixture();
  const { el, scrollHandoff } = fixture;
  const owner = retainedScrollViewport(el)!;
  let armedOnKeyDown: number | undefined;
  // Arm during the capture phase of the same real keystroke. The viewport's
  // native Home listener must be the operation that cancels, not a prior timeout.
  el.addEventListener(
    "keydown",
    () => {
      fixture.changeOutletHeight(270);
      el.scrollTop = 0;
      armedOnKeyDown = owner.pendingTop();
    },
    { capture: true, once: true },
  );
  el.focus();
  await userEvent.keyboard("{Home}");
  expect(armedOnKeyDown).toBe(120);
  expect(owner.pendingTop()).toBeUndefined();
  scrollHandoff.onLayout();
  expect(el.scrollTop).toBe(0);
});
