import { useGT } from "gt-react";
import { fileDisplayName } from "@exodus/shared/path";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/ui/overlays/tooltip";
import { motion } from "motion/react";
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useLayoutEffect,
  useState,
} from "react";

import { flushSync } from "react-dom";
import { observeResize } from "~/ui/dom/observeResize";
import { useExodusReducedMotion } from "~/ui/motion/motionTokens";
import { DotsSixVertical, X } from "~/ui/icons";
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

function useHorizontalTabOverflow(scroller: HTMLDivElement | null, selectedId: string) {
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
    const track = scroller.firstElementChild;
    // Reveal the whole tab, including close, on resize or selection. Manual scrolling stays free.
    const revealAndMeasure = () => {
      const trigger = document.getElementById(selectedId);
      if (trigger && scroller.contains(trigger)) {
        const tab = (trigger.closest('[data-connected="tab"]') ?? trigger).getBoundingClientRect();
        const visible = scroller.getBoundingClientRect();
        const offset =
          tab.left < visible.left || tab.width > visible.width
            ? tab.left - visible.left
            : Math.max(0, tab.right - visible.right);
        if (offset) scroller.scrollBy({ left: offset });
      }
      measure();
    };
    revealAndMeasure();
    scroller.addEventListener("scroll", measure, { passive: true });
    // The overflow menu changes the observed width. Commit outside the observer delivery.
    let frame: number | undefined;
    const stopObserving = observeResize(track ? [scroller, track] : scroller, () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        revealAndMeasure();
      });
    });
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", measure);
      stopObserving();
    };
  }, [scroller, selectedId]);

  return overflow;
}

export interface ConnectedTabBarProps {
  readonly textOnly?: boolean | undefined;
  readonly showDragHandle?: boolean;
  readonly showSingleTabClose?: boolean;
  readonly featuredTabs?:
    | readonly {
        readonly id: string;
        readonly soloContent: ReactNode;
        readonly compactContent: ReactNode;
        readonly activeAccessory: ReactNode;
        readonly popoverId: string;
      }[]
    | undefined;
  readonly tabs: readonly ConnectedPanelTab[];
  readonly activeTabId: string;
  readonly onActiveTabChange: (tabId: string) => void;
  readonly onCloseTab?: ((tabId: string) => boolean | void) | undefined;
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
  textOnly = false,
  showDragHandle = false,
  showSingleTabClose = true,
  tabs,
  featuredTabs,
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
  const reducedMotion = useExodusReducedMotion();
  const animated = !suppressLayoutAnimation && !reducedMotion;
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const overflow = useHorizontalTabOverflow(scroller, connectedTabId(idBase, activeTabId));

  const focusTab = (tabId: string) => {
    onActiveTabChange(tabId);
    document.getElementById(connectedTabId(idBase, tabId))?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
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
      if (event.repeat) return;
      // The pane owns successor selection (the visible tabs can group several resources).
      // Don't activate a second neighbor or dispatch into a restored temporary layer.
      const closed = flushSync(() => onCloseTab(tab.id));
      if (closed !== false) {
        scroller
          ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
          ?.focus({ preventScroll: true });
      }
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
            const featured = featuredTabs?.find((entry) => entry.id === tab.id);
            const solo = featured && tabs.length === 1;
            const popoverTarget = active ? featured?.popoverId : undefined;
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
                {active && !solo && (!textOnly || tabs.length > 1) ? (
                  <ActiveFlare
                    variant={textOnly ? "sheet" : variant}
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
                  popoverTarget={popoverTarget}
                  aria-controls={active ? panelId : undefined}
                  aria-haspopup={
                    popoverTarget
                      ? "dialog"
                      : tab.dockable !== false && onTabContextMenu
                        ? "menu"
                        : undefined
                  }
                  tabIndex={active ? 0 : -1}
                  data-connected="tab-trigger"
                  onClick={
                    popoverTarget
                      ? undefined
                      : (event) => {
                          // Activating the tab can attach its popover target before the native click completes.
                          if (featured) event.preventDefault();
                          onActiveTabChange(tab.id);
                        }
                  }
                  onKeyDown={(event) => onKeyDown(event, index)}
                >
                  {featured ? (
                    solo ? (
                      featured.soloContent
                    ) : (
                      featured.compactContent
                    )
                  ) : (
                    <>
                      {showDragHandle && (
                        <DotsSixVertical data-connected="tab-grip" aria-hidden size={14} />
                      )}
                      {!textOnly && <TabIcon aria-hidden size={14} weight="regular" />}
                      {tab.directory ? (
                        <Tooltip>
                          <TooltipTrigger render={<span data-connected="tab-label" />}>
                            {tab.title}{" "}
                            <span data-connected="tab-directory">
                              · {fileDisplayName(tab.directory)}
                            </span>
                          </TooltipTrigger>
                          <TooltipPopup>{tab.directory}</TooltipPopup>
                        </Tooltip>
                      ) : (
                        <span data-connected="tab-label">{tab.title}</span>
                      )}
                    </>
                  )}
                </button>
                {tab.closable && onCloseTab && (showSingleTabClose || tabs.length > 1) ? (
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

      {tabs.length > 1 && featuredTabs?.find((entry) => entry.id === activeTabId)?.activeAccessory}
      <ConnectedTabControls
        overflowTabs={overflow.hasOverflow ? tabs : undefined}
        activeTabId={activeTabId}
        onActiveTabChange={focusTab}
        addableViews={addableViews}
      />
    </div>
  );
}
