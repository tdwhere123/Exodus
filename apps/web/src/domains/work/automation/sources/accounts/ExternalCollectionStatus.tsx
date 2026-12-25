import type { ExternalAccountPublic } from "@exodus/contracts/observation";
import { T, msg, useLocale, useMessages } from "gt-react";

type Collections = NonNullable<ExternalAccountPublic["collections"]>;

const statusLabels = {
  awaiting_sync: msg("Waiting for the next sync"),
  syncing: msg("Catching up"),
  current: msg("Synced"),
  recovered: msg("Sync resumed"),
  auth_failed: msg("Authorization required"),
  rate_limited: msg("Sync limited by the provider"),
  unavailable: msg("Sync temporarily unavailable"),
  paused: msg("Paused"),
  revoked: msg("Disconnected"),
} satisfies Record<Collections[number]["state"], unknown>;

export function ExternalCollectionStatus({ collections }: { readonly collections: Collections }) {
  const t = useMessages();
  const locale = useLocale();
  const format = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  return (
    <ul data-slot="external-collection-status" className="space-y-1">
      {collections.map((row, index) => (
        <li key={row.subscriptionId} data-state={row.state}>
          <p>
            {t(msg("Subscription {number}"), { number: index + 1 })}
            {" · "}
            {t(statusLabels[row.state])}
          </p>
          {row.lastSuccessAt ? (
            <p className="text-(color:--ex-text-muted)">
              <T>Last successful batch</T>{" "}
              <time dateTime={row.lastSuccessAt}>{format.format(new Date(row.lastSuccessAt))}</time>
            </p>
          ) : null}
          {row.lastCompleteAt ? (
            <p className="text-(color:--ex-text-muted)">
              <T>Last complete coverage</T>{" "}
              <time dateTime={row.lastCompleteAt}>
                {format.format(new Date(row.lastCompleteAt))}
              </time>
            </p>
          ) : null}
          {row.hasHistoryGap ? (
            <p>
              <T>Some earlier activity could not be retrieved.</T>
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
