import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { CaretLeft, ChatCircleDots, ShieldCheck, Warning, WarningCircle, X } from "~/ui/icons";
import { Skeleton } from "~/ui/layout/skeleton";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import {
  FloatingDetailsControl,
  FloatingDetailsDivider,
  FloatingDetailsSection,
} from "~/ui/overlays/FloatingDetailsCard";
import { Button } from "~/ui/primitives/button";
import type {
  InboxActivityEntry,
  InboxPendingItem,
  InboxPendingKind,
  InboxRunningTask,
  InboxTab,
} from "./inboxTypes";
import "./inbox.css";

export type InboxCardStatus = "ready" | "loading" | "error";

export interface InboxCardProps {
  readonly activeTab?: InboxTab;
  readonly defaultTab?: InboxTab;
  readonly onTabChange?: (tab: InboxTab) => void;
  readonly pendingItems: ReadonlyArray<InboxPendingItem>;
  readonly runningTasks: ReadonlyArray<InboxRunningTask>;
  readonly activityEntries: ReadonlyArray<InboxActivityEntry>;
  readonly status?: InboxCardStatus;
  readonly errorMessage?: string;
  readonly returnLabel?: string | null;
  readonly onReturnToCompanion?: () => void;
  readonly onClose?: () => void;
  readonly onApproveItem?: ((itemId: string) => void) | undefined;
  readonly onReviewItem?: ((itemId: string) => void) | undefined;
  readonly onDismissItem?: ((itemId: string) => void) | undefined;
  readonly renderPendingActions?: ((itemId: string) => ReactNode) | undefined;
  readonly onOpenRunningTask?: ((taskId: string) => void) | undefined;
  readonly onOpenActivityEntry?: ((entryId: string) => void) | undefined;
  readonly onViewAllActivity?: () => void;
  readonly onRetry?: () => void;
  readonly className?: string;
}

type InboxItemActions = Pick<
  InboxCardProps,
  "onApproveItem" | "onReviewItem" | "onDismissItem" | "renderPendingActions"
>;

const pendingIcons = {
  approval: ShieldCheck,
  "project-access": ShieldCheck,
  question: ChatCircleDots,
  decision: ChatCircleDots,
  "failed-automation": WarningCircle,
  "blocked-delivery": Warning,
} satisfies Record<InboxPendingKind, typeof ShieldCheck>;

export function InboxCard({
  activeTab,
  defaultTab = "needs-you",
  onTabChange,
  status = "ready",
  className,
  onViewAllActivity,
  ...content
}: InboxCardProps) {
  const gt = useGT();
  const [internalTab, setInternalTab] = useState<InboxTab>(defaultTab);
  const currentTab = activeTab ?? internalTab;
  const needsYou = gt("Needs you");
  const activity = gt("Activity");

  function selectTab(nextTab: InboxTab) {
    if (activeTab === undefined) setInternalTab(nextTab);
    onTabChange?.(nextTab);
  }

  return (
    <div className={className} data-slot="inbox-card" data-status={status} data-tab={currentTab}>
      <InboxHeader {...content} />
      <div data-slot="inbox-segmented-wrap">
        <SegmentedControl
          ariaLabel={gt("Inbox sections")}
          items={[
            {
              id: "needs-you",
              label: needsYou,
              ...(status === "ready" ? { count: content.pendingItems.length } : {}),
            },
            { id: "activity", label: activity },
          ]}
          onValueChange={selectTab}
          size="sm"
          value={currentTab}
        />
      </div>
      <div
        aria-label={currentTab === "needs-you" ? needsYou : activity}
        data-slot="inbox-panel"
        data-tab-panel={currentTab}
        role="region"
      >
        <InboxPanel {...content} status={status} tab={currentTab} />
        {currentTab === "activity" && onViewAllActivity && (
          <footer data-slot="inbox-activity-footer">
            <Button onClick={onViewAllActivity} size="compact" variant="ghost-muted">
              <T>View all activity</T>
            </Button>
          </footer>
        )}
      </div>
    </div>
  );
}

