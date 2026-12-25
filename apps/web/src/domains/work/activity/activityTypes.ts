import type { selectPhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import type { ObservationProjectionState } from "@exodus/client-runtime/observation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { HostResourcesSnapshot, ResourceTelemetrySnapshot } from "@exodus/contracts/host";
import type {
  BotId,
  ObservationSubscriptionId,
  ProjectId,
} from "@exodus/contracts/protocol/identity";
import type { ActivityFeedFilter, ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import type { PhysicalResourceAdmissionProjectionSnapshotSchema } from "@exodus/contracts/protocol/rpc";

import type { MessageResolver } from "~/i18n/messages";

export type ActivityFeedCategory = "all" | "background-work" | "automations" | "environment";
export type ActivitySourceAlertIntensity = "silent" | "highlight" | "system_notification";
export type ActivityEntryTone = "neutral" | "completed" | "warning" | "error";

export const DEFAULT_ACTIVITY_ALERT_INTENSITY: ActivitySourceAlertIntensity = "silent";
export const ACTIVITY_ALERT_PREFERENCES_STORAGE_KEY = "exodus:activity-alert-preferences:v1";

export const BUILTIN_ACTIVITY_ALERT_SOURCES = [
  "background_work",
  "automations",
  "pull_request",
  "webhook",
  "schedule",
  "host_status",
  "issue",
  "workflow",
] as const;

export interface ActivitySourceAlertPreferences {
  readonly version: 1;
  readonly sources: Readonly<Record<string, ActivitySourceAlertIntensity>>;
}

export const DEFAULT_ACTIVITY_ALERT_PREFERENCES: ActivitySourceAlertPreferences = Object.freeze({
  version: 1,
  sources: Object.freeze({}),
});

export interface ActivityAlertStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface ActivityAlertSourceOption {
  readonly sourceId: string;
  readonly label: string;
  readonly intensity: ActivitySourceAlertIntensity;
}

export interface ActivityInProgressItem {
  readonly id: string;
  readonly workItemId: string;
  readonly title: string;
  readonly botId: BotId;
  readonly botName: string;
  readonly status: "open" | "running";
  readonly statusLabel: string;
  readonly sourceLabel: string;
  readonly startedAt: string;
  readonly timestampLabel: string;
  readonly elapsedLabel: string | null;
  readonly target: ResourceRef;
}

export interface ActivityHistoryGapNotice {
  readonly id: string;
  readonly subscriptionId: ObservationSubscriptionId;
  readonly sourceKind: string;
  readonly sourceLabel: string;
  readonly gapReason: string;
  readonly coveredFromAt: string | null;
  readonly coveredThroughAt: string | null;
  readonly lastSyncAt: string | null;
  readonly gapWindowLabel: string;
  readonly occurredAt: string;
  readonly timestampLabel: string;
  readonly alertSourceId: string;
  readonly alertIntensity: ActivitySourceAlertIntensity;
  readonly target: ResourceRef;
}

export type ActivityStreamEntryKind =
  | "work_delivery"
  | "automation_execution"
  | "automation_report"
  | "environment_event"
  | "history_gap"
  | "host_status";

export interface ActivityStreamEntry {
  readonly id: string;
  readonly entryKind: ActivityStreamEntryKind;
  readonly category: Exclude<ActivityFeedCategory, "all">;
  readonly sourceKind: string;
  readonly alertSourceId: string;
  readonly alertIntensity: ActivitySourceAlertIntensity;
  readonly title: string;
  readonly detail: string | null;
  readonly sourceLabel: string;
  readonly status: string;
  readonly statusLabel: string;
  readonly tone: ActivityEntryTone;
  readonly occurredAt: string;
  readonly timestampLabel: string;
  readonly subscriptionId: ObservationSubscriptionId | null;
  readonly botId: BotId | null;
  readonly projectId: ProjectId | null;
  readonly target: ResourceRef | null;
  readonly secondaryTarget: ResourceRef | null;
  readonly gapWindowLabel: string | null;
  readonly hasHistoryGap: boolean;
  readonly gapReason: string | null;
  readonly wakesModel: boolean;
}

export interface ActivityHostStatusSummary {
  readonly status: "healthy" | "constrained" | "stale" | "unavailable";
  readonly statusLabel: string;
  readonly detailLabel: string | null;
}

export interface ActivityPhysicalResourceInput {
  readonly admission: {
    readonly state: PhysicalResourceAdmissionProjectionSnapshotSchema | null;
  };
  readonly hostResources: {
    readonly state: HostResourcesSnapshot | null;
  };
  readonly telemetry: {
    readonly state: ResourceTelemetrySnapshot | null;
  };
  readonly waitSummary: ReturnType<typeof selectPhysicalResourceWaitSummary>;
}

export interface ActivityFeedPresentation {
  readonly projection: ProjectedActivityFeed;
  readonly status?: "loading" | "ready" | "error" | "offline" | "unbound";
  readonly inspectNotice?: string | null | undefined;
  readonly onDismissInspectNotice?: (() => void) | undefined;
  readonly emptyDescription?: string | null | undefined;
  readonly onInspectTarget?:
    | ((
        target: ResourceRef,
        context: { readonly title: string; readonly sourceLabel: string },
      ) => void)
    | undefined;
  readonly onRetry?: (() => void) | undefined;
}

export interface ProjectedActivityFeed {
  readonly inProgress: ReadonlyArray<ActivityInProgressItem>;
  readonly historyGaps: ReadonlyArray<ActivityHistoryGapNotice>;
  readonly entries: ReadonlyArray<ActivityStreamEntry>;
  readonly hostStatus: ActivityHostStatusSummary | null;
  readonly alertSources: ReadonlyArray<ActivityAlertSourceOption>;
  readonly activeScopeLabel: string | null;
}

export interface ProjectActivityFeedInput {
  readonly domainState: DomainProjectionState;
  readonly observationState?: ObservationProjectionState | undefined;
  readonly physicalResource?: ActivityPhysicalResourceInput | null | undefined;
  readonly filter?: ActivityFeedFilter | undefined;
  readonly alertPreferences?: ActivitySourceAlertPreferences | undefined;
  readonly resolve?: MessageResolver | undefined;
  readonly locale?: string | undefined;
  readonly now?: number | undefined;
}
