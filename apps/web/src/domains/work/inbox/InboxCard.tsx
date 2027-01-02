import { T, useGT } from "gt-react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { useState, type ReactNode } from "react";

import { CaretLeft, X } from "~/ui/icons";
import { Skeleton } from "~/ui/layout/skeleton";
import { ThinkingDots } from "~/ui/motion/ActivityShimmer";
import {
  CARD_EXIT_TRANSITION,
  CARD_TRANSITION,
  EXODUS_EASE_SMOOTH,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import {
  FloatingDetailsControl,
  FloatingDetailsDivider,
  FloatingDetailsSection,
} from "~/ui/overlays/FloatingDetailsCard";
import { Button } from "~/ui/primitives/button";
import { AnimatedHeight } from "~/ui/surfaces/AnimatedHeight";
import { InboxHistoryGap } from "./InboxHistoryGap";
import { InboxSubscriptionHint } from "./sources/InboxSubscriptionHint";
import type {
  InboxActivityEntry,
  InboxPendingItem,
  InboxRunningTask,
  InboxTab,
} from "./inboxTypes";
import "./inbox.css";

export type InboxCardStatus = "ready" | "loading" | "error" | "offline" | "unbound";

export interface InboxCardProps {
  readonly pendingNotice?: string | undefined;
  readonly activeTab?: InboxTab;
  readonly defaultTab?: InboxTab;
  readonly onTabChange?: (tab: InboxTab) => void;
  readonly pendingItems: ReadonlyArray<InboxPendingItem>;
  readonly runningTasks: ReadonlyArray<InboxRunningTask>;
  readonly activityEntries: ReadonlyArray<InboxActivityEntry>;
  readonly notificationArchive?: ReactNode | undefined;
  readonly historicalWork?: ReactNode | undefined;
  readonly status?: InboxCardStatus;
  readonly errorMessage?: string;
  readonly returnLabel?: string | null;
  readonly onReturnToCompanion?: () => void;
  readonly onClose?: () => void;
  readonly onApproveItem?: ((itemId: string) => void) | undefined;
  readonly onReviewItem?: ((itemId: string) => void) | undefined;
  readonly onDismissItem?: ((itemId: string) => void) | undefined;
  readonly renderPendingActions?: ((itemId: string) => ReactNode) | undefined;
  readonly renderPendingCard?: ((itemId: string) => ReactNode) | undefined;
  readonly onOpenRunningTask?: ((taskId: string) => void) | undefined;
  readonly onOpenActivityEntry?: ((entryId: string) => void) | undefined;
  readonly onViewAllActivity?: () => void;
  readonly onRetry?: (() => void) | undefined;
  readonly className?: string;
}

type InboxItemActions = Pick<
  InboxCardProps,
  "onApproveItem" | "onReviewItem" | "onDismissItem" | "renderPendingActions" | "renderPendingCard"
>;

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
  const reducedMotion = useExodusReducedMotion();
  const [internalTab, setInternalTab] = useState<InboxTab>(defaultTab);
  const currentTab = activeTab ?? internalTab;
  const needsYou = gt("Needs you");
  const activity = gt("Activity");
  const slideOffset = currentTab === "activity" ? 8 : -8;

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
              ...(status === "ready" && content.pendingItems.length > 0
                ? { count: content.pendingItems.length }
                : {}),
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
        <AnimatedHeight>
          <div data-slot="inbox-tab-viewport">
            <AnimatePresence initial={false} mode="popLayout">
              <motion.div
                key={`${status}:${currentTab}`}
                data-slot="inbox-tab-content"
                initial={reducedMotion ? false : { opacity: 0, x: slideOffset }}
                animate={{
                  opacity: 1,
                  x: 0,
                  transition: reducedMotion ? INSTANT_TRANSITION : CARD_TRANSITION,
                }}
                exit={
                  reducedMotion
                    ? { opacity: 0, transition: INSTANT_TRANSITION }
                    : { opacity: 0, x: slideOffset, transition: CARD_EXIT_TRANSITION }
                }
              >
                <InboxPanel {...content} status={status} tab={currentTab} />
                {status === "ready" &&
                  (currentTab === "activity" || !content.pendingItems.length) &&
                  onViewAllActivity && (
                    <footer data-slot="inbox-activity-footer">
                      <Button onClick={onViewAllActivity} size="compact" variant="ghost-muted">
                        <T>View all activity</T>
                      </Button>
                    </footer>
                  )}
              </motion.div>
            </AnimatePresence>
          </div>
        </AnimatedHeight>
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

export function InboxPanel({
  pendingNotice,
  status,
  tab,
  errorMessage,
  onRetry,
  pendingItems,
  runningTasks,
  activityEntries,
  notificationArchive,
  historicalWork,
  onApproveItem,
  onReviewItem,
  onDismissItem,
  renderPendingActions,
  renderPendingCard,
  onOpenRunningTask,
  onOpenActivityEntry,
}: InboxItemActions &
  Pick<
    InboxCardProps,
    | "status"
    | "errorMessage"
    | "onRetry"
    | "pendingItems"
    | "pendingNotice"
    | "runningTasks"
    | "activityEntries"
    | "notificationArchive"
    | "historicalWork"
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

  if (status === "offline" || status === "unbound") {
    return (
      <InboxState heading={<T>Inbox offline</T>} role="status">
        <span data-slot="inbox-state-description">
          {status === "unbound" ? (
            <T>Connect a host to check for requests and notifications.</T>
          ) : (
            <T>Reconnect to check what needs your attention.</T>
          )}
        </span>
        {onRetry && (
          <Button onClick={onRetry} size="compact" variant="secondary">
            {status === "unbound" ? <T>Check for host</T> : <T>Reconnect</T>}
          </Button>
        )}
      </InboxState>
    );
  }

  if (status === "error") {
    return (
      <InboxState heading={<T>Unable to load inbox</T>} role="alert">
        <span data-slot="inbox-state-description">
          {errorMessage ?? <T>Check the connection and try again.</T>}
        </span>
        {onRetry ? (
          <Button onClick={onRetry} size="compact" variant="secondary">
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
        notificationArchive={notificationArchive}
        historicalWork={historicalWork}
        onOpenActivityEntry={onOpenActivityEntry}
        onOpenRunningTask={onOpenRunningTask}
        runningTasks={runningTasks}
      />
    );
  }

  return (
    <PendingList
      pendingNotice={pendingNotice}
      onApproveItem={onApproveItem}
      onDismissItem={onDismissItem}
      onReviewItem={onReviewItem}
      pendingItems={pendingItems}
      renderPendingActions={renderPendingActions}
      renderPendingCard={renderPendingCard}
    />
  );
}

const ROW_FOLD_EXIT_TRANSITION = {
  duration: 0.2,
  ease: EXODUS_EASE_SMOOTH,
} as const;

function PendingList({
  pendingNotice,
  pendingItems,
  onApproveItem,
  onReviewItem,
  onDismissItem,
  renderPendingActions,
  renderPendingCard,
}: InboxItemActions & Pick<InboxCardProps, "pendingItems" | "pendingNotice">) {
  const reducedMotion = useExodusReducedMotion();
  return (
    <div data-slot="inbox-pending-list">
      {pendingNotice && <p role="status">{pendingNotice}</p>}
      <AnimatePresence initial={false}>
        {pendingItems.map((item) => (
          <PendingRow
            item={item}
            key={item.id}
            onApproveItem={onApproveItem}
            onDismissItem={onDismissItem}
            onReviewItem={onReviewItem}
            renderPendingActions={renderPendingActions}
            renderPendingCard={renderPendingCard}
          />
        ))}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {pendingItems.length === 0 && !pendingNotice ? (
          <motion.div
            key="inbox-pending-empty"
            initial={reducedMotion ? false : { opacity: 0, y: 4 }}
            animate={{
              opacity: 1,
              y: 0,
              transition: reducedMotion ? INSTANT_TRANSITION : CARD_TRANSITION,
            }}
            exit={{
              opacity: 0,
              transition: reducedMotion ? INSTANT_TRANSITION : CARD_EXIT_TRANSITION,
            }}
          >
            <InboxState heading={<T>Nothing waiting for you</T>} />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function InboxState({
  heading,
  role,
  children,
}: {
  readonly heading: ReactNode;
  readonly role?: "alert" | "status";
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
  renderPendingCard,
  ...actions
}: InboxItemActions & { readonly item: InboxPendingItem }) {
  const reducedMotion = useExodusReducedMotion();
  const isPresent = useIsPresent();
  return (
    <motion.div
      aria-hidden={isPresent ? undefined : true}
      inert={!isPresent || undefined}
      data-exiting={isPresent ? undefined : "true"}
      data-kind={item.kind}
      data-slot="inbox-pending-row-shell"
      initial={reducedMotion ? false : { opacity: 0, height: 0, overflow: "hidden" }}
      animate={{
        opacity: 1,
        height: "auto",
        transition: reducedMotion ? INSTANT_TRANSITION : CARD_TRANSITION,
        transitionEnd: { overflow: "visible" },
      }}
      exit={
        reducedMotion
          ? { opacity: 0, height: 0, overflow: "hidden", transition: INSTANT_TRANSITION }
          : {
              opacity: 0,
              height: 0,
              overflow: "hidden",
              transition: ROW_FOLD_EXIT_TRANSITION,
            }
      }
    >
      {renderPendingCard ? (
        renderPendingCard(item.id)
      ) : (
        <div data-kind={item.kind} data-slot="inbox-pending-row">
          <div data-slot="inbox-pending-head">
            <span aria-hidden="true" data-slot="inbox-pending-dot" />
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
      )}
    </motion.div>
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
  const isDenial =
    item.kind === "approval" || item.kind === "project-access" || item.kind === "host-access";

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
  notificationArchive,
  historicalWork,
  onOpenRunningTask,
  onOpenActivityEntry,
}: Pick<
  InboxCardProps,
  | "runningTasks"
  | "activityEntries"
  | "notificationArchive"
  | "historicalWork"
  | "onOpenRunningTask"
  | "onOpenActivityEntry"
>) {
  if (!notificationArchive && !historicalWork && !runningTasks.length && !activityEntries.length) {
    return (
      <InboxState heading={<T>No recent activity</T>}>
        <InboxSubscriptionHint />
      </InboxState>
    );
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
              <ThinkingDots />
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
      {runningTasks.length > 0 && (activityEntries.length > 0 || notificationArchive) ? (
        <FloatingDetailsDivider />
      ) : null}
      {notificationArchive}
      {activityEntries.length > 0 ? (
        <div data-slot="inbox-activity-list">
          {activityEntries.map((entry) => (
            <ActivityRow entry={entry} key={entry.id} onOpenActivityEntry={onOpenActivityEntry} />
          ))}
        </div>
      ) : null}
      {historicalWork}
    </>
  );
}

function ActivityRow({
  entry,
  onOpenActivityEntry,
}: Pick<InboxCardProps, "onOpenActivityEntry"> & { readonly entry: InboxActivityEntry }) {
  const gt = useGT();
  if (entry.tone === "gap")
    return (
      <InboxHistoryGap
        entry={entry}
        onOpen={onOpenActivityEntry ? () => onOpenActivityEntry(entry.id) : undefined}
      />
    );
  const body = (
    <>
      <span data-slot="inbox-activity-summary">
        <span data-slot="inbox-row-summary">{entry.summary}</span>
      </span>
      <InboxRowMeta
        source={
          entry.inboxObservationTarget && entry.inboxObservationTarget.sourceRevision === undefined
            ? `${entry.sourceLabel} · ${gt("View listener history")}`
            : entry.sourceLabel
        }
        timestamp={entry.timestampLabel}
      />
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
