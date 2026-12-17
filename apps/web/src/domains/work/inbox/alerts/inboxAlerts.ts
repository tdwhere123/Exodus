import type { ClientSettings, NotificationMode } from "@exodus/contracts/host";
import inputSound from "~/assets/notification-input.mp3?url";
import completionSound from "~/assets/notification-completion.mp3?url";
import { toastManager } from "~/ui/layout/toast";
import {
  defaultActivityAlertPreferencesStore,
  isSystemNotificationEnabled,
  resolveActivityAlertIntensity,
} from "../../activity/activityAlertPreferences";
import type { AttentionProjection } from "../../attention/attentionController";

export interface AlertCursor {
  readonly scope: string;
  readonly workflowReady: boolean;
  readonly pending: Set<string>;
  readonly activity: Set<string>;
}

export function advanceInboxAlerts(
  previous: AlertCursor | null,
  scope: string,
  { card, workflowReady }: AttentionProjection,
) {
  const cursor: AlertCursor = {
    scope,
    workflowReady,
    pending: new Set(card.pendingItems.map((row) => row.id)),
    activity: new Set(card.activityEntries.map((entry) => entry.id)),
  };
  if (previous?.scope !== scope) return { cursor, attention: false, activity: false };
  const attention = card.pendingItems.some(
    (row) =>
      (row.item.kind !== "workflow_question" || previous.workflowReady) &&
      !previous.pending.has(row.id),
  );
  const preferences = defaultActivityAlertPreferencesStore.getSnapshot();
  const activity = card.activityEntries.some(
    (entry) =>
      entry.alertSourceId !== undefined &&
      !previous.activity.has(entry.id) &&
      isSystemNotificationEnabled(resolveActivityAlertIntensity(preferences, entry.alertSourceId)),
  );
  return { cursor, attention, activity };
}

export function deliverInboxAlert(
  attention: boolean,
  mode: NotificationMode,
  banners: boolean,
  title: string,
  quiet?: ClientSettings["notificationQuietHours"],
) {
  if (quiet) {
    const now = new Date();
    const time = [now.getHours(), now.getMinutes()]
      .map((n) => String(n).padStart(2, "0"))
      .join(":");
    const { start, end } = quiet;
    if (start < end ? time >= start && time < end : time >= start || time < end) return;
  }
  if (attention && banners) toastManager.add({ type: "info", title });
  const system = mode === "notifications" || mode === "notifications-and-sound";
  if ((attention || system) && (mode === "sound" || mode === "notifications-and-sound")) {
    void new Audio(attention ? inputSound : completionSound).play().catch(() => undefined);
  }
  if (system && typeof Notification !== "undefined" && Notification.permission === "granted") {
    // The OS may expose this on the lock screen. Never forward inbox content.
    try {
      const notification = new Notification("Exodus", {
        body: title,
        silent: true,
        tag: "exodus-inbox",
      });
      notification.onclick = () => {
        window.focus();
        notification.close();
      };
    } catch {
      // Some browsers expose the permission API but require a service worker.
    }
  }
}
