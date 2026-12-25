import { lazy, Suspense, type ComponentProps, type ReactNode } from "react";
import { ActivityAlertSettings } from "~/domains/work/activity/ActivityAlertSettings";
import { ConnectedSettingsOverlay } from "~/domains/settings/connected/ConnectedSettingsOverlay";
import type { SettingsRowNavigation, SettingsSectionId } from "~/domains/settings/settingsTypes";
import { useExodusDomainProjection, useExodusObservationProjection } from "~/environments/exodus";
import { defaultSpaceStore } from "~/space/spaceStore";

const LazyGlobalAutomations = lazy(() =>
  import("~/domains/work/automation/connected/AutomationResourceView").then((mod) => ({
    default: mod.ConnectedGlobalAutomations,
  })),
);

type SettingsOverlayProps = ComponentProps<typeof ConnectedSettingsOverlay>;

export function WorkspaceSettingsOverlay({
  environmentId,
  onManageViews,
  activeSection,
  route,
  selectSection,
  workspaceLoading,
}: Pick<SettingsOverlayProps, "environmentId" | "activeSection" | "onManageViews"> & {
  readonly route: SettingsSectionId | SettingsRowNavigation | null;
  readonly selectSection: (section: SettingsSectionId | null) => void;
  readonly workspaceLoading: ReactNode;
}) {
  const resolvedEnvironmentId = environmentId ?? null;
  const domainProjection = useExodusDomainProjection(resolvedEnvironmentId, [
    "bots",
    "rooms",
    "automationReports",
  ]);
  const observationProjection = useExodusObservationProjection(resolvedEnvironmentId, undefined, [
    "subscriptions",
    "cursors",
    "coverageIntervals",
    "rules",
    "deliveries",
    "automationGrants",
    "disclosureGrants",
  ]);

  return (
    <ConnectedSettingsOverlay
      environmentId={environmentId}
      onManageViews={onManageViews}
      spaceStore={defaultSpaceStore}
      activeSection={activeSection}
      rowNavigation={typeof route === "object" ? (route ?? undefined) : undefined}
      onSelectSection={selectSection}
      onClose={() => selectSection(null)}
      sourceAlertsSlot={<ActivityAlertSettings observation={observationProjection.state} />}
      automationsSlot={
        <Suspense fallback={workspaceLoading}>
          <LazyGlobalAutomations
            domainState={domainProjection.state}
            observationState={observationProjection.state}
          />
        </Suspense>
      }
    />
  );
}
