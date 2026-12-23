import type { DesktopBridge } from "@exodus/contracts/host";
import { getDesktopBridge } from "../../platform/platformBridge";

const SNAP_SHOT_FOCUS_EVENT = "exodus:focus-composer";

export function dispatchSnapShotComposerFocus(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(SNAP_SHOT_FOCUS_EVENT));
}

export function getDesktopSnapShotBridge(): DesktopBridge | undefined {
  return getDesktopBridge();
}
