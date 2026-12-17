import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { defaultActivityAlertPreferencesStore as preferences } from "~/domains/work/activity/activityAlertPreferences";
import { projectAttention } from "~/domains/work/attention/attentionController";
import { advanceInboxAlerts, deliverInboxAlert } from "~/domains/work/inbox/alerts/inboxAlerts";
import { toastManager } from "~/ui/layout/toast";
import {
  domainWithGrant,
  domainWithRunningAndPublishedWork,
  emptyObservation,
} from "../attention/attentionFixtures";

vi.mock("~/ui/layout/toast", () => ({ toastManager: { add: vi.fn() } }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  preferences.resetAll();
});

const empty = projectAttention({
  domainState: emptyDomainProjectionState,
  observationState: emptyObservation,
});
const pending = projectAttention({
  domainState: domainWithGrant,
  observationState: emptyObservation,
});
const completed = projectAttention({
  domainState: domainWithRunningAndPublishedWork,
  observationState: emptyObservation,
});

it("baselines initial and reconnected inboxes and alerts once for new attention", () => {
  const initial = advanceInboxAlerts(null, "local:1", pending);
  expect(initial.attention).toBe(false);
  const cleared = advanceInboxAlerts(initial.cursor, "local:1", empty);
  const fresh = advanceInboxAlerts(cleared.cursor, "local:1", pending);
  expect(fresh.attention).toBe(true);
  expect(advanceInboxAlerts(fresh.cursor, "local:1", pending).attention).toBe(false);
  expect(advanceInboxAlerts(cleared.cursor, "local:2", pending).attention).toBe(false);
});

it("only alerts for opted-in sources and never replays after a preference change", () => {
  const { cursor } = advanceInboxAlerts(null, "local", empty);
  expect(advanceInboxAlerts(cursor, "local", completed).activity).toBe(false);
  preferences.setIntensity("background_work", "highlight");
  const muted = advanceInboxAlerts(cursor, "local", completed);
  expect(muted.activity).toBe(false);
  preferences.setIntensity("background_work", "system_notification");
  expect(advanceInboxAlerts(muted.cursor, "local", completed).activity).toBe(false);
  expect(advanceInboxAlerts(cursor, "local", completed).activity).toBe(true);
});

function browser(permission: NotificationPermission) {
  const play = vi.fn(async () => {});
  const notify = vi.fn();
  const requestPermission = vi.fn();
  vi.stubGlobal(
    "Audio",
    class {
      play = play;
    },
  );
  vi.stubGlobal(
    "Notification",
    class {
      static permission = permission;
      static requestPermission = requestPermission;
      constructor(title: string, options: NotificationOptions) {
        notify(title, options);
      }
    },
  );
  return { play, notify, requestPermission };
}

it.each(["default", "denied"] as const)(
  "never requests permission or notifies when permission is %s",
  (permission) => {
    const { play, notify, requestPermission } = browser(permission);
    deliverInboxAlert(true, "notifications-and-sound", true, "Needs you");
    expect(play).toHaveBeenCalledOnce();
    expect(toastManager.add).toHaveBeenCalledWith({ type: "info", title: "Needs you" });
    expect(requestPermission).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  },
);

it.each([
  ["22:00", "08:00", 22, true],
  ["22:00", "08:00", 7, true],
  ["22:00", "08:00", 8, false],
  ["12:00", "14:00", 13, true],
  ["12:00", "14:00", 15, false],
  ["12:00", "12:00", 15, true],
] as const)("honors device quiet hours %s–%s at %i", (start, end, hour, muted) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 2, 5, hour, 0));
  const { play, notify } = browser("granted");
  deliverInboxAlert(true, "notifications-and-sound", true, "Needs you", { start, end });
  for (const send of [play, notify, toastManager.add])
    expect(send).toHaveBeenCalledTimes(muted ? 0 : 1);
});

it("keeps banners independent of desktop mode and activity out of banners", () => {
  const { play, notify } = browser("granted");
  deliverInboxAlert(true, "off", true, "Needs you");
  deliverInboxAlert(false, "sound", true, "Activity");
  expect(play).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
  deliverInboxAlert(true, "sound", false, "Needs you");
  expect(play).toHaveBeenCalledOnce();
  expect(notify).not.toHaveBeenCalled();
  deliverInboxAlert(false, "notifications", true, "Activity");
  expect(notify).toHaveBeenCalledWith("Exodus", {
    body: "Activity",
    silent: true,
    tag: "exodus-inbox",
  });
  expect(play).toHaveBeenCalledOnce();
  expect(toastManager.add).toHaveBeenCalledOnce();
});
