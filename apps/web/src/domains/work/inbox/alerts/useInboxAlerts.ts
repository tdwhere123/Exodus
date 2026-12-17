import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useGT } from "gt-react";
import { useEffect, useRef } from "react";

import { useClientSettings } from "~/environments/settings/clientSettings";
import type { AttentionProjection } from "../../attention/attentionController";
import type { InboxCardStatus } from "../InboxCard";
import { useInboxSession } from "../inboxArchiveController";
import { advanceInboxAlerts, deliverInboxAlert, type AlertCursor } from "./inboxAlerts";

export function useInboxAlerts(
  environmentId: EnvironmentId | null,
  status: InboxCardStatus,
  projection: AttentionProjection,
) {
  const gt = useGT();
  const mode = useClientSettings((settings) => settings.notificationMode);
  const banners = useClientSettings((settings) => settings.inAppNotificationsEnabled);
  const quiet = useClientSettings((settings) => settings.notificationQuietHours);
  const enabled = banners || mode !== "off";
  const { target, generation, scope } = useInboxSession(enabled ? environmentId : null);
  const previous = useRef<AlertCursor | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Deliver new inbox events to the OS and toast host once per connected session.
  useEffect(() => {
    if (!target || generation === 0 || status === "error") {
      previous.current = null;
      return;
    }
    // New runtime requests load their thread details before becoming actionable.
    if (status !== "ready") return;
    const { cursor, attention, activity } = advanceInboxAlerts(previous.current, scope, projection);
    previous.current = cursor;
    if (!attention && !activity) return;
    const title = attention ? gt("Needs you") : gt("Activity");
    deliverInboxAlert(attention, mode, banners, title, quiet);
  }, [banners, generation, gt, mode, projection, quiet, scope, status, target]);
}
