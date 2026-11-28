import { useGT } from "gt-react";
import { motion, useReducedMotion } from "motion/react";
import type { KeyboardEvent } from "react";

import { type Icon, X } from "~/ui/icons";

import {
  CONNECTED_TAB_GUTTER,
  CONNECTED_TAB_HEIGHT,
  resolveConnectedTabFlanks,
  resolveConnectedTabKeyTarget,
} from "./connectedTabGeometry";

export interface ConnectedPanelTab {
  readonly id: string;
  readonly title: string;
  readonly icon: Icon;
  readonly closable?: boolean;
}

export type ConnectedTabBarVariant = "connected" | "sheet";

// Inter-component layer: critically damped so the concave flare glides visibly without overshoot.
const FLARE_TRANSITION = { type: "spring", duration: 0.24, bounce: 0 } as const;
const FLANKS = resolveConnectedTabFlanks();

function FlareFlank({ side, animated }: { side: "start" | "end"; animated: boolean }) {
  const flank = FLANKS[side];
  const props = {
    "aria-hidden": true,
    "data-side": side,
    "data-connected": "flank",
    width: FLANKS.width,
    height: FLANKS.height,
    viewBox: `0 0 ${FLANKS.width} ${FLANKS.height}`,
  } as const;
  const paths = (
    <>
      <path data-part="fill" d={flank.fill} />
      <path data-part="line" d={flank.line} />
    </>
  );
  // Layout children counter-scale while the shared flare stretches between tabs.
  return animated ? (
    <motion.svg layout {...props}>
      {paths}
    </motion.svg>
  ) : (
    <svg {...props}>{paths}</svg>
  );
}

function ActiveFlare({
  variant,
  layoutId,
  animated,
  activeTabId,
}: {
  variant: ConnectedTabBarVariant;
  layoutId: string;
  animated: boolean;
  activeTabId: string;
}) {
  const content =
    variant === "connected" ? (
      <>
        <FlareFlank side="start" animated={animated} />
        <span data-connected="flare-mid" />
        <FlareFlank side="end" animated={animated} />
      </>
    ) : null;
  const part = variant === "connected" ? "flare" : "sheet-pill";
  if (!animated) {
    return (
      <span aria-hidden data-connected={part} data-layout-animated="false">
        {content}
      </span>
    );
  }
  return (
    <motion.span
      aria-hidden
      layoutId={layoutId}
      layoutDependency={activeTabId}
      transition={FLARE_TRANSITION}
      data-connected={part}
      data-layout-animated="true"
    >
      {content}
    </motion.span>
  );
}

export interface ConnectedTabBarProps {
  readonly tabs: readonly ConnectedPanelTab[];
  readonly activeTabId: string;
  readonly onActiveTabChange: (tabId: string) => void;
  readonly onCloseTab?: ((tabId: string) => void) | undefined;
  readonly idBase: string;
  readonly panelId: string;
  readonly ariaLabel: string;
  readonly variant?: ConnectedTabBarVariant | undefined;
  /** Freezes the flare in place, e.g. while the panel is being drag-resized. */
  readonly suppressLayoutAnimation?: boolean | undefined;
}

export function connectedTabId(idBase: string, tabId: string) {
  return `${idBase}-tab-${tabId}`;
}

export function ConnectedTabBar({
  tabs,
  activeTabId,
  onActiveTabChange,
  onCloseTab,
  idBase,
  panelId,
  ariaLabel,
  variant = "connected",
  suppressLayoutAnimation = false,
}: ConnectedTabBarProps) {
  const gt = useGT();
  const reducedMotion = useReducedMotion() ?? false;
  const animated = !suppressLayoutAnimation && !reducedMotion;

  const focusTab = (tabId: string) => {
    onActiveTabChange(tabId);
    document.getElementById(connectedTabId(idBase, tabId))?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const tab = tabs[index];
    if ((event.key === "Delete" || event.key === "Backspace") && tab?.closable && onCloseTab) {
      event.preventDefault();
      const neighbor = tabs[index + 1] ?? tabs[index - 1];
      onCloseTab(tab.id);
      if (neighbor) focusTab(neighbor.id);
      return;
    }
    const target = resolveConnectedTabKeyTarget(event.key, index, tabs.length);
    const next = target === null ? undefined : tabs[target];
    if (!next) return;
    event.preventDefault();
    focusTab(next.id);
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      aria-orientation="horizontal"
      data-connected="tabbar"
      data-variant={variant}
      data-layout-suppressed={suppressLayoutAnimation || undefined}
      style={
        variant === "connected"
          ? { paddingInlineStart: CONNECTED_TAB_GUTTER, height: CONNECTED_TAB_HEIGHT }
          : undefined
      }
    >
      {tabs.map((tab, index) => {
        const active = tab.id === activeTabId;
        const TabIcon = tab.icon;
        return (
          <div
            key={tab.id}
            data-connected="tab"
            data-active={active || undefined}
            data-closable={tab.closable || undefined}
          >
            {active ? (
              <ActiveFlare
                variant={variant}
                layoutId={`${idBase}-active-${variant}`}
                animated={animated}
                activeTabId={activeTabId}
              />
            ) : null}
            <button
              type="button"
              role="tab"
              id={connectedTabId(idBase, tab.id)}
              aria-selected={active}
              aria-controls={active ? panelId : undefined}
              tabIndex={active ? 0 : -1}
              data-connected="tab-trigger"
              onClick={() => onActiveTabChange(tab.id)}
              onKeyDown={(event) => onKeyDown(event, index)}
            >
              <TabIcon aria-hidden size={14} weight={active ? "duotone" : "regular"} />
              <span data-connected="tab-label">{tab.title}</span>
            </button>
            {tab.closable && onCloseTab ? (
              <button
                type="button"
                tabIndex={-1}
                aria-label={gt("Close {title}", { title: tab.title })}
                data-connected="tab-close"
                onClick={() => onCloseTab(tab.id)}
              >
                <X aria-hidden size={11} weight="bold" />
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
