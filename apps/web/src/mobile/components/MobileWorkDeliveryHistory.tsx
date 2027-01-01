import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useGT, useLocale } from "gt-react";

import { useDeliveryHistory } from "~/domains/work/history/workDeliveryHistoryQuery";
import { useExodusDomainProjection } from "~/environments/exodus";

/** Older receipts stay separate from live notification cards, counts, and actions. */
export function MobileWorkDeliveryHistory({
  environmentId,
  visibleActivityIds,
  search,
}: {
  readonly environmentId: EnvironmentId;
  readonly visibleActivityIds: readonly string[];
  readonly search: string;
}) {
  const domain = useExodusDomainProjection(environmentId, [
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
  const history = useDeliveryHistory(
    environmentId,
    { limit: 50 },
    domain.state,
    domain.status === "ready",
  );
  if (!history.available) return null;
  const liveIds = new Set(visibleActivityIds);
  const formatter = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const rows = history.rows.flatMap((row) => {
    if (liveIds.has(`work-delivery:${row.deliveryId}`)) return [];
    const source = domain.state.bots[row.responsibleBotId]?.name ?? row.responsibleBotId;
    const origin = row.originConversationId
      ? domain.state.conversations[row.originConversationId]
      : undefined;
    const context = origin?.kind === "room" ? domain.state.rooms[origin.roomId]?.name : undefined;
    const text = [row.title, row.goal, source, context ?? ""].join(" ").toLowerCase();
    if (search && !text.includes(search)) return [];
    const status =
      row.kind === "result_published"
        ? gt("Completed")
        : row.kind === "cancelled_notice"
          ? gt("Cancelled")
          : gt("Late result archived");
    const publishedAt = Date.parse(row.publishedAt);
    const timestamp = Number.isNaN(publishedAt) ? row.publishedAt : formatter.format(publishedAt);
    return [{ row, source, context, status, timestamp }];
  });

  return (
    <section aria-label={gt("Older work activity")} data-mobile-part="inbox-v3-section">
      <div data-mobile-slot="kicker" data-mobile-part="kicker-pad">
        {gt("Older work activity")}
      </div>
      <div data-mobile-part="inbox-card-stack">
        {history.phase === "loading" && (
          <p role="status" data-mobile-slot="meta">
            {gt("Loading…")}
          </p>
        )}
        {history.phase === "error" && (
          <div role="alert" data-mobile-slot="meta">
            {gt("Could not load older work activity.")}{" "}
            <button type="button" data-mobile-slot="text-action" onClick={history.retry}>
              {gt("Retry")}
            </button>
          </div>
        )}
        {search && history.canLoadMore && (
          <p data-mobile-slot="meta">{gt("Search covers loaded history only.")}</p>
        )}
        {rows.map(({ row, source, context, status, timestamp }) => (
          <article
            key={row.deliveryId}
            data-mobile-slot="paper-card"
            data-mobile-part="inbox-v3-card"
            data-work-delivery-id={row.deliveryId}
            data-work-item-id={row.workItemId}
          >
            <div data-mobile-slot="title-primary">{row.title}</div>
            {row.goal !== row.title && <p data-mobile-slot="body">{row.goal}</p>}
            <div data-mobile-slot="meta">
              {source}
              {context ? ` · ${context}` : ""} · {status} · {timestamp}
            </div>
          </article>
        ))}
        {history.phase === "ready" && rows.length === 0 && (
          <p data-mobile-slot="meta">
            {search
              ? gt("No matching work activity in loaded history.")
              : history.canLoadMore
                ? gt("No additional work activity in loaded history.")
                : gt("No additional work activity.")}
          </p>
        )}
        {history.canLoadMore && (
          <button type="button" data-mobile-slot="text-action" onClick={history.loadMore}>
            {gt("Load more work activity")}
          </button>
        )}
        {history.phase === "loading_more" && (
          <p role="status" data-mobile-slot="meta">
            {gt("Loading…")}
          </p>
        )}
      </div>
    </section>
  );
}
