import "../space/space.css";
import "./shell.css";

import type { ConversationId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, type Ref, useState, useEffect, useRef, useSyncExternalStore } from "react";

import type { ExodusWordmarkVariant } from "~/ui/brand/ExodusWordmark";
import { ExodusFontPreloads } from "~/ui/ExodusFontPreloads";
import { ArrowCounterClockwise, ExodusIconProvider, PushPin, X } from "~/ui/icons";
import { CRISP_TRANSITION, INSTANT_TRANSITION } from "~/ui/motion/motionTokens";
import { TooltipProvider } from "~/ui/overlays/tooltip";
import {
  DEFAULT_EXODUS_THEME_ID,
  type ExodusThemeId,
  resolveExodusThemeAttributes,
} from "~/ui/theme";
import type { ConnectedAddableView } from "../space/connected-panel/ConnectedTabBar";
import { defaultSpaceStore, type SpaceStore } from "../space/spaceStore";
import { SpaceWorkspace } from "../space/SpaceWorkspace";
import { useMediaQuery } from "~/ui/hooks/useMediaQuery";
import { CompactNavigation, NAV_COMPACT_WIDTH, NAV_HIDE_RAIL_WIDTH } from "./CompactNavigation";
import { ShellBottomCluster } from "./ShellBottomCluster";
import { ShellTopBar } from "./ShellTopBar";
import "./workspace/shellViewLoaders";

export interface ExodusShellProps {
  readonly theme?: ExodusThemeId;
  readonly wordmarkVariant?: ExodusWordmarkVariant | undefined;
  readonly topBarTrailingSlot?: ReactNode | undefined;
  readonly topBarActionsRef?: Ref<HTMLDivElement> | undefined;
  readonly windowControlsSlot?: ReactNode;
  readonly activeConversationId?: ConversationId | null | undefined;
  readonly addableViews?: readonly ConnectedAddableView[] | undefined;
  readonly store?: SpaceStore;
  readonly pendingCount?: number;
  readonly onOpenPending?: (() => void) | undefined;
  readonly onOpenSettings?: (() => void) | undefined;
  readonly commandPaletteOpen?: boolean;
  readonly onCommandPaletteOpenChange?: (open: boolean) => void;
  readonly renderCommandPalette?: () => ReactNode;
  readonly settingsOpen?: boolean;
  readonly onSettingsOpenChange?: (open: boolean) => void;
  readonly renderSettingsOverlay?: () => ReactNode;
  readonly onboardingMode?: boolean;
  readonly pendingOverlayOpen?: boolean;
  readonly onPendingOverlayOpenChange?: (open: boolean) => void;
  readonly renderPendingOverlay?: () => ReactNode;
  readonly children?: ReactNode;
}

interface ShellOverlayHostProps {
  readonly open: boolean;
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

function ShellOverlayHost({ open, title, onClose, children }: ShellOverlayHostProps) {
  const gt = useGT();
  const reducedMotion = useReducedMotion() === true;
  const transition = reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION;
  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          key="shell-overlay-host"
          data-ex-overlay-backdrop=""
          role="presentation"
          initial={reducedMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={transition}
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              onClose();
            }
          }}
        >
          <motion.div
            data-ex-glass="dropdown"
            data-ex-overlay-dialog=""
            role="dialog"
            aria-label={title}
            initial={reducedMotion ? false : { opacity: 0, scale: 0.97, y: 6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 6 }}
            transition={transition}
          >
            <div data-ex-overlay-header="">
              <span>{title}</span>
              <button type="button" data-ex-icon-btn="" aria-label={gt("Close")} onClick={onClose}>
                <X size={14} weight="regular" aria-hidden="true" />
              </button>
            </div>
            <div data-ex-overlay-body="">{children}</div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

