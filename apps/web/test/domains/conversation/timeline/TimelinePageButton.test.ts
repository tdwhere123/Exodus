import { expect, it, vi } from "vite-plus/test";
import { observeEarlierPageApproach } from "~/domains/conversation/timeline/pagination/TimelinePageButton";

function viewportAt(scrollTop: number, clientHeight = 600, scrollHeight = 3600) {
  const target = new EventTarget();
  return Object.assign(target, {
    scrollTop,
    clientHeight,
    scrollHeight,
    browse() {
      target.dispatchEvent(Object.assign(new Event("wheel"), { deltaY: -80 }));
    },
    scroll(top: number) {
      this.scrollTop = top;
      target.dispatchEvent(new Event("scroll"));
    },
  });
}

it("prefetches only when moving toward the top and at most once per cursor", () => {
  const viewport = viewportAt(3000);
  let cursor: string | null = "one";
  const load = vi.fn();
  const dispose = observeEarlierPageApproach(viewport, () => cursor, load);
  viewport.scroll(99); // layout, not a paging gesture
  viewport.scroll(3000);
  viewport.browse();
  viewport.scroll(400);
  expect(load).not.toHaveBeenCalled();
  viewport.scroll(270);
  viewport.browse();
  viewport.scroll(0);
  expect(load).toHaveBeenCalledTimes(1);
  cursor = "two";
  viewport.scroll(1190); // prepending restores the previous visible item
  expect(load).toHaveBeenCalledTimes(1);
  viewport.browse();
  viewport.scroll(130);
  expect(load).toHaveBeenCalledTimes(2);
  dispose();
  cursor = "three";
  viewport.scroll(10);
  expect(load).toHaveBeenCalledTimes(2);
});

it("uses the restored offset when Home precedes the scroll event for a prepended page", () => {
  const viewport = viewportAt(900);
  let cursor = "first";
  const load = vi.fn();
  const dispose = observeEarlierPageApproach(viewport, () => cursor, load);
  viewport.browse();
  viewport.scroll(90);
  expect(load).toHaveBeenCalledTimes(1);
  viewport.scroll(46);
  cursor = "second";
  viewport.scrollTop = 1486;
  viewport.dispatchEvent(Object.assign(new Event("keydown"), { key: "Home" }));
  viewport.scroll(70);
  expect(load).toHaveBeenCalledTimes(2);
  dispose();
});

it("never loads from a parked, non-scrollable, busy, or failed window", () => {
  const viewport = viewportAt(120, 0);
  let cursor: string | null = "one";
  const load = vi.fn();
  const dispose = observeEarlierPageApproach(viewport, () => cursor, load);
  viewport.browse();
  viewport.scroll(110);
  viewport.clientHeight = viewport.scrollHeight;
  viewport.scroll(100);
  viewport.clientHeight = 600;
  cursor = null;
  viewport.scroll(90);
  expect(load).not.toHaveBeenCalled();
  cursor = "two";
  viewport.scroll(80);
  expect(load).not.toHaveBeenCalled();
  viewport.browse();
  viewport.scroll(70);
  expect(load).toHaveBeenCalledTimes(1);
  dispose();
});
