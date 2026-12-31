import {
  type AutomationDraftCreateData,
  type AutomationDraftInput,
  type ObservationDraftData,
  type ObservationDraftInput,
  type ObservationDraftReceipt,
} from "@exodus/contracts/automation";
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
  hostObservationRecord,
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
import {
  remoteReadToolIds,
  remoteReadTargetIsAvailableInTx,
} from "../../work/remote/reviewedRemoteScope.ts";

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
export const describeDraftSource = (source: ObservationSubscription) => ({
  sourceKind: source.sourceKind,
  targetLabel: source.sourceKind.includes("webhook")
    ? String(source.subscriptionId)
    : source.targetKey.slice(0, 256),
  configurationDigest: draftSourceDigest(source),
  schedule: isTimeSchedule(source.schedule) ? source.schedule : null,
});

export const readDraftSource = Effect.fn("AutomationDraft.readSource")(function* (
  trigger: Extract<AutomationDraftInput["trigger"], { kind: "existing" }>,
  botId: BotId,
  projectId: AutomationDraftCreateData["projectId"],
) {
  const source = yield* readSubscriptionInTx(trigger.subscriptionId);
  if (!source || source.status !== "active" || source.version !== trigger.expectedVersion)
    return yield* Effect.fail(draftInvalid);
  const scope = yield* automationScopeInTx(source, botId, projectId, undefined, "subscription");
  if (!scope.liveSourceRead || !scope.projectGranted) return yield* Effect.fail(draftDenied);
  return source;
});

const checkDraftSchedule = Effect.fn("AutomationDraft.checkSchedule")(function* (
  schedule: ScheduledTaskTimeSchedule | undefined,
) {
  const now = yield* DateTime.now;
  if (schedule?.type === "once" && Date.parse(schedule.runAt) <= DateTime.toEpochMillis(now))
    return yield* Effect.fail(draftInvalid);
  if (schedule?.type === "fixed_time" && schedule.weekdays?.length === 0)
    return yield* Effect.fail(draftInvalid);
});

export const prepareDraftData = Effect.fn("AutomationDraft.prepare")(function* (
  input: AutomationDraftInput,
  caller: ExecutionCallerContext,
) {
  if (caller.kind !== "bot_main") return yield* Effect.fail(draftDenied);
  if (input.execution.readProjectFiles && caller.projectId === null)
    return yield* Effect.fail(draftDenied);
  const remoteRead = input.execution.kind === "workflow" ? input.execution.remoteRead : undefined;
  if (
    remoteRead !== undefined &&
    (input.trigger.kind !== "schedule" ||
      caller.projectId !== null ||
      input.execution.readProjectFiles === true ||
      !(yield* remoteReadTargetIsAvailableInTx(caller.botId, remoteRead.target)))
  )
    return yield* Effect.fail(draftDenied);
  const schedule = input.trigger.kind === "schedule" ? input.trigger.schedule : undefined;
  yield* checkDraftSchedule(schedule);
  const native = input.execution.readProjectFiles
    ? ["read", "grep", "find", "ls"].map((id) => ToolId.make(id))
    : [];
  const toolIds =
    remoteRead !== undefined
      ? remoteReadToolIds
      : input.execution.kind === "bot_worker"
        ? [submitOutput, mcp(EventSearchToolName), mcp(EventReadToolName), ...native]
        : [submitOutput, ...native];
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
    ...(source === undefined ? {} : { source: describeDraftSource(source) }),
  } satisfies AutomationDraftCreateData;
});

export const resolveApprovedSubscription = Effect.fn("AutomationDraft.resolveSubscription")(
  function* (
    data: AutomationDraftCreateData,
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

const observationDraftSourceKind = (input: ObservationDraftInput) =>
  input.source.kind === "host_perception"
    ? BUILTIN_OBSERVATION_SOURCE_KINDS.hostPerception
    : BUILTIN_OBSERVATION_SOURCE_KINDS.schedule;

const checkObservationDraft = Effect.fn("ObservationDraft.check")(function* (
  input: ObservationDraftInput,
  registry: EnvironmentSourceRegistry["Service"] | undefined,
) {
  // Require the source definition registered by production composition.
  if (
    !registry?.definitions.some(
      (definition) => definition.kind === observationDraftSourceKind(input),
    )
  )
    return yield* Effect.fail(draftInvalid);
  yield* checkDraftSchedule(input.source.kind === "schedule" ? input.source.schedule : undefined);
});

export const prepareObservationDraft = Effect.fn("ObservationDraft.prepare")(function* (
  input: ObservationDraftInput,
  caller: ExecutionCallerContext,
  registry: EnvironmentSourceRegistry["Service"] | undefined,
) {
  if (caller.kind !== "bot_main") return yield* Effect.fail(draftDenied);
  yield* checkObservationDraft(input, registry);
  return {
    observe: input,
    botId: caller.botId,
    bindingId: caller.bindingId,
    bindingGeneration: caller.generation,
    threadId: caller.threadId,
    conversationId: caller.conversationId,
    projectId: caller.projectId,
  } satisfies ObservationDraftData;
});

/** Personal observations collect facts only. No rule, grant or disclosure is created. */
export const activateObservationDraft = Effect.fn("ObservationDraft.activate")(function* (
  proposal: ObservationDraftReceipt,
  requestId: RequestId,
  registry: EnvironmentSourceRegistry["Service"] | undefined,
) {
  const input = proposal.observe;
  yield* checkObservationDraft(input, registry);
  const record =
    input.source.kind === "host_perception"
      ? hostObservationRecord(input.source.condition)
      : {
          targetKey: input.title,
          credentialScopeKey: "local",
          filterDigest: canonicalJsonDigest(input.source.schedule),
        };
  const { subscription } = yield* createSubscription(
    {
      command: "observation.subscription.create",
      requestId,
      payload: {
        ...record,
        sourceKind: observationDraftSourceKind(input),
        ownerKind: "user_private",
        ownerId: "user",
        projectId: null,
        exclusiveBotId: null,
        schedule: input.source.kind === "schedule" ? input.source.schedule : null,
      },
    },
    DateTime.formatIso(yield* DateTime.now),
    registry,
  );
  if (
    input.source.kind === "schedule" &&
    input.source.schedule.type === "once" &&
    subscription.nextDueAt === null
  )
    return yield* Effect.fail(draftInvalid);
  return {
    ref: proposal.ref,
    status: "subscribed" as const,
    subscriptionId: subscription.subscriptionId,
    version: subscription.version,
  };
});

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
