import {
  EXODUS_LIFECYCLE_QUERY_METHODS,
  EXODUS_MILESTONE_DEEP_LINK_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_RICH_CONTENT_QUERY_METHODS,
  EXODUS_USAGE_QUERY_METHODS,
  type ExodusQueryRpcGroup,
  type InternalFault,
  type LifecycleArchiveImpactError,
} from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { RpcGroup } from "effect/rpc";
import * as Stream from "effect/Stream";

import { LifecycleService } from "../../exodus/lifecycle/lifecycleService.ts";
import { MilestoneDeepLink } from "../../exodus/notifications/milestoneDeepLink.ts";
import { ObservationQuery } from "../../exodus/observation/observationQuery.ts";
import { RichContentService } from "../../exodus/rich-content/richContentService.ts";
import {
  UsageAttribution,
  type AttributedUsageFilter,
} from "../../exodus/usage/UsageAttribution.ts";

const internalFault: InternalFault = { _tag: "internal_fault" };
const failInternal = () => Effect.fail(internalFault);

const toLifecycleArchiveImpactError = (error: unknown): LifecycleArchiveImpactError => {
  if (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "target_invalidated" &&
    "botId" in error &&
    "reason" in error
  ) {
    return {
      _tag: "target_invalidated",
      botId: error.botId as Extract<LifecycleArchiveImpactError, { _tag: "target_invalidated" }>["botId"],
      reason: error.reason as Extract<LifecycleArchiveImpactError, { _tag: "target_invalidated" }>["reason"],
    };
  }
  return internalFault;
};

export const makeExodusQueryHandlers = Effect.fn("ws.handlers.exodusQuery")(function* () {
  const richContent = Option.getOrUndefined(yield* Effect.serviceOption(RichContentService));
  const observationQuery = Option.getOrUndefined(yield* Effect.serviceOption(ObservationQuery));
  const usageAttribution = Option.getOrUndefined(yield* Effect.serviceOption(UsageAttribution));
  const lifecycle = Option.getOrUndefined(yield* Effect.serviceOption(LifecycleService));
  const milestoneDeepLink = Option.getOrUndefined(yield* Effect.serviceOption(MilestoneDeepLink));

  return {
    [EXODUS_RICH_CONTENT_QUERY_METHODS.list]: (input) =>
      richContent === undefined
        ? failInternal()
        : richContent
            .listConversationViews(input.conversationId, input.caller)
            .pipe(Effect.map((views) => ({ views }))),
    [EXODUS_RICH_CONTENT_QUERY_METHODS.replay]: (input) =>
      richContent === undefined
        ? failInternal()
        : richContent.replayView({
            viewId: input.viewId,
            ...(input.caller === undefined ? {} : { caller: input.caller }),
          }),
    [EXODUS_OBSERVATION_QUERY_METHODS.snapshot]: (input) =>
      observationQuery === undefined ? failInternal() : observationQuery.snapshot(input),
    [EXODUS_OBSERVATION_QUERY_METHODS.subscribe]: (input) =>
      observationQuery === undefined
        ? Stream.fail(internalFault)
        : observationQuery.subscribe(input),
    [EXODUS_USAGE_QUERY_METHODS.query]: (input) => {
      if (usageAttribution === undefined) return failInternal();
      const filter: AttributedUsageFilter = {
        ...(input.botId === undefined ? {} : { botId: input.botId }),
        ...(input.runId === undefined ? {} : { runId: input.runId }),
        ...(input.attemptId === undefined ? {} : { attemptId: input.attemptId }),
        ...(input.providerInstanceId === undefined
          ? {}
          : { providerInstanceId: input.providerInstanceId }),
      };
      return usageAttribution.queryAttributedUsage(filter);
    },
    [EXODUS_LIFECYCLE_QUERY_METHODS.archiveImpact]: (input) =>
      lifecycle === undefined
        ? failInternal()
        : lifecycle
            .inspectArchiveImpact(input.botId)
            .pipe(Effect.mapError(toLifecycleArchiveImpactError)),
    [EXODUS_LIFECYCLE_QUERY_METHODS.deletionJob]: (input) =>
      lifecycle === undefined
        ? failInternal()
        : lifecycle.getDeletionJobProgress(input).pipe(
            Effect.map((progress) => ({ progress })),
            Effect.mapError(() => internalFault),
          ),
    [EXODUS_MILESTONE_DEEP_LINK_METHODS.open]: (input) =>
      milestoneDeepLink === undefined
        ? failInternal()
        : milestoneDeepLink.open(input.target, input.caller),
  } satisfies RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof ExodusQueryRpcGroup>>;
});
