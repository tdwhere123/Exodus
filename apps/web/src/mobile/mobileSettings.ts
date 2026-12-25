import {
  makePauseObservationSubscriptionEnvelope,
  makeResumeObservationSubscriptionEnvelope,
} from "@exodus/client-runtime/observation";
import type { PersonaDocumentView } from "@exodus/contracts/bot";
import type {
  EnvironmentId,
  ObservationSubscriptionId,
  ProjectId,
} from "@exodus/contracts/protocol/identity";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { useTheme } from "~/appearance/useTheme";
import {
  exodusStreams,
  useExodusDispatchCommand,
  useExodusObservationProjection,
} from "~/environments/exodus";
import { randomUUID } from "~/host/identity/clientIds";
import { useAtomCommand } from "~/rpc/atomHooks";
import { resolveNextExodusTheme } from "~/shell/command-palette/commandPaletteEntries";
import { deriveUserInitials, parseMobileAboutMeDocument } from "./mobileProjections";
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
  const readPersonaCurrent = useAtomCommand(exodusStreams.personaCurrent, { reportFailure: false });

  const [aboutMeState, setAboutMeState] = useState<{
    readonly environmentId: string;
    readonly doc: PersonaDocumentView | null;
  }>({ environmentId: "", doc: null });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- loads persisted about_me persona profile for active environment
  useEffect(() => {
    if (!input.environmentId) return;
    let cancelled = false;
    void readPersonaCurrent({
      environmentId: input.environmentId,
      input: { selector: { kind: "about_me" } },
    }).then((result) => {
      if (cancelled || result._tag !== "Success") return;
      const doc = "selector" in result.value ? result.value : null;
      setAboutMeState({ environmentId: input.environmentId!, doc });
    });
    return () => {
      cancelled = true;
    };
  }, [input.environmentId, readPersonaCurrent]);

  const effectiveAboutMeDoc =
    input.environmentId && aboutMeState.environmentId === input.environmentId
      ? aboutMeState.doc
      : null;
  const defaultDisplayName = input.environmentLabel?.trim() || gt("Personal Workspace");
  const parsedAboutMe = parseMobileAboutMeDocument(effectiveAboutMeDoc, defaultDisplayName);
  const workspaceName =
    input.environmentLabel?.trim() || parsedAboutMe.displayName || gt("Personal Workspace");
  const userDisplayName = parsedAboutMe.displayName;
  const userInitials = deriveUserInitials(userDisplayName);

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
    themeLabel,
    automationRuleCount: Object.keys(observation.state.rules).length,
    activeMonitoringCount,
    monitoringSources,
    workspaceWatchers,
    toggleMonitoringSource,
    cycleTheme,
  };
}