function InboxHeader({
  returnLabel,
  onClose,
  onReturnToCompanion,
}: Pick<InboxCardProps, "returnLabel" | "onClose" | "onReturnToCompanion">) {
  const gt = useGT();
  return (
    <div data-slot="inbox-card-header">
      <h2 data-slot="inbox-card-title">
        <T>Inbox</T>
      </h2>
      {onReturnToCompanion ? (
        <button
          aria-label={
            returnLabel ? gt("Return to {name}", { name: returnLabel }) : gt("Return to companion")
          }
          data-slot="inbox-return-button"
          onClick={onReturnToCompanion}
          type="button"
        >
          <CaretLeft aria-hidden="true" size={14} weight="regular" />
          <T>Return</T>
        </button>
      ) : null}
      {onClose ? (
        <FloatingDetailsControl
          aria-label={gt("Close inbox")}
          data-slot="inbox-close-button"
          onClick={onClose}
          part="icon"
        >
          <X aria-hidden="true" size={14} weight="regular" />
        </FloatingDetailsControl>
      ) : null}
    </div>
  );
}

function InboxPanel({
  status,
  tab,
  errorMessage,
  onRetry,
  pendingItems,
  runningTasks,
  activityEntries,
  onApproveItem,
  onReviewItem,
  onDismissItem,
  renderPendingActions,
  onOpenRunningTask,
  onOpenActivityEntry,
}: InboxItemActions &
  Pick<
    InboxCardProps,
    | "status"
    | "errorMessage"
    | "onRetry"
    | "pendingItems"
    | "runningTasks"
    | "activityEntries"
    | "onOpenRunningTask"
    | "onOpenActivityEntry"
  > & { readonly tab: InboxTab }) {
  if (status === "loading") {
    return (
      <div aria-busy="true" data-slot="inbox-skeleton-list">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-10 w-4/5" />
      </div>
    );
  }

  if (status === "error") {
    return (
      <InboxState heading={<T>Unable to load inbox</T>} role="alert">
        <span data-slot="inbox-state-description">
          {errorMessage ?? <T>Check the connection and try again.</T>}
        </span>
        {onRetry ? (
          <Button onClick={onRetry} size="compact" variant="outline">
            <T>Retry</T>
          </Button>
        ) : null}
      </InboxState>
    );
  }

  if (tab === "activity") {
    return (
      <InboxActivity
        activityEntries={activityEntries}
        onOpenActivityEntry={onOpenActivityEntry}
        onOpenRunningTask={onOpenRunningTask}
        runningTasks={runningTasks}
      />
    );
  }

  return pendingItems.length > 0 ? (
    pendingItems.map((item) => (
      <PendingRow
        item={item}
        key={item.id}
        onApproveItem={onApproveItem}
        onDismissItem={onDismissItem}
        onReviewItem={onReviewItem}
        renderPendingActions={renderPendingActions}
      />
    ))
  ) : (
    <InboxState heading={<T>Nothing waiting for you</T>} />
  );
}

function InboxState({
  heading,
  role,
  children,
}: {
  readonly heading: ReactNode;
  readonly role?: "alert";
  readonly children?: ReactNode;
}) {
  return (
    <div data-slot="inbox-state" role={role}>
      <div data-slot="inbox-state-title">{heading}</div>
      {children}
    </div>
  );
}

function InboxRowMeta({
  source,
  timestamp,
}: {
  readonly source: string;
  readonly timestamp?: string;
}) {
  return (
    <span data-slot="inbox-row-meta">
      <span data-slot="inbox-row-source">{source}</span>
      {timestamp ? (
        <>
          <span aria-hidden="true" data-slot="inbox-row-sep">
            ·
          </span>
          <span data-ex-tabular="" data-slot="inbox-row-time">
            {timestamp}
          </span>
        </>
      ) : null}
    </span>
  );
}

function PendingRow({
  item,
  renderPendingActions,
  ...actions
}: InboxItemActions & { readonly item: InboxPendingItem }) {
  const Icon = pendingIcons[item.kind];
  return (
    <div data-kind={item.kind} data-slot="inbox-pending-row">
      <div data-slot="inbox-pending-head">
        <span data-slot="inbox-pending-icon">
          <Icon aria-hidden="true" size={14} weight="regular" />
        </span>
        <div data-slot="inbox-pending-copy">
          <span data-slot="inbox-row-summary">{item.summary}</span>
          <InboxRowMeta source={item.sourceLabel} timestamp={item.timestampLabel} />
        </div>
      </div>
      {renderPendingActions ? (
        renderPendingActions(item.id)
      ) : (
        <PendingActions {...actions} item={item} />
      )}
    </div>
  );
}

