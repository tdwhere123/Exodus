import {
  makePauseObservationSubscriptionEnvelope,
  makeResumeObservationSubscriptionEnvelope,
} from "@exodus/client-runtime/observation";
import type {
  EnvironmentId,
  ObservationSubscriptionId,
  ProjectId,
} from "@exodus/contracts/protocol/identity";
import { useGT } from "gt-react";

import { useTheme } from "~/appearance/useTheme";
import {
  useExodusDispatchCommand,
  useExodusObservationProjection,
} from "~/environments/exodus";
import { useUserProfile } from "~/domains/settings/connected/ConnectedSettingsOverlay";
import { randomUUID } from "~/host/identity/clientIds";
import { resolveNextExodusTheme } from "~/shell/command-palette/commandPaletteEntries";
import { deriveUserInitials } from "./mobileProjections";
import type { MobileMonitoringSource } from "./mobileState";

const MOBILE_SETTINGS_OBSERVATION_FIELDS = ["subscriptions", "rules"] as const;

function resolveMonitoringKind(sourceKind: string): MobileMonitoringSource["kind"] {
  const lower = sourceKind.toLowerCase();
  if (lower.includes("github") || lower.includes("pr") || lower.includes("forge")) return "github";
  if (lower.includes("mail") || lower.includes("gmail") || lower.includes("imap")) return "mail";
  if (lower.includes("calendar")) return "calendar";
  if (lower.includes("rss") || lower.includes("feed")) return "rss";
  return "workspace";
}

export function useMobileSettingsData(input: {
  readonly environmentId: EnvironmentId | null;
  readonly environmentLabel: string | null | undefined;
  readonly envProjects: ReadonlyArray<{ readonly id: ProjectId; readonly title: string }>;
}) {
  const gt = useGT();
  const { theme, setTheme } = useTheme();
  const observation = useExodusObservationProjection(
    input.environmentId,
    undefined,
    MOBILE_SETTINGS_OBSERVATION_FIELDS,
  );
  const dispatchExodus = useExodusDispatchCommand({ reportFailure: false });
  const { profile: userProfile } = useUserProfile(input.environmentId);
  const defaultDisplayName = input.environmentLabel?.trim() || gt("Personal Workspace");
  const userDisplayName = userProfile.displayName.trim() || defaultDisplayName;
  const workspaceName =
    input.environmentLabel?.trim() || userProfile.displayName.trim() || gt("Personal Workspace");
  const userInitials = deriveUserInitials(userDisplayName);
  const userAvatar = userProfile.avatar;

  const monitoringSources: MobileMonitoringSource[] = [];
  const workspaceWatchers: MobileMonitoringSource[] = [];
  let activeMonitoringCount = 0;

  for (const sub of Object.values(observation.state.subscriptions)) {
    if (sub.status === "deleted" || sub.status === "revoked") continue;
    const enabled = sub.status === "active";
    if (enabled) activeMonitoringCount += 1;
    const kind = resolveMonitoringKind(sub.sourceKind);
    const entry: MobileMonitoringSource = {
      id: sub.subscriptionId,
      kind,
      title: sub.sourceKind,
      subtitle: sub.targetKey,
      enabled,
      version: sub.version,
    };
    if (kind === "workspace") workspaceWatchers.push(entry);
    else monitoringSources.push(entry);
  }

  if (workspaceWatchers.length === 0) {
    for (const project of input.envProjects) {
      workspaceWatchers.push({
        id: `project-${project.id}`,
        kind: "workspace",
        title: project.title,
        subtitle: project.title,
        enabled: true,
        version: null,
      });
    }
  }

  const toggleMonitoringSource = (source: MobileMonitoringSource) => {
    if (!input.environmentId || source.version === null) return;
    const envelope = source.enabled
      ? makePauseObservationSubscriptionEnvelope({
          requestId: randomUUID(),
          subscriptionId: source.id as ObservationSubscriptionId,
          expectedVersion: source.version,
        })
      : makeResumeObservationSubscriptionEnvelope({
          requestId: randomUUID(),
          subscriptionId: source.id as ObservationSubscriptionId,
          expectedVersion: source.version,
        });
    void dispatchExodus(input.environmentId, envelope);
  };

  const cycleTheme = () => {
    setTheme(resolveNextExodusTheme(theme));
  };

  const themeLabel =
    theme === "grove"
      ? gt("Grove 浅色")
      : theme === "dark"
        ? gt("深色")
        : theme === "ember"
          ? gt("Ember")
          : gt("Ocean");

  return {
    workspaceName,
    userDisplayName,
    userInitials,
    userAvatar,
    themeLabel,
    automationRuleCount: Object.keys(observation.state.rules).length,
    activeMonitoringCount,
    monitoringSources,
    workspaceWatchers,
    toggleMonitoringSource,
    cycleTheme,
  };
}
