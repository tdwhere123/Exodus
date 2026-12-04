import { useGT } from "gt-react";
import { motion, useReducedMotion } from "motion/react";
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";

import { observeResize } from "~/ui/dom/observeResize";
import { X } from "~/ui/icons";
import {
  computeHorizontalOverflowState,
  isSameOverflowState,
  NO_HORIZONTAL_OVERFLOW,
} from "~/ui/navigation/tabOverflow";

import {
  CONNECTED_TAB_GUTTER,
  CONNECTED_TAB_HEIGHT,
  type ConnectedAddableView,
  type ConnectedPanelTab,
  resolveConnectedTabFlanks,
  resolveConnectedTabKeyTarget,
} from "./connectedTabGeometry";
import { ConnectedTabControls } from "./ConnectedTabControls";

export type { ConnectedAddableView, ConnectedPanelTab } from "./connectedTabGeometry";

export type ConnectedTabBarVariant = "connected" | "sheet";

// Inter-component layer: critically damped so the concave flare glides visibly without overshoot.
const FLARE_TRANSITION = { type: "spring", duration: 0.22, bounce: 0 } as const;
const FLANKS = resolveConnectedTabFlanks();

function FlareFlank({
  side,
  flushStart = false,
  animated,
}: {
  side: "start" | "end";
  flushStart?: boolean;
  animated: boolean;
}) {
  const isFlushStart = side === "start" && flushStart;
  const flank = isFlushStart ? FLANKS.flushStart : FLANKS[side];
  const width = isFlushStart ? FLANKS.flushStartWidth : FLANKS.width;
  const props = {
    "aria-hidden": true,
    "data-side": side,
    "data-connected": "flank",
    width,
    height: FLANKS.height,
    viewBox: `0 0 ${width} ${FLANKS.height}`,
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
  flushStart,
}: {
  variant: ConnectedTabBarVariant;
  layoutId: string;
  animated: boolean;
  activeTabId: string;
  flushStart: boolean;
}) {
  const content =
    variant === "connected" ? (
      <>
        <FlareFlank side="start" flushStart={flushStart} animated={animated} />
        <span data-connected="flare-mid" />
        <FlareFlank side="end" animated={animated} />
      </>
    ) : null;
  const part = variant === "connected" ? "flare" : "sheet-pill";
  if (!animated) {
    return (
      <span
        aria-hidden
        data-connected={part}
        data-flush-start={flushStart ? "" : undefined}
        data-layout-animated="false"
      >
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
      data-flush-start={flushStart ? "" : undefined}
      data-layout-animated="true"
    >
      {content}
    </motion.span>
  );
}

function preventMiddleClickAutoscroll(event: MouseEvent<HTMLDivElement>) {
  if (event.button === 1) event.preventDefault();
}

function useHorizontalTabOverflow(scroller: HTMLDivElement | null) {
  const [overflow, setOverflow] = useState(NO_HORIZONTAL_OVERFLOW);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- mirrors scroller geometry into overflow button and edge-fade state before paint
  useLayoutEffect(() => {
    if (!scroller) return;
    const measure = () => {
      const overflowControl =
        scroller.parentElement?.querySelector<HTMLElement>("[data-overflow-control]");
      const controls = overflowControl?.parentElement;
      const controlWidth = overflowControl?.offsetWidth ?? 0;
      const reservedSpace = controls
        ? controlWidth +
          (Number.parseFloat(
            getComputedStyle(controls)[
              controls.childElementCount > 1 ? "columnGap" : "paddingInlineStart"
            ],
          ) || 0)
        : 0;
      const fitsWithoutOverflowControl =
        scroller.scrollWidth <= scroller.clientWidth + reservedSpace + 1;
      const next = fitsWithoutOverflowControl
        ? NO_HORIZONTAL_OVERFLOW
        : computeHorizontalOverflowState(scroller);
      setOverflow((current) => (isSameOverflowState(current, next) ? current : next));
    };
    measure();
    scroller.addEventListener("scroll", measure, { passive: true });
    const track = scroller.firstElementChild;
    const stopObserving = observeResize(track ? [scroller, track] : scroller, measure);
    return () => {
      scroller.removeEventListener("scroll", measure);
      stopObserving();
    };
  }, [scroller]);

  return overflow;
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
  /** Freezes the flare in place, e.g. while resizing or during tab drag. */
  readonly suppressLayoutAnimation?: boolean | undefined;
  readonly addableViews?: readonly ConnectedAddableView[] | undefined;
  readonly onTabDragStart?:
    | ((tabId: string, event: ReactPointerEvent<HTMLElement>) => void)
    | undefined;
  readonly onTabContextMenu?: ((tabId: string, event: MouseEvent<HTMLElement>) => void) | undefined;
  readonly dropInsertIndex?: number | null | undefined;
  readonly tabBarRef?: ((element: HTMLDivElement | null) => void) | undefined;
  readonly dockZoneRef?: ((element: HTMLDivElement | null) => void) | undefined;
}

export function connectedTabId(idBase: string, tabId: string) {
  return `${idBase}-tab-${encodeURIComponent(tabId)}`;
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
  addableViews,
  onTabDragStart,
  onTabContextMenu,
  dropInsertIndex = null,
  tabBarRef,
  dockZoneRef,
}: ConnectedTabBarProps) {
  const gt = useGT();
  const reducedMotion = useReducedMotion() ?? false;
  const animated = !suppressLayoutAnimation && !reducedMotion;
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const overflow = useHorizontalTabOverflow(scroller);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- scrolls newly selected tab into view inside the horizontal scroller
  useEffect(() => {
    if (!scroller || !activeTabId) return;
    const activeEl = document.getElementById(connectedTabId(idBase, activeTabId));
    if (!activeEl || !scroller.contains(activeEl)) return;
    const tab = activeEl.getBoundingClientRect();
    const visible = scroller.getBoundingClientRect();
    const offset =
      tab.left < visible.left
        ? tab.left - visible.left
        : tab.right > visible.right
          ? tab.right - visible.right
          : 0;
    if (offset !== 0) scroller.scrollBy({ left: offset });
  }, [activeTabId, idBase, scroller]);

  const focusTab = (tabId: string) => {
    onActiveTabChange(tabId);
    document.getElementById(connectedTabId(idBase, tabId))?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const tab = tabs[index];
    if (
      tab &&
      tab.dockable !== false &&
      onTabContextMenu &&
      (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
    ) {
      event.preventDefault();
      const bounds = event.currentTarget.getBoundingClientRect();
      event.currentTarget.dispatchEvent(
        new globalThis.MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: bounds.left,
          clientY: bounds.bottom,
        }),
      );
      return;
    }
    if ((event.key === "Delete" || event.key === "Backspace") && tab?.closable && onCloseTab) {
      event.preventDefault();
      const neighbor = tabs[index + 1] ?? tabs[index - 1];
      onCloseTab(tab.id);
      if (neighbor) focusTab(neighbor.id);
      return;
    }
    const rtl = scroller && getComputedStyle(scroller).direction === "rtl";
    const key =
      rtl && event.key === "ArrowLeft"
        ? "ArrowRight"
        : rtl && event.key === "ArrowRight"
          ? "ArrowLeft"
          : event.key;
    const target = resolveConnectedTabKeyTarget(key, index, tabs.length);
    const next = target === null ? undefined : tabs[target];
    if (!next) return;
    event.preventDefault();
    focusTab(next.id);
  };

  return (
    <div data-connected="tabbar-shell" data-variant={variant}>
      <div
        ref={(element) => {
          if (element === null && scroller?.isConnected) return;
          setScroller(element);
          dockZoneRef?.(element);
        }}
        data-connected="tabbar-scroller"
        data-variant={variant}
        data-overflow={overflow.hasOverflow ? "" : undefined}
        data-overflow-start={overflow.canScrollStart ? "" : undefined}
        data-overflow-end={overflow.canScrollEnd ? "" : undefined}
      >
        <div
          ref={tabBarRef}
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
                data-dock-tab={tab.id}
                data-dock-before-key={tab.dockBeforeKey ?? tab.id}
                data-active={active || undefined}
                data-closable={tab.closable || undefined}
                onMouseDown={preventMiddleClickAutoscroll}
                onAuxClick={(event) => {
                  if (event.button !== 1 || !tab.closable || !onCloseTab) return;
                  event.preventDefault();
                  onCloseTab(tab.id);
                }}
                onPointerDown={(event) => {
                  if (
                    event.target instanceof Element &&
                    event.target.closest('[data-connected="tab-close"]')
                  ) {
                    return;
                  }
                  if (tab.dockable !== false) onTabDragStart?.(tab.id, event);
                }}
                onContextMenu={(event) => {
                  if (tab.dockable === false || !onTabContextMenu) return;
                  event.preventDefault();
                  onTabContextMenu(tab.id, event);
                }}
              >
                {dropInsertIndex === index ? (
                  <span aria-hidden="true" data-connected="drop-indicator" data-position="before" />
                ) : null}
                {active ? (
                  <ActiveFlare
                    variant={variant}
                    layoutId={`${idBase}-active-${variant}`}
                    animated={animated}
                    activeTabId={activeTabId}
                    flushStart={index === 0}
                  />
                ) : null}
                <button
                  type="button"
                  role="tab"
                  id={connectedTabId(idBase, tab.id)}
                  aria-selected={active}
                  aria-controls={active ? panelId : undefined}
                  aria-haspopup={tab.dockable !== false && onTabContextMenu ? "menu" : undefined}
                  tabIndex={active ? 0 : -1}
                  data-connected="tab-trigger"
                  onClick={() => onActiveTabChange(tab.id)}
                  onKeyDown={(event) => onKeyDown(event, index)}
                >
                  <TabIcon aria-hidden size={14} weight="regular" />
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
                    <X aria-hidden size={12} weight="regular" />
                  </button>
                ) : null}
              </div>
            );
          })}
          {dropInsertIndex !== null && dropInsertIndex >= tabs.length ? (
            <span aria-hidden="true" data-connected="drop-indicator" data-position="end" />
          ) : null}
        </div>
      </div>

      <ConnectedTabControls
        overflowTabs={overflow.hasOverflow ? tabs : undefined}
        activeTabId={activeTabId}
        onActiveTabChange={focusTab}
        addableViews={addableViews}
      />
    </div>
  );
}
