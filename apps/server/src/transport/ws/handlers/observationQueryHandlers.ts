import type { InternalFault } from "@exodus/contracts/protocol/command";
import {
  EXODUS_OBSERVATION_QUERY_METHODS,
  ObservationHistoryResponse,
  ObservationSummaryResponse,
} from "@exodus/contracts/protocol/rpc";
import * as Effect from "effect/Effect";
import type { RpcGroup } from "effect/rpc";
import * as Schema from "effect/Schema";

import { ObservationQuery } from "../../../observation/awareness/observationQuery.ts";
import type { ServerExodusQueryRpcGroup } from "../session/rpcSessionSetup.ts";

const decodeObservationSummary = Schema.decodeUnknownEffect(ObservationSummaryResponse);
const decodeObservationHistory = Schema.decodeUnknownEffect(ObservationHistoryResponse);
type ObservationMethod =
  (typeof EXODUS_OBSERVATION_QUERY_METHODS)[keyof typeof EXODUS_OBSERVATION_QUERY_METHODS];

export const makeObservationQueryHandlers = Effect.fn("ws.handlers.observationQuery")(function* (
  internalFault: InternalFault,
) {
  const observationQuery = yield* ObservationQuery;
  return {
    [EXODUS_OBSERVATION_QUERY_METHODS.snapshot]: (input) => observationQuery.snapshot(input),
    [EXODUS_OBSERVATION_QUERY_METHODS.subscribe]: (input) =>
      observationQuery.subscribeStream(input),
    [EXODUS_OBSERVATION_QUERY_METHODS.summary]: (input) =>
      observationQuery
        .summary(input)
        .pipe(
          Effect.flatMap((res) =>
            decodeObservationSummary(res).pipe(Effect.mapError(() => internalFault)),
          ),
        ),
    [EXODUS_OBSERVATION_QUERY_METHODS.history]: (input) =>
      observationQuery
        .queryHistory({
          kind: input.kind,
          ...(input.subscriptionId === undefined ? {} : { subscriptionId: input.subscriptionId }),
          ...(input.botId === undefined ? {} : { botId: input.botId }),
          ...(input.after === undefined ? {} : { after: input.after }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        })
        .pipe(
          Effect.flatMap((page) =>
            decodeObservationHistory(page).pipe(Effect.mapError(() => internalFault)),
          ),
        ),
    [EXODUS_OBSERVATION_QUERY_METHODS.subscriptionGet]: (input) =>
      observationQuery.getSubscription(input),
    [EXODUS_OBSERVATION_QUERY_METHODS.subscriptionList]: (input) =>
      observationQuery.listSubscriptions(input),
    [EXODUS_OBSERVATION_QUERY_METHODS.ruleGet]: (input) => observationQuery.getRule(input),
    [EXODUS_OBSERVATION_QUERY_METHODS.ruleList]: (input) => observationQuery.listRules(input),
  } satisfies Pick<
    RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof ServerExodusQueryRpcGroup>>,
    ObservationMethod
  >;
});
