import "../space/space.css";
import "./shell.css";
import "./workspaceAppearance.css";

import type { ConversationId } from "@exodus/contracts/protocol/identity";
import { T } from "gt-react";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useState, useEffect, useRef, useSyncExternalStore } from "react";

import type { ExodusWordmarkVariant } from "~/ui/brand/ExodusWordmark";
import { ExodusFontPreloads } from "~/ui/ExodusFontPreloads";
import { ArrowCounterClockwise, ExodusIconProvider, PushPin } from "~/ui/icons";
import {
  CRISP_TRANSITION,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import { TooltipProvider } from "~/ui/overlays/tooltip";
import {
  DEFAULT_EXODUS_THEME_ID,
  type ExodusThemeId,
  type TypographyScale,
  resolveExodusThemeAttributes,
} from "~/ui/theme";
import type { ConnectedAddableView } from "../space/connected-panel/ConnectedTabBar";
import {
  minimumDockWidth,
  PANEL_GAP_PX,
  PANEL_SEPARATOR_WIDTH_PX,
  RESOURCES_DEFAULT_WIDTH_PX,
} from "../space/spaceLayout";
import { defaultSpaceStore, type SpaceStore } from "../space/spaceStore";
import { SpaceWorkspace, type SpaceWorkspaceProps } from "../space/SpaceWorkspace";
import { useMediaQuery } from "~/ui/hooks/useMediaQuery";
import { CompactNavigation, NAV_COMPACT_WIDTH, NAV_HIDE_RAIL_WIDTH } from "./CompactNavigation";
import { ShellBottomCluster } from "./ShellBottomCluster";
import { ShellTopBar } from "./ShellTopBar";
import type { LayoutMenu } from "./SpaceSwitcher";
import "./workspace/shellViewLoaders";

interface ExodusShellProps {
  readonly layoutMenu?: LayoutMenu | undefined;
  readonly theme?: ExodusThemeId;
  readonly textScale?: TypographyScale;
  readonly wordmarkVariant?: ExodusWordmarkVariant | undefined;
  readonly topBarTrailingSlot?: ReactNode | undefined;
  readonly navigationToggleSlot?: ReactNode;
  readonly windowControlsSlot?: ReactNode;
  readonly activeConversationId?: ConversationId | null | undefined;
  readonly addableViews?: readonly ConnectedAddableView[] | undefined;
  readonly freeformDocking?: SpaceWorkspaceProps["freeformDocking"];
  readonly store?: SpaceStore;
  readonly pendingCount?: number;
  readonly commandPaletteSlot?: ReactNode;
  readonly settingsOpen?: boolean;
  readonly onSettingsOpenChange?: (open: boolean) => void;
  readonly renderSettingsOverlay?: () => ReactNode;
  readonly capabilitiesOpen?: boolean;
  readonly onOpenCapabilities?: (() => void) | undefined;
  readonly renderCapabilitiesOverlay?: () => ReactNode;
  readonly onboardingMode?: boolean;
  readonly children?: ReactNode;
}

export function ExodusShell({
  layoutMenu,
  theme = DEFAULT_EXODUS_THEME_ID,
  textScale,
  wordmarkVariant = "l2",
  topBarTrailingSlot,
  navigationToggleSlot,
  windowControlsSlot,
  activeConversationId,
  addableViews,
  freeformDocking,
  store = defaultSpaceStore,
  pendingCount = 0,
  commandPaletteSlot,
  settingsOpen = false,
  onSettingsOpenChange,
  renderSettingsOverlay,
  capabilitiesOpen = false,
  onOpenCapabilities,
  renderCapabilitiesOverlay,
  onboardingMode = false,
  children,
}: ExodusShellProps) {
  const reducedMotion = useExodusReducedMotion() === true;
  const overlayTransition = reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION;
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const { resources } = snapshot.effectiveLayout;
  // Borrow the rail for wide reading surfaces without changing the Space's navigation choice.
  // Its normal width returns on tab switch. The toggle still opens a drawer at any size.
  const dockWidth =
    !resources.collapsed && snapshot.effectivePresentation === "dock"
      ? Math.max(
          minimumDockWidth(resources.root),
          snapshot.requestedResourcesWidthPx ?? resources.preferredWidthPx,
        )
      : 0;
  const compact = useMediaQuery({
    max:
      NAV_COMPACT_WIDTH +
      (dockWidth > RESOURCES_DEFAULT_WIDTH_PX
        ? dockWidth + PANEL_SEPARATOR_WIDTH_PX + 2 * PANEL_GAP_PX
        : 0),
  });
  const hideRail = useMediaQuery({ max: NAV_HIDE_RAIL_WIDTH });
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [floatingDock, setFloatingDock] = useState<HTMLDivElement | null>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  // The temporary drawer must stay closed after touching a different shell mode.
  const canShowDrawer = compact && !settingsOpen && !capabilitiesOpen && !onboardingMode;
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
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.repeat)
        return;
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
  const overlay = settingsOpen
    ? (renderSettingsOverlay?.() ?? null)
    : capabilitiesOpen
      ? (renderCapabilitiesOverlay?.() ?? null)
      : null;

  return (
    <>
      <ExodusFontPreloads />
      <ExodusIconProvider>
        <TooltipProvider>
          <CompactNavigation.Provider value={navOverride}>
            <div
              ref={shellRef}
              {...themeAttributes}
              data-text-scale={textScale}
              data-ex-desktop=""
              data-ex-reduced-motion={reducedMotion || undefined}
              data-testid="exodus-shell"
            >
              <ShellTopBar
                layoutMenu={layoutMenu}
                floatingDockRef={setFloatingDock}
                store={store}
                snapshot={snapshot}
                pendingCount={pendingCount}
                wordmarkVariant={wordmarkVariant}
                overlayMode={overlay !== null || onboardingMode}
                trailingSlot={topBarTrailingSlot}
                navigationToggleSlot={compact ? undefined : navigationToggleSlot}
                windowControlsSlot={windowControlsSlot}
              />

              {!layoutMenu &&
              !onboardingMode &&
              overlay === null &&
              snapshot.temporaryStack.length > 0 ? (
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
                    floatingDock={floatingDock}
                    store={store}
                    activeConversationId={activeConversationId}
                    addableViews={addableViews}
                    freeformDocking={freeformDocking}
                    compactNavigation={navOverride}
                    {...((onSettingsOpenChange || onOpenCapabilities) && {
                      renderRailFooter: (expanded: boolean) => (
                        <ShellBottomCluster
                          expanded={expanded}
                          onOpenSettings={
                            onSettingsOpenChange
                              ? () => onSettingsOpenChange(!settingsOpen)
                              : undefined
                          }
                          onOpenCapabilities={onOpenCapabilities}
                        />
                      ),
                    })}
                  />
                )}
                <AnimatePresence>
                  {overlay !== null ? (
                    <motion.div
                      key="workspace-overlay"
                      data-ex-stage-overlay="fullscreen"
                      initial={reducedMotion ? false : { opacity: 0, scale: 0.99 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.99 }}
                      transition={overlayTransition}
                    >
                      {overlay}
                    </motion.div>
                  ) : null}
                </AnimatePresence>

                {commandPaletteSlot}
              </div>
            </div>
          </CompactNavigation.Provider>
        </TooltipProvider>
      </ExodusIconProvider>
    </>
  );
}
