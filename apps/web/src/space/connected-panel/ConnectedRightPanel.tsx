import "./connected-panel.css";

import { useGT } from "gt-react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import {
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useId,
} from "react";

import { cn } from "~/ui/cn";
import { PushPin } from "~/ui/icons";

import {
  type ConnectedAddableView,
  type ConnectedPanelTab,
  ConnectedTabBar,
  connectedTabId,
} from "./ConnectedTabBar";

export type { ConnectedAddableView, ConnectedPanelTab };

export type ConnectedPanelPresentation = "docked" | "sheet";

export interface ConnectedRightPanelProps {
  readonly tabs: readonly ConnectedPanelTab[];
  readonly activeTabId: string;
  readonly onActiveTabChange: (tabId: string) => void;
  readonly onCloseTab?: ((tabId: string) => void) | undefined;
  /** Writes the active resource back to the saved Space layout. */
  readonly onPinTab?: ((tabId: string) => void) | undefined;
  readonly ariaLabel: string;
  /** Pauses the flare's layout projection while resizing or dragging. */
  readonly suppressLayoutAnimation?: boolean | undefined;
  readonly presentation?: ConnectedPanelPresentation | undefined;
  readonly sheetOpen?: boolean | undefined;
  readonly onSheetOpenChange?: ((open: boolean) => void) | undefined;
  readonly addableViews?: readonly ConnectedAddableView[] | undefined;
  readonly onTabDragStart?:
    | ((tabId: string, event: ReactPointerEvent<HTMLElement>) => void)
    | undefined;
  readonly onTabContextMenu?: ((tabId: string, event: MouseEvent<HTMLElement>) => void) | undefined;
  readonly dropInsertIndex?: number | null | undefined;
  readonly tabBarRef?: ((element: HTMLDivElement | null) => void) | undefined;
  /** Quiet trailing controls on the tab strip, e.g. focus mode. */
  readonly actions?: ReactNode | undefined;
  readonly className?: string | undefined;
  /** Content of the active tab. */
  readonly children: ReactNode;
}

// Spatial layer: the sheet glides on the panel curve and leaves the same way.
const SHEET_TRANSITION = { duration: 0.24, ease: [0.32, 0.72, 0, 1] } as const;
const SCRIM_TRANSITION = { duration: 0.2, ease: [0.32, 0.72, 0, 1] } as const;

export function ConnectedRightPanel({
  tabs,
  activeTabId,
  onActiveTabChange,
  onCloseTab,
  onPinTab,
  ariaLabel,
  suppressLayoutAnimation = false,
  presentation = "docked",
  sheetOpen = true,
  onSheetOpenChange,
  addableViews,
  onTabDragStart,
  onTabContextMenu,
  dropInsertIndex,
  tabBarRef,
  actions,
  className,
  children,
}: ConnectedRightPanelProps) {
  const gt = useGT();
  const idBase = useId();
  const panelId = `${idBase}-panel`;
  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  const tabBar = (
    <ConnectedTabBar
      tabs={tabs}
      activeTabId={activeTabId}
      onActiveTabChange={onActiveTabChange}
      onCloseTab={onCloseTab}
      idBase={idBase}
      panelId={panelId}
      ariaLabel={ariaLabel}
      variant={presentation === "sheet" ? "sheet" : "connected"}
      suppressLayoutAnimation={suppressLayoutAnimation}
      addableViews={addableViews}
      onTabDragStart={onTabDragStart}
      onTabContextMenu={onTabContextMenu}
      dropInsertIndex={dropInsertIndex}
      tabBarRef={tabBarRef}
    />
  );
  const trailing =
    actions || (onPinTab && activeTab) ? (
      <div data-connected="actions">
        {onPinTab && activeTab ? (
          <button
            type="button"
            data-connected="action"
            aria-label={gt("Pin {title} to this Space", { title: activeTab.title })}
            onClick={() => onPinTab(activeTab.id)}
          >
            <PushPin aria-hidden size={14} weight="regular" />
          </button>
        ) : null}
        {actions}
      </div>
    ) : null;
  const tabPanel = (part: "card" | "sheet-body") => (
    <div
      id={panelId}
      role="tabpanel"
      tabIndex={0}
      aria-labelledby={activeTab ? connectedTabId(idBase, activeTab.id) : undefined}
      data-connected={part}
      className={part === "card" ? "rounded-tl-xl" : undefined}
    >
      {children}
    </div>
  );

  if (presentation === "sheet") {
    const close = () => onSheetOpenChange?.(false);
    return (
      <MotionConfig reducedMotion="user">
        <AnimatePresence>
          {sheetOpen ? (
            <motion.div
              key="scrim"
              aria-hidden
              data-connected="sheet-scrim"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={SCRIM_TRANSITION}
              onClick={close}
            />
          ) : null}
          {sheetOpen ? (
            <motion.section
              key="sheet"
              aria-label={ariaLabel}
              data-connected="sheet"
              className={cn("rounded-t-2xl", className)}
              data-slot="connected-right-panel"
              data-presentation="sheet"
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={SHEET_TRANSITION}
              onKeyDown={(event) => {
                if (event.key === "Escape") close();
              }}
            >
              <header data-connected="sheet-head" data-ex-glass="surface">
                <button
                  type="button"
                  data-connected="sheet-handle"
                  aria-label={gt("Collapse panel")}
                  onClick={close}
                >
                  <span aria-hidden />
                </button>
                <div data-connected="sheet-tabs">
                  {tabBar}
                  {trailing}
                </div>
              </header>
              {tabPanel("sheet-body")}
            </motion.section>
          ) : null}
        </AnimatePresence>
      </MotionConfig>
    );
  }

  return (
    <MotionConfig reducedMotion="user">
      <section
        aria-label={ariaLabel}
        data-connected="panel"
        className={className}
        data-slot="connected-right-panel"
        data-presentation="docked"
      >
        <div data-connected="strip">
          {tabBar}
          {trailing}
        </div>
        {tabPanel("card")}
      </section>
    </MotionConfig>
  );
}
