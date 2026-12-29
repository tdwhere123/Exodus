import type {
  NewsSourceCandidate,
  NewsSourceRequest,
  NewsSourceResponse,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import { ObservationEventId, ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import type { SourceRef } from "@exodus/contracts/source";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import {
  isVerifiedHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { readSubscriptionInTx } from "../truth/observationStore.ts";

// The human projection deliberately redacts the change type. Check the committed fact
// without fetching its body or contacting the feed.
export const publishedFeedAddition = Effect.fn("NewsSource.publishedFeedAddition")(function* (
  source: SourceRef,
) {
  if (source.locator.kind !== "environment_event" || source.owner.kind !== "user_private") return;
  const subscriptionId = ObservationSubscriptionId.make(source.locator.subscriptionId);
  const eventId = ObservationEventId.make(source.locator.eventId);
  const sub = yield* readSubscriptionInTx(subscriptionId);
  if (
    !sub ||
    sub.sourceKind !== "external.news" ||
    sub.ownerKind !== "user_private" ||
    sub.projectId !== null ||
    sub.exclusiveBotId !== null ||
    (sub.status !== "active" && sub.status !== "paused")
  )
    return;
  const news = yield* Effect.serviceOption(NewsSource);
  const config = news._tag === "Some" ? news.value.stored(sub) : undefined;
  if (!config || config.listKey || config.regionKey) return;
  const sql = yield* SqlClient.SqlClient;
  const [fact] = yield* sql`
    SELECT 1 FROM exodus_observation_events e
    JOIN exodus_observation_changes c USING (subscription_id, event_id)
    JOIN exodus_observation_subscriptions s USING (subscription_id, collection_generation)
    WHERE e.subscription_id = ${subscriptionId} AND e.event_id = ${eventId}
      AND e.source_id = ${source.sourceId} AND e.source_revision = ${source.revision}
      AND e.is_baseline = 0 AND json_extract(e.payload_json, '$.change') = 'added'
  `;
  return fact ? { subscriptionId, eventId } : undefined;
});

export class NewsSource extends Context.Service<
  NewsSource,
  {
    readonly direct: (feedUrl: string) => Effect.Effect<NewsSourceCandidate | undefined>;
    readonly preview: (
      input: Extract<NewsSourceRequest, { kind: "preview" }>,
    ) => Effect.Effect<NewsSourceResponse>;
    readonly stored: (sub: ObservationSubscription) => NewsSourceCandidate | undefined;
    readonly verify: (
      sub: Pick<ObservationSubscription, "targetKey" | "filterDigest" | "credentialScopeKey">,
    ) => Effect.Effect<boolean>;
  }
>()("@exodus/server/observation/subscription/newsSource") {}

export const queryNewsSource = Effect.fn("NewsSource.query")(function* (
  source: NewsSource["Service"] | undefined,
  principal: VerifiedHumanPrincipal | undefined,
  input: NewsSourceRequest,
) {
  if (!isVerifiedHumanOperatePrincipal(principal))
    return { status: "restricted", candidates: [] } as const;
  if (!source) return { status: "unavailable", candidates: [] } as const;
  if (input.kind === "preview") return yield* source.preview(input);
  const sub = yield* readSubscriptionInTx(input.subscriptionId);
  const candidate =
    sub &&
    sub.sourceKind === "external.news" &&
    sub.version === input.version &&
    (sub.status === "active" || sub.status === "paused")
      ? source.stored(sub)
      : undefined;
  return candidate
    ? ({ status: "ready", candidates: [candidate] } as const)
    : ({ status: "invalid", candidates: [] } as const);
});

// A selected region tracks transitions. Article edits still belong only in history.
export function isNotifiableNewsChange(payload: Schema.Json) {
  return (
    payload !== null &&
    typeof payload === "object" &&
    "change" in payload &&
    (payload.change === "added" || payload.change === "region_changed")
  );
}
