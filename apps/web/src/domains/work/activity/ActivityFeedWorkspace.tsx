import type { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import { T, useGT, Var } from "gt-react";
import { useState, type ReactNode } from "react";

import { ArrowClockwise, ArrowSquareOut, Bell, WarningCircle, X } from "~/ui/icons";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "~/ui/layout/empty";
import { ScrollArea } from "~/ui/layout/scroll-area";
import { Skeleton } from "~/ui/layout/skeleton";
import { ThinkingDots } from "~/ui/motion/ActivityShimmer";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { AlertIntensityPopover } from "./ActivityAlertSettings";
import {
  DEFAULT_ACTIVITY_ALERT_PREFERENCES,
  filterActivityFeedEntries,
  type ActivityFeedCategory,
  type ActivityHistoryGapNotice,
  type ActivityInProgressItem,
  type ActivitySourceAlertIntensity,
  type ActivitySourceAlertPreferences,
  type ActivityStreamEntry,
} from "./activityProjection";
import { ActivityFeedWidget } from "./ActivityFeedWidget";
import type { ActivityFeedPresentation } from "./activityTypes";
import "./activity.css";

export interface ActivityFeedWorkspaceProps extends ActivityFeedPresentation {
  readonly compact?: boolean;
  readonly onFloat?: (() => void) | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly activeCategory?: ActivityFeedCategory | undefined;
  readonly defaultCategory?: ActivityFeedCategory | undefined;
  readonly onCategoryChange?: ((category: ActivityFeedCategory) => void) | undefined;
  readonly alertPreferences?: ActivitySourceAlertPreferences | undefined;
  readonly systemNotificationsEnabled?: boolean | undefined;
  readonly onChangeAlertIntensity?:
    | ((sourceId: string, intensity: ActivitySourceAlertIntensity) => void)
    | undefined;
  readonly onResetAlertPreferences?: (() => void) | undefined;
  readonly defaultAlertPopoverOpen?: boolean | undefined;
  readonly onRefreshSubscription?:
    | ((subscriptionId: ObservationSubscriptionId) => void)
    | undefined;
  readonly onRefreshAll?: (() => void) | undefined;
  readonly visible?: boolean | undefined;
  readonly historicalWork?: ReactNode | undefined;
  readonly className?: string | undefined;
}

const SKELETON_ROW_IDS = ["sk-1", "sk-2", "sk-3", "sk-4"] as const;

function InProgressSection({
  items,
  onInspectTarget,
}: {
  readonly items: ReadonlyArray<ActivityInProgressItem>;
  readonly onInspectTarget: ActivityFeedWorkspaceProps["onInspectTarget"];
}) {
  const gt = useGT();
  if (items.length === 0) return null;
  return (
    <section aria-label={gt("In progress")} data-slot="activity-section">
      <div data-slot="activity-section-header">
        <h2 data-slot="activity-section-title">
          <T>In progress</T>
        </h2>
      </div>
      <ul data-slot="activity-progress-list">
        {items.map((item) => (
          <li data-slot="activity-progress-row" data-status={item.status} key={item.id}>
            <div data-slot="activity-progress-main">
              <ThinkingDots />
              <div data-slot="activity-progress-copy">
                <p data-slot="activity-row-title">{item.title}</p>
                <div data-slot="activity-row-meta">
                  <span>{item.sourceLabel}</span>
                  <span aria-hidden="true">·</span>
                  <span>{item.elapsedLabel ?? item.timestampLabel}</span>
                </div>
              </div>
            </div>
            <div data-slot="activity-stream-actions">
              <span data-slot="activity-status-pill" data-tone="info">
                {item.statusLabel}
              </span>
              {onInspectTarget ? (
                <Button
                  onClick={() =>
                    onInspectTarget(item.target, {
                      title: item.title,
                      sourceLabel: item.sourceLabel,
                    })
                  }
                  size="compact"
                  variant="ghost-muted"
                >
                  <ArrowSquareOut aria-hidden="true" size={13} />
                  <T>Inspect</T>
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function HistoryGapBanners({
  gaps,
  onRefreshSubscription,
  onRefreshAll,
  onInspectTarget,
}: {
  readonly gaps: ReadonlyArray<ActivityHistoryGapNotice>;
  readonly onRefreshSubscription: ActivityFeedWorkspaceProps["onRefreshSubscription"];
  readonly onRefreshAll: ActivityFeedWorkspaceProps["onRefreshAll"];
  readonly onInspectTarget: ActivityFeedWorkspaceProps["onInspectTarget"];
}) {
  const gt = useGT();
  if (gaps.length === 0) return null;
  return (
    <section aria-label={gt("History gaps")} data-slot="activity-section">
      <div data-slot="activity-section-header">
        <h2 data-slot="activity-section-title">
          <T>Coverage notices</T>
        </h2>
      </div>
      <ul data-slot="activity-gap-list">
        {gaps.map((gap) => (
          <li
            data-alert-intensity={gap.alertIntensity}
            data-slot="activity-gap-banner"
            key={gap.id}
            role="status"
          >
            <div data-slot="activity-gap-lead">
              <span aria-hidden="true" data-slot="activity-gap-dot" />
              <div data-slot="activity-gap-copy">
                <p data-slot="activity-gap-title">
                  <T>
                    History gap in <Var>{gap.sourceLabel}</Var>
                  </T>
                </p>
                <p data-slot="activity-row-detail">{gap.gapReason}</p>
                <div data-slot="activity-gap-meta">
                  <span>
                    <T>
                      Window: <Var>{gap.gapWindowLabel}</Var>
                    </T>
                  </span>
                </div>
              </div>
            </div>
            <div data-slot="activity-gap-actions">
              {onRefreshSubscription || onRefreshAll ? (
                <Button
                  aria-label={gt("Refresh {target}", { target: gap.sourceLabel })}
                  onClick={() =>
                    onRefreshSubscription
                      ? onRefreshSubscription(gap.subscriptionId)
                      : onRefreshAll?.()
                  }
                  size="compact"
                  variant="secondary"
                >
                  <ArrowClockwise aria-hidden="true" size={13} />
                  <T>Refresh</T>
                </Button>
              ) : null}
              {onInspectTarget ? (
                <Button
                  onClick={() =>
                    onInspectTarget(gap.target, {
                      title: gap.sourceLabel,
                      sourceLabel: gap.sourceLabel,
                    })
                  }
                  size="compact"
                  variant="ghost-muted"
                >
                  <T>Inspect</T>
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ActivityStreamRow({
  entry,
  onInspectTarget,
  onRefreshSubscription,
  onRefreshAll,
}: {
  readonly entry: ActivityStreamEntry;
  readonly onInspectTarget: ActivityFeedWorkspaceProps["onInspectTarget"];
  readonly onRefreshSubscription: ActivityFeedWorkspaceProps["onRefreshSubscription"];
  readonly onRefreshAll: ActivityFeedWorkspaceProps["onRefreshAll"];
}) {
  const gt = useGT();
  const canRefreshGap =
    entry.entryKind === "history_gap" &&
    entry.subscriptionId !== null &&
    Boolean(onRefreshSubscription || onRefreshAll);

  return (
    <li
      data-alert-intensity={entry.alertIntensity}
      data-category={entry.category}
      data-entry-kind={entry.entryKind}
      data-slot="activity-stream-row"
      data-tone={entry.tone}
    >
      <div data-slot="activity-stream-lead">
        <div data-slot="activity-stream-copy">
          <div data-slot="activity-stream-head">
            <p data-slot="activity-row-title">{entry.title}</p>
            {entry.tone !== "completed" && (
              <span data-slot="activity-status-pill" data-tone={entry.tone}>
                {entry.statusLabel}
              </span>
            )}
            {entry.alertIntensity === "highlight" ? (
              <span data-intensity="highlight" data-slot="activity-alert-pill">
                <T>Highlighted</T>
              </span>
            ) : entry.alertIntensity === "system_notification" ? (
              <span data-intensity="system_notification" data-slot="activity-alert-pill">
                <T>System alert</T>
              </span>
            ) : null}
          </div>
          {entry.detail ? <p data-slot="activity-row-detail">{entry.detail}</p> : null}
          <div data-slot="activity-row-meta">
            {entry.tone === "completed" && <span>{entry.statusLabel}</span>}
            <span>{entry.sourceLabel}</span>
            <span aria-hidden="true">·</span>
            <span>{entry.timestampLabel}</span>
            {entry.gapWindowLabel ? (
              <>
                <span aria-hidden="true">·</span>
                <span>{entry.gapWindowLabel}</span>
              </>
            ) : null}
          </div>
        </div>
      </div>

      <div data-slot="activity-stream-actions">
        {canRefreshGap && entry.subscriptionId !== null ? (
          <Button
            aria-label={gt("Refresh {title}", { title: entry.title })}
            onClick={() =>
              onRefreshSubscription
                ? onRefreshSubscription(entry.subscriptionId!)
                : onRefreshAll?.()
            }
            size="compact"
            variant="secondary"
          >
            <ArrowClockwise aria-hidden="true" size={13} />
            <T>Refresh</T>
          </Button>
        ) : null}
        {entry.target && onInspectTarget ? (
          <Button
            onClick={() =>
              onInspectTarget(entry.target!, {
                title: entry.title,
                sourceLabel: entry.sourceLabel,
              })
            }
            size="compact"
            variant="ghost-muted"
          >
            <ArrowSquareOut aria-hidden="true" size={13} />
            <T>Inspect</T>
          </Button>
        ) : null}
        {entry.secondaryTarget && onInspectTarget ? (
          <Button
            onClick={() =>
              onInspectTarget(entry.secondaryTarget!, {
                title: entry.title,
                sourceLabel: entry.sourceLabel,
              })
            }
            size="compact"
            variant="ghost-muted"
          >
            {entry.secondaryTarget.kind === "conversation" ? <T>Open chat</T> : <T>View source</T>}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

export function ActivityFeedWorkspace({
  compact,
  onFloat,
  projection,
  status = "ready",
  errorMessage,
  activeCategory: controlledCategory,
  defaultCategory = "all",
  onCategoryChange,
  alertPreferences = DEFAULT_ACTIVITY_ALERT_PREFERENCES,
  systemNotificationsEnabled,
  onChangeAlertIntensity,
  onResetAlertPreferences,
  defaultAlertPopoverOpen = false,
  inspectNotice,
  onDismissInspectNotice,
  emptyDescription,
  onInspectTarget,
  onRefreshSubscription,
  onRefreshAll,
  onRetry,
  visible = true,
  historicalWork,
  className,
}: ActivityFeedWorkspaceProps) {
  const gt = useGT();
  const [internalCategory, setInternalCategory] = useState<ActivityFeedCategory>(defaultCategory);
  const currentCategory = controlledCategory ?? internalCategory;

  const selectCategory = (next: ActivityFeedCategory) => {
    if (controlledCategory === undefined) setInternalCategory(next);
    onCategoryChange?.(next);
  };

  const categories: ReadonlyArray<{ readonly id: ActivityFeedCategory; readonly label: string }> = [
    { id: "all", label: gt("All") },
    { id: "background-work", label: gt("Background Work") },
    { id: "automations", label: gt("Automations") },
    { id: "environment", label: gt("Environment") },
  ];

  const filteredEntries = filterActivityFeedEntries(projection.entries, currentCategory);
  const showInProgress =
    (currentCategory === "all" || currentCategory === "background-work") &&
    projection.inProgress.length > 0;
  const showHistoryGaps =
    (currentCategory === "all" || currentCategory === "environment") &&
    projection.historyGaps.length > 0;
  const workHistory =
    visible &&
    status === "ready" &&
    (currentCategory === "all" || currentCategory === "background-work")
      ? historicalWork
      : undefined;
  const hasVisibleItems =
    showInProgress || showHistoryGaps || filteredEntries.length > 0 || workHistory != null;

  const offline = status === "offline" || status === "unbound";
  const filtered = currentCategory !== "all";
  const emptyAction = offline
    ? status === "offline"
      ? gt("Reconnect")
      : gt("Check for host")
    : filtered
      ? gt("Show all categories")
      : gt("Refresh activity");
  const recover = offline ? onRetry : filtered ? () => selectCategory("all") : onRefreshAll;
  const description = offline
    ? gt("Connect a host to see subscriptions and background work.")
    : filtered
      ? gt("Try another category or show all categories.")
      : (emptyDescription ??
        gt("Background work, automations, and environment events will appear here."));
  if (compact) {
    return (
      <ActivityFeedWidget
        projection={projection}
        filteredEntries={filteredEntries}
        showInProgress={showInProgress}
        showHistoryGaps={showHistoryGaps}
        status={status}
        inspectNotice={inspectNotice}
        onDismissInspectNotice={onDismissInspectNotice}
        emptyDescription={offline || filtered ? description : emptyDescription}
        emptyAction={emptyAction}
        onRecover={recover}
        onInspectTarget={onInspectTarget}
        onRetry={onRetry}
        historicalWork={workHistory}
      />
    );
  }

  return (
    <TooltipProvider delay={180}>
      <section
        aria-label={gt("Activity feed")}
        className={className}
        data-category={currentCategory}
        data-slot="activity-feed-view"
        data-status={status}
        data-visible={visible ? "true" : "false"}
      >
        <header data-slot="activity-feed-header">
          <div data-slot="activity-feed-header-top">
            <div data-slot="activity-feed-title-group">
              <h1 data-slot="activity-feed-title">
                <T>Activity feed</T>
              </h1>
              {projection.activeScopeLabel ? (
                <Badge size="sm" variant="secondary">
                  {projection.activeScopeLabel}
                </Badge>
              ) : null}
            </div>
            <div data-slot="activity-feed-header-actions">
              {onFloat ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        aria-label={gt("Show as widget")}
                        onClick={onFloat}
                        size="icon-xs"
                        variant="ghost-muted"
                      />
                    }
                  >
                    <ArrowSquareOut aria-hidden="true" size={14} />
                  </TooltipTrigger>
                  <TooltipPopup>
                    <T>Show as widget</T>
                  </TooltipPopup>
                </Tooltip>
              ) : null}
              {onRefreshAll && status === "ready" && hasVisibleItems ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        aria-label={gt("Refresh activity")}
                        onClick={onRefreshAll}
                        size="icon-xs"
                        variant="ghost-muted"
                      />
                    }
                  >
                    <ArrowClockwise aria-hidden="true" size={14} />
                  </TooltipTrigger>
                  <TooltipPopup>
                    <T>Refresh activity</T>
                  </TooltipPopup>
                </Tooltip>
              ) : null}
              <AlertIntensityPopover
                alertPreferences={alertPreferences}
                systemNotificationsEnabled={systemNotificationsEnabled}
                defaultOpen={defaultAlertPopoverOpen}
                onChangeAlertIntensity={onChangeAlertIntensity}
                onResetAlertPreferences={onResetAlertPreferences}
                sources={projection.alertSources}
              />
            </div>
          </div>

          <div data-slot="activity-feed-toolbar">
            <div
              aria-label={gt("Activity source filters")}
              data-slot="activity-filter-pills"
              role="group"
            >
              {categories.map((category) => {
                const selected = currentCategory === category.id;
                return (
                  <button
                    aria-pressed={selected}
                    data-category-pill={category.id}
                    data-selected={selected ? "true" : "false"}
                    data-slot="activity-filter-pill"
                    key={category.id}
                    onClick={() => selectCategory(category.id)}
                    type="button"
                  >
                    {category.label}
                  </button>
                );
              })}
            </div>

            {projection.hostStatus && projection.hostStatus.status !== "unavailable" ? (
              <div data-host-status={projection.hostStatus.status} data-slot="activity-host-chip">
                <span aria-hidden="true" data-slot="activity-host-dot" />
                <span>{projection.hostStatus.statusLabel}</span>
                {projection.hostStatus.detailLabel ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{projection.hostStatus.detailLabel}</span>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        </header>

        <div data-slot="activity-feed-body">
          {status === "loading" ? (
            <div aria-busy="true" data-slot="activity-skeleton-list">
              {SKELETON_ROW_IDS.map((id) => (
                <Skeleton className="h-14 w-full" key={id} />
              ))}
            </div>
          ) : status === "error" ? (
            <div data-slot="activity-state-panel" role="alert">
              <Empty size="compact">
                <EmptyHeader>
                  <EmptyMedia>
                    <WarningCircle aria-hidden="true" />
                  </EmptyMedia>
                  <EmptyTitle>
                    <T>Unable to load activity</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    {errorMessage ?? gt("Check the environment connection and try again.")}
                  </EmptyDescription>
                </EmptyHeader>
                {onRetry ? (
                  <Button onClick={onRetry} size="sm" variant="secondary">
                    <ArrowClockwise aria-hidden="true" size={14} />
                    <T>Retry</T>
                  </Button>
                ) : null}
              </Empty>
            </div>
          ) : offline || !hasVisibleItems ? (
            <div data-slot="activity-state-panel">
              <Empty size="compact">
                <EmptyHeader>
                  <EmptyMedia>
                    <Bell aria-hidden="true" />
                  </EmptyMedia>
                  <EmptyTitle>
                    {offline
                      ? gt("Activity offline")
                      : filtered
                        ? gt("No activity in this category")
                        : gt("No activity yet")}
                  </EmptyTitle>
                  <EmptyDescription>
                    {description}
                    {!offline && !filtered && !projection.activeScopeLabel && (
                      <>
                        {" "}
                        <T>Add subscriptions in Settings under Environment monitoring.</T>
                      </>
                    )}
                  </EmptyDescription>
                </EmptyHeader>
                {recover && (
                  <Button size="sm" variant="secondary" onClick={recover}>
                    {emptyAction}
                  </Button>
                )}
              </Empty>
            </div>
          ) : (
            <ScrollArea scrollFade>
              <div data-slot="activity-feed-content">
                {inspectNotice ? (
                  <div data-slot="activity-inspect-notice" role="status">
                    <span>{inspectNotice}</span>
                    {onDismissInspectNotice ? (
                      <Button
                        aria-label={gt("Dismiss notice")}
                        onClick={onDismissInspectNotice}
                        size="icon-tiny"
                        variant="ghost-muted"
                      >
                        <X aria-hidden="true" size={12} />
                      </Button>
                    ) : null}
                  </div>
                ) : null}

                {showInProgress ? (
                  <InProgressSection
                    items={projection.inProgress}
                    onInspectTarget={onInspectTarget}
                  />
                ) : null}

                {showHistoryGaps ? (
                  <HistoryGapBanners
                    gaps={projection.historyGaps}
                    onInspectTarget={onInspectTarget}
                    onRefreshAll={onRefreshAll}
                    onRefreshSubscription={onRefreshSubscription}
                  />
                ) : null}

                {filteredEntries.length > 0 ? (
                  <section aria-label={gt("Activity timeline")} data-slot="activity-section">
                    <div data-slot="activity-section-header">
                      <h2 data-slot="activity-section-title">
                        <T>Timeline</T>
                      </h2>
                    </div>
                    <ul data-slot="activity-stream-list">
                      {filteredEntries.map((entry) => (
                        <ActivityStreamRow
                          entry={entry}
                          key={entry.id}
                          onInspectTarget={onInspectTarget}
                          onRefreshAll={onRefreshAll}
                          onRefreshSubscription={onRefreshSubscription}
                        />
                      ))}
                    </ul>
                  </section>
                ) : null}
                {!showInProgress && !showHistoryGaps && filteredEntries.length === 0 ? (
                  <p className="text-(--ex-text-muted)">
                    <T>No live activity</T>
                  </p>
                ) : null}
                {workHistory}
              </div>
            </ScrollArea>
          )}
        </div>
      </section>
    </TooltipProvider>
  );
}
