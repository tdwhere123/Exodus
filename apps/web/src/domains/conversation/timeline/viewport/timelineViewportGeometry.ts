import { observeResize } from "~/ui/dom/observeResize";

export function observeTimelineScrollbar(viewport: HTMLElement | null | undefined) {
  const stage = viewport?.closest<HTMLElement>("[data-slot='conversation-timeline-stage']");
  if (!viewport || !stage) return;
  const property = "--ex-timeline-scrollbar-inset";
  const apply = () => {
    // A classic scrollbar reserves equal gutters; an overlay scrollbar reserves none.
    stage.style.setProperty(property, `${(viewport.offsetWidth - viewport.clientWidth) / 2}px`);
  };
  apply();
  const stop = observeResize(viewport, apply);
  return () => {
    stop();
    stage.style.removeProperty(property);
  };
}

export function viewportAtEnd(viewport: HTMLElement) {
  return viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 2;
}

/** Virtual rows can shrink to fit a restored pane without a scroll event. */
export function observeTimelineEndOnResize(
  viewport: HTMLElement | null | undefined,
  onEnd: () => void,
) {
  if (!viewport) return;
  const content = viewport.firstElementChild;
  return observeResize(content ? [viewport, content] : viewport, () => {
    if (viewportAtEnd(viewport)) onEnd();
  });
}

export function rowIsOnScreen(node: HTMLElement, viewport: HTMLElement) {
  const row = node.getBoundingClientRect();
  const clip = viewport.getBoundingClientRect();
  return (
    node.checkVisibility?.() !== false &&
    Math.min(row.bottom, clip.bottom, window.innerHeight) > Math.max(row.top, clip.top, 0) &&
    Math.min(row.right, clip.right, window.innerWidth) > Math.max(row.left, clip.left, 0)
  );
}

export function anchorRowIsPaintable(row: HTMLElement, viewport: HTMLElement) {
  if (viewport.clientHeight === 0) return false;
  const box = row.getBoundingClientRect();
  if (box.height < 1 || box.width < 1) return false;
  const hasBody =
    (row.textContent?.trim().length ?? 0) > 0 ||
    row.querySelector("img, canvas, video, svg") !== null;
  return hasBody && rowIsOnScreen(row, viewport);
}
