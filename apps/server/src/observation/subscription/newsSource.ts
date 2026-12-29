import type {
  NewsSourceCandidate,
  NewsSourceRequest,
  NewsSourceResponse,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import {
  isVerifiedHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { readSubscriptionInTx } from "../truth/observationStore.ts";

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
