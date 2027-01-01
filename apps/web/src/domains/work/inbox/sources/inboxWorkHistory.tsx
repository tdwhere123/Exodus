import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import type { WorkDeliveryHistoryRow } from "@exodus/contracts/work";
import { T, msg, useLocale, useMessages } from "gt-react";

import { useExodusDomainProjection } from "~/environments/exodus";
import { Button } from "~/ui/primitives/button";
import type { MessageResolver } from "~/i18n/messages";
import { formatTs } from "../../activity/activityPresentation";
import type { AttentionProjection } from "../../attention/attentionController";
import { useDeliveryHistory } from "../../history/workDeliveryHistoryQuery";
import type { InboxActivityEntry } from "../inboxTypes";
import { workResultInboxSource } from "./inboxObservedModel";

export function projectInboxWorkHistory(
  projection: AttentionProjection,
  rows: readonly WorkDeliveryHistoryRow[],
  domain: DomainProjectionState,
  locale: string,
  resolve: MessageResolver,
) {
  const targets = new Map(projection.activityTargets);
  const existing = new Set(projection.card.activityEntries.map((entry) => entry.id));
  const formatter = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const clock = new Intl.DateTimeFormat(locale, { timeStyle: "short" });
  const date = new Date();
  const recent = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  const entries: InboxActivityEntry[] = [];
  for (const row of rows) {
    const id = `work-delivery:${row.deliveryId}`;
    const bot = domain.bots[row.responsibleBotId];
    if (existing.has(id) || (bot && (bot.lifecycle === "deleted" || bot.deletionBarrierAt != null)))
      continue;
    existing.add(id);
    const occurred = new Date(row.publishedAt);
    const time =
      occurred.toDateString() === date.toDateString()
        ? clock
        : occurred.getFullYear() === date.getFullYear()
          ? recent
          : formatter;
    const observedSource =
      row.kind === "result_published"
        ? workResultInboxSource(
            domain,
            row.workItemId,
            row.originConversationId,
            row.responsibleBotId,
          )
        : undefined;
    const target: ResourceRef = { kind: "background-work", filter: { workItemId: row.workItemId } };
    targets.set(id, target);
    entries.push({
      id,
      occurredAt: row.publishedAt,
      summary: row.title,
      sourceLabel: bot?.name ?? resolve(msg("Background work")),
      timestampLabel: formatTs(time, row.publishedAt),
      fullTimestampLabel: formatTs(formatter, row.publishedAt),
      tone: row.kind === "result_published" ? "completed" : "neutral",
      ...(observedSource ? { observedSource } : {}),
    });
  }
  return {
    entries,
    projection: {
      ...projection,
      activityTargets: targets,
      card: {
        ...projection.card,
        activityEntries: mergeInboxActivity(projection.card.activityEntries, entries),
      },
    },
  };
}

/** Display-only merge; does not feed alerts, acknowledgment or the hot store. */
export function mergeInboxActivity(
  live: readonly InboxActivityEntry[],
  historical: readonly InboxActivityEntry[],
) {
  if (!historical.length) return live;
  const rows = new Map(historical.map((entry) => [entry.id, entry]));
  for (const entry of live) rows.set(entry.id, entry);
  return [...rows.values()].sort(
    (left, right) =>
      (right.occurredAt ?? "").localeCompare(left.occurredAt ?? "") ||
      left.id.localeCompare(right.id),
  );
}

function WorkHistoryPageControl({
  history,
}: {
  readonly history: ReturnType<typeof useDeliveryHistory>;
}) {
  if (!history.available) return null;
  if (history.phase === "error")
    return (
      <div role="alert">
        <T>Could not load older work activity.</T>{" "}
        <Button size="compact" variant="ghost-muted" onClick={history.retry}>
          <T>Retry</T>
        </Button>
      </div>
    );
  if (history.phase === "loading" || history.phase === "loading_more")
    return (
      <p role="status">
        <T>Loading…</T>
      </p>
    );
  return history.canLoadMore ? (
    <Button size="compact" variant="ghost-muted" onClick={history.loadMore}>
      <T>Load more work activity</T>
    </Button>
  ) : null;
}

export function useInboxWorkHistory(
  environmentId: EnvironmentId | null,
  projection: AttentionProjection,
) {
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
  const locale = useLocale();
  const resolve = useMessages();
  const history = useDeliveryHistory(
    environmentId,
    { limit: 50 },
    domain.state,
    domain.status === "ready",
  );
  return {
    ...projectInboxWorkHistory(projection, history.rows, domain.state, locale, resolve),
    pageControl:
      history.available && (history.phase !== "ready" || history.canLoadMore) ? (
        <WorkHistoryPageControl history={history} />
      ) : undefined,
  };
}
