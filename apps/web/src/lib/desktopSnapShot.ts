import type { DesktopBridge } from "@exodus/contracts/host";

const SNAP_SHOT_FOCUS_EVENT = "exodus:focus-composer";

export function dispatchSnapShotComposerFocus(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(SNAP_SHOT_FOCUS_EVENT));
}

export function getDesktopSnapShotBridge(): DesktopBridge | undefined {
  return typeof window === "undefined" ? undefined : window.desktopBridge;
}
