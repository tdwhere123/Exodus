import type { InboxNotificationReference } from "@exodus/contracts/observation";

export type InboxTab = "needs-you" | "activity";

export type RightDockSlot = "companion" | "inbox" | null;

export type InboxPendingKind =
  | "approval"
  | "question"
  | "project-access"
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

export interface InboxActivityEntry {
  readonly id: string;
  readonly summary: string;
  readonly sourceLabel: string;
  readonly timestampLabel: string;
  readonly tone?: InboxActivityTone;
  readonly inboxNotification?: InboxNotificationReference;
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
