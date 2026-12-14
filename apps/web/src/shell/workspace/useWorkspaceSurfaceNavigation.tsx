import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useState } from "react";

import type { SettingsRowNavigation, SettingsSectionId } from "~/domains/settings/settingsTypes";
import type { SpaceStore } from "~/space/spaceStore";
import { WorkspaceCapabilitiesOverlay } from "./WorkspaceCapabilitiesOverlay";

type SettingsRoute = SettingsSectionId | SettingsRowNavigation | null;
type Surface =
  | { readonly kind: "capabilities" }
  | { readonly kind: "settings"; readonly route: NonNullable<SettingsRoute> };

/** The two workspace surfaces share one owner. Switching replaces the overlay, not Space state. */
export function useWorkspaceSurfaceNavigation(
  environmentId: EnvironmentId | null,
  store: SpaceStore,
  showOnboarding: boolean,
  onManageSkills: (botId: BotId) => void,
) {
  const [surface, setSurface] = useState<Surface | null>(null);
  if (showOnboarding && surface?.kind === "capabilities") setSurface(null);
  const settingsRoute = surface?.kind === "settings" ? surface.route : null;
  const setSettingsSection = (route: SettingsRoute) =>
    setSurface(route === null ? null : { kind: "settings", route });
  return {
    settingsRoute,
    settingsSection:
      typeof settingsRoute === "object" ? (settingsRoute?.section ?? null) : settingsRoute,
    setSettingsSection,
    capabilitySurface: {
      capabilitiesOpen: !showOnboarding && surface?.kind === "capabilities",
      onOpenCapabilities: showOnboarding ? undefined : () => setSurface({ kind: "capabilities" }),
      renderCapabilitiesOverlay: () => (
        <WorkspaceCapabilitiesOverlay
          environmentId={environmentId}
          store={store}
          onClose={() => setSurface(null)}
          onManageViews={() => setSettingsSection({ section: "spaces", row: "view-catalog" })}
          onManageSkills={(botId) => {
            setSurface(null);
            onManageSkills(botId);
          }}
        />
      ),
    },
  };
}
