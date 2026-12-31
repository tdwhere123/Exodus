import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ActivityFeedFilter, ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { useExodusDomainProjection } from "~/environments/exodus";
import { Button } from "~/ui/primitives/button";
import { useDeliveryHistory } from "../../history/workDeliveryHistoryQuery";
import {
  formatTs,
  formatWorkDeliveryStatus,
  matchesSourceKindFilter,
} from "../activityPresentation";

/** Visible, read-only history is deliberately outside the live Inbox notification/archive path. */
export function WorkDeliveryHistoryPanel({
  environmentId,
  filter,
  compact = false,
  onOpen,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly filter?: ActivityFeedFilter | undefined;
  readonly compact?: boolean;
  readonly onOpen: (
    target: ResourceRef,
    context: { readonly title: string; readonly sourceLabel: string },
  ) => void;
}) {
  const eligible =
    filter?.subscriptionId === undefined &&
    filter?.botlessOnly !== true &&
    matchesSourceKindFilter(filter, "background_work");
  const target = eligible ? environmentId : null;
  const domain = useExodusDomainProjection(target, [
    "workItems",
    "workAttempts",
    "workDeliveries",
    "bots",
    "conversations",
    "rooms",
    "bindings",
    "projectGrantRequests",
    "workRevision",
  ]);
  const gt = useGT();
  const locale = useLocale();
  const resolve = useMessages();
  const history = useDeliveryHistory(
    target,
    {
      ...(filter?.botId === undefined ? {} : { botId: filter.botId }),
      ...(filter?.projectId === undefined ? {} : { projectId: filter.projectId }),
      limit: compact ? 4 : 50,
    },
    domain.state,
    domain.status === "ready",
  );
  if (!history.available) return null;
  // A receipt already visible in the live feed is not duplicated by a historical page.
  const rows = history.rows.filter((row) => {
    const delivery = domain.state.workDeliveries[row.deliveryId];
    return !delivery || !domain.state.workItems[delivery.workItemId];
  });
  if (compact && rows.length === 0) return null;
  const formatter = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  return (
    <section
      aria-label={gt("Older work activity")}
      data-slot="work-delivery-history"
      className="grid gap-2"
    >
      <h3 className="text-(length:--ex-text-caption) text-(--ex-text-muted)">
        <T>Older work activity</T>
      </h3>
      {history.phase === "loading" && (
        <p role="status">
          <T>Loading…</T>
        </p>
      )}
      {history.phase === "error" && (
        <div role="alert">
          <T>Could not load older work activity.</T>{" "}
          <Button size="compact" variant="ghost-muted" onClick={history.retry}>
            <T>Retry</T>
          </Button>
        </div>
      )}
      {rows.map((row) => {
        const bot = domain.state.bots[row.responsibleBotId];
        const origin = row.originConversationId
          ? domain.state.conversations[row.originConversationId]
          : undefined;
        const context =
          origin?.kind === "room" ? domain.state.rooms[origin.roomId]?.name : undefined;
        const sourceLabel = bot?.name ?? row.responsibleBotId;
        return (
          <Button
            key={row.deliveryId}
            data-slot="historical-work-receipt"
            variant="ghost-muted"
            type="button"
            className="h-auto w-full justify-start whitespace-normal text-left"
            onClick={() =>
              onOpen(
                { kind: "background-work", filter: { workItemId: row.workItemId } },
                { title: row.title, sourceLabel },
              )
            }
          >
            <span className="grid min-w-0 flex-1 gap-1">
              <span className="truncate">{row.title}</span>
              <span className="text-(length:--ex-text-caption) text-(--ex-text-muted)">
                {sourceLabel}
                {context ? ` · ${context}` : ""} ·{" "}
                {formatWorkDeliveryStatus(row.kind, resolve).label} ·{" "}
                {formatTs(formatter, row.publishedAt)}
              </span>
            </span>
          </Button>
        );
      })}
      {history.phase === "ready" && rows.length === 0 && !history.canLoadMore && (
        <p>
          <T>No additional work activity.</T>
        </p>
      )}
      {!compact && history.canLoadMore && (
        <Button size="compact" variant="ghost-muted" onClick={history.loadMore}>
          <T>Load more work activity</T>
        </Button>
      )}
      {history.phase === "loading_more" && (
        <p role="status">
          <T>Loading…</T>
        </p>
      )}
    </section>
  );
}
