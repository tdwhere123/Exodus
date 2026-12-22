import type { SpaceStore } from "~/space/spaceStore";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { lazy, Suspense, useState } from "react";

import type { SettingsRowNavigation, SettingsSectionId } from "~/domains/settings/settingsTypes";
import { Spinner } from "~/ui/layout/spinner";

const LazyWorkspaceCapabilitiesOverlay = lazy(() =>
  import("./WorkspaceCapabilitiesOverlay").then((mod) => ({
    default: mod.WorkspaceCapabilitiesOverlay,
  })),
);

const capabilitiesFallback = (
  <div className="flex items-center justify-center p-4">
    <Spinner size="sm" tone="muted" />
  </div>
);

export const DEFAULT_SETTINGS_SECTION: SettingsSectionId = "account";

type SettingsRoute = SettingsSectionId | SettingsRowNavigation | null;
type Surface =
  | { readonly kind: "capabilities"; readonly filter?: "view" }
  | { readonly kind: "settings"; readonly route: NonNullable<SettingsRoute> };

/** The two workspace surfaces share one owner. Switching replaces the overlay, not Space state. */
export function useWorkspaceSurfaceNavigation(
  environmentId: EnvironmentId | null,
  showOnboarding: boolean,
  spaceStore?: SpaceStore,
) {
  const [surface, setSurface] = useState<Surface | null>(null);
  if (showOnboarding && surface?.kind === "capabilities") setSurface(null);
  const settingsRoute = surface?.kind === "settings" ? surface.route : null;
  const setSettingsSection = (route: SettingsRoute) =>
    setSurface(route === null ? null : { kind: "settings", route });
  return {
    openViews: () => setSurface({ kind: "capabilities", filter: "view" }),
    settingsRoute,
    settingsSection:
      typeof settingsRoute === "object" ? (settingsRoute?.section ?? null) : settingsRoute,
    setSettingsSection,
    shellSurfaceProps: {
      onboardingMode: showOnboarding,
      settingsOpen: settingsRoute !== null,
      onOpenProfile: showOnboarding ? undefined : () => setSettingsSection("profile"),
      onSettingsOpenChange: (open: boolean) =>
        setSettingsSection(open ? DEFAULT_SETTINGS_SECTION : null),
      capabilitiesOpen: !showOnboarding && surface?.kind === "capabilities",
      onOpenCapabilities: showOnboarding ? undefined : () => setSurface({ kind: "capabilities" }),
      renderCapabilitiesOverlay: () => (
        <Suspense fallback={capabilitiesFallback}>
          <LazyWorkspaceCapabilitiesOverlay
            key={surface?.kind === "capabilities" ? surface.filter : undefined}
            initialFilter={surface?.kind === "capabilities" ? surface.filter : undefined}
            spaceStore={spaceStore}
            environmentId={environmentId}
            onMonitoring={() => setSettingsSection("observation")}
            onClose={() => setSurface(null)}
          />
        </Suspense>
      ),
    },
  };
}
