import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ActivityFeedFilter } from "@exodus/contracts/protocol/resource-ref";
import type { WorkDeliveryHistoryRow } from "@exodus/contracts/work";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { useState } from "react";
import type { MessageResolver } from "~/i18n/messages";
import { Button } from "~/ui/primitives/button";
import { useDeliveryHistory } from "../../history/workDeliveryHistoryQuery";
import { ActivityFeedWorkspace, type ActivityFeedWorkspaceProps } from "../ActivityFeedWorkspace";
import {
  formatTs,
  formatWorkDeliveryStatus,
  matchesSourceKindFilter,
} from "../activityPresentation";
import type {
  ActivityFeedCategory,
  ActivityStreamEntry,
  ProjectedActivityFeed,
} from "../activityTypes";

/** Historical receipts participate in display only, never live notifications or unread counts. */
function mergeDeliveryHistory(
  projection: ProjectedActivityFeed,
  rows: readonly WorkDeliveryHistoryRow[],
  domain: DomainProjectionState,
  formatter: Intl.DateTimeFormat,
  resolve: MessageResolver,
): { projection: ProjectedActivityFeed; added: number } {
  const seen = new Set(projection.entries.map((entry) => entry.id));
  const history: ActivityStreamEntry[] = [];
  for (const row of rows) {
    const id = `work-delivery:${row.deliveryId}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const bot = domain.bots[row.responsibleBotId];
    if (bot?.lifecycle === "deleted" || bot?.deletionBarrierAt != null) continue;
    const status = formatWorkDeliveryStatus(row.kind, resolve);
    history.push({
      id,
      entryKind: "work_delivery",
      category: "background-work",
      sourceKind: "background_work",
      alertSourceId: "background_work",
      alertIntensity: "silent",
      title: row.title,
      detail: row.goal === row.title ? null : row.goal,
      sourceLabel: bot?.name ?? row.responsibleBotId,
      status: row.kind,
      statusLabel: status.label,
      tone: status.tone,
      occurredAt: row.publishedAt,
      timestampLabel: formatTs(formatter, row.publishedAt),
      subscriptionId: null,
      botId: row.responsibleBotId,
      projectId: row.projectId,
      target: { kind: "background-work", filter: { workItemId: row.workItemId } },
      secondaryTarget:
        row.targetConversationId === null
          ? null
          : {
              kind: "conversation",
              conversationId: row.targetConversationId,
              presentation: "timeline",
            },
      gapWindowLabel: null,
      hasHistoryGap: false,
      gapReason: null,
      wakesModel: false,
    });
  }
  return {
    projection:
      history.length === 0
        ? projection
        : {
            ...projection,
            entries: [...projection.entries, ...history].sort(
              (left, right) =>
                right.occurredAt.localeCompare(left.occurredAt) || left.id.localeCompare(right.id),
            ),
          },
    added: history.length,
  };
}

function DeliveryHistoryControls({
  history,
  added,
  compact,
}: {
  readonly history: ReturnType<typeof useDeliveryHistory>;
  readonly added: number;
  readonly compact: boolean;
}) {
  const gt = useGT();
  if (!history.available || compact) return null;
  return (
    <section
      aria-label={gt("Older work activity")}
      data-slot="work-delivery-history"
      className="grid gap-2"
    >
      {history.phase === "loading" || history.phase === "loading_more" ? (
        <p role="status">
          <T>Loading…</T>
        </p>
      ) : null}
      {history.phase === "error" && (
        <div role="alert">
          <T>Could not load older work activity.</T>{" "}
          <Button size="compact" variant="ghost-muted" onClick={history.retry}>
            <T>Retry</T>
          </Button>
        </div>
      )}
      {history.phase === "ready" && added === 0 && !history.canLoadMore && (
        <p>
          <T>No additional work activity.</T>
        </p>
      )}
      {history.canLoadMore && (
        <Button size="compact" variant="ghost-muted" onClick={history.loadMore}>
          <T>Load more work activity</T>
        </Button>
      )}
    </section>
  );
}

/** The Activity surface joins authorized, bounded metadata pages into its existing timeline. */
export function ActivityFeedWithHistory({
  environmentId,
  filter,
  domainState,
  domainReady,
  ...props
}: Omit<ActivityFeedWorkspaceProps, "historicalWork"> & {
  readonly environmentId: EnvironmentId | null;
  readonly filter: ActivityFeedFilter;
  readonly domainState: DomainProjectionState;
  readonly domainReady: boolean;
}) {
  const [category, setCategory] = useState<ActivityFeedCategory>(props.defaultCategory ?? "all");
  const activeCategory = props.activeCategory ?? category;
  const eligible =
    props.visible !== false &&
    props.status === "ready" &&
    environmentId !== null &&
    (activeCategory === "all" || activeCategory === "background-work") &&
    filter.subscriptionId === undefined &&
    filter.botlessOnly !== true &&
    matchesSourceKindFilter(filter, "background_work");
  const history = useDeliveryHistory(
    eligible ? environmentId : null,
    {
      ...(filter.botId === undefined ? {} : { botId: filter.botId }),
      ...(filter.projectId === undefined ? {} : { projectId: filter.projectId }),
      limit: props.compact ? 4 : 50,
    },
    domainState,
    domainReady,
  );
  const locale = useLocale();
  const resolve = useMessages();
  const formatter = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const merged = mergeDeliveryHistory(
    props.projection,
    history.rows,
    domainState,
    formatter,
    resolve,
  );
  return (
    <ActivityFeedWorkspace
      {...props}
      activeCategory={activeCategory}
      onCategoryChange={(next) => {
        if (props.activeCategory === undefined) setCategory(next);
        props.onCategoryChange?.(next);
      }}
      projection={merged.projection}
      historicalWork={
        eligible ? (
          <DeliveryHistoryControls
            history={history}
            added={merged.added}
            compact={props.compact === true}
          />
        ) : undefined
      }
    />
  );
}
