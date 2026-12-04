import type { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import {
  ArrowClockwise,
  ArrowSquareOut,
  Bell,
  SlidersHorizontal,
  WarningCircle,
  X,
} from "~/ui/icons";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "~/ui/layout/empty";
import { ScrollArea } from "~/ui/layout/scroll-area";
import { Skeleton } from "~/ui/layout/skeleton";
import { ThinkingDots } from "~/ui/motion/ActivityShimmer";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/ui/overlays/popover";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import {
  DEFAULT_ACTIVITY_ALERT_PREFERENCES,
  filterActivityFeedEntries,
  resolveActivityAlertIntensity,
  type ActivityFeedCategory,
  type ActivityHistoryGapNotice,
  type ActivityInProgressItem,
  type ActivitySourceAlertIntensity,
  type ActivitySourceAlertPreferences,
  type ActivityStreamEntry,
  type ProjectedActivityFeed,
} from "./activityProjection";
import "./activity.css";

export type ActivityFeedWorkspaceStatus = "loading" | "ready" | "error";

export interface ActivityFeedWorkspaceProps {
  readonly projection: ProjectedActivityFeed;
  readonly status?: ActivityFeedWorkspaceStatus;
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
  readonly inspectNotice?: string | null | undefined;
  readonly onDismissInspectNotice?: (() => void) | undefined;
  readonly emptyDescription?: string | null | undefined;
  readonly onInspectTarget?:
    | ((
        target: ResourceRef,
        context: { readonly title: string; readonly sourceLabel: string },
      ) => void)
    | undefined;
  readonly onRefreshSubscription?:
    | ((subscriptionId: ObservationSubscriptionId) => void)
    | undefined;
  readonly onRefreshAll?: (() => void) | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly visible?: boolean | undefined;
  readonly className?: string | undefined;
}

const SKELETON_ROW_IDS = ["sk-1", "sk-2", "sk-3", "sk-4"] as const;

function AlertIntensityPopover({
  projection,
  alertPreferences,
  systemNotificationsEnabled,
  onChangeAlertIntensity,
  onResetAlertPreferences,
  defaultOpen,
}: {
  readonly projection: ProjectedActivityFeed;
  readonly alertPreferences: ActivitySourceAlertPreferences;
  readonly systemNotificationsEnabled?: boolean | undefined;
  readonly onChangeAlertIntensity:
    | ((sourceId: string, intensity: ActivitySourceAlertIntensity) => void)
    | undefined;
  readonly onResetAlertPreferences: (() => void) | undefined;
  readonly defaultOpen: boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(defaultOpen);
  const intensityOptions: ReadonlyArray<{
    readonly value: ActivitySourceAlertIntensity;
    readonly label: string;
  }> = [
    { value: "silent", label: gt("Silent (default)") },
    { value: "highlight", label: gt("Highlight") },
    {
      value: "system_notification",
      label:
        systemNotificationsEnabled === true
          ? gt("System notification")
          : gt("System notification (off by default)"),
    },
  ];
  const hasCustomIntensity = projection.alertSources.some(
    (source) => resolveActivityAlertIntensity(alertPreferences, source.sourceId) !== "silent",
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  aria-label={gt("Alert preferences")}
                  data-slot="activity-alert-trigger"
                  size="compact"
                  variant="secondary"
                />
              }
            />
          }
        >
          <SlidersHorizontal aria-hidden="true" size={14} />
          <T>Alerts</T>
        </TooltipTrigger>
        <TooltipPopup>
          <T>Configure per-source alert intensity</T>
        </TooltipPopup>
      </Tooltip>

      <PopoverPopup align="end" side="bottom" width="lg" aria-label={gt("Source alert intensity")}>
        <div data-slot="activity-alert-popover">
          <div data-slot="activity-alert-popover-header">
            <PopoverTitle>
              <T>Source alert intensity</T>
            </PopoverTitle>
            {hasCustomIntensity && onResetAlertPreferences ? (
              <Button onClick={onResetAlertPreferences} size="compact" variant="ghost-muted">
                <T>Reset to silent</T>
              </Button>
            ) : null}
          </div>
          <p data-slot="activity-alert-popover-description">
            {systemNotificationsEnabled === false ? (
              <T>
                Every source defaults to silent. Selecting System notification enables desktop
                notifications in Settings.
              </T>
            ) : (
              <T>
                Every source defaults to silent. System notifications stay off unless enabled per
                source.
              </T>
            )}
          </p>
          <div data-slot="activity-alert-source-list">
            {projection.alertSources.map((source) => {
              const value = resolveActivityAlertIntensity(alertPreferences, source.sourceId);
              return (
                <div data-slot="activity-alert-source-row" key={source.sourceId}>
                  <span data-slot="activity-alert-source-label">{source.label}</span>
                  <div data-slot="activity-alert-source-control">
                    <Select<ActivitySourceAlertIntensity>
                      disabled={!onChangeAlertIntensity}
                      items={[...intensityOptions]}
                      onValueChange={(nextValue) => {
                        if (nextValue !== null) {
                          onChangeAlertIntensity?.(source.sourceId, nextValue);
                        }
                      }}
                      value={value}
                    >
                      <SelectTrigger
                        aria-label={gt("Alert intensity for {source}", { source: source.label })}
                        size="compact"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectPopup align="end" alignItemWithTrigger={false}>
                        {intensityOptions.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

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
                    History gap in <Var>{gap.targetKey}</Var>
                  </T>
                </p>
                <p data-slot="activity-row-detail">{gap.gapReason}</p>
                <div data-slot="activity-gap-meta">
                  <span>{gap.sourceLabel}</span>
                  <span aria-hidden="true">·</span>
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
                  aria-label={gt("Refresh {target}", { target: gap.targetKey })}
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
                      title: gap.targetKey,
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
        <span aria-hidden="true" data-slot="activity-entry-node">
          <span data-slot="activity-entry-dot" data-tone={entry.tone} />
        </span>
        <div data-slot="activity-stream-copy">
          <div data-slot="activity-stream-head">
            <p data-slot="activity-row-title">{entry.title}</p>
            <span data-slot="activity-status-pill" data-tone={entry.tone}>
              {entry.statusLabel}
            </span>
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
  const hasVisibleItems = showInProgress || showHistoryGaps || filteredEntries.length > 0;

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
              {onRefreshAll ? (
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
                projection={projection}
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
          ) : !hasVisibleItems ? (
            <div data-slot="activity-state-panel">
              <Empty size="compact">
                <EmptyHeader>
                  <EmptyMedia>
                    <Bell aria-hidden="true" />
                  </EmptyMedia>
                  <EmptyTitle>
                    <T>No activity yet</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    {emptyDescription ??
                      gt("Background work, automations, and environment events will appear here.")}
                  </EmptyDescription>
                </EmptyHeader>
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
              </div>
            </ScrollArea>
          )}
        </div>
      </section>
    </TooltipProvider>
  );
}
