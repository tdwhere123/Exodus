import type { InboxNotificationReference } from "@exodus/contracts/observation";
import type { BotId } from "@exodus/contracts/protocol/identity";
import type { ResourceRefOf } from "@exodus/contracts/protocol/resource-ref";

export type InboxSourceResult = boolean | "superseded";

export type InboxTab = "needs-you" | "activity";

export type RightDockSlot = "companion" | "inbox" | null;

export type InboxPendingKind =
  | "approval"
  | "question"
  | "project-access"
  | "host-access"
  | "decision"
  | "failed-automation"
  | "blocked-delivery";

export interface InboxPendingItem {
  readonly id: string;
  readonly kind: InboxPendingKind;
  readonly summary: string;
  readonly sourceLabel: string;
  readonly timestampLabel: string;
  readonly primaryActionLabel?: string;
  readonly canApprove?: boolean;
  readonly canDismiss?: boolean;
}

export interface InboxRunningTask {
  readonly id: string;
  readonly title: string;
  readonly sourceLabel: string;
  readonly elapsedLabel: string;
}

export type InboxActivityTone = "neutral" | "completed" | "failed" | "gap";

export const inboxObservedKinds = [
  "gmail",
  "imap",
  "calendar",
  "issue",
  "pull-request",
  "environment",
  "bot",
  "rss",
] as const;
export type InboxObservedKind = (typeof inboxObservedKinds)[number];

export type InboxHostPlatform = "windows" | "darwin" | "linux" | "wsl";

export interface InboxBotSource {
  readonly botId: BotId;
  readonly name: string;
  readonly avatar: string | null;
}

export interface InboxObservedSource {
  readonly kind: InboxObservedKind;
  /** Stable, scoped source identity; not display text. */
  readonly scope: string;
  readonly label?: string;
  readonly calendarAccess?: "google" | "caldav" | "ics";
  readonly responsibleBot?: InboxBotSource;
}

export interface InboxActivityEntry {
  readonly alertSourceId?: string;
  readonly occurredAt?: string;
  readonly id: string;
  readonly summary: string;
  readonly sourceLabel: string;
  readonly timestampLabel: string;
  readonly fullTimestampLabel?: string;
  readonly tone?: InboxActivityTone;
  readonly inboxNotification?: InboxNotificationReference;
  readonly inboxObservationTarget?: ResourceRefOf<"observation">;
  readonly observedSource?: InboxObservedSource;
}

export type InboxAnchorIndicator = "pending" | "running" | "idle";

export function resolveInboxAnchorIndicator(
  pendingCount: number,
  runningCount: number,
): InboxAnchorIndicator {
  if (pendingCount > 0) return "pending";
  if (runningCount > 0) return "running";
  return "idle";
}
