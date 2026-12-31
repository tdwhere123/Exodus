import { type AutomationDraftData, type AutomationDraftInput } from "@exodus/contracts/automation";
import { type ExecutionCallerContext } from "@exodus/contracts/access";
import { type ObservationSubscription } from "@exodus/contracts/observation";
import {
  BotId,
  ProjectId,
  ObservationSubscriptionId,
  RoomId,
  type RequestId,
  type ObservationRuleId,
} from "@exodus/contracts/protocol/identity";
import { ToolId } from "@exodus/contracts/execution";
import {
  EventSearchToolName,
  EventReadToolName,
  ScheduledTaskTimeSchedule,
} from "@exodus/contracts/observation";
import * as Schema from "effect/Schema";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  EnvironmentSourceRegistry,
} from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import { automationScopeInTx } from "./automationRuleActivation.ts";
import { readSubscriptionInTx } from "../../observation/truth/observationStore.ts";
import { createSubscription } from "../../observation/subscription/subscriptionCrud.ts";

export const draftDenied = { _tag: "permission_denied" } as const;
export const draftInvalid = { _tag: "target_invalidated" } as const;
const mcp = (name: string) => ToolId.make("mcp__exodus__" + name);
const submitOutput = mcp("exodus_submit_output");
const isTimeSchedule = Schema.is(ScheduledTaskTimeSchedule);

/** The exact source configuration, excluding collection-time counters and output. */
export function draftSourceDigest(sub: ObservationSubscription) {
  return canonicalJsonDigest([
    sub.subscriptionId,
    sub.sourceKind,
    sub.targetKey,
    sub.credentialScopeKey,
    sub.filterDigest,
    sub.ownerKind,
    sub.ownerId,
    sub.projectId,
    sub.exclusiveBotId,
    sub.schedule,
  ]);
}
export const readDraftSource = Effect.fn("AutomationDraft.readSource")(function* (
  trigger: Extract<AutomationDraftInput["trigger"], { kind: "existing" }>,
  botId: BotId,
  projectId: AutomationDraftData["projectId"],
) {
  const source = yield* readSubscriptionInTx(trigger.subscriptionId);
  if (!source || source.status !== "active" || source.version !== trigger.expectedVersion)
    return yield* Effect.fail(draftInvalid);
  const scope = yield* automationScopeInTx(source, botId, projectId, undefined, "subscription");
  if (!scope.liveSourceRead || !scope.projectGranted) return yield* Effect.fail(draftDenied);
  return source;
});

export const prepareDraftData = Effect.fn("AutomationDraft.prepare")(function* (
  input: AutomationDraftInput,
  caller: ExecutionCallerContext,
) {
  if (
    caller.kind !== "bot_main" ||
    (input.execution.kind === "workflow" && caller.projectId !== null)
  )
    return yield* Effect.fail(draftDenied);
  if (
    input.execution.kind === "bot_worker" &&
    input.execution.readProjectFiles &&
    caller.projectId === null
  )
    return yield* Effect.fail(draftDenied);
  const now = yield* DateTime.now;
  const schedule = input.trigger.kind === "schedule" ? input.trigger.schedule : undefined;
  if (schedule?.type === "once" && Date.parse(schedule.runAt) <= DateTime.toEpochMillis(now))
    return yield* Effect.fail(draftInvalid);
  if (schedule?.type === "fixed_time" && schedule.weekdays?.length === 0)
    return yield* Effect.fail(draftInvalid);
  const native =
    input.execution.kind === "bot_worker" && input.execution.readProjectFiles
      ? ["read", "grep", "find", "ls"].map((id) => ToolId.make(id))
      : [];
  const toolIds =
    input.execution.kind === "bot_worker"
      ? [submitOutput, mcp(EventSearchToolName), mcp(EventReadToolName), ...native]
      : [submitOutput];
  const source =
    input.trigger.kind === "existing"
      ? yield* readDraftSource(input.trigger, caller.botId, caller.projectId)
      : undefined;
  return {
    draft: input,
    botId: caller.botId,
    bindingId: caller.bindingId,
    bindingGeneration: caller.generation,
    threadId: caller.threadId,
    conversationId: caller.conversationId,
    projectId: caller.projectId,
    toolIds,
    maxRunsPerHour:
      input.maxRunsPerHour ??
      (schedule?.type === "interval" ? Math.min(60, Math.ceil(3_600_000 / schedule.everyMs)) : 1),
    ...(source === undefined
      ? {}
      : {
          source: {
            sourceKind: source.sourceKind,
            // Do not expose secret-bearing webhook endpoints or credential identifiers.
            targetLabel: source.sourceKind.includes("webhook")
              ? String(source.subscriptionId)
              : source.targetKey.slice(0, 256),
            configurationDigest: draftSourceDigest(source),
            schedule: isTimeSchedule(source.schedule) ? source.schedule : null,
          },
        }),
  } satisfies AutomationDraftData;
});

export const resolveApprovedSubscription = Effect.fn("AutomationDraft.resolveSubscription")(
  function* (
    data: AutomationDraftData,
    id: string,
    requestId: RequestId,
    now: string,
    registry: EnvironmentSourceRegistry["Service"] | undefined,
  ) {
    if (data.draft.trigger.kind === "existing") {
      const source = yield* readDraftSource(data.draft.trigger, data.botId, data.projectId);
      if (draftSourceDigest(source) !== data.source?.configurationDigest)
        return yield* Effect.fail(draftInvalid);
      return source;
    }
    const schedule = data.draft.trigger.schedule;
    if (schedule.type === "once" && Date.parse(schedule.runAt) <= Date.parse(now))
      return yield* Effect.fail(draftInvalid);
    const result = yield* createSubscription(
      {
        command: "observation.subscription.create",
        requestId,
        payload: {
          subscriptionId: ObservationSubscriptionId.make("bot-scheduled:" + id),
          sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.schedule,
          targetKey: "schedule:" + id,
          credentialScopeKey: "local",
          filterDigest: canonicalJsonDigest(schedule),
          ownerKind: "bot_private",
          ownerId: data.botId,
          exclusiveBotId: data.botId,
          projectId: null,
          schedule,
        },
      },
      now,
      registry,
    );
    return result.subscription;
  },
);

export function sourceSelector(sub: ObservationSubscription, ruleId: ObservationRuleId) {
  const pin = {
    sourceKind: sub.sourceKind,
    subscription: {
      subscriptionId: sub.subscriptionId,
      ruleId,
      targetKey: sub.targetKey,
      filterDigest: sub.filterDigest,
      scheduleDigest: canonicalJsonDigest(sub.schedule),
    },
  };
  switch (sub.ownerKind) {
    case "bot_private":
      return { ...pin, ownerKind: sub.ownerKind, botId: BotId.make(sub.ownerId) } as const;
    case "project":
      return { ...pin, ownerKind: sub.ownerKind, projectId: ProjectId.make(sub.ownerId) } as const;
    case "room":
      return { ...pin, ownerKind: sub.ownerKind, roomId: RoomId.make(sub.ownerId) } as const;
    case "user_private":
      return { ...pin, ownerKind: sub.ownerKind } as const;
  }
}
