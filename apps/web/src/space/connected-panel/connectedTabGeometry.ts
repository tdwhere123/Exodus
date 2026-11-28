import type { Icon } from "~/ui/icons";

export interface ConnectedPanelTab {
  readonly id: string;
  readonly title: string;
  readonly icon: Icon;
  readonly closable?: boolean;
  readonly dockable?: boolean;
  readonly dockBeforeKey?: string | undefined;
}

export interface ConnectedAddableView {
  readonly id: string;
  readonly label: string;
  readonly icon: Icon;
  readonly onSelect: () => void;
}

export const CONNECTED_TAB_HEIGHT = 32;
const CONNECTED_TAB_RADIUS = 8;
const CONNECTED_TAB_FLARE = 8;
/** Clears the 12px top-left radius of the card below plus the flare reaching past the tab. */
export const CONNECTED_TAB_GUTTER = 20;

export type ConnectedTabSide = "start" | "end";

export interface ConnectedTabFlank {
  /** Surface fill; reaches 1px below the strip to cover the card's top hairline. */
  readonly fill: string;
  /** Hairline outline, inset half a pixel so a 1px stroke lands on whole device pixels. */
  readonly line: string;
}

export interface ConnectedTabFlanks {
  readonly width: number;
  readonly height: number;
  readonly start: ConnectedTabFlank;
  readonly end: ConnectedTabFlank;
}

function resolveFlank(
  side: ConnectedTabSide,
  { height, radius, flare }: { height: number; radius: number; flare: number },
): ConnectedTabFlank {
  const width = flare + radius;
  const x = (value: number) => (side === "start" ? value : width - value);
  const sweep = (value: 0 | 1) => (side === "start" ? value : 1 - value);
  const outer = flare + 0.5;
  const inner = radius - 0.5;
  return {
    fill: [
      `M ${x(0)} ${height + 1}`,
      `L ${x(0)} ${height}`,
      `A ${flare} ${flare} 0 0 ${sweep(0)} ${x(flare)} ${height - flare}`,
      `L ${x(flare)} ${radius}`,
      `A ${radius} ${radius} 0 0 ${sweep(1)} ${x(width)} 0`,
      `L ${x(width)} ${height + 1}`,
      "Z",
    ].join(" "),
    line: [
      `M ${x(0)} ${height + 0.5}`,
      `A ${outer} ${outer} 0 0 ${sweep(0)} ${x(outer)} ${height - flare}`,
      `L ${x(outer)} ${radius}`,
      `A ${inner} ${inner} 0 0 ${sweep(1)} ${x(width)} 0.5`,
    ].join(" "),
  };
}

/**
 * Both flanks of the active tab: an 8px convex top corner flowing into an 8px outward
 * concave fillet that lands on the card's top edge, so tab and card read as one surface.
 */
export function resolveConnectedTabFlanks({
  height = CONNECTED_TAB_HEIGHT,
  radius = CONNECTED_TAB_RADIUS,
  flare = CONNECTED_TAB_FLARE,
}: { height?: number; radius?: number; flare?: number } = {}): ConnectedTabFlanks {
  const dimensions = { height, radius, flare };
  return {
    width: flare + radius,
    height: height + 1,
    start: resolveFlank("start", dimensions),
    end: resolveFlank("end", dimensions),
  };
}

/** Roving-focus target for tablist keys; null leaves the key to the browser. */
export function resolveConnectedTabKeyTarget(
  key: string,
  index: number,
  count: number,
): number | null {
  if (count === 0) return null;
  if (key === "ArrowRight") return (index + 1) % count;
  if (key === "ArrowLeft") return (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}
