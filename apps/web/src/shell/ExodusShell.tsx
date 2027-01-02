import "../space/space.css";
import "./shell.css";
import "./workspaceAppearance.css";

import type { ConversationId } from "@exodus/contracts/protocol/identity";
import { AnimatePresence, motion } from "motion/react";
import {
  type ReactNode,
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";

import type { ExodusWordmarkVariant } from "~/ui/brand/ExodusWordmark";
import { neighborToneStyle } from "~/assets/avatars/neighborTone";
import { ExodusFontPreloads } from "~/ui/ExodusFontPreloads";
import { ExodusIconProvider } from "~/ui/icons";
import {
  PAGE_ENTER,
  PANEL_TRANSITION,
  PAGE_EXIT,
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
import { minimumDockWidth } from "../space/viewRegistry";
import {
  PANEL_GAP_PX,
  PANEL_SEPARATOR_WIDTH_PX,
  resolveNavigationEdge,
} from "../space/spaceLayout";
import { defaultSpaceStore, type SpaceStore } from "../space/spaceStore";
import { SpaceWorkspace, type SpaceWorkspaceProps } from "../space/SpaceWorkspace";
import { useMediaQuery } from "~/ui/hooks/useMediaQuery";
import { CompactNavigation, NAV_COMPACT_WIDTH, NAV_HIDE_RAIL_WIDTH } from "./CompactNavigation";
import { ShellBottomCluster } from "./ShellBottomCluster";
import { ShellTopBar, RevealWorkbench } from "./ShellTopBar";
import "./workspace/shellViewLoaders";
import { useOnboardingWorkspaceArrival } from "./workspace/onboarding/useOnboardingWorkspaceArrival";

interface ExodusShellProps {
  readonly theme?: ExodusThemeId;
  readonly textScale?: TypographyScale;
  readonly wordmarkVariant?: ExodusWordmarkVariant | undefined;
  readonly topBarTrailingSlot?: ReactNode | undefined;
  readonly navigationToggleSlot?: ReactNode;
  readonly topBarStatusSlot?: ReactNode;
  readonly windowControlsSlot?: ReactNode;
  readonly activeConversationId?: ConversationId | null | undefined;
  readonly preparingConversationId?: ConversationId | null | undefined;
  readonly onConversationPrepared?: ((conversationId: ConversationId) => void) | undefined;
  readonly neighborAvatar?: string | null | undefined;
  readonly addableViews?: readonly ConnectedAddableView[] | undefined;
  readonly freeformDocking?: SpaceWorkspaceProps["freeformDocking"];
  readonly store?: SpaceStore;
  readonly pendingCount?: number;
  readonly commandPaletteSlot?: ReactNode;
  readonly settingsOpen?: boolean;
  readonly onSettingsOpenChange?: (open: boolean) => void;
  readonly onOpenProfile?: (() => void) | undefined;
  readonly avatarUrl?: string | undefined;
  readonly renderSettingsOverlay?: () => ReactNode;
  readonly capabilitiesOpen?: boolean;
  readonly onOpenCapabilities?: (() => void) | undefined;
  readonly renderCapabilitiesOverlay?: () => ReactNode;
  readonly fullscreenMode?: SpaceWorkspaceProps["fullscreenMode"];
  readonly floatingOverlaySlot?: ReactNode;
  readonly renderNavigationIslandSummary?:
    | ((controls: {
        readonly edge: "top" | "bottom";
        readonly expanded: boolean;
        readonly toggle: () => void;
        readonly close: () => void;
      }) => ReactNode)
    | undefined;
  readonly onboardingMode?: boolean;
  readonly children?: ReactNode;
}

export function ExodusShell({
  theme = DEFAULT_EXODUS_THEME_ID,
  textScale,
  wordmarkVariant = "l2",
  topBarTrailingSlot,
  navigationToggleSlot,
  topBarStatusSlot,
  windowControlsSlot,
  activeConversationId,
  preparingConversationId,
  onConversationPrepared,
  neighborAvatar,
  addableViews,
  freeformDocking,
  store = defaultSpaceStore,
  pendingCount = 0,
  commandPaletteSlot,
  settingsOpen = false,
  onSettingsOpenChange,
  onOpenProfile,
  avatarUrl,
  renderSettingsOverlay,
  capabilitiesOpen = false,
  onOpenCapabilities,
  renderCapabilitiesOverlay,
  fullscreenMode = "off",
  floatingOverlaySlot,
  renderNavigationIslandSummary,
  onboardingMode = false,
  children,
}: ExodusShellProps) {
  const reducedMotion = useExodusReducedMotion() === true;
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const { resources } = snapshot.effectiveLayout;
  // Borrow the rail for wide reading surfaces without changing the Space's navigation choice.
  // Its normal width returns on tab switch. The toggle still opens a drawer at any size.
  const dockWidth =
    !resources.collapsed && snapshot.effectivePresentation === "dock"
      ? Math.max(
          minimumDockWidth(resources.root, store.registry),
          snapshot.requestedResourcesWidthPx ?? resources.preferredWidthPx,
        )
      : 0;
  const compact = useMediaQuery({
    max:
      NAV_COMPACT_WIDTH +
      (dockWidth > 0 ? dockWidth + PANEL_SEPARATOR_WIDTH_PX + 2 * PANEL_GAP_PX : 0),
  });
  const hideRail = useMediaQuery({ max: NAV_HIDE_RAIL_WIDTH });
  const [workbenchHidden, onWorkbenchHidden] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [islandOpen, setIslandOpen] = useState(false);
  const navEdge = resolveNavigationEdge(snapshot.effectiveLayout.navigation);
  const [prevNavEdge, setPrevNavEdge] = useState(navEdge);
  const isIslandMode = !compact && (navEdge === "top" || navEdge === "bottom");
  const [floatingDock, setFloatingDock] = useState<HTMLDivElement | null>(null);
  const [topIslandHost, setTopIslandHost] = useState<HTMLDivElement | null>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const waveRef = useRef<HTMLDivElement>(null);
  const lastSpace = useRef(snapshot.activeSpaceId);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- paint only committed Space changes, never defer the store command
  useLayoutEffect(() => {
    if (lastSpace.current === snapshot.activeSpaceId) return;
    lastSpace.current = snapshot.activeSpaceId;
    const wave = waveRef.current;
    const shell = shellRef.current;
    const origin = shell?.querySelector("[data-ex-space-trigger]")?.getBoundingClientRect();
    if (
      !shell ||
      !wave ||
      !origin ||
      reducedMotion ||
      !wave.animate ||
      !window.CSS?.registerProperty ||
      !CSS.supports("backdrop-filter", "blur(1px)") ||
      !CSS.supports("mask-image", "radial-gradient(currentColor, transparent)")
    )
      return;

    const x = origin.left + origin.width / 2;
    const y = origin.top + origin.height / 2;
    const reach = Math.hypot(window.innerWidth - x, window.innerHeight - y);
    wave.style.setProperty("--wave-origin", `${x}px ${y}px`);
    wave.style.setProperty("--wave-width", `${reach * 0.23}px`);
    const duration = PANEL_TRANSITION.duration * 1000;
    let animation: Animation;
    try {
      animation = wave.animate(
        [
          { "--ex-wave-radius": "0px", opacity: 0.55 },
          { "--ex-wave-radius": `${reach * 1.24}px`, opacity: 1 },
        ],
        { duration, easing: "ease-out" },
      );
    } catch {
      return;
    }
    // A lazy view can move out of inert parking mid-wave. CSS follows its actual outlet.
    shell.dataset.exSwitchingSpace = "";
    const clear = () => {
      delete shell.dataset.exSwitchingSpace;
    };
    animation.onfinish = clear;
    return () => {
      animation.onfinish = null;
      animation.cancel();
      clear();
    };
  }, [snapshot.activeSpaceId, reducedMotion]);
  // The temporary drawer must stay closed after touching a different shell mode.
  const canShowDrawer = compact && !settingsOpen && !capabilitiesOpen && !onboardingMode;
  if (!canShowDrawer && drawerOpen) setDrawerOpen(false);
  const drawerVisible = canShowDrawer && drawerOpen;
  const canShowIsland =
    isIslandMode &&
    !settingsOpen &&
    !capabilitiesOpen &&
    !onboardingMode &&
    fullscreenMode === "off";
  if (prevNavEdge !== navEdge) {
    setPrevNavEdge(navEdge);
    if (islandOpen) setIslandOpen(false);
  } else if (!canShowIsland && islandOpen) {
    setIslandOpen(false);
  }
  const islandVisible = canShowIsland && islandOpen;
  function closeDrawer() {
    const shell = shellRef.current;
    const focused = shell?.ownerDocument.activeElement;
    if (focused?.closest("[data-ex-navigation-drawer]") && shell?.contains(focused)) {
      shell.querySelector<HTMLElement>("[data-ex-navigation-toggle]")?.focus();
    }
    setDrawerOpen(false);
  }
  const navOverride = compact
    ? {
        hideRail,
        open: drawerVisible,
        show: () => setDrawerOpen(true),
        close: closeDrawer,
        toggle: () => setDrawerOpen((previous) => !previous),
      }
    : null;
  const islandNavOverride = isIslandMode
    ? {
        hideRail: false,
        open: islandVisible,
        show: () => setIslandOpen(true),
        close: () => setIslandOpen(false),
        toggle: () => setIslandOpen((previous) => !previous),
      }
    : null;
  const activeNavOverride = compact ? navOverride : islandNavOverride;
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

  const themeAttributes = resolveExodusThemeAttributes(theme);
  const overlay = settingsOpen
    ? (renderSettingsOverlay?.() ?? null)
    : capabilitiesOpen
      ? (renderCapabilitiesOverlay?.() ?? null)
      : null;

  const preparing = onboardingMode && children != null && preparingConversationId != null;
  useOnboardingWorkspaceArrival({
    shellRef,
    preparing,
    preparingConversationId,
    activeConversationId,
    reducedMotion,
    onConversationPrepared,
  });

  const atmosphere =
    overlay === null && !onboardingMode ? neighborToneStyle(neighborAvatar) : undefined;

  return (
    <>
      <ExodusFontPreloads />
      <ExodusIconProvider>
        <TooltipProvider>
          <CompactNavigation.Provider value={activeNavOverride}>
            <div
              ref={shellRef}
              {...themeAttributes}
              data-text-scale={textScale}
              data-ex-desktop=""
              data-neighbor-atmosphere={atmosphere ? "" : undefined}
              style={atmosphere}
              data-ex-reduced-motion={reducedMotion || undefined}
              data-testid="exodus-shell"
            >
              <ShellTopBar
                floatingDockRef={setFloatingDock}
                topIslandHostRef={setTopIslandHost}
                hasTopIsland={
                  !onboardingMode && isIslandMode && navEdge === "top" && fullscreenMode === "off"
                }
                store={store}
                snapshot={snapshot}
                pendingCount={pendingCount}
                wordmarkVariant={wordmarkVariant}
                overlayMode={overlay !== null || onboardingMode}
                trailingSlot={
                  topBarTrailingSlot === undefined ? undefined : (
                    <RevealWorkbench.Provider
                      value={workbenchHidden ? () => store.setResourcesCollapsed(false) : null}
                    >
                      {topBarTrailingSlot}
                    </RevealWorkbench.Provider>
                  )
                }
                navigationToggleSlot={compact ? undefined : navigationToggleSlot}
                statusSlot={topBarStatusSlot}
                windowControlsSlot={windowControlsSlot}
              />

              <div
                data-ex-shell-body=""
                data-ex-onboarding-handoff={preparing || undefined}
                data-overlay-open={overlay !== null || undefined}
              >
                {(children == null || preparing) && (
                  <SpaceWorkspace
                    onWorkbenchHidden={onWorkbenchHidden}
                    floatingDock={preparing ? null : floatingDock}
                    topIslandHost={preparing ? null : topIslandHost}
                    hiddenForOnboarding={preparing}
                    store={store}
                    activeConversationId={activeConversationId}
                    addableViews={addableViews}
                    freeformDocking={freeformDocking}
                    fullscreenMode={fullscreenMode}
                    islandNavigation={islandNavOverride}
                    navigationIslandSummary={
                      !preparing && isIslandMode && (navEdge === "top" || navEdge === "bottom")
                        ? renderNavigationIslandSummary?.({
                            edge: navEdge,
                            expanded: islandVisible,
                            toggle: () => setIslandOpen((previous) => !previous),
                            close: () => setIslandOpen(false),
                          })
                        : undefined
                    }
                    compactNavigation={navOverride}
                    {...((onSettingsOpenChange || onOpenCapabilities || onOpenProfile) && {
                      renderRailFooter: (expanded: boolean) => (
                        <ShellBottomCluster
                          expanded={expanded}
                          onOpenProfile={onOpenProfile}
                          avatarUrl={avatarUrl}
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
                {children}
                <AnimatePresence>
                  {overlay !== null ? (
                    <motion.div
                      key="workspace-overlay"
                      data-ex-stage-overlay="fullscreen"
                      initial={reducedMotion ? false : { opacity: 0 }}
                      animate={{
                        opacity: 1,
                        transition: reducedMotion ? INSTANT_TRANSITION : PAGE_ENTER,
                      }}
                      exit={{
                        opacity: 0,
                        transition: reducedMotion ? INSTANT_TRANSITION : PAGE_EXIT,
                      }}
                    >
                      {overlay}
                    </motion.div>
                  ) : null}
                </AnimatePresence>

                {commandPaletteSlot}
              </div>
              {floatingOverlaySlot}
              <div ref={waveRef} data-ex-space-wave="" aria-hidden="true" />
            </div>
          </CompactNavigation.Provider>
        </TooltipProvider>
      </ExodusIconProvider>
    </>
  );
}
