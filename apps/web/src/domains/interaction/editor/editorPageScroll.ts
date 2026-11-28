import type { KeyboardEvent } from "react";

const PAGE_SCROLL_BOUNDARY_EPSILON_PX = 1;

export type PageScrollKey = "PageUp" | "PageDown";

export type PageScrollMetrics = {
  clientHeight: number;
  scrollHeight: number;
  scrollTop: number;
};

export function canScrollInDirection(
  { clientHeight, scrollHeight, scrollTop }: PageScrollMetrics,
  key: PageScrollKey,
): boolean {
  const maxScrollTop = Math.max(0, scrollHeight - clientHeight);
  const clampedScrollTop = Math.min(maxScrollTop, Math.max(0, scrollTop));
  return key === "PageUp"
    ? clampedScrollTop > PAGE_SCROLL_BOUNDARY_EPSILON_PX
    : clampedScrollTop < maxScrollTop - PAGE_SCROLL_BOUNDARY_EPSILON_PX;
}

export function getTimelinePageScrollKey({
  altKey,
  clientHeight,
  ctrlKey,
  defaultPrevented,
  isComposing,
  key,
  keyCode,
  metaKey,
  scrollHeight,
  scrollTop,
  shiftKey,
}: {
  altKey: boolean;
  clientHeight: number;
  ctrlKey: boolean;
  defaultPrevented: boolean;
  isComposing: boolean;
  key: string;
  keyCode: number;
  metaKey: boolean;
  scrollHeight: number;
  scrollTop: number;
  shiftKey: boolean;
}): PageScrollKey | null {
  if (key !== "PageUp" && key !== "PageDown") {
    return null;
  }
  if (
    defaultPrevented ||
    isComposing ||
    keyCode === 229 ||
    altKey ||
    ctrlKey ||
    metaKey ||
    shiftKey
  ) {
    return null;
  }

  const editorCanScroll = canScrollInDirection({ clientHeight, scrollHeight, scrollTop }, key);
  return editorCanScroll ? null : key;
}

export function handleEditorPageScrollKeyDown(
  event: KeyboardEvent<HTMLDivElement>,
  onPageScrollKeyDown: ((key: PageScrollKey) => void) | undefined,
  onPageScrollRelease: (() => void) | undefined,
) {
  if (
    event.key === "Control" ||
    event.key === "Meta" ||
    event.key === "Alt" ||
    event.key === "Shift"
  ) {
    onPageScrollRelease?.();
  }
  if (event.key !== "PageUp" && event.key !== "PageDown") return;
  const target = event.currentTarget.querySelector(
    '[data-testid="composer-editor"]',
  ) as HTMLElement | null;
  if (!target) return;
  const pageScrollKey = getTimelinePageScrollKey({
    altKey: event.altKey,
    clientHeight: target.clientHeight,
    ctrlKey: event.ctrlKey,
    defaultPrevented: event.defaultPrevented,
    isComposing: event.nativeEvent.isComposing,
    key: event.key,
    keyCode: event.keyCode,
    metaKey: event.metaKey,
    scrollHeight: target.scrollHeight,
    scrollTop: target.scrollTop,
    shiftKey: event.shiftKey,
  });
  if (!pageScrollKey) {
    onPageScrollRelease?.();
    return;
  }
  if (!onPageScrollKeyDown) return;
  event.preventDefault();
  onPageScrollKeyDown(pageScrollKey);
}