function PendingActions({
  item,
  onApproveItem,
  onReviewItem,
  onDismissItem,
}: InboxItemActions & { readonly item: InboxPendingItem }) {
  const approve = (item.canApprove ?? item.kind === "approval") ? onApproveItem : undefined;
  const dismiss = item.canDismiss !== false ? onDismissItem : undefined;
  const isDenial = item.kind === "approval" || item.kind === "project-access";

  if (!approve && !onReviewItem && !dismiss) return null;

  return (
    <div data-slot="inbox-pending-actions">
      {approve ? (
        <button
          data-action="approve"
          data-slot="inbox-action-btn"
          data-variant="primary"
          onClick={() => approve(item.id)}
          type="button"
        >
          {item.primaryActionLabel ?? <T>Approve</T>}
        </button>
      ) : null}
      {onReviewItem ? (
        <button
          data-action="review"
          data-slot="inbox-action-btn"
          data-variant={approve ? "secondary" : "primary"}
          onClick={() => onReviewItem(item.id)}
          type="button"
        >
          {(!approve && item.primaryActionLabel) || <T>Review</T>}
        </button>
      ) : null}
      {dismiss ? (
        <button
          data-action={isDenial ? "deny" : "dismiss"}
          data-slot="inbox-action-btn"
          data-variant="quiet"
          onClick={() => dismiss(item.id)}
          type="button"
        >
          {isDenial ? <T>Deny</T> : <T>Dismiss</T>}
        </button>
      ) : null}
    </div>
  );
}

function InboxActivity({
  runningTasks,
  activityEntries,
  onOpenRunningTask,
  onOpenActivityEntry,
}: Pick<
  InboxCardProps,
  "runningTasks" | "activityEntries" | "onOpenRunningTask" | "onOpenActivityEntry"
>) {
  if (!runningTasks.length && !activityEntries.length) {
    return <InboxState heading={<T>No recent activity</T>} />;
  }
  return (
    <>
      {runningTasks.length > 0 ? (
        <FloatingDetailsSection data-slot="inbox-running-section" label={<T>Running</T>}>
          {runningTasks.map((task) => (
            <FloatingDetailsControl
              className={onOpenRunningTask ? undefined : "cursor-default"}
              data-slot="inbox-running-row"
              key={task.id}
              multiline
              onClick={onOpenRunningTask ? () => onOpenRunningTask(task.id) : undefined}
              part="row"
              render={onOpenRunningTask ? undefined : <div />}
            >
              <span aria-hidden="true" data-slot="inbox-running-ring" />
              <span data-slot="inbox-running-text">
                <span data-slot="inbox-running-title">{task.title}</span>
                <InboxRowMeta source={task.sourceLabel} />
              </span>
              <span data-ex-tabular="" data-slot="inbox-running-elapsed">
                {task.elapsedLabel}
              </span>
            </FloatingDetailsControl>
          ))}
        </FloatingDetailsSection>
      ) : null}
      {runningTasks.length > 0 && activityEntries.length > 0 ? <FloatingDetailsDivider /> : null}
      {activityEntries.length > 0 ? (
        <div data-slot="inbox-activity-list">
          {activityEntries.map((entry) => (
            <ActivityRow entry={entry} key={entry.id} onOpenActivityEntry={onOpenActivityEntry} />
          ))}
        </div>
      ) : null}
    </>
  );
}

function ActivityRow({
  entry,
  onOpenActivityEntry,
}: Pick<InboxCardProps, "onOpenActivityEntry"> & { readonly entry: InboxActivityEntry }) {
  const body = (
    <>
      <span data-slot="inbox-activity-summary">
        {entry.tone === "gap" && (
          <WarningCircle data-slot="inbox-history-gap-icon" aria-hidden="true" size={14} />
        )}
        <span data-slot="inbox-row-summary">{entry.summary}</span>
      </span>
      <InboxRowMeta source={entry.sourceLabel} timestamp={entry.timestampLabel} />
    </>
  );
  return onOpenActivityEntry ? (
    <button
      data-slot="inbox-activity-row"
      data-tone={entry.tone ?? "neutral"}
      onClick={() => onOpenActivityEntry(entry.id)}
      type="button"
    >
      {body}
    </button>
  ) : (
    <div data-slot="inbox-activity-row" data-tone={entry.tone ?? "neutral"}>
      {body}
    </div>
  );
}