export function ExodusShell({
  theme = DEFAULT_EXODUS_THEME_ID,
  wordmarkVariant = "l2",
  topBarTrailingSlot,
  topBarActionsRef,
  windowControlsSlot,
  activeConversationId,
  addableViews,
  store = defaultSpaceStore,
  pendingCount = 0,
  onOpenPending,
  onOpenSettings,
  commandPaletteOpen: _commandPaletteOpen = false,
  onCommandPaletteOpenChange: _onCommandPaletteOpenChange,
  renderCommandPalette,
  settingsOpen = false,
  onSettingsOpenChange,
  renderSettingsOverlay,
  onboardingMode = false,
  pendingOverlayOpen = false,
  onPendingOverlayOpenChange,
  renderPendingOverlay,
  children,
}: ExodusShellProps) {
  const gt = useGT();
  const reducedMotion = useReducedMotion() === true;
  const overlayTransition = reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION;
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const compact = useMediaQuery({ max: NAV_COMPACT_WIDTH });
  const hideRail = useMediaQuery({ max: NAV_HIDE_RAIL_WIDTH });
  const [drawerOpen, setDrawerOpen] = useState(false);
  const shellRef = useRef<HTMLDivElement>(null);
  // The temporary drawer must stay closed after touching a different shell mode.
  const canShowDrawer = compact && !settingsOpen && !onboardingMode;
  if (!canShowDrawer && drawerOpen) setDrawerOpen(false);
  const drawerVisible = canShowDrawer && drawerOpen;
  const navOverride = compact
    ? {
        hideRail,
        open: drawerVisible,
        show: () => setDrawerOpen(true),
        close: () => {
          const shell = shellRef.current;
          const focused = shell?.ownerDocument.activeElement;
          if (focused?.closest("[data-ex-navigation-drawer]") && shell?.contains(focused)) {
            shell.querySelector<HTMLElement>("[data-ex-navigation-toggle]")?.focus();
          }
          setDrawerOpen(false);
        },
        toggle: () => setDrawerOpen((previous) => !previous),
      }
    : null;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- owns the window Escape listener while the drawer's portal is active.
  useEffect(() => {
    if (!drawerVisible) return;
    // The kept-alive Contacts view uses a portal, so React events do not
    // necessarily bubble through the rail. Let the active search handle Escape first.
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const insideDrawer = target.closest("[data-ex-navigation-drawer]");
      if (!insideDrawer && !target.closest("[data-ex-navigation-toggle]")) return;
      event.preventDefault();
      setDrawerOpen(false);
      target
        .closest("[data-exodus-shell]")
        ?.querySelector<HTMLElement>("[data-ex-navigation-toggle]")
        ?.focus();
    };
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [drawerVisible]);

  const activeTempLayer = snapshot.temporaryStack.at(-1);
  const themeAttributes = resolveExodusThemeAttributes(theme);
  const settingsOverlay = settingsOpen ? (renderSettingsOverlay?.() ?? null) : null;

  const handleOpenPending = () => {
    if (onOpenPending) {
      onOpenPending();
      return;
    }
    if (onPendingOverlayOpenChange) {
      onPendingOverlayOpenChange(true);
      return;
    }
    store.openResourceInTemporaryLayer({ kind: "attention" }, { label: gt("Pending") });
  };

  const handleSettingsClick = () => {
    if (onOpenSettings) {
      onOpenSettings();
      return;
    }
    onSettingsOpenChange?.(!settingsOpen);
  };

  return (
    <>
      <ExodusFontPreloads />
      <ExodusIconProvider>
        <TooltipProvider>
          <CompactNavigation.Provider value={navOverride}>
            <div ref={shellRef} {...themeAttributes} data-testid="exodus-shell">
              <ShellTopBar
                store={store}
                snapshot={snapshot}
                pendingCount={pendingCount}
                onOpenPending={handleOpenPending}
                wordmarkVariant={wordmarkVariant}
                overlayMode={settingsOverlay !== null || onboardingMode}
                trailingSlot={topBarTrailingSlot}
                trailingActionsRef={topBarActionsRef}
                windowControlsSlot={windowControlsSlot}
              />

              {!onboardingMode && settingsOverlay === null && snapshot.temporaryStack.length > 0 ? (
                <div data-ex-temp-layer-bar="" data-testid="shell-temporary-layer-bar">
                  <div data-ex-temp-layer-meta="">
                    <strong>{activeTempLayer?.label ?? <T>Temporary view</T>}</strong>
                    <span>
                      <T>Not saved in this Space</T>
                    </span>
                  </div>
                  <div data-ex-temp-layer-actions="">
                    <button
                      type="button"
                      data-ex-button=""
                      data-testid="temp-layer-back"
                      onClick={() => store.popTemporaryLayer()}
                    >
                      <ArrowCounterClockwise size={13} weight="regular" aria-hidden="true" />
                      <T>Back</T>
                    </button>
                    <button
                      type="button"
                      data-ex-button="primary"
                      data-testid="temp-layer-pin"
                      onClick={() => store.pinTemporaryToSaved()}
                    >
                      <PushPin size={13} weight="regular" aria-hidden="true" />
                      <T>Pin to Space</T>
                    </button>
                  </div>
                </div>
              ) : null}

              <div data-ex-shell-body="">
                {children ?? (
                  <SpaceWorkspace
                    store={store}
                    activeConversationId={activeConversationId}
                    addableViews={addableViews}
                    compactNavigation={navOverride}
                    renderRailFooter={(expanded) => (
                      <ShellBottomCluster
                        expanded={expanded}
                        onOpenSettings={handleSettingsClick}
                      />
                    )}
                  />
                )}
                <AnimatePresence>
                  {settingsOverlay !== null ? (
                    <motion.div
                      key="settings-overlay"
                      data-ex-stage-overlay="fullscreen"
                      initial={reducedMotion ? false : { opacity: 0, scale: 0.99 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.99 }}
                      transition={overlayTransition}
                    >
                      {settingsOverlay}
                    </motion.div>
                  ) : null}
                </AnimatePresence>

                {renderCommandPalette?.() ?? null}

                <ShellOverlayHost
                  open={pendingOverlayOpen}
                  title={gt("Pending items")}
                  onClose={() => onPendingOverlayOpenChange?.(false)}
                >
                  {renderPendingOverlay?.()}
                </ShellOverlayHost>
              </div>
            </div>
          </CompactNavigation.Provider>
        </TooltipProvider>
      </ExodusIconProvider>
    </>
  );
}
