import { createContext } from "react";
import { CENTER_ACTIVITY_MIN_WIDTH_PX } from "~/space/layout/layoutSizing";

// Include the normal stage's trailing margin and its two borders.
export const NAV_COMPACT_WIDTH = CENTER_ACTIVITY_MIN_WIDTH_PX + 248 + 10;
export const NAV_HIDE_RAIL_WIDTH = CENTER_ACTIVITY_MIN_WIDTH_PX + 54 + 10;

export interface CompactNavigationState {
  readonly hideRail: boolean;
  readonly open: boolean;
  readonly show: () => void;
  readonly close: () => void;
  readonly toggle: () => void;
}

/** Null means the ordinary Space navigation preference applies. */
export const CompactNavigation = createContext<CompactNavigationState | null>(null);
