import { lazy, Suspense, type ComponentProps, type ReactNode } from "react";
import { ActivityAlertSettings } from "~/domains/work/activity/ActivityAlertSettings";
import { ConnectedSettingsOverlay } from "~/domains/settings/connected/ConnectedSettingsOverlay";
import type { SettingsRowNavigation, SettingsSectionId } from "~/domains/settings/settingsTypes";
import { defaultSpaceStore } from "~/space/spaceStore";

const LazyGlobalAutomations = lazy(() =>
  import("~/domains/work/automation/connected/AutomationResourceView").then((mod) => ({
    default: mod.ConnectedGlobalAutomations,
  })),
);

type AutomationProps = ComponentProps<typeof LazyGlobalAutomations>;
type SettingsOverlayProps = ComponentProps<typeof ConnectedSettingsOverlay>;

export function WorkspaceSettingsOverlay({
  environmentId,
  onManageViews,
  onManageSkills,
  activeSection,
  route,
  selectSection,
  domainState,
  observationState,
  workspaceLoading,
}: Pick<
  SettingsOverlayProps,
  "environmentId" | "activeSection" | "onManageSkills" | "onManageViews"
> &
  Pick<AutomationProps, "domainState" | "observationState"> & {
    readonly route: SettingsSectionId | SettingsRowNavigation | null;
    readonly selectSection: (section: SettingsSectionId | null) => void;
    readonly workspaceLoading: ReactNode;
  }) {
  return (
    <ConnectedSettingsOverlay
      environmentId={environmentId}
      onManageViews={onManageViews}
      onManageSkills={
        onManageSkills
          ? (botId) => {
              selectSection(null);
              onManageSkills(botId);
            }
          : undefined
      }
      spaceStore={defaultSpaceStore}
      activeSection={activeSection}
      rowNavigation={typeof route === "object" ? (route ?? undefined) : undefined}
      onSelectSection={selectSection}
      onClose={() => selectSection(null)}
      sourceAlertsSlot={<ActivityAlertSettings observation={observationState} />}
      automationsSlot={
        <Suspense fallback={workspaceLoading}>
          <LazyGlobalAutomations domainState={domainState} observationState={observationState} />
        </Suspense>
      }
    />
  );
}
